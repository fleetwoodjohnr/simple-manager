// Automation (spec §30): checks that run by themselves on the days and at the time you choose, off until you turn one
// on. They look and tell you; what a run found is listed with what to do about it, and a fix (the Checkup's own) runs
// only when you press it. The only change a run makes by itself is opt-in safe maintenance.
import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { AutomationSchedule, AutomationStatus, AutomationTask, Recommendation } from '../../shared/ipc-types'
import { Btn, Card, Modal, PageHeader, Switch, cx } from '../ui'
import { go, updateSettings, useApp } from '../app/store'

/** Monday first, as a week is read here; the numbers are JavaScript's (0 is Sunday). */
const WEEK = [
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat'],
  [0, 'Sun']
] as const
const NEW_SCHEDULE: AutomationSchedule = { days: [0, 1, 2, 3, 4, 5, 6], time: '09:00' }
const when = (s: AutomationSchedule) => `${s.days.length === 7 ? 'Every day' : WEEK.filter(([d]) => s.days.includes(d)).map(([, short]) => short).join(', ')} at ${s.time}`
const same = (a: AutomationSchedule | null, b: AutomationSchedule | null) => JSON.stringify(a) === JSON.stringify(b)
const noFix = (i: Recommendation) => (!i.fix ? null : i.fix.unavailable ? i.fix.unavailable : i.fix.timed ? 'This one reverts by itself unless you keep it, so it is done from the Security Center.' : null)

