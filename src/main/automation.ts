// Automation (spec §30): opt-in checks that run by themselves on a schedule, as systemd user timers that start
// `simple-manager --task <id>`. They look: a task checks, records what it found in the history, and shows a
// notification when something new needs attention. The one exception is opt-in safe maintenance: the cleanup task may
// delete caches (programs make them again) and move Simple Manager's own leftovers to the Trash, if you turned that on.
// What a run found is kept with the Checkup's fixes for it, shown on the page; nothing is fixed by itself. Nothing here runs
// with administrator rights. Linux only for now; Task Scheduler and launchd come later.
import { app, Notification } from 'electron'
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { AutomationSchedule, AutomationStatus, AutomationTask, Recommendation } from '../shared/ipc-types'
import * as activity from './activity'
import * as checkup from './checkup'
import { runTool } from './exec'
import { configHome } from './startup'
import { atomicWrite, readJson, userFile } from './store'
import * as malware from './malware'
import * as security from './security'
import * as storage from './storage'
import { getSettings } from './store'
import * as updates from './updates'

export const TASKS = [
  { id: 'checkup', title: 'System Checkup', explains: 'Runs the System Checkup and tells you when something new needs attention. It changes nothing.' },
  { id: 'updates', title: 'Look for updates', explains: 'Looks for updates from the sources you use and tells you when new ones are waiting. It installs nothing: that stays under Updates.' },
  { id: 'malware', title: 'Quick malware scan', explains: 'ClamAV scans Downloads, user autostart and local application launchers inside your home. Scheduled runs use AC power only. Alerts and incomplete scans trigger notifications. Run a new scan in Malware Scanner to inspect files.' },
  { id: 'security', title: 'Security audit', explains: 'Runs the Security Center’s checks (firewall, updates, encryption, sign-in, sharing and more) and tells you when a new serious problem appears. It changes nothing.' },
  { id: 'cleanup', title: 'Look for unneeded files', explains: 'Scans your home folder and tells you how much space caches and leftovers take. Scheduled runs use AC power only. It removes nothing, unless you turn on safe maintenance below.' }
] as const
/** Tasks heavy enough to wait for the charger: systemd skips a run on battery. */
const AC_ONLY: readonly string[] = ['malware', 'cleanup']
export type TaskId = (typeof TASKS)[number]['id']
/** systemd's day names, Sunday first (as JavaScript's getDay counts). */
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6]

