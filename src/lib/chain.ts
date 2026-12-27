import { createPublicClient, defineChain, http, type Address } from 'viem'
import { giwaSepoliaAutoRouteDeployment } from '@ammora-protocol/sdk'

export const RPC_URL = 'https://sepolia-rpc.giwa.io'
export const EXPLORER_URL = 'https://sepolia-explorer.giwa.io'
export const CHAIN_ID = 91342

export const giwaSepolia = defineChain({
  id: CHAIN_ID,
  name: 'GIWA Sepolia',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  blockExplorers: { default: { name: 'GIWA Sepolia Explorer', url: EXPLORER_URL } },
  testnet: true,
})

const launch = giwaSepoliaAutoRouteDeployment.contracts.launch
export const FACTORY = launch.factory as Address
export const CONFIG_REGISTRY = launch.configRegistry as Address
export const FEE_POLICY = launch.feePolicy as Address
export const GRADUATION_ADAPTER = launch.graduationAdapter as Address
export const WETH = giwaSepoliaAutoRouteDeployment.contracts.tokens.wrappedNative as Address
export const DEPLOYMENT_START_BLOCK = giwaSepoliaAutoRouteDeployment.startBlock

/** StarPad operator wallet (testnet only): config owner + partner fee recipient. */
export const OPERATOR = '0x8bffc0534cEA20197Ce2700Bb6A45c941A164768' as Address

/**
 * StarPad's registered launch Config ID on the auto-route registry.
 * Set after on-chain registration; null means the app registers a fresh
 * Config together with the launch in one transaction.
 */
export const STARPAD_CONFIG_ID: bigint | null = null

export const publicClient = createPublicClient({
  chain: giwaSepolia,
  transport: http(RPC_URL, { retryCount: 2, timeout: 20_000 }),
})

export const explorerTx = (hash: string) => `${EXPLORER_URL}/tx/${hash}`
export const explorerAddress = (addr: string) => `${EXPLORER_URL}/address/${addr}`
export const shortAddr = (addr?: string) =>
  addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : '—'