export function AutomationPage() {
  const [status, setStatus] = useState<AutomationStatus | { error: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const [fixing, setFixing] = useState<Recommendation | null>(null)
  const [working, setWorking] = useState(false)
  const autoCleanup = useApp((a) => a.settings.autoCleanup)
  const load = () => window.simpleManager.automationStatus().then(setStatus, (e: Error) => setStatus({ error: e.message }))
  useEffect(() => {
    void load()
  }, [])
  async function set(t: AutomationTask, schedule: AutomationSchedule | null) {
    setBusy(t.id)
    setSaid(null)
    try {
      setStatus(await window.simpleManager.automationSet(t.id, schedule))
      setSaid(schedule ? `${t.title}: ${when(schedule).toLowerCase()}.` : `${t.title}: off.`)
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
  async function fix(i: Recommendation) {
    setWorking(true)
    try {
      const r = await window.simpleManager.checkupFix([i.fix!.key])
      setSaid(r.map((o) => `${o.ok ? '' : 'Check required · '}${o.message}`).join(' '))
    } catch (e) {
      setSaid(`${i.fix!.label}: ${(e as Error).message}`)
    } finally {
      setWorking(false)
      setFixing(null)
    }
  }
  const s = status && !('error' in status) ? status : null
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Automation" description="Checks that run by themselves on the days and at the time you choose, and tell you when something new needs attention. Each finding is listed with what to do about it. They are off until you turn one on, and they install, remove and change nothing, except safe maintenance if you turn it on." />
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
          <fieldset disabled={busy !== null || working} className="flex flex-wrap items-start gap-3">
            {s.unavailable || t.unavailable ? (
              t.schedule ? <Btn onClick={() => void set(t, null)}>Turn off schedule</Btn> : <span className="text-sm text-text-2">Off</span>
            ) : (
              <Schedule task={t} onSave={(v) => void set(t, v)} />
            )}
            <Btn disabled={busy !== null || !!t.unavailable} onClick={() => void runNow(t)} aria-label={`Run now: ${t.title}`}>
              {busy === t.id ? 'Working…' : 'Run now'}
            </Btn>
          </fieldset>
          {t.schedule && <p className="mt-2 text-[12.5px] text-text-2">{t.next ? `Next run: ${new Date(t.next).toLocaleString()}.` : 'Not scheduled to run.'}</p>}
          {t.stale && <p role="alert" className="mt-1 text-[12.5px]">{t.stale}</p>}
          <p className="mt-1 text-[12.5px] text-text-2">{t.last ? `Last run ${new Date(t.last.at).toLocaleString()}: ${t.last.summary}.` : 'Never run yet.'}</p>
          {!!t.last?.items.length && (
            <ul aria-label={`Found by the last run: ${t.title}`} className="mt-2 divide-y divide-border rounded-lg border border-border">
              {t.last.items.map((i) => (
                <li key={i.id} className="flex items-start gap-3 p-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium">{i.title}</p>
                    <p className="mt-0.5 text-[12.5px] leading-relaxed text-text-2">{i.detail}</p>
                    {i.fix && !noFix(i) && <p className="mt-1 text-[12.5px]"><b>Fix:</b> {i.fix.label}. {i.fix.does}{i.fix.admin ? ' Asks for an administrator password.' : ''}</p>}
                    {noFix(i) && <p className="mt-1 text-[12px] text-text-2">{noFix(i)}</p>}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    {i.fix && !noFix(i) && (
                      <Btn variant="primary" size="sm" disabled={working || busy !== null} onClick={() => setFixing(i)}>
                        Fix…
                      </Btn>
                    )}
                    <Btn size="sm" onClick={() => go(i.goto.section)}>{i.goto.label}</Btn>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {t.id === 'cleanup' && (
            <div className="mt-3 rounded-lg border border-border p-3">
              <div className="flex items-center gap-2 text-[13px] font-medium">
                <Switch label="Safe maintenance: clean up caches and leftovers" checked={autoCleanup} onChange={(v) => void updateSettings({ autoCleanup: v })} />
                <span aria-hidden="true">Safe maintenance: clean up caches and leftovers</span>
              </div>
              <p className="mt-1 text-[12.5px] leading-relaxed text-text-2">
                When this task runs, caches and build folders that programs make again are deleted, and Simple Manager’s own leftovers go to the Trash, each checked first. Old downloads, installers and anything else that needs your judgement are never touched.
              </p>
            </div>
          )}
        </Card>
      ))}
      <Modal
        open={fixing !== null}
        onOpenChange={(o) => !working && !o && setFixing(null)}
        title={fixing?.fix?.label ?? 'Fix'}
        description="This is the System Checkup’s fix for it. The setting is checked again afterwards; recorded changes can be undone under Backup & Recovery."
        footer={
          <>
            <Btn onClick={() => setFixing(null)} disabled={working}>Cancel</Btn>
            <Btn variant="primary" onClick={() => fixing && void fix(fixing)} disabled={working}>
              {working ? 'Working…' : 'Make this change'}
            </Btn>
          </>
        }
      >
        {fixing?.fix && (
          <p className="text-[13px] leading-relaxed">
            <b>{fixing.title}.</b> {fixing.fix.does}
            {fixing.fix.admin ? ' Your system asks for the administrator password.' : ' It uses your account; no password.'}
          </p>
        )}
      </Modal>
    </div>
  )
}

/** On or off; when on, the days and the time, saved together. */
function Schedule({ task, onSave }: { task: AutomationTask; onSave: (s: AutomationSchedule | null) => void }) {
  const [draft, setDraft] = useState<AutomationSchedule | null>(task.schedule)
  useEffect(() => setDraft(task.schedule), [task.schedule])
  const toggle = (d: number) => draft && setDraft({ ...draft, days: draft.days.includes(d) ? draft.days.filter((x) => x !== d) : [...draft.days, d].sort((a, b) => a - b) })
  return (
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-2 text-[13px]">
        <Switch
          label={`Run by itself: ${task.title}`}
          checked={draft !== null}
          onChange={(on) => {
            if (on) setDraft(task.schedule ?? NEW_SCHEDULE)
            else if (task.schedule) onSave(null)
            else setDraft(null)
          }}
        />
        <span aria-hidden="true">{draft ? 'Runs by itself' : 'Off'}</span>
      </div>
      {draft && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <div role="group" aria-label={`Days: ${task.title}`} className="flex flex-wrap gap-1">
            {WEEK.map(([d, short]) => (
              <button
                key={d}
                type="button"
                aria-pressed={draft.days.includes(d)}
                onClick={() => toggle(d)}
                className={cx('h-7 min-w-10 rounded-md border px-2 text-[12px] font-medium', draft.days.includes(d) ? 'border-accent bg-accent text-accent-fg' : 'border-border bg-panel text-text-2 hover:bg-hover')}
              >
                {short}
              </button>
            ))}
          </div>
          <input type="time" required aria-label={`Time: ${task.title}`} value={draft.time} onChange={(e) => e.target.value && setDraft({ ...draft, time: e.target.value })} className="h-7 rounded-md border border-border bg-panel px-2 text-[12.5px]" />
          <Btn size="sm" variant="primary" disabled={!draft.days.length || same(draft, task.schedule)} onClick={() => onSave(draft)}>
            Save schedule
          </Btn>
          {!draft.days.length && <span className="text-[12px] text-text-2">Choose at least one day.</span>}
        </div>
      )}
    </div>
  )
}