/** A schedule from the page, checked: at least one day 0–6 (each once, in order) and a time "HH:MM"; else null. */
export function validSchedule(x: unknown): AutomationSchedule | null {
  const s = x as AutomationSchedule
  if (!s || typeof s !== 'object' || !Array.isArray(s.days) || typeof s.time !== 'string' || !TIME.test(s.time)) return null
  if (!s.days.length || !s.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return null
  return { days: [...new Set(s.days)].sort((a, b) => a - b), time: s.time }
}
export const describeSchedule = (s: AutomationSchedule) => `${s.days.length === 7 ? 'every day' : s.days.map((d) => DAY_NAMES[d]).join(', ')} at ${s.time}`
const calendar = (s: AutomationSchedule) => `${s.days.length === 7 ? '' : `${s.days.map((d) => DAY_NAMES[d]).join(',')} `}*-*-* ${s.time}:00`

export const isTask = (id: unknown): id is TaskId => TASKS.some((t) => t.id === id)
const unitName = (id: TaskId) => `simple-manager-${id}`
const unitDir = () => path.join(configHome(), 'systemd', 'user')

// ---------- Unit files ----------

/** A path that is safe to write into a unit file between double quotes: no quote, backslash, % (systemd's specifier), $ or newline. */
export const safeExe = (exe: string) => path.isAbsolute(exe) && !/["\\%$\n\r]/.test(exe)

export const serviceUnit = (id: TaskId, exe: string) =>
  `# Made by Simple Manager (Automation). Turn it off there, or run: systemctl --user disable --now ${unitName(id)}.timer\n[Unit]\nDescription=Simple Manager: ${TASKS.find((t) => t.id === id)!.title}\n${AC_ONLY.includes(id) ? 'ConditionACPower=true\n' : ''}\n[Service]\nType=oneshot\nExecStart="${exe}" --task ${id}\nNice=10\nIOSchedulingClass=idle\n`

/** Persistent: a run missed while the computer was off happens when it next starts. */
export const timerUnit = (id: TaskId, s: AutomationSchedule) =>
  `# Made by Simple Manager (Automation).\n[Unit]\nDescription=Simple Manager: ${TASKS.find((t) => t.id === id)!.title} (${describeSchedule(s)})\n\n[Timer]\nOnCalendar=${calendar(s)}\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n`

/** The schedule a timer Simple Manager wrote holds; 1.0.0's "daily" and "weekly" read as midnight every day, and
 * Monday at midnight (systemd's meaning). */
export function scheduleOf(timer: string): AutomationSchedule | null {
  const old = /^OnCalendar=(daily|weekly)\s*$/m.exec(timer)?.[1]
  if (old) return { days: old === 'daily' ? EVERY_DAY : [1], time: '00:00' }
  const day = '(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)'
  const m = new RegExp(`^OnCalendar=(?:(${day}(?:,${day})*) )?\\*-\\*-\\* ((?:[01]\\d|2[0-3]):[0-5]\\d):00\\s*$`, 'm').exec(timer)
  return m ? validSchedule({ days: m[1] ? m[1].split(',').map((d) => DAY_NAMES.indexOf(d as (typeof DAY_NAMES)[number])) : EVERY_DAY, time: m[2] }) : null
}
export const exeOf = (service: string): string | null => /^ExecStart="([^"]+)" --task (?:[a-z]+|profile:[a-z0-9-]{1,40})\s*$/m.exec(service)?.[1] ?? null

// Desktop profiles on a schedule: a timer per profile switches to it every day at a time you chose, through the same
// sidecar steps as Try and Keep. No catching up: a switch missed while the computer was off doesn't run at the next
// login, where two missed ones would run in no particular order.
export const PROFILE_ID = /^[a-z0-9-]{1,40}$/
const profileUnit = (p: string) => `simple-manager-profile-${p}`
export const profileService = (p: string, exe: string) =>
  `# Made by Simple Manager (Desktop profiles). Turn it off there, or run: systemctl --user disable --now ${profileUnit(p)}.timer\n[Unit]\nDescription=Simple Manager: switch to a desktop profile\n\n[Service]\nType=oneshot\nExecStart="${exe}" --task profile:${p}\n`
export const profileTimer = (time: string) =>
  `# Made by Simple Manager (Desktop profiles).\n[Unit]\nDescription=Simple Manager: switch to a desktop profile at ${time}\n\n[Timer]\nOnCalendar=*-*-* ${time}:00\n\n[Install]\nWantedBy=timers.target\n`
export const profileTimeOf = (timer: string): string | null => /^OnCalendar=\*-\*-\* ((?:[01]\d|2[0-3]):[0-5]\d):00\s*$/m.exec(timer)?.[1] ?? null

/** The program a timer should start: an installed copy, or the AppImage file. null for a development build. */
export function currentExe(): string | null {
  if (!app.isPackaged) return null
  const exe = process.env.APPIMAGE || process.execPath
  return safeExe(exe) ? exe : null
}

// ---------- Status and changes ----------

/** items: what the run found, each with what to do about it (the Checkup's own findings and fixes). */
type Last = { at: number; ok: boolean; summary: string; ids: string[]; items?: Recommendation[] }
const lastFile = () => userFile('automation.json')
const lasts = () => readJson<Partial<Record<TaskId, Last>>>(lastFile(), {})

const systemctl = (args: string[]) => runTool('systemctl', ['--user', ...args], { timeoutMs: 15_000 })

