// Old logs, crash dumps, installed packages' downloads and earlier versions of snaps: shown only when there are some and the administrator helper
// is installed. Each asks for your password.
import { useEffect, useState } from 'react'
import type { SystemLeftover } from '../../shared/ipc-types'
import { Btn, Card, Modal, cx } from '../ui'
import { bytes } from './format'

export function SystemLeftovers() {
  const [list, setList] = useState<SystemLeftover[]>([])
  const [asking, setAsking] = useState<SystemLeftover | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const load = () => window.simpleManager.storageSystemLeftovers().then(setList, () => setList([]))
  useEffect(() => void load(), [])
  if (!list.length && !result) return null
  async function remove(x: SystemLeftover) {
    setAsking(null)
    setBusy(true)
    try {
      const r = await window.simpleManager.storageCleanSystem(x.id)
      setResult(r.ok ? { ok: true, text: `${x.name}: removed, about ${bytes(r.value.freed)} freed.` } : { ok: false, text: r.message })
    } finally {
      await load()
      setBusy(false)
    }
  }
  return (
    <Card title="System leftovers">
      {result && <p role="status" aria-label="Result" className={cx('mb-2 text-[13px]', !result.ok && 'text-danger')}>{result.text}</p>}
      {list.length > 0 && (
        <ul aria-label="System leftovers" className="divide-y divide-border text-[13px]">
          {list.map((x) => (
            <li key={x.id} className="flex items-center gap-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="font-medium">{x.name}</span>
                <span className="block text-[12.5px] text-text-2">{x.text}</span>
              </span>
              <span className="shrink-0 text-text-2">about {bytes(x.bytes)}</span>
              <Btn size="sm" disabled={busy} aria-label={`Remove ${x.name.toLowerCase()}`} onClick={() => setAsking(x)}>
                {busy ? 'Working…' : 'Remove…'}
              </Btn>
            </li>
          ))}
        </ul>
      )}
      <Modal
        open={!!asking}
        onOpenChange={(o) => !o && setAsking(null)}
        title={asking ? `Remove ${asking.name.toLowerCase()}?` : ''}
        description="Deleted for good, not moved to the Trash. The system asks for your password."
        footer={
          <>
            <Btn onClick={() => setAsking(null)}>Cancel</Btn>
            <Btn variant="primary" onClick={() => asking && void remove(asking)}>
              Remove
            </Btn>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-text-2">{asking?.text}</p>
      </Modal>
    </Card>
  )
}
