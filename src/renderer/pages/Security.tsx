import { useEffect, useState } from 'react'
import { AlertTriangle, Lightbulb, Loader2, RefreshCw, ShieldAlert } from 'lucide-react'
import type { SecurityChange, SecurityFinding, SecurityOutcome, SecurityReport, Severity } from '../../shared/ipc-types'
import { Btn, Card, Modal, PageHeader, cx } from '../ui'
import { go, updateSettings, useApp } from '../app/store'

// In words and an icon, never colour alone. A suggestion is a finding too: not the “unable to verify” status.
const SEVERITY: Record<Severity, [string, string, typeof ShieldAlert]> = { critical: ['Critical', 'var(--st-bad)', ShieldAlert], serious: ['High', 'var(--st-bad)', ShieldAlert], warning: ['Medium', 'var(--st-warn)', AlertTriangle], low: ['Suggestion', 'var(--text-2)', Lightbulb] }
const FIELDS: [Exclude<keyof SecurityFinding, 'fix'>, string][] = [
  ['why', 'Why it matters'],
  ['risk', 'What could happen'],
  ['recommended', 'Recommended'],
  ['benefit', 'Security benefit'],
  ['compatibility', 'Compatibility'],
  ['performance', 'Performance'],
  ['admin', 'Administrator rights'],
  ['restart', 'Restart'],
  ['reversible', 'Can it be undone'],
  ['source', 'Recommendation source'],
  ['verified', 'How it was checked']
]
// Findings from firewalld's zones and settings: the Firewall page shows what they're about
const FROM_ZONES = new Set(['open-zone', 'wide-open', 'samba-client', 'high-risk', 'medium-risk', 'sshd-reachable', 'loose-default-zone', 'logging-off'])
const Items = ({ label, items }: { label: string; items: string[] }) => (
  <ul aria-label={label} className="mt-1 list-disc pl-5 text-[12.5px] leading-relaxed text-text-2">
    {items.map((i) => (
      <li key={i}>{i.charAt(0).toUpperCase() + i.slice(1)}</li>
    ))}
  </ul>
)

