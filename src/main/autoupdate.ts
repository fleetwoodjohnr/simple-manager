// Runs automatic app updates (spec §10) while Simple Manager is open; background runs come with Automation (M8). The
// rules are in shared/autoupdate.ts. Nothing is closed or restarted, and every run is recorded in history.
import { Notification, powerMonitor, type BrowserWindow } from 'electron'
import { notNowBecause, waitsBecause } from '../shared/autoupdate'
import * as activity from './activity'
import { call } from './sidecar'
import { getSettings, setSettings } from './store'
import * as updates from './updates'

const EVERY = 6 * 3600_000
const told = new Set<string>()

async function metered(): Promise<boolean | null> {
  if (process.platform !== 'linux') return null
  return call<{ metered: boolean | null }>('system.metered', {}, 10_000).then((r) => r.metered, () => null)
}

function notify(win: () => BrowserWindow | null, title: string, body: string): void {
  if (!Notification.isSupported()) return
  const n = new Notification({ title, body })
  n.on('click', () => {
    const w = win()
    if (w) (w.isMinimized() && w.restore(), w.show(), w.focus())
  })
  n.show()
}
const names = (xs: string[]) => (xs.length > 3 ? `${xs.slice(0, 3).join(', ')} and ${xs.length - 3} more` : xs.join(', '))

export async function runOnce(win: () => BrowserWindow | null): Promise<void> {
  const s = await getSettings()
  if (s.autoUpdates === 'off' || Date.now() - s.lastAutoRun < EVERY) return
  await setSettings({ lastAutoRun: Date.now() })
  const l = await updates.list(true, false)
  if (!l.ok) return activity.record('updates', 'Automatic updates', 'failed', `Couldn’t check: ${l.message}`)
  const offered = l.value.items.filter((i) => !i.skipped)
  const installed: string[] = []
  const waiting: string[] = []
  if (s.autoUpdates === 'install' && offered.length) {
    const notNow = notNowBecause(s, new Date(), { battery: powerMonitor.isOnBatteryPower(), idle: powerMonitor.getSystemIdleTime(), metered: await metered() })
    for (const i of offered) {
      const why = waitsBecause(i, s.autoExcept) ?? (notNow && `Not now: ${notNow}.`)
      if (why) {
        waiting.push(`${i.name} (${why.replace(/\.$/, '')})`)
        continue
      }
      // Planned like any update; new access, a password, or anything blocked leaves it for you
      const p = await updates.plan([i.id])
      const g = p.ok ? p.value.groups[0] : null
      if (!p.ok || !g || g.blocked.length || g.access.length || g.needsPassword) {
        waiting.push(`${i.name} (${!p.ok ? p.message : g?.access.length ? 'it asks for new access' : g?.needsPassword ? 'it needs your password' : (g?.blocked.join(' ') ?? '')})`)
        continue
      }
      const r = await updates.apply(p.value.token)
      if (r.outcomes.length && r.outcomes.every((o) => o.outcome === 'updated')) installed.push(i.name)
      else waiting.push(`${i.name} (${r.outcomes.map((o) => o.message).join(' ') || (r.list.ok ? 'not installed' : r.list.message)})`)
    }
    if (notNow && !installed.length) await setSettings({ lastAutoRun: Date.now() - EVERY + 30 * 60_000 }) // try again in half an hour
    activity.record('updates', 'Automatic updates', 'ok', [installed.length ? `Installed: ${installed.join(', ')}.` : 'Nothing installed.', waiting.length ? `Waiting for you: ${waiting.join('; ')}.` : ''].join(' ').trim())
  }
  const fresh = offered.filter((i) => !installed.includes(i.name) && !told.has(i.id))
  fresh.forEach((i) => told.add(i.id))
  if (installed.length) notify(win, 'Updates installed', `${names(installed)}. ${fresh.length ? `${fresh.length} more wait for you under Updates.` : ''}`.trim())
  else if (fresh.length) notify(win, fresh.length === 1 ? 'An update is available' : `${fresh.length} updates are available`, `${names(fresh.map((i) => i.name))}. Review them under Updates.`)
}

/** Checks shortly after start, then every quarter of an hour whether a run is due (every six hours). */
export function start(win: () => BrowserWindow | null): void {
  const tick = () => void runOnce(win).catch((e: Error) => activity.record('updates', 'Automatic updates', 'failed', e.message))
  const delay = Number(process.env.SM_AUTO_DELAY_MS) || 5 * 60_000
  setTimeout(() => {
    tick()
    setInterval(tick, Math.min(delay * 3, 15 * 60_000)).unref()
  }, delay).unref()
}
