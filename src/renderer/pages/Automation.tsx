// Automation (spec §30): checks that run by themselves, off until you turn one on. They look and tell you; the only
// change any makes is opt-in safe maintenance (caches and leftovers to the Trash).
import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { AutomationStatus, AutomationTask } from '../../shared/ipc-types'
import { Btn, Card, PageHeader, Segmented, Switch } from '../ui'
import { updateSettings, useApp } from '../app/store'

const WHEN = { off: 'Off', daily: 'Every day', weekly: 'Every week' } as const

export function AutomationPage() {
  const [status, setStatus] = useState<AutomationStatus | { error: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const autoCleanup = useApp((a) => a.settings.autoCleanup)
  const load = () => window.simpleManager.automationStatus().then(setStatus, (e: Error) => setStatus({ error: e.message }))
  useEffect(() => {
    void load()
  }, [])
  async function set(t: AutomationTask, schedule: AutomationTask['schedule']) {
    setBusy(t.id)
    setSaid(null)
    try {
      setStatus(await window.simpleManager.automationSet(t.id, schedule))
    } catch (e) {
      setSaid(`Not changed: ${(e as Error).message}`)
    }
    setBusy(null)
  }
  async function runNow(t: AutomationTask) {
    setBusy(t.id)
    setSaid(null)
    try {
      const r = await window.simpleManager.automationRun(t.id)
      setSaid(`${t.title}: ${r.summary}.`)
      await load()
    } catch (e) {
      setSaid(`Couldn’t run: ${(e as Error).message}`)
    }
    setBusy(null)
  }
  const s = status && !('error' in status) ? status : null
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Automation" description="Checks that run by themselves and tell you when something new needs attention. They are off until you turn one on, and they install, remove and change nothing, except safe maintenance if you turn it on." />
      {!status && (
        <p className="flex items-center gap-2 text-[13px] text-text-2">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Looking…
        </p>
      )}
      {status && 'error' in status && <p role="alert" className="text-[13px]">{status.error}</p>}
      {said && (
        <p role="status" aria-label="Result" className="mb-3 rounded-lg border border-border bg-panel p-3 text-[13px]">
          {said}
        </p>
      )}
      {s?.unavailable && <p className="mb-3 rounded-lg border border-border bg-panel p-3 text-[13px] leading-relaxed">{s.unavailable}</p>}
      {s?.tasks.map((t) => (
        <Card key={t.id} title={t.title} className="mb-3">
          <p className="mb-3 text-[13px] leading-relaxed text-text-2">{t.explains}</p>
          {t.unavailable && <p className="mb-2 text-[13px]">{t.unavailable}</p>}
          <fieldset disabled={busy !== null} className="flex flex-wrap items-center gap-3">
            {s.unavailable || t.unavailable ? (
              t.schedule !== 'off' ? <Btn onClick={() => void set(t, 'off')}>Turn off schedule</Btn> : <span className="text-sm text-text-2">Off</span>
            ) : (
            <Segmented<AutomationTask['schedule']> label={`When to run: ${t.title}`} value={t.schedule} onChange={(v) => void set(t, v)} options={(['off', 'daily', 'weekly'] as const).map((v) => ({ value: v, label: WHEN[v] }))} />
            )}
            <Btn disabled={busy !== null || !!t.unavailable} onClick={() => void runNow(t)} aria-label={`Run now: ${t.title}`}>
              {busy === t.id ? 'Working…' : 'Run now'}
            </Btn>
          </fieldset>
          {t.schedule !== 'off' && <p className="mt-2 text-[12.5px] text-text-2">{t.next ? `Next run: ${new Date(t.next).toLocaleString()}.` : 'Not scheduled to run.'}</p>}
          {t.stale && <p role="alert" className="mt-1 text-[12.5px]">{t.stale}</p>}
          <p className="mt-1 text-[12.5px] text-text-2">{t.last ? `Last run ${new Date(t.last.at).toLocaleString()}: ${t.last.summary}.` : 'Never run yet.'}</p>
          {t.id === 'cleanup' && (
            <div className="mt-3 rounded-lg border border-border p-3">
              <div className="flex items-center gap-2 text-[13px] font-medium">
                <Switch label="Safe maintenance: move caches and leftovers to the Trash" checked={autoCleanup} onChange={(v) => void updateSettings({ autoCleanup: v })} />
                <span aria-hidden="true">Safe maintenance: move caches and leftovers to the Trash</span>
              </div>
              <p className="mt-1 text-[12.5px] leading-relaxed text-text-2">
                When this task runs, caches programs rebuild and Simple Manager’s own leftovers go to the Trash by themselves, each checked first. Old downloads, installers and anything else that needs your judgement are never moved. You can restore everything from the Trash; the space comes back when you empty it.
              </p>
            </div>
          )}
        </Card>
      ))}
    </div>
  )
}