export function SecurityPage() {
  const [report, setReport] = useState<SecurityReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const ignored = useApp((s) => s.settings.ignoredFindings)
  const [review, setReview] = useState<SecurityFinding | null>(null)
  const [working, setWorking] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())
  const pending = report?.changes.filter((c) => c.revertAt) ?? []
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
      const left = new Set(r?.changes.map((c) => c.id))
      const back = late.filter((c) => !left.has(c.id)).map((c) => c.label)
      const stuck = late.filter((c) => left.has(c.id)).map((c) => c.label)
      if (back.length) setSaid(`Reverted: ${back.join(', ')} (not kept in time).`)
      if (stuck.length) setSaid(`Not kept in time, but reverting failed, so it stays: ${stuck.join(', ')}. Undo it under “Changes made here”, or see the activity log.`)
    })
  }, [now])

  async function load() {
    setBusy(true)
    setError(null)
    try {
      const r = await window.simpleManager.securityReport()
      setReport(r)
      return r
    } catch (e) {
      setError(`Couldn’t run the checks: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void load(), [])

  async function act(what: Promise<SecurityOutcome>, done: (c: SecurityChange | null) => string) {
    setWorking(true)
    setSaid(null)
    const r = await what.catch((e: Error) => ({ ok: false as const, cancelled: false, message: e.message }))
    setWorking(false)
    setReview(null)
    setSaid(r.ok ? done(r.value) : r.cancelled ? 'No administrator password was given (the prompt was closed, or the password was wrong), so nothing changed.' : `Not changed: ${r.message}`)
    await load()
  }

  const ignore = (key: string, on: boolean) => void updateSettings({ ignoredFindings: on ? [...ignored.filter((k) => k !== key), key] : ignored.filter((k) => k !== key) })
  const shown = report?.findings.filter((f) => !ignored.includes(f.key)) ?? []
  const hidden = report?.findings.filter((f) => ignored.includes(f.key)) ?? []

  return (
    <>
      <PageHeader
        title="Security Center"
        description="What Simple Manager checked on this computer and what it found. Each finding says what you could do and what that would affect. Nothing changes unless you review a fix and confirm it, and every fix can be undone."
        actions={
          <Btn onClick={() => void load()} disabled={busy}>
            <RefreshCw className={cx('size-3.5', busy && 'animate-spin')} />
            Check again
          </Btn>
        }
      />
      {error && (
        <p role="alert" className="mb-3 rounded-lg border border-border bg-panel p-3 text-[13px] text-[var(--st-bad)]">
          {error}
        </p>
      )}
      {!report && !error && (
        <p role="status" className="flex items-center gap-2 text-[13px] text-text-2">
          <Loader2 className="size-4 animate-spin" /> Checking this computer…
        </p>
      )}
      {report && (
        <>
          <p role="status" className="mb-3 text-[12.5px] text-text-2">
            {shown.length ? `${shown.length} finding${shown.length === 1 ? '' : 's'}` : 'No findings'}
            {hidden.length ? ` (${hidden.length} ignored)` : ''} · checked {new Date(report.checkedAt).toLocaleTimeString()}
          </p>
          {said && (
            <p role="status" aria-label="Result" className="mb-3 rounded-lg border border-border bg-panel p-3 text-[13px]">
              {said}
            </p>
          )}
          {pending.map((c) => (
            <div key={c.id} role="group" aria-label="Keep this change?" className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-[var(--st-warn)] bg-panel p-3 text-[13px]">
              <p className="min-w-0 flex-1">
                <b>{c.label}</b> is done. It reverts by itself in {Math.max(0, Math.ceil((c.revertAt! - now) / 1000))} s unless you keep it, in case it cut a connection you rely on.
              </p>
              <Btn variant="primary" onClick={() => void window.simpleManager.securityKeep(c.id).then(load)}>
                Keep
              </Btn>
              <Btn disabled={working} onClick={() => void act(window.simpleManager.securityUndo(c.id), () => `Undone: ${c.label}.`)}>
                Undo now
              </Btn>
            </div>
          ))}
          {report.problems.length > 0 && (
            <ul aria-label="Problems while checking" className="mb-3 list-disc pl-5 text-[12px] text-text-2">
              {report.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          {shown.length > 0 && (
            <ul aria-label="Findings" className="mb-4 flex flex-col gap-2">
              {shown.map((f) => (
                <FindingItem
                  key={f.key}
                  f={f}
                  action={
                    <>
                      {f.fix && !f.fix.unavailable && (
                        <Btn variant="primary" onClick={() => setReview(f)}>
                          {f.fix.label}…
                        </Btn>
                      )}
                      <Btn onClick={() => ignore(f.key, true)}>Ignore</Btn>
                    </>
                  }
                />
              ))}
            </ul>
          )}
          <Card title="What was checked" className="mb-3">
            {report.checked.length ? <Items label="Checked" items={report.checked} /> : <p className="text-[12.5px] text-text-2">Nothing could be checked on this system.</p>}
            <h3 className="mt-3 text-[12.5px] font-semibold text-text-2">Not checked yet</h3>
            <Items label="Not checked yet" items={report.notChecked} />
          </Card>
          {report.changes.length > 0 && (
            <Card title="Changes made here" className="mb-3">
              <ul aria-label="Changes made here" className="flex flex-col gap-2 text-[12.5px]">
                {report.changes.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center gap-3">
                    <span className="min-w-0 flex-1">
                      <b>{c.label}</b> · {c.title} · {new Date(c.at).toLocaleString()}
                      {c.note && <span className="block text-text-2">{c.note}</span>}
                    </span>
                    <Btn disabled={working} aria-label={`Restore: ${c.label}`} onClick={() => void act(window.simpleManager.securityUndo(c.id), () => `Restored what “${c.label}” changed.`)}>
                      Restore
                    </Btn>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {hidden.length > 0 && (
            <Card title="Ignored">
              <ul aria-label="Ignored findings" className="flex flex-col gap-2">
                {hidden.map((f) => (
                  <FindingItem key={f.key} f={f} action={<Btn onClick={() => ignore(f.key, false)}>Show again</Btn>} />
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
      <Modal
        open={!!review}
        onOpenChange={(o) => !o && !working && setReview(null)}
        title={review?.fix?.label ?? ''}
        description={review?.title}
        footer={
          <>
            <Btn disabled={working} onClick={() => setReview(null)}>
              Cancel
            </Btn>
            <Btn variant="primary" disabled={working} onClick={() => review && void act(window.simpleManager.securityFix(review.key), (c) => (c ? `Done: ${c.label}.${c.note ? ` ${c.note}` : ''}` : 'Nothing needed changing: it was already fixed.'))}>
              {working && <Loader2 className="size-3.5 animate-spin" />}
              {working ? 'Changing…' : 'Fix now'}
            </Btn>
          </>
        }
      >
        {review?.fix && (
          <dl aria-label="What this fix does" className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-[12.5px]">
            <dt className="text-text-3">What changes</dt>
            <dd className="leading-relaxed">{review.fix.does}</dd>
            <dt className="text-text-3">Compatibility</dt>
            <dd className="leading-relaxed">{review.compatibility}</dd>
            <dt className="text-text-3">Undo</dt>
            <dd className="leading-relaxed">From “Changes made here” on this page, at any time.{review.fix.confirmSeconds ? ` It also reverts by itself after ${review.fix.confirmSeconds} seconds unless you keep it.` : ''}</dd>
            <dt className="text-text-3">Password</dt>
            <dd className="leading-relaxed">{review.fix.admin ? 'Needs administrator rights: your system asks for an administrator password, unless it already lets you make this change (Fedora Workstation and KDE let administrators change the firewall without one).' : 'Not needed: this is your own setting.'}</dd>
          </dl>
        )}
      </Modal>
    </>
  )
}

function FindingItem({ f, action }: { f: SecurityFinding; action: React.ReactNode }) {
  const [label, color, Icon] = SEVERITY[f.severity]
  return (
    <li className="rounded-xl border border-border bg-panel p-3">
      <div className="flex flex-wrap items-start gap-3">
        <span data-severity={f.severity} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-panel px-2 py-0.5 text-[12px] font-medium" style={{ color }}>
          <Icon className="size-3.5" aria-hidden="true" />
          {label}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold">{f.title}</p>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-text-2">{f.detail}</p>
          {f.fix?.unavailable && <p className="mt-1 text-[12px] leading-relaxed text-text-3">Simple Manager can’t fix this from here. {f.fix.unavailable}</p>}
          {FROM_ZONES.has(f.key.split(':')[0]) && (
            <button type="button" className="mt-1 text-[12px] text-accent-ink underline" onClick={() => go('firewall')}>
              Review the firewall’s settings
            </button>
          )}
        </div>
        {action}
      </div>
      <details className="mt-2 text-[12.5px]">
        <summary className="cursor-pointer text-text-2">Learn more</summary>
        <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5">
          {FIELDS.map(([k, name]) => (
            <div key={k} className="contents">
              <dt className="text-text-3">{name}</dt>
              <dd className="leading-relaxed">{f[k]}</dd>
            </div>
          ))}
        </dl>
      </details>
    </li>
  )
}
