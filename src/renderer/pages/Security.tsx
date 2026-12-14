import { useEffect, useState } from 'react'
import { AlertTriangle, Lightbulb, Loader2, RefreshCw, ShieldAlert } from 'lucide-react'
import type { SecurityFinding, SecurityReport, Severity } from '../../shared/ipc-types'
import { Btn, Card, PageHeader, cx } from '../ui'
import { updateSettings, useApp } from '../app/store'

// In words and an icon, never colour alone. A suggestion is a finding too: not the “unable to verify” status.
const SEVERITY: Record<Severity, [string, string, typeof ShieldAlert]> = { critical: ['Critical', 'var(--st-bad)', ShieldAlert], serious: ['High', 'var(--st-bad)', ShieldAlert], warning: ['Medium', 'var(--st-warn)', AlertTriangle], low: ['Suggestion', 'var(--text-2)', Lightbulb] }
const FIELDS: [keyof SecurityFinding, string][] = [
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

  async function load() {
    setBusy(true)
    setError(null)
    try {
      setReport(await window.simpleManager.securityReport())
    } catch (e) {
      setError(`Couldn’t run the checks: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void load(), [])

  const ignore = (key: string, on: boolean) => void updateSettings({ ignoredFindings: on ? [...ignored.filter((k) => k !== key), key] : ignored.filter((k) => k !== key) })
  const shown = report?.findings.filter((f) => !ignored.includes(f.key)) ?? []
  const hidden = report?.findings.filter((f) => ignored.includes(f.key)) ?? []

  return (
    <>
      <PageHeader
        title="Security Center"
        description="What Simple Manager checked on this computer and what it found. Nothing here changes your system: each finding says what you could do, and what that would affect."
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
                <FindingItem key={f.key} f={f} action={<Btn onClick={() => ignore(f.key, true)}>Ignore</Btn>} />
              ))}
            </ul>
          )}
          <Card title="What was checked" className="mb-3">
            {report.checked.length ? <Items label="Checked" items={report.checked} /> : <p className="text-[12.5px] text-text-2">Nothing could be checked on this system.</p>}
            <h3 className="mt-3 text-[12.5px] font-semibold text-text-2">Not checked yet</h3>
            <Items label="Not checked yet" items={report.notChecked} />
          </Card>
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
