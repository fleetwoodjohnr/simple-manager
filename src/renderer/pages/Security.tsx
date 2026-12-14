import { useEffect, useState } from 'react'
import { AlertTriangle, Lightbulb, Loader2, RefreshCw, ShieldAlert } from 'lucide-react'
import type { SecurityFinding, SecurityReport, Severity } from '../../shared/ipc-types'
import { Btn, Card, Modal, PageHeader, StatusChip, cx } from '../ui'
import { go, updateSettings, useApp } from '../app/store'
import { useChanges } from './changes'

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
  const [fetching, setFetching] = useState<string | null>(null)
  async function downloadKev() {
    setFetching('Downloading…')
    const r = await window.simpleManager.securityDownloadKev().catch((e: Error) => ({ ok: false as const, message: e.message }))
    setFetching(r.ok ? null : r.message)
    if (r.ok) await load()
  }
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

  const { working, act, view, list } = useChanges({ changes: report?.changes ?? [], load, busy, settled: () => setReview(null) })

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
          {view}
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
          {report.exploited && (
            <Card title="Vulnerabilities attackers are using" className="mb-3">
              <p className="mb-2 text-[12.5px] text-text-2">
                CISA, the US cybersecurity agency, lists vulnerabilities it has seen used in attacks. Simple Manager checks the security updates waiting for this computer against it. Downloading the list (about 2 MB from cisa.gov) sends nothing about this computer: the check is made here. It covers only flaws with an update waiting.
              </p>
              <div className="flex flex-wrap items-center gap-3 text-[12.5px]">
                <span>{report.exploited.catalog ? `List of ${new Date(report.exploited.catalog.released).toLocaleDateString(undefined, { timeZone: 'UTC' })} (version ${report.exploited.catalog.version}), downloaded ${new Date(report.exploited.catalog.fetchedAt).toLocaleString()}.` : 'Not downloaded yet.'}</span>
                <Btn size="sm" disabled={fetching === 'Downloading…'} onClick={() => void downloadKev()}>
                  {fetching === 'Downloading…' && <Loader2 className="size-3.5 animate-spin" />}
                  {report.exploited.catalog ? 'Download it again' : 'Download CISA’s list'}
                </Btn>
              </div>
              {fetching && fetching !== 'Downloading…' && (
                <p role="alert" className="mt-2 text-[12.5px]">
                  {fetching}
                </p>
              )}
            </Card>
          )}
          {report.drives && report.drives.length > 0 && (
            <Card title="Encryption" className="mb-3">
              <p className="mb-2 text-[12.5px] text-text-2">How each drive’s partitions are protected if the computer is lost or stolen: an encrypted one can’t be read without its passphrase or key.</p>
              {report.drives.map((d) => (
                <div key={d.name} className="mb-2 last:mb-0">
                  <h3 className="text-[12.5px] font-semibold">
                    {d.name} <span className="font-normal text-text-3">({d.size})</span>
                  </h3>
                  <ul aria-label={`Drive ${d.name}`} className="mt-1 flex flex-col gap-1 text-[12.5px]">
                    {d.partitions.map((p) => (
                      <li key={p.name} className="flex flex-wrap items-baseline gap-x-2">
                        <span className="min-w-28 text-text-2">{p.name}</span>
                        <StatusChip status={p.encryption ? 'protected' : p.startup || !p.fs ? 'unsupported' : 'attention'} label={p.encryption ? `Encrypted (${p.encryption})${p.unlocked ? ', unlocked now' : ', locked'}` : 'Not encrypted'} />
                        <span className="text-text-3">
                          {p.size}
                          {p.fs && ` · ${p.fs}`}
                          {p.mounts.length > 0 && ` · ${p.mounts.join(', ')}`}
                          {!p.encryption && p.startup && ' · normally unencrypted: it holds the startup files, not your data'}
                          {!p.encryption && !p.fs && ' · holds no filesystem'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </Card>
          )}
          {list}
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
