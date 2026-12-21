// System Checkup (spec §28): reads every part of the app that can say something about this computer, and turns what
// they found into one short list, most important first. It changes nothing by itself. A fix is offered only where the
// Security Center already has one, and only runs after the person has read what it does and said yes.
import { performance as clock } from 'node:perf_hooks'
import type { CleanupItem, MalwareScan, BackupStatus, CheckupResult, HardwareStatus, PerfAdvice, Recommendation, SecurityFinding, StartupStatus, StorageStatus, UpdateList } from '../shared/ipc-types'
import * as activity from './activity'
import * as backup from './backup'
import * as hardware from './hardware'
import * as performance from './performance'
import * as security from './security'
import * as malware from './malware'
import * as startup from './startup'
import * as storage from './storage'
import { getSettings } from './store'
import * as updates from './updates'

type Item = Recommendation
const SEVERITY: Item['severity'][] = ['critical', 'high', 'medium', 'low', 'info']
const GB = 1024 ** 3

const sev = (s: SecurityFinding['severity']): Item['severity'] => (s === 'critical' ? 'critical' : s === 'serious' ? 'high' : s === 'warning' ? 'medium' : 'low')

export function fromSecurity(findings: SecurityFinding[], ignored: string[]): Item[] {
  return findings
    .filter((f) => !ignored.includes(f.key))
    .map((f) => ({
      id: `security:${f.key}`,
      area: 'security' as const,
      severity: sev(f.severity),
      evidence: {
        detail: f.detail, why: f.why, risk: f.risk, benefit: f.benefit, compatibility: f.compatibility,
        admin: f.admin, reversible: f.reversible, source: f.source, verified: f.verified
      },
      actionRisk: f.fix ? (f.fix.confirmSeconds !== null || f.fix.admin ? 'high' as const : 'low' as const) : undefined,
      title: f.title,
      detail: f.recommended || f.detail,
      goto: { section: 'security', label: 'Open the Security Center' },
      fix: f.fix ? { key: f.key, label: f.fix.label, does: f.fix.does, admin: f.fix.admin, unavailable: f.fix.unavailable, timed: f.fix.confirmSeconds !== null } : null
    }))
}

// Reuse an explicit scan from this session. Checkup, including scheduled checkup, never starts a file scan.
export function fromMalware(scan: MalwareScan | null, coverage: {checked: string[]; couldNot: string[]}): Item[] {
  if (!scan) {
    coverage.couldNot.push('No file scan in this session. Use Malware Scanner to select locations.')
    return []
  }
  if (!scan.finished || scan.reported === null) {
    coverage.couldNot.push('No complete ClamAV report. ' + scan.message)
    return []
  }
  const evidence = 'ClamAV ' + scan.engine.version + ' · ' + scan.scope + ' scan · ' + new Date(scan.finished).toLocaleString() + ' · ' + scan.files + ' files'
  coverage.checked.push(evidence)
  if (scan.phase !== 'completed' || scan.skipped || scan.warnings) coverage.couldNot.push('ClamAV reported skips, diagnostics or incomplete coverage. Review the last scan.')
  if (!scan.reported) return []
  const detection = scan.alerts.some(alert => alert.kind !== 'limit')
  return [{
    id:'malware:alerts', area:'security', severity: detection ? 'high' : 'medium',
    title: detection ? 'ClamAV reported items to investigate' : 'ClamAV reported scan limits',
    detail: evidence + '. ' + scan.reported + ' alerts. ' + (detection ? 'Avoid opening flagged files. Review the verdict and rescan with current definitions.' : 'A size or extraction limit is not evidence of infection.'),
    goto: {section:'malware', label:'Review scan'}, fix:null
  }]
}

export function fromUpdates(list: UpdateList): Item[] {
  const waiting = list.items.filter((i) => !i.skipped)
  if (!waiting.length) return []
  const security = waiting.filter((i) => i.security === 'yes')
  const goto = { section: 'updates', label: 'Open Updates' }
  const items: Item[] = []
  if (security.length) items.push({ id: 'updates:security', area: 'updates', severity: 'high', title: `${security.length} security update${security.length === 1 ? ' is' : 's are'} waiting`, detail: `${security.slice(0, 4).map((i) => i.name).join(', ')}${security.length > 4 ? ' and more' : ''}. Installing them fixes known holes.`, goto, fix: null })
  const other = waiting.length - security.length
  if (other) items.push({ id: 'updates:other', area: 'updates', severity: waiting.length > 25 ? 'medium' : 'low', title: `${other} update${other === 1 ? ' is' : 's are'} waiting`, detail: security.length ? 'Besides the security ones.' : 'None is marked as a security fix, but the package manager doesn’t always say.', goto, fix: null })
  return items
}

