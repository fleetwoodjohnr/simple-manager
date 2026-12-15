// Performance (spec §20): live figures with history, what the measurements say is worth acting on, power profiles and
// processes. Figures are read every 2 seconds while this page is open, and kept for 15 minutes in memory only.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import type { PerfAdvice, PerfSample, PowerProfiles, ProcessDetail, ProcessInfo } from '../../shared/ipc-types'
import { Btn, Card, Modal, PageHeader, Segmented, StatusChip, cx, inputCls } from '../ui'
import { bytes, duration, useTemp } from './format'

const EVERY_MS = 2000
const KEEP = (15 * 60_000) / EVERY_MS
const rate = (n: number | null) => (n === null ? '—' : `${bytes(n)}/s`)
const p1 = (n: number | null | undefined) => (n == null ? '—' : `${Math.round(n)}%`)

/** A line of values (0 to max) over the window, with its figures in words for screen readers. */
function Graph({ label, values, max = 100, unit = '%', format }: { label: string; values: (number | null)[]; max?: number; unit?: string; format?: (n: number) => string }) {
  const nums = values.filter((v): v is number => v !== null)
  const top = Math.max(max, ...nums)
  const f = format ?? ((n: number) => `${Math.round(n)}${unit}`)
  const pts = values.map((v, i) => (v === null ? null : `${(i / Math.max(1, values.length - 1)) * 100},${30 - (v / top) * 30}`)).filter(Boolean)
  const words = nums.length ? `${label}: now ${f(nums[nums.length - 1])}, highest ${f(Math.max(...nums))}, average ${f(nums.reduce((a, b) => a + b, 0) / nums.length)}` : `${label}: no readings yet`
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" role="img" aria-label={words} className="h-14 w-full rounded-md bg-hover">
      {pts.length > 1 && <polyline points={pts.join(' ')} fill="none" stroke="var(--accent)" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />}
    </svg>
  )
}

function Fig({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <div className="text-[11.5px] text-text-3">{name}</div>
      <div className="text-[13px] font-medium">{children}</div>
    </div>
  )
}

const PROFILE: Record<string, { label: string; does: string }> = {
  'power-saver': { label: 'Power saver', does: 'Slower and cooler; the battery lasts longest.' },
  balanced: { label: 'Balanced', does: 'Fast when you need it, saving power the rest of the time. The usual choice.' },
  performance: { label: 'Performance', does: 'Fastest; uses more power and runs warmer and louder.' }
}

function Processes() {
  const [data, setData] = useState<{ list: ProcessInfo[]; unavailable: string | null } | null>(null)
  const [sort, setSort] = useState<'cpu' | 'memory' | 'name'>('cpu')
  const [mine, setMine] = useState<'mine' | 'all'>('mine')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<ProcessInfo | null>(null)
  const load = () => window.simpleManager.perfProcesses().then(setData, () => {})
  useEffect(() => {
    void load()
    const t = setInterval(() => void load(), EVERY_MS * 2)
    return () => clearInterval(t)
  }, [])
  const rows = useMemo(() => {
    const l = (data?.list ?? []).filter((p) => (mine === 'all' || p.mine) && (!q || p.name.toLowerCase().includes(q.toLowerCase()) || String(p.pid) === q))
    return l.sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name) : sort === 'memory' ? b.memory - a.memory : (b.cpu ?? 0) - (a.cpu ?? 0) || b.memory - a.memory)).slice(0, 100)
  }, [data, sort, mine, q])
  if (!data) return <p className="text-[13px] text-text-2">Reading processes…</p>
  if (data.unavailable) return <p className="text-[13px] text-text-2">{data.unavailable}</p>
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Segmented label="Whose processes" value={mine} onChange={setMine} options={[{ value: 'mine', label: 'Yours' }, { value: 'all', label: 'Everyone’s' }]} />
        <Segmented label="Sort by" value={sort} onChange={setSort} options={[{ value: 'cpu', label: 'Processor' }, { value: 'memory', label: 'Memory' }, { value: 'name', label: 'Name' }]} />
        <input className={cx(inputCls.replace('w-full', 'w-56'), 'ml-auto')} placeholder="Find a process" aria-label="Find a process" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <table className="w-full text-[12.5px]" aria-label="Processes">
        <thead className="text-left text-text-3">
          <tr>
            <th className="py-1 font-medium">Name</th>
            <th className="font-medium">ID</th>
            <th className="font-medium">User</th>
            <th className="text-right font-medium">Processor</th>
            <th className="text-right font-medium">Memory</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={`${p.pid}:${p.start}`} className="border-t border-border">
              <td className="py-0.5">
                <button className="text-left text-accent-ink hover:underline" onClick={() => setOpen(p)}>
                  {p.name}
                </button>
              </td>
              <td>{p.pid}</td>
              <td className="text-text-2">{p.user ?? '—'}</td>
              <td className="text-right tabular-nums">{p.cpu === null ? '—' : `${p.cpu.toFixed(1)}%`}</td>
              <td className="text-right tabular-nums">{bytes(p.memory)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-[12px] text-text-3">
        Showing {rows.length} of {data.list.length}. Processor: share of the whole processor in the last few seconds. Memory: what each holds in memory now (shared libraries are counted in each).
      </p>
      {open && <ProcessModal p={open} close={() => setOpen(null)} reload={load} />}
    </>
  )
}