export async function status(): Promise<AutomationStatus> {
  if (process.platform !== 'linux') return { unavailable: 'Scheduled checks use systemd timers, which are Linux only. Task Scheduler (Windows) and launchd (macOS) come in a later version.', tasks: [] }
  const probe = await systemctl(['is-system-running'])
  if (!probe || !probe.stdout.trim()) return { unavailable: 'systemd isn’t available for your user here, so nothing can be scheduled.', tasks: [] }
  const exe = currentExe()
  const last = await lasts()
  const tasks: AutomationTask[] = []
  for (const t of TASKS) {
    const timer = await fs.readFile(path.join(unitDir(), `${unitName(t.id)}.timer`), 'utf8').catch(() => null)
    const service = await fs.readFile(path.join(unitDir(), `${unitName(t.id)}.service`), 'utf8').catch(() => null)
    const schedule = (timer && scheduleOf(timer)) || null
    let next: number | null = null
    let stale: string | null = null
    if (schedule) {
      const show = await systemctl(['show', `${unitName(t.id)}.timer`, '-p', 'ActiveState', '-p', 'NextElapseUSecRealtime'])
      const f = Object.fromEntries((show?.stdout ?? '').split('\n').map((l) => l.split(/=(.*)/s).slice(0, 2)))
      const at = Date.parse(f.NextElapseUSecRealtime ?? '')
      next = f.ActiveState === 'active' && Number.isFinite(at) ? at : null
      const was = service ? exeOf(service) : null
      if (f.ActiveState !== 'active') stale = 'The schedule is saved but not running.'
      else if (!was) stale = 'The schedule’s file was changed by something else.'
      else if (exe && was !== exe) stale = 'It starts a copy of Simple Manager in another place. Choose the schedule again to point it at this copy.'
      else if (!(await fs.access(was).then(() => true, () => false))) stale = 'The copy of Simple Manager it starts is gone. Choose the schedule again.'
    }
    const unavailable = t.id === 'malware' ? (await malware.engine()).unavailable : null
    tasks.push({ id: t.id, unavailable, title: t.title, explains: t.explains, schedule, next, last: last[t.id] ? { at: last[t.id]!.at, ok: last[t.id]!.ok, summary: last[t.id]!.summary, items: last[t.id]!.items ?? [] } : null, stale })
  }
  return { unavailable: exe ? null : 'This is a development build, so there is no installed program for a timer to start. Use an installed copy or the AppImage.', tasks }
}

/** A self-updated AppImage gets a new, versioned file name, which leaves a timer pointing at a file that is gone: when
 * the program it starts no longer exists and this copy can take its place, only the program's path is rewritten. */
export async function repoint(): Promise<string[]> {
  const exe = currentExe()
  const done: string[] = []
  if (!exe || process.platform !== 'linux') return done
  const units = [...TASKS.map((t) => [unitName(t.id), serviceUnit(t.id, exe)]), ...Object.keys(await profileSchedules()).map((p) => [profileUnit(p), profileService(p, exe)])]
  for (const [name, text] of units) {
    const file = path.join(unitDir(), `${name}.service`)
    const was = await fs.readFile(file, 'utf8').then(exeOf, () => null)
    if (!was || was === exe || (await fs.access(was).then(() => true, () => false))) continue
    await atomicWrite(file, text, 0o644)
    done.push(name.replace(/^simple-manager-/, ''))
  }
  if (done.length) {
    await systemctl(['daemon-reload'])
    activity.record('automation', 'Pointed scheduled checks at this copy', 'ok', `${done.join(', ')}: the copy they started was gone`)
  }
  return done
}

