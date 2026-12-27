#!/usr/bin/env node
/**
 * StarPad on-chain verification — RESUME after RPC-lag failure in run 1.
 * Run 1 (2026-12-27) already did: register config #226, launch STAR, wrap 0.004 ETH.
 * The buy then failed because baseToken() read returned 0x (stale RPC state);
 * the curve is healthy on re-check. This script continues: buy -> sell ->
 * buy to graduation -> migrate, with retries on planSwapExactInput.
 * Key: ~/workspace/tools/ammora-home/testnet-key.json (mode 600, never printed).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import {
  createPublicClient, createWalletClient, erc20Abi,
  formatEther, http, parseEther,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import * as sdk from '@ammora-protocol/sdk'

const RPC = 'https://sepolia-rpc.giwa.io'
const dep = sdk.giwaSepoliaAutoRouteDeployment
const FACTORY = dep.contracts.launch.factory
const FEE_POLICY = dep.contracts.launch.feePolicy

const CONFIG_ID = 226n
const CONFIG_HASH = '0x13556a1e97196a2a5059b4038d9cd956a756f6a34d3ae5d27c3fe517dab917dd'
const TOKEN = '0x6D81ff30e62c64c2C6aD7b9E0d0e85E386f3945f'
const CURVE = '0x7D5a3dE7C3B7f6fd652E55F2aa126556824047e3'

const keyFile = `${homedir()}/workspace/tools/ammora-home/testnet-key.json`
const { privateKey, address: OPERATOR } = JSON.parse(readFileSync(keyFile, 'utf8'))
const account = privateKeyToAccount(privateKey)
if (account.address !== OPERATOR) throw new Error('key/address mismatch')

const chain = {
  id: 91342, name: 'GIWA Sepolia',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
}
const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 20_000, retryCount: 2 }) })
const wallet = createWalletClient({ account, chain, transport: http(RPC, { timeout: 20_000, retryCount: 2 }) })
const results = {
  operator: OPERATOR,
  startedAt: new Date().toISOString(),
  note: 'Resumed after run 1 failed at buy due to RPC read-after-write lag (baseToken returned 0x); curve verified healthy on re-check.',
  configId: CONFIG_ID.toString(),
  configHash: CONFIG_HASH,
  token: TOKEN,
  curve: CURVE,
  txs: {
    'register-config': '0x3cebb53ddaca4bec787201740be6beee45db4613222d8a9f4ba9e188b6cc4f8e',
    'wrap': '0x4b0337b6b5162e0f1800ad82c0398cb993a22d923b2ca2235b040ec8ce827f39',
  },
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function send(label, tx) {
  const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ?? 0n })
  console.log(`${label}: ${hash}`)
  const receipt = await pub.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') throw new Error(`${label} reverted (${hash})`)
  results.txs[label] = hash
  await sleep(1500)
  return receipt
}

// Recover launch-token tx hash from factory logs (curve address in topics/data)
try {
  const head = await pub.getBlockNumber()
  const logs = await pub.getLogs({ address: FACTORY, fromBlock: head - 9000n, toBlock: head })
  const curveLc = CURVE.toLowerCase().slice(2)
  const hit = logs.find((l) =>
    l.topics.some((t) => t.toLowerCase().includes(curveLc)) ||
    l.data.toLowerCase().includes(curveLc))
  if (hit) {
    results.txs['launch-token'] = hit.transactionHash
    console.log(`launch-token (recovered from logs): ${hit.transactionHash}`)
  } else {
    console.log('launch-token tx hash not found in recent factory logs')
  }
} catch (e) {
  console.log(`launch log recovery failed: ${e.shortMessage ?? e.message}`)
}

const balance = await pub.getBalance({ address: OPERATOR })
console.log(`operator ${OPERATOR} balance ${formatEther(balance)} ETH`)

const curve = new sdk.AmmoraV4LaunchCurveClient(pub, CURVE, {
  launchFactory: FACTORY, feePolicy: FEE_POLICY,
})

async function approveExact(label, token, spender, amount) {
  const allowance = await pub.readContract({
    address: token, abi: erc20Abi, functionName: 'allowance', args: [OPERATOR, spender],
  })
  if (allowance >= amount) return
  const { encodeFunctionData } = await import('viem')
  await send(label, {
    to: token,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] }),
  })
}

async function trade(label, amountIn, baseForQuote, allowPartialFill = false) {
  let plan
  for (let attempt = 1; ; attempt++) {
    try {
      plan = await curve.planSwapExactInput({
        includedAmountIn: amountIn, baseForQuote, allowPartialFill,
        slippageBps: 100, recipient: OPERATOR,
        deadline: BigInt(Math.floor(Date.now() / 1000) + 1200),
      })
      break
    } catch (e) {
      if (attempt >= 5) throw e
      console.log(`${label} plan attempt ${attempt} failed (${e.shortMessage ?? e.message}); retrying in 4s`)
      await sleep(4000)
    }
  }
  console.log(`${label} quote out=${plan.quote.amountOut} fee=${plan.quote.fee} left=${plan.quote.amountLeft}`)
  await approveExact(`${label}-approve`, plan.approvalRequirement.token,
    plan.approvalRequirement.spender, plan.approvalRequirement.amount)
  const receipt = await send(label, plan.transaction)
  const swap = sdk.parseAmmoraV4SwapReceipt(receipt, CURVE, { trader: OPERATOR })
  console.log(`${label} consumed=${swap.consumedAmountIn} out=${swap.amountOut} left=${swap.amountLeft}`)
  return swap
}

// Buy 0.001 WETH of STAR (WETH already wrapped in run 1)
await trade('buy', parseEther('0.001'), false)
const tokenBal = await pub.readContract({
  address: TOKEN, abi: erc20Abi, functionName: 'balanceOf', args: [OPERATOR],
})
console.log(`STAR balance after buy: ${tokenBal}`)
results.starBalanceAfterBuy = tokenBal.toString()

// Sell 25% back
await trade('sell', tokenBal / 4n, true)

// Buy to graduation (partial fill at the boundary; remainder returned)
const state = await curve.getState()
console.log(`curve status=${state.status} quoteReserve=${formatEther(state.quoteReserve)}`)
if (state.status === 1) {
  await trade('buy-to-graduation', parseEther('0.003'), false, true)
}
const state2 = await curve.getState()
console.log(`curve status after final buy=${state2.status} quoteReserve=${formatEther(state2.quoteReserve)}`)
results.statusAfterFinalBuy = state2.status

// Migrate if ready
if (state2.status === 2) {
  const block = await pub.getBlockNumber()
  const plan = await curve.planMigrateAtBlock(block)
  const receipt = await send('migrate', plan.transaction)
  const mig = sdk.parseAmmoraV4MigratedReceipt(receipt, CURVE)
  results.canonicalPool = mig.canonicalPool
  console.log(`graduated! canonical pool ${mig.canonicalPool}`)
}
const finalState = await curve.getState()
results.finalStatus = finalState.status
const endBalance = await pub.getBalance({ address: OPERATOR })
results.operatorBalanceAfter = formatEther(endBalance)
console.log(`operator balance after: ${formatEther(endBalance)} ETH`)
results.finishedAt = new Date().toISOString()
mkdirSync(new URL('../notes', import.meta.url), { recursive: true })
writeFileSync(new URL('../notes/verification.json', import.meta.url), JSON.stringify(results, null, 2))
console.log(JSON.stringify(results, null, 2))