export function fromStorage(drives: StorageStatus['drives']): Item[] {
  const items: Item[] = []
  for (const d of drives) {
    if (!d.total) continue
    const free = d.free / d.total
    // A small mount (/boot, the EFI partition) is always short of gigabytes: judge it by its share
    if (d.total < 5 * GB ? free >= 0.05 && d.free >= 50 * 1024 ** 2 : free >= 0.05 && d.free >= 5 * GB) continue
    const left = d.free >= GB ? `${(d.free / GB).toFixed(1)} GB` : `${Math.round(d.free / 1024 ** 2)} MB`
    items.push({ id: `storage:${d.mount}`, area: 'storage', severity: free < 0.02 || d.free < GB ? 'high' : 'medium', title: `${d.mount} is nearly full`, detail: `${left} free (${Math.round(free * 100)}%). Updates, and apps that save files, start to fail when a disk is full.`, goto: { section: 'storage', label: 'Open Storage & Cleanup' }, fix: null })
  }
  return items
}

const size = (n: number) => (n >= GB ? `${(n / GB).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`)

/** Caches and Simple Manager's own leftovers (never what needs your review, never a blocked one), worth it from 50 MB. */
export function fromCleanup(list: CleanupItem[]): Item[] {
  const go = list.filter((i) => i.class !== 'review' && !i.blockedBy)
  const total = go.reduce((a, i) => a + i.bytes, 0)
  if (total < 50 * 1024 ** 2) return []
  const names = go.slice(0, 4).map((i) => i.name).join(', ') + (go.length > 4 ? ` and ${go.length - 4} more` : '')
  return [{
    id: 'cleanup:recommended', area: 'storage', severity: 'low', savings: total, actionRisk: 'low',
    title: `${size(total)} of caches and leftovers can go`,
    detail: `${names}. Programs make their caches again when they need them. Estimated from your last home scan.`,
    goto: { section: 'storage', label: 'Open Storage & Cleanup' },
    fix: { key: 'cleanup:recommended', label: `Clean up ${go.length === 1 ? 'it' : `these ${go.length}`}`, does: 'Each is checked again first and removed only if it hasn’t changed since the scan. Caches and build folders, which their programs make again, are deleted; Simple Manager’s own leftovers go to the Trash, where you can restore them.', admin: false, unavailable: null, timed: false }
  }]
}

export function fromHardware(h: HardwareStatus): Item[] {
  const items: Item[] = []
  for (const d of h.drives ?? []) {
    if (d.removable || d.health.level === 'ok' || d.health.level === 'unknown') continue
    items.push({ id: `hardware:drive:${d.device}`, area: 'hardware', severity: d.health.level === 'bad' ? 'high' : 'medium', title: `${d.model || d.device} reports ${d.health.level === 'bad' ? 'a failing' : 'a worrying'} health status`, detail: `${d.health.notes.slice(0, 3).join(' ')} Back up what matters from it.`, goto: { section: 'hardware', label: 'Open Hardware' }, fix: null })
  }
  const b = h.battery
  if (b?.healthPercent != null && b.healthPercent < 60) items.push({ id: 'hardware:battery', area: 'hardware', severity: 'low', title: `The battery holds ${Math.round(b.healthPercent)}% of what it did new`, detail: 'It will run for much less time than it used to. A replacement battery restores it.', goto: { section: 'hardware', label: 'Open Hardware' }, fix: null })
  for (const s of h.sensors) {
    if (s.critical && s.celsius >= s.critical - 5) items.push({ id: `hardware:hot:${s.chip}:${s.label}`, area: 'hardware', severity: 'high', title: `${s.label} is at ${Math.round(s.celsius)} °C`, detail: 'This is at its limit. Check the vents and fans, and what is using the processor.', goto: { section: 'performance', label: 'Open Performance' }, fix: null })
  }
  return items
}

