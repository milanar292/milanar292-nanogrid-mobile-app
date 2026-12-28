import { useState, useEffect, useRef } from 'react'
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from 'recharts'
import './App.css'

const HOUSE_IDS = ['H1', 'H2', 'H3', 'H4']
const DEFAULT_LOADS = () => [1,2,3,4,5].map((n) => ({ name: `Load ${n}`, priority: 2 }))

function App() {
  const [mode, setMode] = useState('myhouse') // 'myhouse' | 'hub' | 'manual'
  const myHouse = 'H1'


  // ---- Live mode state ----
  const [liveData, setLiveData] = useState({})
  const [liveResults, setLiveResults] = useState({})
  const [liveReported, setLiveReported] = useState([])
  const [liveConfig, setLiveConfig] = useState({})
  const [liveError, setLiveError] = useState(null)
  const [lastUpdated, setLastUpdated] = useState(null)
  const [history, setHistory] = useState([])
  const pollRef = useRef(null)

  // ---- My House (mobile) config state ----
  const [costInput, setCostInput] = useState('')
  const [loads, setLoads] = useState(DEFAULT_LOADS())
  const [configMsg, setConfigMsg] = useState(null)
  const [configDirty, setConfigDirty] = useState(false)

  useEffect(() => {
    if (mode === 'manual') {
      if (pollRef.current) clearInterval(pollRef.current)
      return
    }

    const poll = async () => {
      try {
        const res = await fetch('/houses')
        if (!res.ok) throw new Error(`Server returned ${res.status}`)
        const data = await res.json()
        setLiveData(data.data || {})
        setLiveResults(data.results || {})
        setLiveReported(data.reported || [])
        setLiveConfig(data.config || {})
        setLiveError(null)
        setLastUpdated(new Date())
        const r = data.results || {}
        setHistory((prev) =>
          [
            ...prev,
            {
              time: new Date().toLocaleTimeString(),
              H1: r.H1?.P_alloc,
              H2: r.H2?.P_alloc,
              H3: r.H3?.P_alloc,
              H4: r.H4?.P_alloc,
            },
          ].slice(-20),
        )
      } catch (err) {
        setLiveError(err.message)
      }
    }

    poll()
    pollRef.current = setInterval(poll, 3000)
    return () => clearInterval(pollRef.current)
  }, [mode])

  const activeCfg = liveConfig[myHouse]
  const shownCost = configDirty ? costInput : (activeCfg?.C === null || activeCfg?.C === undefined ? '' : String(activeCfg.C))
  const shownLoads = (configDirty || !Array.isArray(activeCfg?.loads) || activeCfg.loads.length !== 5) ? loads : activeCfg.loads


  const saveConfig = async () => {
    setConfigMsg(null)
    const body = {
      C: costInput === '' ? null : parseFloat(costInput),
      loads: loads.map((l, i) => ({ name: l.name || `Load ${i + 1}`, priority: Number(l.priority) || 2 })),
    }
    try {
      const res = await fetch(`/houses/${myHouse}/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new Error(`Server returned ${res.status}`)
      const saved = await res.json()
      setLiveConfig((prev) => ({ ...prev, [myHouse]: saved }))
      setConfigDirty(false)
      setConfigMsg('Saved')
      setTimeout(() => setConfigMsg(null), 2000)
    } catch (err) {
      setConfigMsg(`Error: ${err.message}`)
    }
  }

  const updateLoad = (index, field, value) => {
    setConfigDirty(true)
    setLoads((prev) => prev.map((l, i) => (i === index ? { ...l, [field]: value } : l)))
  }

  const [installPrompt, setInstallPrompt] = useState(null)
  const [installed, setInstalled] = useState(() => window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true)

  useEffect(() => {
    const onBefore = (e) => { e.preventDefault(); setInstallPrompt(e) }
    const onInstalled = () => { setInstalled(true); setInstallPrompt(null) }
    window.addEventListener('beforeinstallprompt', onBefore)
    window.addEventListener('appinstalled', onInstalled)
    return () => { window.removeEventListener('beforeinstallprompt', onBefore); window.removeEventListener('appinstalled', onInstalled) }
  }, [])

  const triggerInstall = async () => {
    if (installPrompt) {
      installPrompt.prompt()
      try { await installPrompt.userChoice } catch {}
      setInstallPrompt(null)
      return
    }
    window.alert('To install: open browser menu and tap "Add to Home screen" / "Install app". (On Android Chrome this works best when served over HTTPS; localhost also works.)')
  }

  const myData = liveData[myHouse] || null
  const myResult = liveResults[myHouse] || null
  const myCfg = liveConfig[myHouse] || { C: null, loads: DEFAULT_LOADS() }
  const effectiveC = (myCfg.C !== null && myCfg.C !== undefined) ? myCfg.C : (myData?.C ?? null)
  const myAlloc = myResult?.P_alloc ?? 0
  const myCost = effectiveC !== null ? myAlloc * effectiveC : null
  const afterGen = Math.max(0, (myData?.P_D ?? 0) - (myData?.P_G ?? 0))
  const fromBattery = Math.min(myData?.P_avail ?? 0, afterGen)
  const receivedFromOthers = myData ? Math.max(0, afterGen - fromBattery) : null
  const neighbours = HOUSE_IDS.filter((id) => id !== myHouse).map((id) => {
    const d = liveData[id]
    const r = liveResults[id]
    const c = liveConfig[id]?.C ?? d?.C ?? null
    const alloc = r?.P_alloc ?? 0
    return { id, c, alloc, cost: c !== null ? alloc * c : null, reported: liveReported.includes(id) }
  })
  const neighbourTotal = neighbours.reduce((s, n) => s + (n.cost ?? 0), 0)
  const neighbourTotalKnown = neighbours.some((n) => n.cost !== null)

  const mySurplus = Math.max(0, (myData?.P_G ?? 0) - (myData?.P_D ?? 0))

  return (
    <div className="hub-container mobile-app">
      <header className="app-topbar">
        <div>
          <p className="eyebrow">Residential Nanogrid</p>
          <h1>{myHouse} Control</h1>
        </div>
        <div className="topbar-actions">
          <span className={`pill ${liveReported.includes(myHouse) ? 'ok' : 'warn'}`}>{liveReported.includes(myHouse) ? 'Live' : 'Waiting'}</span>
          {!installed && <button className="install-btn" onClick={triggerInstall}>Install app</button>}
        </div>
      </header>

      <div className="mode-toggle">
        <button className={mode === 'myhouse' ? 'mode-btn active' : 'mode-btn'} onClick={() => setMode('myhouse')}>Home</button>
        <button className={mode === 'hub' ? 'mode-btn active' : 'mode-btn'} onClick={() => setMode('hub')}>Hub status</button>
      </div>

      {mode === 'myhouse' && (
        <div className="myhouse">
          <div className="panel selector-panel">
            <div>
              <div className="house-fixed">House {myHouse}</div>
              <div className="hint" style={{marginTop:'4px'}}>Your personal nanogrid dashboard</div>
            </div>
            <div className="live-meta">
              <span className={liveReported.includes(myHouse) ? 'status-dot live' : 'status-dot'} />
              <span className="subtitle">{lastUpdated ? `Updated ${lastUpdated.toLocaleTimeString()}` : 'Waiting for data...'}</span>
            </div>
          </div>

          {!installed && (
            <div className="panel install-note">
              <strong>Install for full app view</strong>
              <div className="hint">Android Chrome: menu â†’ <b>Install app</b> / Add to Home screen. On LAN HTTP enable <code>chrome://flags/#unsafely-treat-insecure-origin-as-secure</code> for <code>http://{window.location.host}</code> then relaunch Chrome to get a real installed app (no browser bar). iPhone Safari: Share â†’ Add to Home Screen.</div>
            </div>
          )}

          {liveError && <p className="error">Error: {liveError}</p>}

          <div className="stat-grid">
            <div className="stat-card"><span className="stat-label">Solar generation</span><span className="stat-value">{myData ? `${Number(myData.P_G).toFixed(1)} W` : 'â€”'}</span></div>
            <div className="stat-card"><span className="stat-label">Demand</span><span className="stat-value">{myData ? `${Number(myData.P_D).toFixed(1)} W` : 'â€”'}</span></div>
            <div className="stat-card"><span className="stat-label">Battery available</span><span className="stat-value">{myData ? `${Number(myData.P_avail).toFixed(1)} W` : 'â€”'}</span></div>
            <div className="stat-card accent"><span className="stat-label">Received from others</span><span className="stat-value">{receivedFromOthers !== null ? `${receivedFromOthers.toFixed(2)} W` : 'â€”'}</span><span className="stat-note">max(0, P_D âˆ’ P_G âˆ’ P_avail)</span></div>
          </div>

          <div className="section-grid">
            <section className="panel">
              <div className="panel-head"><h2>Power details</h2><span className="muted">{myHouse}</span></div>
              {!myData && <div className="waiting">Waiting for data from {myHouse}...</div>}
              {myData && (
                <div className="kv-list">
                  <div className="kv"><span>Used from own battery</span><strong>{fromBattery.toFixed(2)} W</strong></div>
                  <div className="kv"><span>Battery drawn (P_alloc)</span><strong>{Number(myAlloc).toFixed(2)} W</strong></div>
                  <div className="kv"><span>Local deficit</span><strong>{Number(myResult?.P_local_deficit ?? 0).toFixed(2)} W</strong></div>
                  <div className="kv"><span>Surplus (available to share)</span><strong>{mySurplus.toFixed(2)} W</strong></div>
                </div>
              )}
            </section>

            <section className="panel">
              <div className="panel-head"><h2>My battery cost / price</h2><span className="muted">you can change anytime</span></div>
              <p className="hint" style={{marginTop:0}}>Set your cost per W (C). This is used for allocation and for what others pay when they use your battery.</p>
              <div className="cost-row">
                <label>My cost per W (C)
                  <input type="number" step="0.01" min="0" value={shownCost} onChange={(e) => { setConfigDirty(true); setCostInput(e.target.value) }} />
                </label>
                <button className="run-btn small" onClick={saveConfig}>Save cost</button>
              </div>
              {configMsg && <div className="save-msg">{configMsg}</div>}
              <div className="kv-list" style={{marginTop:'12px'}}>
                <div className="kv"><span>My price (C)</span><strong>{effectiveC !== null ? Number(effectiveC).toFixed(3) : '?'}</strong></div>
                <div className="kv"><span>I earn when others use my battery</span><strong>{myCost !== null ? myCost.toFixed(3) : '?'}</strong></div>
              </div>
              <p className="hint">Earned = P_alloc ? C (power drawn from your battery ? your price).</p>
            </section>
          </div>

          <section className="panel">
            <div className="panel-head"><h2>Neighbour power & cost (what I pay)</h2><span className="muted">P_alloc ? C per house</span></div>
            <div className="neighbour-list">
              {neighbours.map((n) => (
                <div key={n.id} className="neighbour-row">
                  <span className="n-id">{n.id}</span>
                  <span className="n-meta">Battery supplied <b>{n.alloc.toFixed(2)} W</b></span>
                  <span className="n-meta">Their C <b>{n.c !== null ? Number(n.c).toFixed(3) : '?'}</b></span>
                  <span className="n-cost">I pay <b>{n.cost !== null ? n.cost.toFixed(3) : '?'}</b></span>
                </div>
              ))}
            </div>
            <div className="total-cost">Total I pay for neighbour power <strong>{neighbourTotalKnown ? neighbourTotal.toFixed(3) : '?'}</strong></div>
          </section>

          <section className="panel">
            <div className="panel-head"><h2>Load priorities</h2><span className="muted">1 = keep on longest</span></div>
            <div className="loads-list">
              {shownLoads.map((l, i) => (
                <div key={i} className="load-row">
                  <span className="load-index">L{i+1}</span>
                  <input className="load-name" value={l.name} onChange={(e) => updateLoad(i, 'name', e.target.value)} placeholder={`Load ${i+1}`} />
                  <select className="prio-select" value={l.priority} onChange={(e) => updateLoad(i, 'priority', Number(e.target.value))}>
                    <option value={1}>Priority 1 (highest)</option>
                    <option value={2}>Priority 2</option>
                    <option value={3}>Priority 3 (shed first)</option>
                  </select>
                </div>
              ))}
            </div>
            <div className="panel-actions">
              <button className="run-btn small" onClick={saveConfig}>Save load settings</button>
              {configMsg && <span className="save-msg">{configMsg}</span>}
            </div>
          </section>
        </div>
      )}

      {mode === 'hub' && (
        <>
          <div className="live-meta">
            <span className={liveReported.length >= 4 ? 'status-dot live' : 'status-dot'} />
            <p className="subtitle">
              Showing real data reported by House Arduinos. Refreshing every 3 seconds.
              {lastUpdated && (
                <span className="timestamp">Last updated: {lastUpdated.toLocaleTimeString()}</span>
              )}
            </p>
          </div>

          {liveError && <p className="error">Error: {liveError}</p>}

          <div className="house-grid">
              {HOUSE_IDS.map((id) => {
                const data = liveData[id]
                const result = liveResults[id]
                const hasReported = liveReported.includes(id)
                const cfg = liveConfig[id]
                const effectiveC = (cfg?.C !== null && cfg?.C !== undefined) ? cfg.C : data?.C

                return (
                  <div key={id} className="house-card">
                    <div className="house-card-header">
                      <h2>{id}</h2>
                      <span className={hasReported ? 'status-dot live' : 'status-dot'} />
                    </div>

                    {!hasReported && <div className="waiting">Waiting for data...</div>}

                    {data && (
                      <div className="live-readings">
                        <div>
                          <span className="result-label">P_G</span>
                          <span className="result-val">{data.P_G.toFixed(2)} W</span>
                        </div>
                        <div>
                          <span className="result-label">P_D</span>
                          <span className="result-val">{data.P_D.toFixed(2)} W</span>
                        </div>
                        <div>
                          <span className="result-label">P_avail</span>
                          <span className="result-val">{data.P_avail.toFixed(2)} W</span>
                        </div>
                        <div>
                          <span className="result-label">Cost (C)</span>
                          <span className="result-val">{effectiveC !== undefined && effectiveC !== null ? Number(effectiveC).toFixed(3) : 'â€”'}</span>
                        </div>
                      </div>
                    )}

                  {result && (
                    <div className="house-result">
                      <div>
                        <span className="result-label">Surplus</span>
                        <span className="result-val">{result.P_surplus.toFixed(2)} W</span>
                      </div>
                      <div>
                        <span className="result-label">Drawn from battery</span>
                        <span className="result-val">{result.P_alloc.toFixed(2)} W</span>
                      </div>
                      <div>
                        <span className="result-label">Received</span>
                        <span className="result-val">{(result.P_recv ?? 0).toFixed(2)} W</span>
                      </div>
                      <div>
                        <span className="result-label">Stored in battery</span>
                        <span className="result-val">{(result.P_stored ?? 0).toFixed(2)} W</span>
                      </div>
                      <div>
                        <span className="result-label">Local deficit</span>
                        <span className="result-val">{result.P_local_deficit.toFixed(2)} W</span>
                      </div>
                    </div>
                  )}

                  {hasReported && !result && (
                    <div className="waiting">Waiting for all 4 houses to report...</div>
                  )}
                </div>
              )
            })}
          </div>

          <div className="history-chart">
            <h2>Allocation History</h2>
            <ResponsiveContainer width="100%" height={280}>
              <LineChart data={history} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="#2e303a" strokeDasharray="3 3" />
                <XAxis dataKey="time" stroke="#9ca3af" fontSize={12} tickMargin={8} />
                <YAxis stroke="#9ca3af" fontSize={12} tickMargin={8} />
                <Tooltip
                  contentStyle={{
                    background: '#1b1d24',
                    border: '1px solid #2e303a',
                    borderRadius: 10,
                    color: '#f3f4f6',
                  }}
                  labelStyle={{ color: '#f3f4f6' }}
                />
                <Legend />
                <Line type="monotone" dataKey="H1" stroke="#c084fc" dot={false} strokeWidth={2} isAnimationActive={false} />
                <Line type="monotone" dataKey="H2" stroke="#4ade80" dot={false} strokeWidth={2} isAnimationActive={false} />
                <Line type="monotone" dataKey="H3" stroke="#fbbf24" dot={false} strokeWidth={2} isAnimationActive={false} />
                <Line type="monotone" dataKey="H4" stroke="#38bdf8" dot={false} strokeWidth={2} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </>
      )}
    </div>
  )
}

export default App






