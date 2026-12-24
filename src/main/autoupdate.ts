// Runs automatic app updates (spec §10) while Simple Manager is open; background runs come with Automation (M8). The
// rules are in shared/autoupdate.ts. Nothing is closed or restarted, and every run is recorded in history.
import { Notification, powerMonitor, type BrowserWindow } from 'electron'
import { notNowBecause, waitsBecause } from '../shared/autoupdate'
import * as activity from './activity'
import { call } from './sidecar'
import { getSettings, setSettings } from './store'
import * as updates from './updates'

const EVERY = 6 * 3600_000
/** GitHub apps have no repository that announces new versions: looked at more often, without a full check. */
const GITHUB_EVERY = 3600_000
let githubAt = Date.now()
const told = new Set<string>()

async function metered(): Promise<boolean | null> {
  if (process.platform !== 'linux') return null
  return call<{ metered: boolean | null }>('system.metered', {}, 10_000).then((r) => r.metered, () => null)
}

export function notify(win: () => BrowserWindow | null, title: string, body: string): void {
  if (!Notification.isSupported()) return
  const n = new Notification({ title, body })
  n.on('click', () => {
    const w = win()
    if (w) (w.isMinimized() && w.restore(), w.show(), w.focus())
  })
  n.show()
}
const names = (xs: string[], n = 3) => (xs.length > n ? `${xs.slice(0, n).join(', ')} and ${xs.length - n} more` : xs.join(', '))
// Apps first: what people care about, and what history names first when many system packages also wait
const ORDER = ['custom', 'github', 'flatpak', 'tools', 'brew', 'winget', 'packagekit']

export async function runOnce(win: () => BrowserWindow | null): Promise<void> {
  const s = await getSettings()
  if (s.autoUpdates === 'off' || Date.now() - s.lastAutoRun < EVERY) return
  await setSettings({ lastAutoRun: Date.now() })
  const l = await updates.list(true, false)
  if (!l.ok) return activity.record('updates', 'Automatic updates', 'failed', `Couldn’t check: ${l.message}`)
  const offered = l.value.items.filter((i) => !i.skipped).sort((a, b) => ORDER.indexOf(a.source) - ORDER.indexOf(b.source))
  const installed: string[] = []
  const waiting = new Map<string, string[]>() // reason → names
  const wait = (name: string, why: string) => waiting.set(why.replace(/\.$/, ''), [...(waiting.get(why.replace(/\.$/, '')) ?? []), name])
  if (s.autoUpdates === 'install' && offered.length) {
    const notNow = notNowBecause(s, new Date(), { battery: powerMonitor.isOnBatteryPower(), idle: powerMonitor.getSystemIdleTime(), metered: await metered() })
    for (const i of offered) {
      const why = waitsBecause(i, s.autoExcept) ?? (notNow && `Not now: ${notNow}.`)
      if (why) {
        wait(i.name, why)
        continue
      }
      // Planned like any update; new access, a password, or anything blocked leaves it for you
      const p = await updates.plan([i.id])
      const g = p.ok ? p.value.groups[0] : null
      if (!p.ok || !g || g.blocked.length || g.access.length || g.needsPassword) {
        wait(i.name, !p.ok ? p.message : g?.access.length ? 'It asks for new access' : g?.needsPassword ? 'It needs your password' : (g?.blocked.join(' ') ?? ''))
        continue
      }
      const r = await updates.apply(p.value.token)
      if (r.outcomes.length && r.outcomes.every((o) => o.outcome === 'updated')) installed.push(i.name)
      else wait(i.name, `Not installed: ${r.outcomes.map((o) => o.message).join(' ') || (r.list.ok ? 'it is still offered' : r.list.message)}`)
    }
    if (notNow && !installed.length) await setSettings({ lastAutoRun: Date.now() - EVERY + 30 * 60_000 }) // try again in half an hour
    const why = [...waiting].map(([reason, who]) => `${reason}: ${names(who, 8)}.`)
    activity.record('updates', 'Automatic updates', 'ok', [installed.length ? `Installed: ${installed.join(', ')}.` : 'Nothing installed.', why.length ? `Waiting for you. ${why.join(' ')}` : ''].join(' ').trim())
  }
  const fresh = offered.filter((i) => !installed.includes(i.name) && !told.has(i.id))
  fresh.forEach((i) => told.add(i.id))
  if (installed.length) notify(win, 'Updates installed', `${names(installed)}. ${fresh.length ? `${fresh.length} more wait for you under Updates.` : ''}`.trim())
  else if (fresh.length) notify(win, fresh.length === 1 ? 'An update is available' : `${fresh.length} updates are available`, `${names(fresh.map((i) => i.name))}. Review them under Updates.`)
}

/** New GitHub releases since the last list: told about, and there when you open Updates. */
export async function githubOnce(win: () => BrowserWindow | null): Promise<void> {
  if ((await getSettings()).autoUpdates === 'off' || Date.now() - githubAt < GITHUB_EVERY) return
  githubAt = Date.now()
  const fresh = (await updates.listGithub()).filter((i) => !told.has(i.id))
  fresh.forEach((i) => told.add(i.id))
  if (fresh.length) notify(win, fresh.length === 1 ? 'An update is available' : `${fresh.length} updates are available`, `${names(fresh.map((i) => `${i.name} ${i.available}`))}. Review ${fresh.length === 1 ? 'it' : 'them'} under Updates.`)
}

/** Checks shortly after start, then every quarter of an hour whether a run is due (every six hours). */
export function start(win: () => BrowserWindow | null): void {
  const tick = () => void runOnce(win).then(() => githubOnce(win)).catch((e: Error) => activity.record('updates', 'Automatic updates', 'failed', e.message))
  const delay = Number(process.env.SM_AUTO_DELAY_MS) || 5 * 60_000
  setTimeout(() => {
    tick()
    setInterval(tick, Math.min(delay * 3, 15 * 60_000)).unref()
  }, delay).unref()
}
