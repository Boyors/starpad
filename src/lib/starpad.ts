import { erc20Abi, type Address } from 'viem'
import {
  AmmoraV4LaunchCurveClient,
  ammoraLaunchFactoryV4Abi,
  buildPortableAmmoraV4Config,
  buildTammV5LaunchPolicy,
  type AmmoraV4LaunchCurveState,
} from '@ammora-protocol/sdk'
import { FACTORY, FEE_POLICY, OPERATOR, WETH, publicClient } from './chain'

export const TOKEN_DECIMALS = 6
export const TOTAL_SUPPLY_TOKENS = 1_000_000_000n

/**
 * StarPad's launch policy, built with the Ammora SDK portable config builder.
 * 1B supply (6 decimals), 70% sold on the bonding curve, 30% reserved to seed
 * the graduated pool, 1% curve fee split 70% creator / 30% StarPad partner
 * (of the non-protocol share). The graduation threshold is deliberately low
 * (~0.0031 WETH) so the full launch -> trade -> graduate lifecycle can be
 * exercised on GIWA Sepolia with faucet funds. Testnet only.
 */
export function buildStarPadConfig() {
  const template = buildTammV5LaunchPolicy().config
  const {
    totalSupply: _ts,
    tokenDecimals: _td,
    startSqrtPrice: _ssp,
    migrationQuoteThreshold: _mqt,
    migrationBaseThreshold: _mbt,
    migrationQuoteFeeBps: _mqf,
    migrationMode: _mm,
    postMigrationSqrtMinPrice: _min,
    postMigrationSqrtMaxPrice: _max,
    postMigrationLiquidity: _pml,
    ...policy
  } = template
  const partnerPolicy = {
    ...policy,
    quoteToken: WETH,
    partnerRecipient: OPERATOR,
    leftoverReceiver: OPERATOR,
    cliffFeeBps: 100,
    creatorShareOfNonProtocolBps: 7000,
    liquidityDistribution: { ...policy.liquidityDistribution, partner: OPERATOR },
  }
  return buildPortableAmmoraV4Config(
    {
      baseDecimals: TOKEN_DECIMALS,
      quoteDecimals: 18,
      totalSupplyRaw: TOTAL_SUPPLY_TOKENS * 10n ** 6n,
      saleAllocationRaw: 700_000_000n * 10n ** 6n,
      lockedBaseRaw: 0n,
      start: { fdv: { numerator: 2n, denominator: 1000n } },
      graduation: { fdv: { numerator: 1n, denominator: 100n } },
      migrationQuoteThreshold: { kind: 'derive' },
      migrationQuoteFeeBps: 0n,
      migration: {
        kind: 'compounding',
        baseBudgetRaw: 300_000_000n * 10n ** 6n,
        quoteBudgetRaw: 3n * 10n ** 15n,
        maxQuoteSurplusToProtocolRaw: 10n ** 18n,
      },
      rounding: {
        sqrtPrice: 'floor',
        liquidity: 'floor',
        requiredAmounts: 'ceil',
        quoteThreshold: 'ceil',
        maxPriceErrorBps: 100n,
        maxSaleDustRaw: 1_000_000n,
      },
    },
    partnerPolicy,
  )
}

export interface LaunchInfo {
  token: Address
  curve: Address
  creator: Address
  configId: bigint
  metadataURI: string
  blockNumber: bigint
  name: string
  symbol: string
  decimals: number
  state: AmmoraV4LaunchCurveState | null
  progressBps: number
}

const launchCreatedEvent = ammoraLaunchFactoryV4Abi.find(
  (x) => x.type === 'event' && x.name === 'LaunchCreated',
)!

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Index recent LaunchCreated events from the Ammora factory and enrich them. */
export async function fetchLaunches(limit = 24): Promise<LaunchInfo[]> {
  const head = await publicClient.getBlockNumber()
  const windowBlocks = 100_000n
  const chunk = 10_000n // GIWA public RPC caps eth_getLogs at 10k blocks
  const found: Omit<LaunchInfo, 'name' | 'symbol' | 'decimals' | 'state' | 'progressBps'>[] = []
  for (let to = head; to > head - windowBlocks && found.length < limit * 2; to -= chunk) {
    const from = to - chunk + 1n > head - windowBlocks ? to - chunk + 1n : head - windowBlocks
    const logs = await publicClient.getLogs({
      address: FACTORY,
      event: launchCreatedEvent,
      fromBlock: from,
      toBlock: to,
    })
    for (const log of logs.reverse()) {
      const a = log.args as {
        token: Address; curve: Address; creator: Address
        configId: bigint; metadataURI: string
      }
      if (found.some((f) => f.curve === a.curve)) continue
      found.push({ ...a, blockNumber: log.blockNumber ?? 0n })
    }
    await sleep(250)
  }
  const picked = found.slice(0, limit)
  const out: LaunchInfo[] = []
  for (const item of picked) {
    let name = 'Unknown token'
    let symbol = '???'
    let decimals = TOKEN_DECIMALS
    let state: AmmoraV4LaunchCurveState | null = null
    let progressBps = 0
    try {
      ;[name, symbol, decimals] = await Promise.all([
        publicClient.readContract({ address: item.token, abi: erc20Abi, functionName: 'name' }),
        publicClient.readContract({ address: item.token, abi: erc20Abi, functionName: 'symbol' }),
        publicClient.readContract({ address: item.token, abi: erc20Abi, functionName: 'decimals' }),
      ])
    } catch { /* keep fallbacks */ }
    try {
      const client = curveClient(item.curve)
      state = await client.getState()
      const progress = await client.getMigrationProgressAtBlock(state.asOfBlock)
      progressBps = progress.progressBps
    } catch { /* state stays null; UI labels it */ }
    out.push({ ...item, name, symbol, decimals, state, progressBps })
    await sleep(150)
  }
  return out
}

export function curveClient(curve: Address) {
  return new AmmoraV4LaunchCurveClient(publicClient, curve, {
    launchFactory: FACTORY,
    feePolicy: FEE_POLICY,
  })
}

export const STATUS_LABEL: Record<number, string> = {
  0: 'Uninitialized',
  1: 'Trading',
  2: 'Ready to graduate',
  3: 'Graduated',
}
