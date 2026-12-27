#!/usr/bin/env node
/**
 * StarPad on-chain verification (GIWA Sepolia testnet only).
 * Flow: register StarPad config -> launch STAR token -> wrap ETH ->
 * buy on curve -> sell part back -> buy to graduation -> migrate.
 * Key: ~/workspace/tools/ammora-home/testnet-key.json (mode 600, never printed).
 * Needs >= ~0.0045 test ETH on the operator address (faucet.giwa.io).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import {
  createPublicClient, createWalletClient, encodeFunctionData, erc20Abi,
  formatEther, http, parseEther, zeroAddress,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import * as sdk from '@ammora-protocol/sdk'

const RPC = 'https://sepolia-rpc.giwa.io'
const dep = sdk.giwaSepoliaAutoRouteDeployment
const FACTORY = dep.contracts.launch.factory
const REGISTRY = dep.contracts.launch.configRegistry
const FEE_POLICY = dep.contracts.launch.feePolicy
const WETH = dep.contracts.tokens.wrappedNative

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
const results = { operator: OPERATOR, startedAt: new Date().toISOString(), txs: {} }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function send(label, tx) {
  const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ?? 0n })
  console.log(`${label}: ${hash}`)
  const receipt = await pub.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') throw new Error(`${label} reverted (${hash})`)
  results.txs[label] = hash
  await sleep(600)
  return receipt
}

function buildConfig() {
  const t = sdk.buildTammV5LaunchPolicy().config
  const {
    totalSupply, tokenDecimals, startSqrtPrice, migrationQuoteThreshold,
    migrationBaseThreshold, migrationQuoteFeeBps, migrationMode,
    postMigrationSqrtMinPrice, postMigrationSqrtMaxPrice, postMigrationLiquidity,
    ...policy
  } = t
  policy.quoteToken = WETH
  policy.partnerRecipient = OPERATOR
  policy.leftoverReceiver = OPERATOR
  policy.liquidityDistribution = { ...policy.liquidityDistribution, partner: OPERATOR }
  policy.cliffFeeBps = 100
  policy.creatorShareOfNonProtocolBps = 7000
  return sdk.buildPortableAmmoraV4Config({
    baseDecimals: 6, quoteDecimals: 18,
    totalSupplyRaw: 10n ** 15n, saleAllocationRaw: 7n * 10n ** 14n, lockedBaseRaw: 0n,
    start: { fdv: { numerator: 2n, denominator: 1000n } },
    graduation: { fdv: { numerator: 1n, denominator: 100n } },
    migrationQuoteThreshold: { kind: 'derive' }, migrationQuoteFeeBps: 0n,
    migration: {
      kind: 'compounding', baseBudgetRaw: 3n * 10n ** 14n,
      quoteBudgetRaw: 3n * 10n ** 15n, maxQuoteSurplusToProtocolRaw: 10n ** 18n,
    },
    rounding: {
      sqrtPrice: 'floor', liquidity: 'floor', requiredAmounts: 'ceil',
      quoteThreshold: 'ceil', maxPriceErrorBps: 100n, maxSaleDustRaw: 1_000_000n,
    },
  }, policy)
}

const balance = await pub.getBalance({ address: OPERATOR })
console.log(`operator ${OPERATOR} balance ${formatEther(balance)} ETH`)
if (balance < parseEther('0.0045')) {
  console.log(`BLOCKER: need >=0.0045 test ETH. Claim at https://faucet.giwa.io for ${OPERATOR} (captcha) or send test ETH there.`)
  process.exit(2)
}

const { config, segments, migrationQuoteThreshold } = buildConfig()
console.log(`graduation threshold ${formatEther(migrationQuoteThreshold)} ETH`)

// 1. Register StarPad config
const createCfg = sdk.buildCreateAmmoraV4Config(config, segments, OPERATOR)
const cfgReceipt = await send('register-config', { to: REGISTRY, data: createCfg.data })
const cfg = sdk.parseAmmoraV4ConfigCreatedReceipt(cfgReceipt, REGISTRY)
results.configId = cfg.configId.toString()
results.configHash = cfg.configHash
console.log(`config #${cfg.configId} hash ${cfg.configHash}`)

// 2. Launch STAR token on the config
const metadataURI = 'data:application/json,' + encodeURIComponent(JSON.stringify({
  name: 'StarPad Genesis', symbol: 'STAR',
  description: 'Genesis token launched on StarPad (GIWA Sepolia testnet) with the Ammora SDK',
  launchpad: 'StarPad',
}))
const launchBuilt = sdk.buildCreateAmmoraV4Launch(
  { name: 'StarPad Genesis', symbol: 'STAR', metadataURI, creatorMetadataURI: metadataURI, tokenDecimals: 6 },
  cfg.configId, config.poolCreationFee,
)
const launchReceipt = await send('launch-token', { to: FACTORY, data: launchBuilt.data, value: launchBuilt.value })
const launch = sdk.parseAmmoraV4LaunchCreatedReceipt(launchReceipt, FACTORY)
results.token = launch.token
results.curve = launch.curve
console.log(`token ${launch.token} curve ${launch.curve}`)

const curve = new sdk.AmmoraV4LaunchCurveClient(pub, launch.curve, {
  launchFactory: FACTORY, feePolicy: FEE_POLICY,
})

// 3. Wrap ETH -> WETH
await send('wrap', {
  to: WETH,
  data: encodeFunctionData({
    abi: [{ type: 'function', name: 'deposit', stateMutability: 'payable', inputs: [], outputs: [] }],
    functionName: 'deposit',
  }),
  value: parseEther('0.004'),
})

async function approveExact(label, token, spender, amount) {
  const allowance = await pub.readContract({
    address: token, abi: erc20Abi, functionName: 'allowance', args: [OPERATOR, spender],
  })
  if (allowance >= amount) return
  await send(label, {
    to: token,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] }),
  })
}

async function trade(label, amountIn, baseForQuote, allowPartialFill = false) {
  const plan = await curve.planSwapExactInput({
    includedAmountIn: amountIn, baseForQuote, allowPartialFill,
    slippageBps: 100, recipient: OPERATOR,
    deadline: BigInt(Math.floor(Date.now() / 1000) + 1200),
  })
  console.log(`${label} quote out=${plan.quote.amountOut} fee=${plan.quote.fee} left=${plan.quote.amountLeft}`)
  await approveExact(`${label}-approve`, plan.approvalRequirement.token,
    plan.approvalRequirement.spender, plan.approvalRequirement.amount)
  const receipt = await send(label, plan.transaction)
  const swap = sdk.parseAmmoraV4SwapReceipt(receipt, launch.curve, { trader: OPERATOR })
  console.log(`${label} consumed=${swap.consumedAmountIn} out=${swap.amountOut} left=${swap.amountLeft}`)
  return swap
}

// 4. Buy 0.001 WETH of STAR
await trade('buy', parseEther('0.001'), false)
const tokenBal = await pub.readContract({
  address: launch.token, abi: erc20Abi, functionName: 'balanceOf', args: [OPERATOR],
})
console.log(`STAR balance after buy: ${tokenBal}`)

// 5. Sell 25% back
await trade('sell', tokenBal / 4n, true)

// 6. Buy to graduation (partial fill at the boundary; remainder returned)
const state = await curve.getState()
console.log(`curve status=${state.status} quoteReserve=${formatEther(state.quoteReserve)}`)
if (state.status === 1) {
  await trade('buy-to-graduation', parseEther('0.003'), false, true)
}
const state2 = await curve.getState()
console.log(`curve status after final buy=${state2.status} quoteReserve=${formatEther(state2.quoteReserve)}`)
results.statusAfterFinalBuy = state2.status

// 7. Migrate if ready
if (state2.status === 2) {
  const block = await pub.getBlockNumber()
  const plan = await curve.planMigrateAtBlock(block)
  const receipt = await send('migrate', plan.transaction)
  const mig = sdk.parseAmmoraV4MigratedReceipt(receipt, launch.curve)
  results.canonicalPool = mig.canonicalPool
  console.log(`graduated! canonical pool ${mig.canonicalPool}`)
}
const finalState = await curve.getState()
results.finalStatus = finalState.status
results.finishedAt = new Date().toISOString()
mkdirSync(new URL('../notes', import.meta.url), { recursive: true })
writeFileSync(new URL('../notes/verification.json', import.meta.url), JSON.stringify(results, null, 2))
console.log(JSON.stringify(results, null, 2))
