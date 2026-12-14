// Privacy (spec §18): GNOME's own privacy switches, what the desktop portal let apps use, problem reporting and what
// this computer shows the local network. Reading asks for nothing; the switches are your own settings, so changing them
// asks for nothing either, and each can be restored.
import type { PrivacyName, PrivacyStatus, SecurityOutcome } from '../shared/ipc-types'
import * as activity from './activity'
import * as changes from './changes'
import { detect } from './platform/detect'
import { runTool } from './exec'
import { call } from './sidecar'

/** Each switch: its GNOME setting, whether "true" there means off (disable-…), and what turning it off or on is called. */
const SWITCHES: Record<PrivacyName, { gs: changes.GsName; inverted: boolean; off: string; on: string }> = {
  camera: { gs: 'disable-camera', inverted: true, off: 'Turn off the camera for apps', on: 'Let apps ask for the camera' },
  microphone: { gs: 'disable-microphone', inverted: true, off: 'Turn off the microphone for apps', on: 'Let apps ask for the microphone' },
  location: { gs: 'location', inverted: false, off: 'Turn off location services', on: 'Turn on location services' },
  'recent-files': { gs: 'remember-recent-files', inverted: false, off: 'Stop remembering recently used files', on: 'Remember recently used files' },
  'app-usage': { gs: 'remember-app-usage', inverted: false, off: 'Stop remembering which apps you use', on: 'Remember which apps you use' }
}
const NAMES = Object.keys(SWITCHES) as PrivacyName[]
const SHARING = { files: 'gnome-user-share-webdav', media: 'rygel', screen: 'gnome-remote-desktop' } as const

const gs = async (schema: string, key: string) => {
  const r = await runTool('gsettings', ['get', schema, key], { timeoutMs: 5000 })
  return r?.code === 0 ? r.stdout.trim() : null
}
const bool = (v: string | null) => (v === 'true' ? true : v === 'false' ? false : null)

async function read(name: PrivacyName): Promise<boolean | null> {
  const [schema, key] = changes.GS[SWITCHES[name].gs]
  const v = bool(await gs(schema, key))
  return v === null ? null : SWITCHES[name].inverted ? !v : v
}

/** The portal's answers: yes or no for devices and background, an accuracy (NONE = refused) for location. */
export function toApps(raw: unknown): PrivacyStatus['apps'] {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const kind = (k: string) => {
    const v = r[k]
    if (!v || typeof v !== 'object') return null
    return Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => Array.isArray(x) && typeof x[0] === 'string')
      .map(([app, x]) => ({ app: app.slice(0, 200), allowed: !['no', 'NONE'].includes((x as string[])[0]) }))
      .sort((a, b) => a.app.localeCompare(b.app))
  }
  return { camera: kind('camera'), microphone: kind('microphone'), location: kind('location'), background: kind('background') }
}

export async function status(): Promise<PrivacyStatus> {
  const info = await detect()
  const linux = info.os.family === 'linux'
  const gnome = linux && /gnome/i.test(info.desktop.environment ?? '')
  const notChecked = linux
    ? ['browser privacy settings', 'online accounts and cloud sync', 'search history', 'screen recording permissions', 'Fedora’s weekly anonymous count of systems (countme)', 'what individual apps send']
    : ['telemetry and diagnostic data', 'advertising ID', 'camera, microphone and location permissions', 'background apps', 'network discovery and file sharing']
  if (!linux) return { switches: null, apps: null, reports: { gnome: null, abrt: null }, discovery: { avahi: null, sharing: null }, unavailable: 'Privacy settings are read on Linux only so far.', changes: [], notChecked }
  const [switches, apps, reportsGnome, abrt, avahi, sharing] = await Promise.all([
    gnome ? Promise.all(NAMES.map(async (n) => [n, await read(n)] as const)).then((e) => Object.fromEntries(e) as Record<PrivacyName, boolean | null>) : null,
    call('privacy.permissions', {}, 10_000).then(toApps, () => null),
    gnome ? gs('org.gnome.desktop.privacy', 'report-technical-problems').then(bool) : null,
    runTool('abrt-auto-reporting', [], { timeoutMs: 5000 }).then((r) => (r?.code === 0 ? (r.stdout.trim() === 'enabled' ? true : r.stdout.trim() === 'disabled' ? false : null) : null)),
    runTool('systemctl', ['is-active', 'avahi-daemon.service'], { timeoutMs: 5000 }).then((r) => (r ? r.stdout.trim() === 'active' : null)),
    gnome
      ? Promise.all(
          Object.entries(SHARING).map(async ([k, s]) => {
            const v = await gs(`org.gnome.settings-daemon.plugins.sharing.service:/org/gnome/settings-daemon/plugins/sharing/${s}/`, 'enabled-connections')
            return [k, v === null ? null : (v.match(/'[^']*'/g) ?? []).length] as const
          })
        ).then((e) => Object.fromEntries(e) as Record<keyof typeof SHARING, number | null>)
      : null
  ])
  return {
    switches,
    apps,
    reports: { gnome: reportsGnome, abrt },
    discovery: { avahi, sharing },
    unavailable: gnome ? null : 'The switches here are GNOME’s; this desktop has its own privacy settings.',
    changes: await changes.list(),
    notChecked
  }
}

const refuse = (message: string): SecurityOutcome => ({ ok: false, cancelled: false, message })

/** Turns one of GNOME's privacy switches off or on; restored from "Changes made here". */
export async function set(req: unknown): Promise<SecurityOutcome> {
  const { name, on } = (req ?? {}) as { name?: unknown; on?: unknown }
  if (typeof name !== 'string' || !NAMES.includes(name as PrivacyName) || typeof on !== 'boolean') return refuse('That isn’t a change Simple Manager makes.')
  const s = SWITCHES[name as PrivacyName]
  const info = await detect()
  if (info.os.family !== 'linux' || !/gnome/i.test(info.desktop.environment ?? '')) return refuse('The switches here are GNOME’s; this desktop has its own privacy settings.')
  const [schema, key] = changes.GS[s.gs]
  const label = on ? s.on : s.off
  const before = await gs(schema, key)
  if (bool(before) === null) return refuse('GNOME’s current setting couldn’t be read, so it couldn’t be restored later. Nothing changed.')
  const value = String(s.inverted ? !on : on)
  if (before === value) return { ok: true, value: null }
  try {
    await changes.setGs(s.gs, value)
  } catch (e) {
    activity.record('privacy', label, changes.outcome(e), (e as Error).message)
    return changes.failed(e)
  }
  activity.record('privacy', label, 'ok', `GNOME’s ${key} is now ${value}.`)
  const c = await changes.record({ module: 'privacy', key: `privacy:${name}`, title: 'Privacy', label }, { kind: 'gsettings', name: s.gs, value: before! })
  return { ok: true, value: c }
}
