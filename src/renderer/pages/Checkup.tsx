// System Checkup (spec §28): one list of what needs attention, most important first. Nothing changes until the person
// ticks fixes and confirms them; only fixes the Security Center already has are offered.
import { useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import type { CheckupResult, Recommendation } from '../../shared/ipc-types'
import { go } from '../app/store'
import { Btn, Card, Modal, PageHeader, cx } from '../ui'

const LEVEL: Record<Recommendation['severity'], string> = { high: 'Important', medium: 'Worth doing', low: 'Minor', info: 'For your information' }
const AREA: Record<Recommendation['area'], string> = { security: 'Security', updates: 'Updates', storage: 'Storage', hardware: 'Hardware', startup: 'Services', performance: 'Performance', backup: 'Backup' }

export function CheckupPage() {
  const [result, setResult] = useState<CheckupResult | { error: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const [review, setReview] = useState(false)
  const [outcome, setOutcome] = useState<{ key: string; label: string; ok: boolean; message: string }[] | null>(null)
  const [working, setWorking] = useState(false)

  async function check(keepAnswer = false) {
    setBusy(true)
    if (!keepAnswer) setOutcome(null)
    try {
      const r = await window.simpleManager.checkupRun()
      setResult(r)
      // The fixes that need no timer are ticked to begin with: this is "Fix recommended"; each is still read first
      setPicked(r.items.filter((i) => i.fix && !i.fix.unavailable && !i.fix.timed).map((i) => i.fix!.key))
    } catch (e) {
      setResult({ error: (e as Error).message })
    }
    setBusy(false)
  }
  useEffect(() => {
    void check()
  }, [])

  const r = result && !('error' in result) ? result : null
  const fixable = r?.items.filter((i) => i.fix && !i.fix.unavailable && !i.fix.timed) ?? []
  const chosen = fixable.filter((i) => picked.includes(i.fix!.key))
  async function apply() {
    setWorking(true)
    try {
      setOutcome(await window.simpleManager.checkupFix(chosen.map((i) => i.fix!.key)))
    } catch (e) {
      setOutcome([{ key: '', label: 'Fix recommended', ok: false, message: (e as Error).message }])
    }
    setWorking(false)
    setReview(false)
    await check(true)
  }
  const noFix = (i: Recommendation) => (!i.fix ? null : i.fix.unavailable ? i.fix.unavailable : i.fix.timed ? 'This one reverts by itself unless you keep it, so it is done from the Security Center.' : null)

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="System Checkup"
        description="Looks at every part of Simple Manager and lists what needs attention, most important first. Nothing changes until you choose it."
        actions={
          <Btn onClick={() => void check()} disabled={busy}>
            <RefreshCw className={cx('size-3.5', busy && 'animate-spin')} aria-hidden="true" /> Check again
          </Btn>
        }
      />
      {!result && (
        <p className="flex items-center gap-2 text-[13px] text-text-2">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Checking everything. This can take a minute…
        </p>
      )}
      {result && 'error' in result && <p role="alert" className="text-[13px]">{result.error}</p>}
      {outcome && (
        <div role="status" aria-label="Result" className="mb-3 rounded-lg border border-border bg-panel p-3 text-[13px]">
          <ul className="space-y-1">
            {outcome.map((o, n) => (
              <li key={`${o.key}${n}`}>{o.ok ? '' : 'Not done: '}{o.message}</li>
            ))}
          </ul>
        </div>
      )}
      {r && (
        <>
          <Card
            title={r.items.length ? `${r.items.length} thing${r.items.length === 1 ? '' : 's'} to look at` : 'Nothing needs attention'}
            actions={
              fixable.length > 0 && (
                <Btn variant="primary" disabled={!chosen.length || working} onClick={() => setReview(true)}>
                  Fix recommended ({chosen.length})
                </Btn>
              )
            }
          >
            {!r.items.length && <p className="text-[13px] text-text-2">{r.couldNot.length ? 'Nothing was found in the parts that could be read. Some parts could not be read, listed below.' : 'Everything that was checked looks fine.'}</p>}
            <ul aria-label="Recommendations" className="divide-y divide-border">
              {r.items.map((i) => (
                <li key={i.id} className="py-3">
                  <div className="flex items-start gap-3">
                    {i.fix && !i.fix.unavailable && !i.fix.timed && (
                      <input type="checkbox" className="mt-1 size-4" aria-label={`Include: ${i.fix.label}`} checked={picked.includes(i.fix.key)} onChange={(e) => setPicked(e.target.checked ? [...picked, i.fix!.key] : picked.filter((k) => k !== i.fix!.key))} />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-medium">{i.title}</p>
                      <p className="text-[12px] text-text-2">{LEVEL[i.severity]} · {AREA[i.area]}</p>
                      <p className="mt-1 text-[12.5px] leading-relaxed text-text-2">{i.detail}</p>
                      {i.fix && !noFix(i) && <p className="mt-1 text-[12.5px]"><b>Fix:</b> {i.fix.label}. {i.fix.does}{i.fix.admin ? ' Asks for an administrator password.' : ''}</p>}
                      {noFix(i) && <p className="mt-1 text-[12px] text-text-2">{noFix(i)}</p>}
                    </div>
                    <Btn onClick={() => go(i.goto.section)}>{i.goto.label}</Btn>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="What was checked" className="mt-3">
            <p className="text-[12.5px] text-text-2">{r.checked.length ? r.checked.join(' · ') : 'Nothing could be read.'}</p>
            {r.couldNot.length > 0 && (
              <>
                <p className="mt-2 text-[12.5px] font-medium">Could not be checked</p>
                <ul className="list-disc space-y-1 pl-5 text-[12px] leading-relaxed text-text-2">
                  {r.couldNot.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        </>
      )}
      <Modal open={review} onOpenChange={(o) => !working && setReview(o)} title="Fix recommended" description="Read what each one does. They are done one after the other, and each can be undone afterwards under Backup & Recovery.">
        <ul className="mb-4 space-y-2 text-[13px]">
          {chosen.map((i) => (
            <li key={i.id}>
              <b>{i.fix!.label}.</b> {i.fix!.does}
              {i.fix!.admin ? ' Asks for an administrator password.' : ''}
            </li>
          ))}
        </ul>
        <div className="flex justify-end gap-2">
          <Btn onClick={() => setReview(false)} disabled={working}>
            Cancel
          </Btn>
          <Btn variant="primary" onClick={() => void apply()} disabled={working || !chosen.length}>
            {working ? 'Working…' : 'Make these changes'}
          </Btn>
        </div>
      </Modal>
    </div>
  )
}