function ProcessModal({ p, close, reload }: { p: ProcessInfo; close: () => void; reload: () => Promise<void> }) {
  const [d, setD] = useState<ProcessDetail | { error: string } | null>(null)
  const [confirm, setConfirm] = useState<'end' | 'lower' | null>(null)
  const [result, setResult] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  useEffect(() => void window.simpleManager.perfProcessDetail(p.pid, p.start).then(setD), [p])
  async function act() {
    setWorking(true)
    const r = confirm === 'end' ? await window.simpleManager.perfEndProcess(p.pid, p.start) : await window.simpleManager.perfLowerPriority(p.pid, p.start)
    setWorking(false)
    setConfirm(null)
    setResult(r.ok ? (confirm === 'end' ? `${p.name} has closed.` : `${p.name} now runs at lower priority.`) : r.message)
    void reload()
  }
  const det = d && 'pid' in d ? d : null
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={`${p.name} (${p.pid})`}
      width={620}
      footer={
        confirm ? (
          <>
            <Btn onClick={() => setConfirm(null)} disabled={working}>
              Back
            </Btn>
            <Btn variant="primary" onClick={() => void act()} disabled={working}>
              {confirm === 'end' ? 'Ask it to close' : 'Lower its priority'}
            </Btn>
          </>
        ) : (
          <>
            {!p.protected && !result && (
              <>
                {p.nice < 10 && <Btn onClick={() => setConfirm('lower')}>Lower priority…</Btn>}
                <Btn onClick={() => setConfirm('end')}>End process…</Btn>
              </>
            )}
            <Btn variant="primary" onClick={close}>
              Close
            </Btn>
          </>
        )
      }
    >
      {result && (
        <p role="status" className="mb-3 text-[13px]">
          {result}
        </p>
      )}
      {confirm === 'end' && (
        <p className="mb-3 rounded-lg border border-border bg-panel-2 p-3 text-[13px] leading-relaxed">
          {p.name} is asked to close, as when you close its window: most programs save their state first, but work you haven’t saved may be lost. It isn’t forced: a program that asks you something first stays open.
        </p>
      )}
      {confirm === 'lower' && (
        <p className="mb-3 rounded-lg border border-border bg-panel-2 p-3 text-[13px] leading-relaxed">
          Other programs get the processor first, so {p.name} slows down only when something else needs it. Raising it back needs administrator rights, so it stays lower until it is restarted.
        </p>
      )}
      <dl className="grid grid-cols-[9rem_1fr] gap-x-4 gap-y-1.5 text-[13px]">
        <dt className="text-text-3">Belongs to</dt>
        <dd>{p.user ?? '—'}</dd>
        <dt className="text-text-3">Started</dt>
        <dd>{new Date(p.startedAt).toLocaleString()}</dd>
        <dt className="text-text-3">Uses</dt>
        <dd>
          {p.cpu === null ? '' : `${p.cpu.toFixed(1)}% of the processor now, `}
          {p.cpuLifetime}% of one core on average since it started; {bytes(p.memory)} of memory; {p.threads} thread{p.threads === 1 ? '' : 's'}; priority (nice) {p.nice}
        </dd>
        {det && (
          <>
            <dt className="text-text-3">Program file</dt>
            <dd className="break-all">{det.exe ? (det.deleted ? `${det.exe.replace(/ \(deleted\)$/, '')} (replaced since it started, usually by an update: restart it to use the new one)` : det.exe) : 'Not shown (another user’s process)'}</dd>
            <dt className="text-text-3">Installed by</dt>
            <dd>{det.package ?? (det.exe ? 'No package owns it (installed by hand, or a Flatpak, AppImage or developer tool)' : '—')}</dd>
            <dt className="text-text-3">Started by</dt>
            <dd>{det.parent ?? '—'}</dd>
            <dt className="text-text-3">Command</dt>
            <dd className="break-all font-mono text-[12px]">{det.command ?? '—'}</dd>
            <dt className="text-text-3">Connections</dt>
            <dd>
              {det.connections.length === 0
                ? p.mine
                  ? 'None open'
                  : 'Not shown (only your own processes’ connections can be read)'
                : det.connections.map((c, i) => (
                    <div key={i} className="font-mono text-[12px]">
                      {c.protocol} {c.local} → {c.remote} {c.state !== 'UNCONN' ? c.state.toLowerCase() : ''}
                    </div>
                  ))}
            </dd>
          </>
        )}
        {d && 'error' in d && (
          <>
            <dt className="text-text-3">Details</dt>
            <dd>{d.error}</dd>
          </>
        )}
        {p.protected && (
          <>
            <dt className="text-text-3">Can’t end it here</dt>
            <dd>{p.protected}</dd>
          </>
        )}
      </dl>
    </Modal>
  )
}

