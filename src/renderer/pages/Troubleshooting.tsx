// Troubleshooting (spec §29): pick the problem, read what each check found and what it most likely means. The checks
// only look; a one-step fix (unmute, Wi-Fi on…) is offered in place, and the check runs again after it.
import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { TroubleshootFlow, TroubleshootResult } from '../../shared/ipc-types'
import { go } from '../app/store'
import { Btn, Card, PageHeader } from '../ui'

const MARK = { ok: 'OK', problem: 'Problem', unknown: 'Couldn’t tell', skipped: 'Not checked' } as const

export function TroubleshootingPage() {
  const [flows, setFlows] = useState<TroubleshootFlow[]>([])
  const [running, setRunning] = useState<TroubleshootFlow['id'] | null>(null)
  const [result, setResult] = useState<TroubleshootResult | { error: string } | null>(null)
  const [fixed, setFixed] = useState<{ ok: boolean; message: string } | null>(null)
  useEffect(() => {
    void window.simpleManager.troubleshootFlows().then(setFlows)
  }, [])
  async function start(id: TroubleshootFlow['id'], keep = false) {
    setRunning(id)
    setResult(null)
    if (!keep) setFixed(null)
    try {
      setResult(await window.simpleManager.troubleshootRun(id))
    } catch (e) {
      setResult({ error: (e as Error).message })
    }
    setRunning(null)
  }
  const r = result && !('error' in result) ? result : null
  const current = flows.find((f) => f.id === (r?.flow ?? running))
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Troubleshooting" description="Pick what is wrong. Each check only looks, and tells you what it found and what that most likely means. When the fix is one safe step, it’s offered right there." />
      <ul aria-label="Problems" className="mb-4 grid gap-3 sm:grid-cols-2">
        {flows.map((f) => (
          <li key={f.id} className="rounded-lg border border-border bg-panel p-3">
            <p className="text-[13px] font-medium">{f.title}</p>
            <p className="mt-1 text-[12px] leading-relaxed text-text-2">{f.summary}</p>
            {f.reaches && <p className="mt-1 text-[12px] leading-relaxed text-text-2">Reaches outside: {f.reaches}</p>}
            <Btn className="mt-2" disabled={running !== null} aria-label={`Check: ${f.title}`} onClick={() => void start(f.id)}>
              Check
            </Btn>
          </li>
        ))}
      </ul>
      {running && (
        <p role="status" className="flex items-center gap-2 text-[13px] text-text-2">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Checking: {current?.title}…
        </p>
      )}
      {fixed && (
        <p role={fixed.ok ? 'status' : 'alert'} aria-label="Fix" className="mb-3 text-[13px]">
          {fixed.message} {fixed.ok && 'Checked again below.'}
        </p>
      )}
      {result && 'error' in result && <p role="alert" className="text-[13px]">{result.error}</p>}
      {r && (
        <Card title={`${current?.title ?? 'Result'}`}>
          <div role="status" aria-label="What was found" className="mb-3">
            <p className="text-[14px] font-medium">{r.verdict.title}</p>
            <p className="mt-1 text-[13px] leading-relaxed text-text-2">{r.verdict.text}</p>
            <div className="flex gap-2">
              {r.verdict.fix && (
                <Btn variant="primary" className="mt-2" onClick={() => void window.simpleManager.troubleshootFix(r.verdict.fix!.id).then((x) => (setFixed(x), start(r.flow, true)))}>
                  {r.verdict.fix.label}
                </Btn>
              )}
              {r.verdict.goto && (
                <Btn className="mt-2" onClick={() => go(r.verdict.goto!.section)}>
                  {r.verdict.goto.label}
                </Btn>
              )}
            </div>
          </div>
          {r.steps.length > 0 && (
            <ol aria-label="Steps" className="divide-y divide-border text-[12.5px]">
              {r.steps.map((s) => (
                <li key={s.title} className="py-2">
                  <b>{s.title}</b> · <span>{MARK[s.state]}</span>
                  {s.detail && <span className="block text-text-2">{s.detail}</span>}
                </li>
              ))}
            </ol>
          )}
        </Card>
      )}
    </div>
  )
}
