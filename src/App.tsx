import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  createWalletClient, custom, erc20Abi, formatEther, formatUnits,
  parseEther, parseUnits, zeroAddress, type Address, type Hex,
} from 'viem'
import {
  buildCreateAmmoraV4Launch, buildRegisterConfigAndCreateAmmoraV4Launch,
  classifyAmmoraV4ExactInputFill, getAmmoraV4ConfigAtBlock,
  parseAmmoraV4LaunchCreatedReceipt,
} from '@ammora-protocol/sdk'
import {
  CHAIN_ID, CONFIG_REGISTRY, EXPLORER_URL, FACTORY, OPERATOR,
  RPC_URL, STARPAD_CONFIG_ID, WETH, explorerAddress, explorerTx,
  giwaSepolia, publicClient, shortAddr,
} from './lib/chain'
import {
  STATUS_LABEL, TOKEN_DECIMALS, buildStarPadConfig, curveClient,
  fetchLaunches, type LaunchInfo,
} from './lib/starpad'

type Eip1193 = { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> }
const injected = () => (window as unknown as { ethereum?: Eip1193 }).ethereum

interface TxLog { label: string; hash: string }
interface Quote {
  amountIn: bigint; amountOut: bigint; amountLeft: bigint; fee: bigint
  kind: string; allowPartialFill: boolean
}