/** A schedule (days and a time), or null to stop. */
export async function setSchedule(id: unknown, schedule: unknown): Promise<AutomationStatus> {
  const when = schedule === null ? null : validSchedule(schedule)
  if (!isTask(id) || (schedule !== null && !when)) throw new Error('Invalid request')
  if (process.platform !== 'linux') throw new Error('Scheduling requires Linux and systemd.')
  if (id === 'malware' && when) {
    const problem = (await malware.engine()).unavailable
    if (problem) throw new Error(problem)
  }
  const timer = `${unitName(id)}.timer`
  if (!when) {
    await systemctl(['disable', '--now', timer])
    for (const ext of ['timer', 'service']) await fs.rm(path.join(unitDir(), `${unitName(id)}.${ext}`), { force: true })
    await systemctl(['daemon-reload'])
    activity.record('automation', `Stopped scheduled “${TASKS.find((t) => t.id === id)!.title}”`, 'ok')
    return status()
  }
  const exe = currentExe()
  if (!exe) throw new Error('This is a development build, or its path can’t be put in a timer, so nothing was scheduled.')
  await fs.mkdir(unitDir(), { recursive: true })
  await atomicWrite(path.join(unitDir(), `${unitName(id)}.service`), serviceUnit(id, exe), 0o644)
  await atomicWrite(path.join(unitDir(), `${unitName(id)}.timer`), timerUnit(id, when), 0o644)
  await systemctl(['daemon-reload'])
  // enable --now starts the timer; reenabling an already enabled timer with a new schedule needs a restart to take it
  const r = await systemctl(['enable', '--now', timer])
  await systemctl(['restart', timer])
  if (!r || r.code !== 0) {
    activity.record('automation', `Schedule “${TASKS.find((t) => t.id === id)!.title}”`, 'failed', r?.stderr.trim() || 'systemctl isn’t available')
    throw new Error(`systemd refused: ${r?.stderr.trim() || 'systemctl isn’t available'}`)
  }
  activity.record('automation', `Scheduled “${TASKS.find((t) => t.id === id)!.title}” ${describeSchedule(when)}`, 'ok', exe)
  return status()
}

/** Profile id → the time it's switched to every day ("HH:MM"), from the timers Simple Manager wrote. */
export async function profileSchedules(): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const f of await fs.readdir(unitDir()).catch(() => [] as string[])) {
    const p = /^simple-manager-profile-([a-z0-9-]{1,40})\.timer$/.exec(f)?.[1]
    const time = p ? profileTimeOf(await fs.readFile(path.join(unitDir(), f), 'utf8').catch(() => '')) : null
    if (p && time) out[p] = time
  }
  return out
}

/** Switch to a profile every day at `time` ("HH:MM"), or stop (null). */
export async function setProfileSchedule(profile: unknown, time: unknown): Promise<Record<string, string>> {
  if (typeof profile !== 'string' || !PROFILE_ID.test(profile) || !(time === null || (typeof time === 'string' && TIME.test(time)))) throw new Error('Invalid request')
  if (process.platform !== 'linux') throw new Error('Scheduling requires Linux and systemd.')
  const timer = `${profileUnit(profile)}.timer`
  if (time === null) {
    await systemctl(['disable', '--now', timer])
    for (const ext of ['timer', 'service']) await fs.rm(path.join(unitDir(), `${profileUnit(profile)}.${ext}`), { force: true })
    await systemctl(['daemon-reload'])
    activity.record('desktop', 'Stopped switching to a desktop profile on a schedule', 'ok', profile)
    return profileSchedules()
  }
  const exe = currentExe()
  if (!exe) throw new Error('This is a development build, or its path can’t be put in a timer, so nothing was scheduled.')
  await fs.mkdir(unitDir(), { recursive: true })
  await atomicWrite(path.join(unitDir(), `${profileUnit(profile)}.service`), profileService(profile, exe), 0o644)
  await atomicWrite(path.join(unitDir(), timer), profileTimer(time), 0o644)
  await systemctl(['daemon-reload'])
  const r = await systemctl(['enable', '--now', timer])
  await systemctl(['restart', timer])
  if (!r || r.code !== 0) {
    activity.record('desktop', 'Switch to a desktop profile on a schedule', 'failed', r?.stderr.trim() || 'systemctl isn’t available')
    throw new Error(`systemd refused: ${r?.stderr.trim() || 'systemctl isn’t available'}`)
  }
  activity.record('desktop', `Switch to a desktop profile every day at ${time}`, 'ok', profile)
  return profileSchedules()
}