export function PerformancePage() {
  const temp = useTemp()
  const [history, setHistory] = useState<PerfSample[]>([])
  const [windowMin, setWindowMin] = useState<'1' | '5' | '15'>('5')
  const [advice, setAdvice] = useState<PerfAdvice | null>(null)
  const [profiles, setProfiles] = useState<PowerProfiles | null | undefined>(undefined)
  const [profileMsg, setProfileMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    const tick = () =>
      void window.simpleManager.perfSample().then(
        (s) => alive.current && setHistory((h) => [...h.slice(-(KEEP - 1)), s]),
        () => {}
      )
    tick()
    const t = setInterval(tick, EVERY_MS)
    void loadAdvice()
    void window.simpleManager.powerProfiles().then(setProfiles, () => setProfiles(null))
    return () => {
      alive.current = false
      clearInterval(t)
    }
  }, [])
  async function loadAdvice() {
    setBusy(true)
    setAdvice(await window.simpleManager.perfAdvice().catch(() => null))
    setBusy(false)
  }
  async function setProfile(p: string) {
    if (p === profiles?.active) return
    setProfileMsg(null)
    const r = await window.simpleManager.powerSetProfile(p)
    if (!r.ok) setProfileMsg(r.message)
    setProfiles(await window.simpleManager.powerProfiles().catch(() => null))
  }
  const shown = history.slice(-((Number(windowMin) * 60_000) / EVERY_MS))
  const s = history[history.length - 1]
  const series = <T,>(f: (x: PerfSample) => T) => shown.map(f)
  const memUsed = (x: PerfSample) => (x.memory.total - x.memory.available) / x.memory.total * 100

  return (
    <>
      <PageHeader
        title="Performance"
        description="What this computer is doing now, measured from the system’s own counters, and what the measurements say is worth acting on. No “boosters” or memory cleaners: they don’t make computers faster."
        actions={<Segmented label="Graphs show the last" value={windowMin} onChange={setWindowMin} options={[{ value: '1', label: '1 min' }, { value: '5', label: '5 min' }, { value: '15', label: '15 min' }]} />}
      />
      <div className="flex flex-col gap-3">
        <Card
          title="Worth looking at"
          actions={
            <Btn size="sm" onClick={() => void loadAdvice()} disabled={busy}>
              <RefreshCw className={cx('size-3.5', busy && 'animate-spin')} />
              Check again
            </Btn>
          }
        >
          {!advice ? (
            <p className="text-[13px] text-text-2">Checking…</p>
          ) : (
            <>
              {advice.items.length === 0 ? (
                <p className="text-[13px]">Nothing found in what was checked.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {advice.items.map((a) => (
                    <li key={a.key} className="rounded-lg border border-border p-3 text-[13px]">
                      <div className="mb-1 flex items-center gap-2 font-medium">
                        <StatusChip status={a.level === 'warn' ? 'attention' : 'unknown'} label={a.level === 'warn' ? 'Needs attention' : 'For your information'} />
                        {a.title}
                      </div>
                      <p className="text-text-2">{a.evidence}</p>
                      <p>{a.recommendation}</p>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-2 text-[12px] text-text-3">
                Checked: {advice.checked.join(', ') || 'nothing on this system yet'}. Not checked: {advice.notChecked.join('; ')}.
              </p>
            </>
          )}
        </Card>
        {s && (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <Card title="Processor">
              <Graph label="Processor use" values={series((x) => x.cpu.percent)} />
              <div className="mt-2 grid grid-cols-3 gap-2">
                <Fig name="Now">{p1(s.cpu.percent)}</Fig>
                <Fig name="Temperature">{s.cpu.tempC === null ? 'Not read' : temp(s.cpu.tempC)}</Fig>
                <Fig name="Running for">{duration(s.uptimeSec)}</Fig>
                {s.load && <Fig name="Load (1, 5, 15 min)">{s.load.map((l) => l.toFixed(2)).join(', ')}</Fig>}
                {s.pressure?.cpu != null && <Fig name="Waiting for the processor">{s.pressure.cpu}% of the time</Fig>}
                <Fig name="Slowed to cool down">{s.cpu.throttled === null ? 'Not reported by this processor' : `${s.cpu.throttled} times since start-up`}</Fig>
              </div>
              <ul className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-1.5" aria-label="Each core">
                {s.cpu.cores.map((c, i) => (
                  <li key={i} className="rounded-md bg-hover px-2 py-1 text-[12px]">
                    Core {i + 1}: {p1(c)}
                    {s.cpu.mhz[i] ? <span className="text-text-3"> · {(s.cpu.mhz[i]! / 1000).toFixed(1)} GHz</span> : null}
                  </li>
                ))}
              </ul>
            </Card>
            <Card title="Memory">
              <Graph label="Memory in use" values={series(memUsed)} />
              <div className="mt-2 grid grid-cols-3 gap-2">
                <Fig name="In use">
                  {bytes(s.memory.total - s.memory.available)} of {bytes(s.memory.total)}
                </Fig>
                {s.memory.swapTotal !== null && s.memory.swapTotal > 0 && (
                  <Fig name="Swap in use">
                    {bytes(s.memory.swapTotal - (s.memory.swapFree ?? 0))} of {bytes(s.memory.swapTotal)}
                  </Fig>
                )}
                {s.pressure?.memory != null && <Fig name="Waiting for memory">{s.pressure.memory}% of the time</Fig>}
              </div>
              <p className="mt-2 text-[12px] text-text-3">“In use” leaves out the cache the system gives back as soon as a program needs it.</p>
            </Card>
            {s.disks.length > 0 && (
              <Card title="Drives">
                <Graph label="Drive activity, busiest drive" values={series((x) => Math.max(0, ...x.disks.map((d) => d.busyPercent ?? 0)))} />
                <ul className="mt-2 flex flex-col gap-1 text-[13px]">
                  {s.disks.map((d) => (
                    <li key={d.name}>
                      <span className="font-medium">{d.name}</span>: reading {rate(d.readBps)}, writing {rate(d.writeBps)}, busy {p1(d.busyPercent)}
                      {d.latencyMs !== null ? `, ${d.latencyMs} ms a request` : ''}
                    </li>
                  ))}
                </ul>
                {s.pressure?.io != null && <p className="mt-1 text-[12px] text-text-3">Programs waited for the drives {s.pressure.io}% of the last 10 seconds.</p>}
              </Card>
            )}
            {s.net.length > 0 && (
              <Card title="Network">
                <Graph label="Network received" values={series((x) => x.net.reduce((a, n) => a + (n.rxBps ?? 0), 0))} max={1} format={(n) => `${bytes(n)}/s`} />
                <ul className="mt-2 flex flex-col gap-1 text-[13px]">
                  {s.net.map((n) => (
                    <li key={n.name}>
                      <span className="font-medium">{n.name}</span>: receiving {rate(n.rxBps)}, sending {rate(n.txBps)}
                    </li>
                  ))}
                </ul>
              </Card>
            )}
            {s.gpu && (
              <Card title="Graphics">
                {s.gpu.busy !== null && <Graph label="Graphics use" values={series((x) => x.gpu?.busy ?? null)} />}
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <Fig name="Busy">{p1(s.gpu.busy)}</Fig>
                  <Fig name="Temperature">{s.gpu.tempC === null ? 'Not read' : temp(s.gpu.tempC)}</Fig>
                  {s.gpu.vramTotal !== null && (
                    <Fig name="Its own memory">
                      {bytes(s.gpu.vramUsed ?? 0)} of {bytes(s.gpu.vramTotal)}
                    </Fig>
                  )}
                </div>
              </Card>
            )}
            {s.battery && (
              <Card title="Battery">
                <Graph label="Battery power" values={series((x) => x.battery?.rateW ?? null)} max={1} format={(n) => `${n.toFixed(1)} W`} />
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <Fig name="Charge">
                    {s.battery.percent}%, {s.battery.status.toLowerCase()}
                  </Fig>
                  <Fig name={s.battery.status === 'Charging' ? 'Charging at' : 'Using'}>{s.battery.rateW === null || s.battery.status === 'Full' ? '—' : `${s.battery.rateW} W`}</Fig>
                </div>
              </Card>
            )}
          </div>
        )}
        <Card title="Power profile">
          {profiles === undefined ? (
            <p className="text-[13px] text-text-2">Reading…</p>
          ) : profiles === null ? (
            <p className="text-[13px] text-text-2">No power-profiles service is running here (power-profiles-daemon or tuned-ppd on Linux), so profiles can’t be switched from Simple Manager.</p>
          ) : (
            <>
              <Segmented label="Power profile" value={profiles.active} onChange={(v) => void setProfile(v)} options={profiles.available.map((p) => ({ value: p, label: PROFILE[p].label }))} />
              <ul className="mt-2 flex flex-col gap-0.5 text-[13px]">
                {profiles.available.map((p) => (
                  <li key={p}>
                    <span className="font-medium">{PROFILE[p].label}:</span> {PROFILE[p].does}
                  </li>
                ))}
              </ul>
              {profileMsg && (
                <p role="alert" className="mt-2 text-[13px]">
                  {profileMsg}
                </p>
              )}
              <p className="mt-2 text-[12px] text-text-3">
                Switched through the system’s power-profiles service, as from the desktop’s own menu; no password, and nothing about security changes. Gaming, Quiet and Custom profiles aren’t offered: the system has no mechanism for them, and Simple Manager doesn’t invent tweaks. Switching by itself on battery or on a schedule comes with Automation.
              </p>
            </>
          )}
        </Card>
        <Card title="Processes">
          <Processes />
        </Card>
      </div>
    </>
  )
}
