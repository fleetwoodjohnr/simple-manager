// Flatpak runtimes no installed app uses, as Flatpak itself decides: shown only when there are some, removed after
// you choose them. Those installed for everyone ask for your password (Flatpak's own system helper).
import { useEffect, useState } from 'react'
import type { UnusedRuntime } from '../../shared/ipc-types'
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