/** A scheduled switch: Try, then Keep, as from the page (each setting checked by the sidecar). */
export async function runProfile(profile: string): Promise<{ ok: boolean; summary: string }> {
  const desktop = await import('./desktop')
  const tried = await desktop.change({ op: 'preview', profile }).catch((e: Error) => ({ ok: false as const, message: e.message }))
  const kept = tried.ok ? await desktop.change({ op: 'keep' }).catch((e: Error) => ({ ok: false as const, message: e.message })) : tried
  const summary = kept.ok ? `Switched to the desktop profile ${profile}${tried.ok && tried.problems.length ? `; not changed: ${tried.problems.join('; ')}` : ''}` : `Couldn’t switch to the desktop profile ${profile}: ${kept.message}`
  activity.record('desktop', 'Scheduled desktop profile', kept.ok ? 'ok' : 'failed', summary)
  if (!kept.ok) notify('Simple Manager: desktop profile', summary)
  return { ok: kept.ok, summary }
}

// ---------- Running a task ----------

let shown: Notification | null = null
function notify(title: string, body: string): void {
  if (!Notification.isSupported()) return
  shown = new Notification({ title, body })
  shown.show()
}

/** After a scheduled run that showed a notification: a click on it (within 10 minutes; the task's process waits that
 * long) opens Simple Manager at Automation, where the findings and their fixes are. Started in a scope of its own: the
 * task's service ends when this process does, and systemd stops everything left in it. */
export function waitForClick(ms = 10 * 60_000): Promise<void> {
  const n = shown
  const exe = currentExe()
  if (!n || !exe) return Promise.resolve()
  return new Promise((done) => {
    const timer = setTimeout(done, ms)
    n.on('close', () => {
      clearTimeout(timer)
      done()
    })
    n.on('click', () => {
      clearTimeout(timer)
      const p = spawn('systemd-run', ['--user', '--scope', '--collect', '--quiet', '--', exe, '--show', 'automation'], { detached: true, stdio: 'ignore' })
      p.on('error', () => undefined)
      p.unref()
      setTimeout(done, 2000) // systemd-run has moved it to its scope by then
    })
  })
}

/** `--show automation`: the page to open (only Automation, from a scheduled run's notification). */
export const showArg = (argv: string[]): 'automation' | null => (argv[argv.indexOf('--show') + 1] === 'automation' && argv.includes('--show') ? 'automation' : null)