export default function App() {
  const [account, setAccount] = useState<Address | null>(null)
  const [chainOk, setChainOk] = useState(false)
  const [launches, setLaunches] = useState<LaunchInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [selected, setSelected] = useState<LaunchInfo | null>(null)
  const [txs, setTxs] = useState<TxLog[]>([])
  const [notice, setNotice] = useState('')
  const config = useMemo(() => buildStarPadConfig(), [])

  const refresh = useCallback(async () => {
    setLoading(true); setLoadError('')
    try {
      const data = await fetchLaunches(24)
      setLaunches(data)
      setSelected((prev) => data.find((d) => d.curve === prev?.curve) ?? data[0] ?? null)
    } catch (e) {
      setLoadError(`Could not read GIWA Sepolia: ${(e as Error).message.slice(0, 160)}`)
    } finally { setLoading(false) }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  const logTx = (label: string, hash: string) =>
    setTxs((t) => [{ label, hash }, ...t].slice(0, 8))

  async function ensureChain(eth: Eip1193) {
    try {
      await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x164ce' }] })
    } catch {
      await eth.request({
        method: 'wallet_addEthereumChain',
        params: [{
          chainId: '0x164ce', chainName: 'GIWA Sepolia',
          nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
          rpcUrls: [RPC_URL], blockExplorerUrls: [EXPLORER_URL],
        }],
      })
    }
  }

  async function connect() {
    const eth = injected()
    if (!eth) { setNotice('No injected wallet found. Install MetaMask or Rabby, then reload.'); return }
    try {
      const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as Address[]
      await ensureChain(eth)
      setAccount(accounts[0]); setChainOk(true); setNotice('')
    } catch (e) { setNotice((e as Error).message.slice(0, 200)) }
  }

  const wallet = () => {
    const eth = injected()
    if (!eth || !account) throw new Error('Connect your wallet first')
    return createWalletClient({ account, chain: giwaSepolia, transport: custom(eth as never) })
  }

  async function send(label: string, tx: { to: Address; data: Hex; value?: bigint }) {
    const hash = await wallet().sendTransaction({
      to: tx.to, data: tx.data, value: tx.value ?? 0n,
    })
    logTx(label, hash)
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== 'success') throw new Error(`${label} reverted`)
    return receipt
  }

  return (
    <div className="page">
      <header className="topbar">
        <div className="brand"><span className="star">★</span> StarPad</div>
        <nav>
          <a href="#explore">Explore</a><a href="#create">Create</a><a href="#how">How it works</a>
        </nav>
        <button className="btn primary" onClick={connect}>
          {account ? `${shortAddr(account)} · GIWA Sepolia` : 'Connect wallet'}
        </button>
      </header>

      <section className="hero">
        <p className="eyebrow">GIWA Sepolia testnet · Powered by the Ammora SDK</p>
        <h1>Launch a token.<br />Watch it reach the stars.</h1>
        <p className="sub">
          StarPad is a token launchpad on GIWA Chain. Create a token on an Ammora
          bonding curve in one transaction, trade it with live on-chain quotes, and
          graduate it into a liquidity pool when the curve fills.
        </p>
        <div className="hero-cta">
          <a className="btn primary big" href="#create">Launch a token</a>
          <a className="btn ghost big" href="#explore">Explore launches</a>
        </div>
        <div className="stats">
          <div><strong>1B</strong><span>supply per token</span></div>
          <div><strong>70%</strong><span>sold on the curve</span></div>
          <div><strong>1%</strong><span>curve fee</span></div>
          <div><strong>{formatEther(config.migrationQuoteThreshold)} ETH</strong><span>to graduate*</span></div>
        </div>
        <p className="fine">*Testnet config: the graduation threshold is intentionally low so the full
          lifecycle can be exercised with faucet funds. Testnet tokens have no monetary value.</p>
      </section>

      {notice && <div className="notice">{notice}</div>}
      {txs.length > 0 && (
        <div className="txlog">
          {txs.map((t) => (
            <a key={t.hash} href={explorerTx(t.hash)} target="_blank" rel="noreferrer">
              {t.label}: {shortAddr(t.hash)} ↗
            </a>
          ))}
        </div>
      )}

      <main className="layout">
        <section id="explore" className="panel">
          <div className="panel-head">
            <h2>Explore launches</h2>
            <button className="btn ghost" onClick={refresh} disabled={loading}>
              {loading ? 'Reading chain…' : 'Refresh'}
            </button>
          </div>
          <p className="muted">Latest tokens launched through the Ammora factory on GIWA Sepolia,
            read live from on-chain events. Select one to trade.</p>
          {loadError && <div className="notice error">{loadError}</div>}
          {loading && launches.length === 0 && <p className="muted">Scanning recent blocks…</p>}
          {!loading && launches.length === 0 && !loadError && (
            <p className="muted">No launches found in the recent block window yet. Be the first — create one below.</p>
          )}
          <div className="grid">
            {launches.map((l) => (
              <button key={l.curve} className={`card ${selected?.curve === l.curve ? 'active' : ''}`}
                onClick={() => setSelected(l)}>
                <div className="card-top">
                  <span className="avatar">{l.symbol.slice(0, 1)}</span>
                  <div><strong>{l.name}</strong><span>${l.symbol}</span></div>
                  <span className="badge">{l.state ? STATUS_LABEL[l.state.status] ?? l.state.status : 'State unavailable'}</span>
                </div>
                <div className="bar"><i style={{ width: `${Math.min(100, l.progressBps / 100)}%` }} /></div>
                <div className="card-meta">
                  <span>{(l.progressBps / 100).toFixed(1)}% to graduation</span>
                  <span>{l.state ? `${formatEther(l.state.quoteReserve)} ETH raised` : '—'}</span>
                </div>
                <div className="card-meta muted">
                  <span>by {shortAddr(l.creator)}</span><span>config #{l.configId.toString()}</span>
                </div>
              </button>
            ))}
          </div>
        </section>

        <aside className="side">
          <TradePanel launch={selected} account={account} chainOk={chainOk}
            connect={connect} send={send} refresh={refresh} />
          <CreatePanel account={account} connect={connect} send={send}
            refresh={refresh} threshold={config.migrationQuoteThreshold} />
        </aside>
      </main>

      <section id="how" className="how">
        <h2>How StarPad works</h2>
        <div className="steps">
          <div><strong>1 · Create</strong><p>One transaction registers StarPad's launch config and
            issues your token on an Ammora ALC bonding curve. 70% of supply is for sale on the
            curve; 30% is reserved to seed the graduated pool.</p></div>
          <div><strong>2 · Trade</strong><p>Buys and sells execute against the curve with quotes
            from the Ammora SDK. Approvals are always exact-amount — never unlimited. Curve fee
            is 1%, split between the creator and StarPad.</p></div>
          <div><strong>3 · Graduate</strong><p>When the curve raises its threshold, anyone can
            trigger migration: liquidity moves into an Ammora compounding pool and trading
            continues there.</p></div>
        </div>
        <p className="muted">
          Contracts: factory <a href={explorerAddress(FACTORY)} target="_blank" rel="noreferrer">{shortAddr(FACTORY)}</a> ·
          config registry <a href={explorerAddress(CONFIG_REGISTRY)} target="_blank" rel="noreferrer">{shortAddr(CONFIG_REGISTRY)}</a> ·
          StarPad operator <a href={explorerAddress(OPERATOR)} target="_blank" rel="noreferrer">{shortAddr(OPERATOR)}</a>.
          Built with <code>@ammora-protocol/sdk@0.4.4</code> for the Ammora Season 2 Builder mission.
          GIWA Sepolia is a testnet — tokens here have no monetary value. Need test ETH?{' '}
          <a href="https://faucet.giwa.io" target="_blank" rel="noreferrer">GIWA faucet ↗</a>
        </p>
      </section>
      <footer>★ StarPad — a launchpad for GIWA, built with Ammora.</footer>
    </div>
  )
}

function TradePanel({ launch, account, connect, send, refresh }: {
  launch: LaunchInfo | null; account: Address | null; chainOk: boolean
  connect: () => void
  send: (label: string, tx: { to: Address; data: Hex; value?: bigint }) => Promise<unknown>
  refresh: () => Promise<void>
}) {
  const [side, setSide] = useState<'buy' | 'sell'>('buy')
  const [amount, setAmount] = useState('0.001')
  const [quote, setQuote] = useState<Quote | null>(null)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const quoteSeq = useRef(0)

  const decimalsIn = side === 'buy' ? 18 : (launch?.decimals ?? TOKEN_DECIMALS)

  useEffect(() => {
    setQuote(null)
    if (!launch || !amount || Number(amount) <= 0) return
    const seq = ++quoteSeq.current
    const timer = setTimeout(async () => {
      try {
        const raw = parseUnits(amount, decimalsIn)
        const client = curveClient(launch.curve)
        const q = await client.quoteExactInput(raw, side === 'sell')
        const fill = classifyAmmoraV4ExactInputFill(q, side === 'sell')
        if (seq === quoteSeq.current) {
          setQuote({ ...q, kind: fill.kind, allowPartialFill: fill.allowPartialFill })
        }
      } catch { if (seq === quoteSeq.current) setQuote(null) }
    }, 450)
    return () => clearTimeout(timer)
  }, [launch, amount, side, decimalsIn])

  if (!launch) {
    return <section className="panel"><h2>Trade</h2>
      <p className="muted">Select a launch from Explore to trade its bonding curve.</p></section>
  }

  const outDecimals = side === 'buy' ? launch.decimals : 18
  const blocked = quote && (quote.kind === 'terminal-dust' || quote.kind === 'partial')

  async function execute() {
    if (!account) { connect(); return }
    if (!quote || blocked) return
    setBusy(true); setStatus('')
    try {
      const client = curveClient(launch!.curve)
      const raw = parseUnits(amount, decimalsIn)
      // Wrap ETH -> WETH first if the wallet is short (buys only).
      if (side === 'buy') {
        const wethBal = await publicClient.readContract({
          address: WETH, abi: erc20Abi, functionName: 'balanceOf', args: [account],
        })
        if (wethBal < raw) {
          setStatus('Wrapping ETH to WETH…')
          const { encodeFunctionData } = await import('viem')
          await send('Wrap ETH', {
            to: WETH,
            data: encodeFunctionData({ abi: [{ type: 'function', name: 'deposit', stateMutability: 'payable', inputs: [], outputs: [] }] as const, functionName: 'deposit' }),
            value: raw - wethBal,
          })
        }
      }
      const plan = await client.planSwapExactInput({
        includedAmountIn: raw,
        baseForQuote: side === 'sell',
        allowPartialFill: quote.allowPartialFill,
        slippageBps: 100,
        recipient: account,
        deadline: BigInt(Math.floor(Date.now() / 1000) + 1200),
      })
      const req = plan.approvalRequirement
      const allowance = await publicClient.readContract({
        address: req.token, abi: erc20Abi, functionName: 'allowance', args: [account, req.spender],
      })
      if (allowance < req.amount) {
        setStatus(`Approving exact amount (${formatUnits(req.amount, decimalsIn)})…`)
        const { encodeFunctionData } = await import('viem')
        await send('Approve (exact)', {
          to: req.token,
          data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [req.spender, req.amount] }),
        })
      }
      setStatus(side === 'buy' ? 'Buying on the curve…' : 'Selling on the curve…')
      await send(side === 'buy' ? `Buy $${launch!.symbol}` : `Sell $${launch!.symbol}`, plan.transaction)
      setStatus('Done. Refreshing launches…')
      await refresh()
      setStatus('Trade confirmed on GIWA Sepolia.')
    } catch (e) {
      setStatus(`Failed: ${(e as Error).message.slice(0, 220)}`)
    } finally { setBusy(false) }
  }

  async function migrate() {
    if (!account) { connect(); return }
    setBusy(true); setStatus('Planning graduation migration…')
    try {
      const client = curveClient(launch!.curve)
      const block = await publicClient.getBlockNumber()
      const plan = await client.planMigrateAtBlock(block)
      await send('Graduate (migrate)', plan.transaction)
      setStatus('Graduated! Liquidity migrated to the Ammora pool.')
      await refresh()
    } catch (e) {
      setStatus(`Migration failed: ${(e as Error).message.slice(0, 220)}`)
    } finally { setBusy(false) }
  }

  return (
    <section className="panel">
      <h2>Trade ${launch.symbol}</h2>
      <p className="muted">{launch.name} · curve{' '}
        <a href={explorerAddress(launch.curve)} target="_blank" rel="noreferrer">{shortAddr(launch.curve)}</a>
        {launch.state && <> · {formatEther(launch.state.quoteReserve)} / {formatEther(launch.state.migrationQuoteThreshold)} ETH to graduation</>}
      </p>
      <div className="bar big"><i style={{ width: `${Math.min(100, launch.progressBps / 100)}%` }} /></div>
      {launch.state?.status === 2 && (
        <button className="btn primary wide" onClick={migrate} disabled={busy}>
          🎓 Graduate now (migrate liquidity)
        </button>
      )}
      {launch.state?.status === 3 && (
        <p className="muted">Graduated — canonical pool{' '}
          <a href={explorerAddress(launch.state.canonicalPool)} target="_blank" rel="noreferrer">
            {shortAddr(launch.state.canonicalPool)}</a>. Curve trading is closed.</p>
      )}
      <div className="toggle">
        <button className={side === 'buy' ? 'on' : ''} onClick={() => setSide('buy')}>Buy</button>
        <button className={side === 'sell' ? 'on' : ''} onClick={() => setSide('sell')}>Sell</button>
      </div>
      <label className="field">
        <span>You pay ({side === 'buy' ? 'ETH via WETH' : launch.symbol})</span>
        <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" />
      </label>
      {quote ? (
        <div className="quote">
          <div><span>You receive (est.)</span><strong>{formatUnits(quote.amountOut, outDecimals)} {side === 'buy' ? launch.symbol : 'WETH'}</strong></div>
          <div><span>Curve fee</span><strong>{formatUnits(quote.fee, decimalsIn)} {side === 'buy' ? 'ETH' : launch.symbol}</strong></div>
          <div><span>Fill</span><strong>{quote.kind}</strong></div>
          {quote.amountLeft > 0n && <div><span>Unused (returned)</span><strong>{formatUnits(quote.amountLeft, decimalsIn)}</strong></div>}
          <div><span>Approval</span><strong>exact amount only</strong></div>
          <div><span>Slippage guard</span><strong>1%</strong></div>
        </div>
      ) : <p className="muted">Enter an amount for a live SDK quote.</p>}
      {blocked && <div className="notice error">This size hits the curve boundary ({quote?.kind}).
        Try a smaller amount — StarPad will not submit a partial/dust fill.</div>}
      <button className="btn primary wide" onClick={execute} disabled={busy || !quote || !!blocked}>
        {busy ? 'Working…' : !account ? 'Connect wallet to trade' : side === 'buy' ? `Buy $${launch.symbol}` : `Sell $${launch.symbol}`}
      </button>
      {status && <p className="status">{status}</p>}
    </section>
  )
}

