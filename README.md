# ★ StarPad

A token launchpad for **GIWA Chain** (GIWA Sepolia testnet, chain ID 91342),
built with the **Ammora SDK** (`@ammora-protocol/sdk@0.4.4`) for the Ammora
Season 2 Builder mission.

**Live app:** https://boyors.github.io/starpad/

## What it does

- **Explore** — lists the latest token launches from the Ammora LaunchFactory
  (`LaunchCreated` events), enriched with live curve state: ETH raised,
  graduation progress, status. Read directly from GIWA Sepolia RPC; no backend,
  no mock data.
- **Create** — launch a token in one transaction. StarPad registers its own
  launch Config (built with the SDK's portable config builder) and issues the
  token on an Ammora ALC bonding curve:
  - 1,000,000,000 supply, 6 decimals
  - 70% sold on the bonding curve, 30% reserved to seed the graduated pool
  - 1% curve fee, split 70% creator / 30% StarPad partner (of the
    non-protocol share)
  - Graduation threshold ≈ 0.0031 WETH — intentionally low on testnet so the
    full launch → trade → graduate lifecycle can be exercised with faucet funds
- **Trade** — bonding-curve buys/sells with live SDK quotes
  (`AmmoraV4LaunchCurveClient`), fill classification, exact-amount approvals
  only (never unlimited), 1% slippage guard, and an ETH → WETH wrap helper.
  Partial/dust fills are blocked in the UI before signing.
- **Graduate** — progress bar toward the migration threshold; when the curve
  is ready, anyone can trigger `migrate()` from the UI and liquidity moves
  into an Ammora compounding pool.

## Tech

React + Vite + TypeScript + viem, static site (GitHub Pages). All chain reads
go to the public GIWA Sepolia RPC; transactions are signed by the visitor's
injected wallet (MetaMask/Rabby), with add/switch-chain prompts for 91342.

Key contracts (from the SDK deployment catalog `giwaSepoliaAutoRouteDeployment`):

| Contract | Address |
| --- | --- |
| LaunchFactory | `0x35353a2Dab7426EcCAe6f5FB267702a542ab68fA` |
| ConfigRegistry | `0x6d043014972b87406C4757a5f2d655A24e0b0aF9` |
| FeePolicy | `0x17B44C14F640fD429740FA3220f47a567c62725C` |
| WETH | `0x4200000000000000000000000000000000000006` |

StarPad operator (config owner / partner fee recipient, testnet only):
`0x8bffc0534cEA20197Ce2700Bb6A45c941A164768`

## Run locally

```bash
npm install
npm run dev     # local dev
npm run build   # typecheck + production build to dist/
```

On-chain verification (register config → launch → wrap → buy → sell →
graduate → migrate) lives in `scripts/verify-onchain.mjs`; it needs a funded
GIWA Sepolia testnet key (see the header comment in the script).

## Disclaimer

GIWA Sepolia is a **testnet**. Tokens launched here have no monetary value.
StarPad is a Builder-mission project, not financial advice.