export function fromStartup(s: StartupStatus): Item[] {
  const failed = [...(s.systemServices ?? []), ...(s.userServices ?? [])].filter((u) => u.state.startsWith('failed'))
  if (!failed.length) return []
  return [{ id: 'startup:failed', area: 'startup', severity: 'medium', title: `${failed.length} service${failed.length === 1 ? ' has' : 's have'} failed`, detail: `${failed.slice(0, 4).map((u) => u.unit).join(', ')}${failed.length > 4 ? ' and more' : ''}. A failed service did not start or stopped with an error.`, goto: { section: 'startup', label: 'Open Startup & Services' }, fix: null }]
}

export function fromPerformance(a: PerfAdvice): Item[] {
  // Free space is the Storage part's to say, once
  return a.items.filter((i) => i.level === 'warn' && !i.key.startsWith('space-')).map((i) => ({ id: `performance:${i.key}`, area: 'performance' as const, severity: 'medium' as const, title: i.title, detail: `${i.evidence} ${i.recommendation}`.trim(), goto: i.key.startsWith('crash-') ? { section: 'troubleshooting', label: 'Open Troubleshooting' } : { section: 'performance', label: 'Open Performance' }, fix: null }))
}

export function fromBackup(b: BackupStatus): Item[] {
  const goto = { section: 'backup', label: 'Open Backup & Recovery' }
  if (b.protection === 'none') return [{ id: 'backup:none', area: 'backup', severity: 'medium', title: 'No snapshots or backups are set up', detail: 'If the disk fails or an update goes wrong, there is nothing to go back to. Simple Manager can’t see any snapshot or backup tool set up.', goto, fix: null }]
  if (b.protection === 'old') return [{ id: 'backup:old', area: 'backup', severity: 'medium', title: 'The last snapshot or backup is old', detail: 'It is more than two weeks old.', goto, fix: null }]
  return []
}

/** Estimates and rules of thumb: the cleanup figure comes from the last scan, advice from thresholds, a drive's warning
 * or a battery's capacity from what the hardware reports of itself, "no backups" from what could be listed without a password. */
const ESTIMATE = /^(cleanup:|performance:|hardware:battery$|backup:none$)/
export const confidence = (i: Item): Item => ({ ...i, confidence: ESTIMATE.test(i.id) || (i.id.startsWith('hardware:drive:') && i.severity !== 'high') ? 'estimate' : 'measured' })

export const order = (items: Item[]): Item[] => [...items].sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity) || a.area.localeCompare(b.area) || a.title.localeCompare(b.title))

/** Each part with a limit on how long it may take: a slow or broken one is reported, and doesn't hold up the rest. */
async function part<T>(name: string, ms: number, fn: () => Promise<T>, out: { checked: string[]; couldNot: string[] }, use: (v: T) => Item[]): Promise<Item[]> {
  let timer: NodeJS.Timeout | undefined
  try {
    const v = await Promise.race([fn(), new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error('took too long')), ms)))])
    const items = use(v)
    out.checked.push(name)
    return items
  } catch (e) {
    out.couldNot.push(`${name}: ${(e as Error).message}`)
    return []
  } finally {
    clearTimeout(timer)
  }
}

export async function run(): Promise<CheckupResult> {
  const started = clock.now()
  const out = { checked: [] as string[], couldNot: [] as string[] }
  const ignored = (await getSettings()).ignoredFindings
  const parts = await Promise.all([
    part('Security', 90_000, () => security.report(), out, (r) => {
      out.couldNot.push(...r.problems, ...r.notChecked.map(item => 'Security — ' + item))
      return fromSecurity(r.findings, ignored)
    }),
    // from the last check of the Updates page: a checkup doesn't refresh the package lists, which may ask for a password
    part('Updates (as last checked)', 30_000, async () => {
      const r = await updates.list(false)
      if (!r.ok) throw new Error(r.message)
      return r.value
    }, out, (list) => {
      if (!list.checked.length) out.couldNot.push('Updates: nothing could be checked yet. Open Updates and check once.')
      return fromUpdates(list)
    }),
    part('Disk space', 15_000, () => storage.drives(), out, fromStorage),
    part('Drives, battery and temperatures', 60_000, () => hardware.status(), out, fromHardware),
    part('Services', 60_000, () => startup.status(), out, fromStartup),
    part('Performance', 30_000, () => performance.advice(), out, fromPerformance),
    part('Snapshots and backups', 30_000, () => backup.status(), out, fromBackup),
    part('Cleanup (from the last home scan)', 30_000, async () => {
      if (!storage.scanned()) throw new Error('scan your home folder under Storage & Cleanup first')
      return storage.items()
    }, out, fromCleanup)
  ])
  const items = order([...parts.flat(), ...fromMalware(malware.status(),out)].map(confidence))
  return { durationMs: Math.round(clock.now() - started), items, checked: out.checked, couldNot: out.couldNot, at: Date.now() }
}