function CreatePanel({ account, connect, send, refresh, threshold }: {
  account: Address | null; connect: () => void
  send: (label: string, tx: { to: Address; data: Hex; value?: bigint }) => Promise<{ logs: readonly unknown[] }>
  refresh: () => Promise<void>; threshold: bigint
}) {
  const [name, setName] = useState('')
  const [symbol, setSymbol] = useState('')
  const [description, setDescription] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)

  async function create() {
    if (!account) { connect(); return }
    if (!name.trim() || !symbol.trim()) { setStatus('Give your token a name and symbol.'); return }
    setBusy(true); setStatus('Preparing launch transaction…')
    try {
      const metadataURI = 'data:application/json,' + encodeURIComponent(JSON.stringify({
        name: name.trim(), symbol: symbol.trim().toUpperCase(),
        description: description.trim() || `${name.trim()} launched on StarPad (GIWA Sepolia testnet)`,
        launchpad: 'StarPad',
      }))
      const launch = {
        name: name.trim(), symbol: symbol.trim().toUpperCase(),
        metadataURI, creatorMetadataURI: metadataURI, tokenDecimals: TOKEN_DECIMALS,
      }
      let tx: { to: Address; data: Hex; value?: bigint }
      if (STARPAD_CONFIG_ID !== null) {
        const block = await publicClient.getBlockNumber()
        const entry = await getAmmoraV4ConfigAtBlock(publicClient, CONFIG_REGISTRY, STARPAD_CONFIG_ID, block)
        const built = buildCreateAmmoraV4Launch(launch, STARPAD_CONFIG_ID, entry.config.poolCreationFee)
        tx = { to: FACTORY, data: built.data, value: built.value }
      } else {
        const { config, segments } = buildStarPadConfig()
        const built = buildRegisterConfigAndCreateAmmoraV4Launch(config, segments, {
          ...launch, callback: zeroAddress, callbackData: '0x',
        })
        tx = { to: FACTORY, data: built.data, value: built.value }
      }
      setStatus('Confirm the launch in your wallet…')
      const receipt = await send(`Launch $${launch.symbol}`, tx)
      try {
        const parsed = parseAmmoraV4LaunchCreatedReceipt(receipt as never, FACTORY)
        setStatus(`Launched! Token ${shortAddr(parsed.token)} · curve ${shortAddr(parsed.curve)} · config #${parsed.configId.toString()}`)
      } catch { setStatus('Launch confirmed. Refreshing…') }
      await refresh()
    } catch (e) {
      setStatus(`Failed: ${(e as Error).message.slice(0, 220)}`)
    } finally { setBusy(false) }
  }

  return (
    <section id="create" className="panel">
      <h2>Create a token</h2>
      <p className="muted">1B supply · 70% on the bonding curve · 1% fee (70% creator / 30% StarPad
        of the non-protocol share) · graduates at {formatEther(threshold)} ETH raised.
        One transaction, no creation fee.</p>
      <label className="field"><span>Token name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Star Coin" maxLength={48} /></label>
      <label className="field"><span>Symbol</span>
        <input value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} placeholder="STAR" maxLength={10} /></label>
      <label className="field"><span>Description (optional)</span>
        <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What is this token about?" maxLength={140} /></label>
      <button className="btn primary wide" onClick={create} disabled={busy}>
        {busy ? 'Launching…' : !account ? 'Connect wallet to launch' : 'Launch token 🚀'}
      </button>
      {status && <p className="status">{status}</p>}
    </section>
  )
}
