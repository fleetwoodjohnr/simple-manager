// Restore points: snapper or Timeshift snapshots of the system, listed and made through the administrator helper (each
// asks for your password). Going back to one is done from the boot menu, snapper or Timeshift, never from here.
import { useState } from 'react'
import type { RestorePoint } from '../../shared/ipc-types'
import { Btn, Card, cx } from '../ui'

export function RestorePoints({ unavailable, tool }: { unavailable: string | null; tool: 'snapper' | 'timeshift' | null }) {
  const [list, setList] = useState<{ count: number; points: RestorePoint[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)

  async function act(f: () => Promise<void>) {
    setBusy(true)
    try {
      await f()
    } finally {
      setBusy(false)
    }
  }
  const show = () =>
    act(async () => {
      const r = await window.simpleManager.backupRestorePoints()
      if (r.ok) setList(r.value)
      else setResult({ ok: false, text: r.message })
    })
  const make = () =>
    act(async () => {
      const r = await window.simpleManager.backupMakeRestorePoint()
      setResult(r.ok ? { ok: true, text: tool === 'timeshift' ? 'Restore point made with Timeshift.' : `Restore point ${r.value} made.` } : { ok: false, text: r.message })
      if (r.ok && list) {
        const again = await window.simpleManager.backupRestorePoints()
        if (again.ok) setList(again.value)
      }
    })

  return (
    <Card
      title="Restore points"
      className="mt-3"
      actions={
        !unavailable && (
          <span className="flex gap-2">
            <Btn size="sm" disabled={busy} onClick={() => void show()}>
              {list ? 'Show again' : 'Show them…'}
            </Btn>
            <Btn size="sm" disabled={busy} onClick={() => void make()}>
              Make one now…
            </Btn>
          </span>
        )
      }
    >
      <p className="text-[12.5px] leading-relaxed text-text-2">
        {unavailable ??
          (tool === 'timeshift'
            ? 'A Timeshift snapshot of the system (not your home folder) that you can go back to from Timeshift if an update or a change goes wrong. Making one can take a while the first time, as Timeshift copies the system; remove old ones in Timeshift. Each button asks for your password.'
            : 'A snapshot of the system (not your home folder) that you can go back to from the boot menu if an update or a change goes wrong. snapper removes old ones by itself. Each button asks for your password.')}
      </p>
      {result && <p role="status" aria-label="Result" className={cx('mt-2 text-[13px]', !result.ok && 'text-danger')}>{result.text}</p>}
      {list && (
        <>
          <p className="mt-2 text-[13px]">{list.count === 0 ? 'None yet.' : `${list.count} restore point${list.count === 1 ? '' : 's'}${list.count > list.points.length ? `, the last ${list.points.length} shown` : ''}.`}</p>
          <ul aria-label="Restore points" className="mt-1 divide-y divide-border text-[12.5px]">
            {[...list.points].reverse().map((p) => (
              <li key={p.number} className="flex justify-between gap-3 py-1">
                <span className="min-w-0 truncate">
                  {p.number} · {p.description || (p.type === 'pre' || p.type === 'post' ? 'Around a package change' : 'Automatic')}
                  {p.ours && <span className="text-text-3"> (Simple Manager)</span>}
                </span>
                <span className="shrink-0 text-text-2">{p.date}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  )
}