/** The recommended cleanup, worked out again now (never what needs review), then checked: each moved item must be
 * gone from the list. Estimated savings are never reported as space freed. */
async function cleanUp(): Promise<{ key: string; label: string; ok: boolean; message: string }> {
  const key = 'cleanup:recommended'
  const label = 'Caches and leftovers cleaned up'
  const list = (await storage.items()).filter((i) => i.class !== 'review' && !i.blockedBy)
  if (!list.length) return { key, label, ok: false, message: 'Nothing recommended is left to clean up.' }
  const r = await storage.clean(list.map((i) => ({ id: i.id, stamp: i.stamp })))
  if (!r.ok) return { key, label, ok: false, message: r.message }
  const moved = r.run.items.filter((i) => i.ok)
  const left = new Set((await storage.items()).map((i) => i.path))
  const verified = moved.length > 0 && moved.every((i) => !left.has(i.path))
  const not = r.run.items.filter((i) => !i.ok)
  return { key, label, ok: verified && !not.length, message: `${storage.cleanSummary(r.run)} (${size(moved.reduce((a, i) => a + i.bytes, 0))} by the scan's estimate).${not.length ? ` Not done: ${not.map((i) => `${i.name} (${i.message})`).join('; ')}.` : ''}${verified ? '' : ' Some still appear in the cleanup list: check Storage & Cleanup.'}` }
}

/** The fixes the person approved, one after the other: each is looked up again as a finding found now, and one that
 * fails doesn't stop the rest. A fix that reverts by itself unless kept is never run from here. */
export async function fix(keys: unknown): Promise<{ key: string; label: string; ok: boolean; message: string }[]> {
  if (!Array.isArray(keys) || keys.length > 20 || !keys.every((k) => typeof k === 'string' && k.length <= 120)) throw new Error('Invalid request')
  const found = (await security.report()).findings
  const results: { key: string; label: string; ok: boolean; message: string }[] = []
  for (const key of new Set(keys as string[])) {
    if (key === 'cleanup:recommended') {
      results.push(await cleanUp())
      continue
    }
    const f = found.find((x) => x.key === key)
    if (!f?.fix || f.fix.unavailable || f.fix.confirmSeconds !== null) {
      results.push({ key, label: f?.fix?.label ?? key, ok: false, message: !f?.fix ? 'This is no longer found, or has no fix here.' : f.fix.unavailable ?? 'This one has to be done from the Security Center, where you can keep or undo it.' })
      continue
    }
    const label = f.fix.label
    try {
      const r = await security.fix(key)
      if (!r.ok) {
        results.push({ key, label, ok: false, message: r.message })
        continue
      }
      const verified = !r.value?.note && await security.verifyCheckupFix(key).catch(() => false)
      const message = !verified
        ? r.value?.note || label + ' could not be verified. Review the current setting and change history before trying again.'
        : r.value ? label + ': done. Verified the active setting. Undo is available under Backup & Recovery.'
          : label + ': nothing needed changing. Verified the active setting.'
      results.push({ key, label, ok: verified, message })
    } catch {
      results.push({ key, label, ok: false, message: label + ' was interrupted. Check the current setting and change history.' })
    }
  }
  activity.record('checkup', 'Applied the recommended fixes', results.every((r) => r.ok) ? 'ok' : 'failed', results.map((r) => `${r.label}: ${r.ok ? 'done' : 'not done'}`).join('; '))
  return results
}