/** Runs one task. `quiet`: from the page, where the answer is shown and no notification is wanted. */
export async function runTask(id: unknown, quiet = false): Promise<{ ok: boolean; summary: string }> {
  if (!isTask(id)) throw new Error('Invalid request')
  const title = TASKS.find((t) => t.id === id)!.title
  let ok = true
  let summary: string
  let ids: string[] = []
  let items: Recommendation[] = []
  let body = ''
  try {
    if (id === 'malware') {
      const scan = await malware.runQuick()
      ok = scan.phase === 'completed' && scan.reported !== null
      const stale = !scan.engine.built || Date.now() - scan.engine.built > 7 * 86400000
      summary = `${scan.phase} · ${scan.files} files · ${scan.reported ?? 'unverified'} alerts · ${scan.skipped + scan.skippedTargets.length} reported skips · ${scan.errors} errors`
      if (stale) summary += ' · check definition age'
      if (scan.warnings) summary += ' · engine diagnostics'
      if (!ok || scan.reported || stale || scan.warnings) body = summary
      if (body) items = [{ id: 'malware:last', area: 'security', severity: scan.reported ? 'high' : 'medium', title: scan.reported ? 'The quick scan reported files to look at' : stale ? 'The malware definitions are old' : 'The quick scan didn’t finish cleanly', detail: `${summary}. ${scan.reported ? 'Don’t open the flagged files. Malware Scanner shows each one and what to do with it.' : stale ? 'Update the definitions (freshclam, or your system’s updates), then scan again.' : 'Malware Scanner shows what was skipped and why; scan again from there.'}`, goto: { section: 'malware', label: 'Open Malware Scanner' }, fix: null }]
    } else if (id === 'security') {
      const r = await security.report()
      const worth = r.findings.filter((f) => f.severity === 'critical' || f.severity === 'serious')
      ids = worth.map((f) => f.key)
      items = checkup.fromSecurity(worth, [])
      summary = worth.length ? `${worth.length} serious problem${worth.length === 1 ? '' : 's'}: ${worth.slice(0, 3).map((f) => f.title).join('; ')}${worth.length > 3 ? '…' : ''}` : `No serious problems (${r.findings.length} finding${r.findings.length === 1 ? '' : 's'} in all)`
      body = summary
    } else if (id === 'cleanup') {
      const scan = await storage.scanHome()
      if (!scan.ok) throw new Error(scan.message)
      const list = (await storage.items()).filter((i) => i.class !== 'review' && !i.blockedBy)
      const total = list.reduce((a, i) => a + i.bytes, 0)
      const mb = (n: number) => `${Math.round(n / 1024 ** 2).toLocaleString()} MB`
      if ((await getSettings()).autoCleanup && list.length) {
        const r = await storage.clean(list.map((i) => ({ id: i.id, stamp: i.stamp })))
        if (!r.ok) throw new Error(r.message)
        const moved = r.run.items.filter((i) => i.ok)
        summary = `Safe maintenance: ${storage.cleanSummary(r.run)} (${mb(moved.reduce((a, i) => a + i.bytes, 0))} by the scan's estimate)`
        ok = moved.length === r.run.items.length
      } else {
        summary = list.length ? `${mb(total)} of caches and leftovers can go: review them in Storage & Cleanup` : 'Nothing to clean up'
        items = checkup.fromCleanup(list)
      }
      // Worth telling once it reaches 500 MB, and again only when what can go changes
      ids = total >= 500 * 1024 ** 2 ? [`${Math.round(total / 1024 ** 3)}`] : []
      body = summary
    } else if (id === 'checkup') {
      const r = await checkup.run()
      const worth = r.items.filter((i) => i.severity === 'critical' || i.severity === 'high' || i.severity === 'medium')
      ids = worth.map((i) => i.id)
      items = worth
      summary = worth.length ? `${worth.length} thing${worth.length === 1 ? '' : 's'} need${worth.length === 1 ? 's' : ''} attention: ${worth.slice(0, 3).map((i) => i.title).join('; ')}${worth.length > 3 ? '…' : ''}` : 'Nothing needs attention'
      body = summary
    } else {
      const l = await updates.list(true, false)
      if (!l.ok) throw new Error(l.message)
      const waiting = l.value.items.filter((i) => !i.skipped)
      ids = waiting.map((i) => i.id)
      const sec = waiting.filter((i) => i.security === 'yes').length
      items = checkup.fromUpdates(l.value)
      // A refresh the system won't allow from a timer (it asks for a password) is reported here, never answered
      const partly = l.value.problems.length ? ` (${l.value.problems.length} source${l.value.problems.length === 1 ? '' : 's'} couldn’t be checked: ${l.value.problems[0].slice(0, 120)})` : ''
      summary = (waiting.length ? `${waiting.length} update${waiting.length === 1 ? ' is' : 's are'} waiting${sec ? `, ${sec} for security` : ''}` : l.value.checked.length ? 'No updates are waiting' : 'No source could be checked') + partly
      body = summary
    }
  } catch (e) {
    ok = false
    summary = id === 'malware' ? 'Quick scan unavailable. Check ClamAV, access to scan locations and running scans.' : `Couldn’t run: ${(e as Error).message}`
    if (id === 'malware') body = summary
  }
  const before = await lasts()
  const fresh = ids.filter((x) => !before[id]?.ids.includes(x))
  await atomicWrite(lastFile(), JSON.stringify({ ...before, [id]: { at: Date.now(), ok, summary, ids, items } }, null, 2))
  activity.record('automation', `${title}${quiet ? '' : ' (scheduled)'}`, ok ? 'ok' : 'failed', summary)
  if (!quiet && (id === 'malware' ? body : ok && fresh.length)) notify(`Simple Manager: ${title}`, body)
  return { ok, summary }
}

/** `--task <id>` on the command line: run it with no window, then quit. null when the arguments name no task. */
export function taskArg(argv: string[]): { id: TaskId } | { profile: string } | 'invalid' | null {
  const i = argv.indexOf('--task')
  if (i < 0) return null
  const p = /^profile:([a-z0-9-]{1,40})$/.exec(argv[i + 1] ?? '')?.[1]
  return p ? { profile: p } : isTask(argv[i + 1]) ? { id: argv[i + 1] as TaskId } : 'invalid'
}
