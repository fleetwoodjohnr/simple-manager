// Flatpak runtimes no installed app uses, as Flatpak itself decides: shown only when there are some, removed after
// you choose them. Those installed for everyone ask for your password (Flatpak's own system helper).
import { useEffect, useState } from 'react'
import type { Leftovers as LeftoversData, RemovalPlan, UnusedRuntime } from '../../shared/ipc-types'
import { Btn, Card, Modal, cx } from '../ui'
import { bytes } from './format'

const key = (r: UnusedRuntime) => `${r.scope} ${r.ref}`

export function UnusedRuntimes() {
  const [list, setList] = useState<UnusedRuntime[]>([])
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const load = () =>
    window.simpleManager.appsUnusedRuntimes().then((r) => {
      const value = r.ok ? r.value : []
      setList(value)
      setChosen(new Set(value.map(key)))
    })
  useEffect(() => void load(), [])
  if (!list.length && !result) return null
  const picked = list.filter((r) => chosen.has(key(r)))
  const total = picked.reduce((n, r) => n + r.bytes, 0)

  async function remove() {
    setAsking(false)
    setBusy(true)
    try {
      const r = await window.simpleManager.appsRemoveUnusedRuntimes(picked.map(({ ref, scope }) => ({ ref, scope })))
      setResult(
        r.ok
          ? { ok: true, text: `Removed ${r.value.removed.length}.${r.value.skipped.length ? ` Left alone, because an app uses it again or it’s gone: ${r.value.skipped.join(', ')}.` : ''}` }
          : { ok: false, text: r.message }
      )
    } finally {
      await load()
      setBusy(false)
    }
  }

  return (
    <Card title="Runtimes no app uses" className="mb-3">
      <p className="text-[12.5px] leading-relaxed text-text-2">
        Flatpak apps share these parts. The apps that needed them were removed or moved to newer ones, so Flatpak no longer uses them. Removing them changes no app.
      </p>
      {result && <p role="status" aria-label="Result" className={cx('mt-2 text-[13px]', !result.ok && 'text-danger')}>{result.text}</p>}
      {list.length > 0 && (
        <>
          <ul className="mt-2 divide-y divide-border">
            {list.map((r) => (
              <li key={key(r)} className="flex items-center gap-3 py-1.5 text-[13px]">
                <input
                  type="checkbox"
                  aria-label={`Remove ${r.name} ${r.branch}`}
                  checked={chosen.has(key(r))}
                  onChange={(e) => setChosen((s) => (e.target.checked ? new Set([...s, key(r)]) : new Set([...s].filter((k) => k !== key(r)))))}
                />
                <span className="min-w-0 flex-1 truncate">
                  {r.name} <span className="text-text-3">{r.branch}</span>
                </span>
                <span className="text-[12px] text-text-3">{r.scope === 'user' ? 'Just for you' : 'For everyone'}</span>
                <span className="w-20 text-right text-[12px] tabular-nums text-text-2">{bytes(r.bytes)}</span>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex items-center gap-3">
            <Btn disabled={busy || !picked.length} onClick={() => setAsking(true)}>
              Remove {picked.length} ({bytes(total)})…
            </Btn>
          </div>
        </>
      )}
      <Modal
        open={asking}
        onOpenChange={setAsking}
        title="Remove runtimes no app uses?"
        footer={
          <>
            <Btn onClick={() => setAsking(false)}>Cancel</Btn>
            <Btn variant="primary" onClick={() => void remove()}>
              Remove
            </Btn>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-text-2">
          {picked.length} runtime{picked.length === 1 ? '' : 's'}, {bytes(total)}. Each is checked once more just before: one an app needs again is left alone.
          {picked.some((r) => r.scope === 'system') && ' Those installed for everyone ask for your password.'} If an app needs one later, Flatpak installs it again with that app.
        </p>
      </Modal>
    </Card>
  )
}

// Packages the package manager would autoremove, and the kernels installed: shown only, with the command that does it.
export function Leftovers({ onReview }: { onReview: (plan: RemovalPlan) => void }) {
  const [data, setData] = useState<LeftoversData | null>(null)
  const [error, setError] = useState('')
  const [off, setOff] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  useEffect(() => void window.simpleManager.appsLeftovers().then((r) => (r.ok ? setData(r.value) : setError(r.message))), [])
  const review = async () => {
    setBusy(true)
    const r = await window.simpleManager.appsPlanLeftovers(data!.packages.map((p) => p.name).filter((n) => !off.has(n)))
    setBusy(false)
    if (r.ok) onReview(r.value)
    else setError(r.message)
  }
  const chosen = (data?.packages.length ?? 0) - off.size
  if (error) return <Card title="Packages nothing needs" className="mb-3"><p className="text-[12.5px] text-text-2">{error}</p></Card>
  if (!data || (!data.packages.length && !data.kernels.length)) return null
  const known = data.packages.filter((p) => p.bytes !== null)
  const size = known.length ? ` (${bytes(known.reduce((n, p) => n + p.bytes!, 0))})` : ''
  const code = (t: string) => <code className="text-[12px]">{t}</code>
  return (
    <Card title="Packages nothing needs" className="mb-3">
      {data.packages.length > 0 ? (
        <>
          <p className="text-[12.5px] leading-relaxed text-text-2">
            {data.packages.length} package{data.packages.length === 1 ? '' : 's'}{size} came in only for something that has since been removed. A package you use yourself can be among them, if you never installed it by name: untick it, or {code(`${data.mark} NAME`)} in a terminal keeps it for good.
          </p>
          <details className="mt-2 text-[13px]">
            <summary className="cursor-pointer">Show them</summary>
            <ul aria-label="Packages nothing needs" className="mt-1 columns-2 text-[12.5px] text-text-2">
              {data.packages.map((p) => (
                <li key={p.name} className="truncate" title={`${p.name} ${p.version}`}>
                  <label className="cursor-pointer">
                    <input type="checkbox" className="mr-1.5 align-middle" checked={!off.has(p.name)} onChange={(e) => setOff((s) => { const n = new Set(s); if (e.target.checked) n.delete(p.name); else n.add(p.name); return n })} />
                    {p.name}
                  </label>
                  {p.bytes !== null && <span className="text-text-3"> · {bytes(p.bytes)}</span>}
                </li>
              ))}
            </ul>
          </details>
          <Btn size="sm" className="mt-2" onClick={() => void review()} disabled={busy || chosen === 0}>
            {busy ? 'Checking…' : `Review removing ${chosen === data.packages.length ? 'them' : chosen}…`}
          </Btn>
        </>
      ) : (
        <p className="text-[12.5px] text-text-2">None: every package is one you installed or one something needs.</p>
      )}
      {data.kernels.length > 0 && (
        <p className="mt-2 text-[12.5px] leading-relaxed text-text-2">
          Kernels installed: {data.kernels.map((k) => `${k.version}${k.running ? ' (running now)' : ''}`).join(', ')}.{' '}
          {data.keep !== null && (data.kernels.length > data.keep ? `That’s more than the ${data.keep} dnf keeps: the next kernel update removes the oldest.` : `dnf keeps the newest ${data.keep} and removes older ones itself when a new one installs, so there’s nothing to do.`)}
        </p>
      )}
    </Card>
  )
}
