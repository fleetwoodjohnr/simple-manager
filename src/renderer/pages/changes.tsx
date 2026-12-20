// Changes made from the Security Center and the Firewall page: one list, the same countdown and Restore on both.
import { useEffect, useRef, useState } from 'react'
import type { SecurityChange, SecurityOutcome } from '../../shared/ipc-types'
import { Btn, Card } from '../ui'

export const NO_PASSWORD = 'No administrator password was given (the prompt was closed, or the password was wrong), so nothing changed.'

/** Keep, undo and the countdown of changes that revert by themselves. `load` re-reads the page and returns its changes
 * (undefined when that failed). `settled` runs once an action has its answer (closing a review, say). */
export function useChanges({ changes, load, busy, settled }: { changes: SecurityChange[]; load: () => Promise<{ changes: SecurityChange[] } | undefined>; busy: boolean; settled?: () => void }) {
  const [working, setWorking] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  // Ticks while something counts down, so the page renders each second; the count itself reads the clock
  const [now, setNow] = useState(Date.now())
  const pending = changes.filter((c) => c.revertAt)
  // The answer is at the top of the page, often far from the button that asked for it
  const answer = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    answer.current?.scrollIntoView({ block: 'nearest' }) // braces: what it returns isn't a cleanup
  }, [said])
  // A change that reverts by itself: count down, and check again once it has
  useEffect(() => {
    if (!pending.length) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [pending.length])
  useEffect(() => {
    const late = pending.filter((c) => c.revertAt! + 3000 < now)
    if (!late.length || busy) return
    void load().then((r) => {
      if (!r) return // the check failed (shown): whether it reverted isn't known
      const left = new Set(r.changes.map((c) => c.id))
      const back = late.filter((c) => !left.has(c.id)).map((c) => c.label)
      const stuck = late.filter((c) => left.has(c.id)).map((c) => c.label)
      if (back.length) setSaid(`Reverted: ${back.join(', ')} (not kept in time).`)
      if (stuck.length) setSaid(`Not kept in time, but reverting failed, so it stays: ${stuck.join(', ')}. Undo it under “Changes made here”, or see the activity log.`)
    })
  }, [now])

  async function act(what: Promise<SecurityOutcome>, done: (c: SecurityChange | null) => string) {
    setWorking(true)
    setSaid(null)
    const r = await what.catch((e: Error) => ({ ok: false as const, cancelled: false, message: e.message }))
    setWorking(false)
    settled?.()
    setSaid(r.ok ? done(r.value) : r.cancelled ? NO_PASSWORD : `Not changed: ${r.message}`)
    await load()
  }

  const view = (
    <>
      {said && (
        <p ref={answer} role="status" aria-label="Result" className="mb-3 rounded-lg border border-border bg-panel p-3 text-[13px]">
          {said}
        </p>
      )}
      {pending.map((c) => (
        <div key={c.id} role="group" aria-label="Keep this change?" className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-[var(--st-warn)] bg-panel p-3 text-[13px]">
          <p className="min-w-0 flex-1">
            <b>{c.label}</b> is done. It reverts by itself in {Math.max(0, Math.ceil((c.revertAt! - Date.now()) / 1000))} s unless you keep it, in case it cut a connection you rely on. Quitting Simple Manager first reverts it too.
          </p>
          <Btn variant="primary" onClick={() => void window.simpleManager.keepChange(c.id).then(load)}>
            Keep
          </Btn>
          <Btn disabled={working} onClick={() => void act(window.simpleManager.undoChange(c.id), () => `Undone: ${c.label}.`)}>
            Undo now
          </Btn>
        </div>
      ))}
    </>
  )

  const list = changes.length > 0 && (
    <Card title="Changes made here" className="mb-3">
      <ul aria-label="Changes made here" className="flex flex-col gap-2 text-[12.5px]">
        {changes.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-3">
            <span className="min-w-0 flex-1">
              <b>{c.label}</b> · {c.title} · {new Date(c.at).toLocaleString()}
              {c.note && <span className="block text-text-2">{c.note}</span>}
            </span>
            <Btn disabled={working} aria-label={`Restore: ${c.label}`} onClick={() => void act(window.simpleManager.undoChange(c.id), () => `Restored what “${c.label}” changed.`)}>
              Restore
            </Btn>
          </li>
        ))}
      </ul>
    </Card>
  )

  return { working, act, view, list }
}
