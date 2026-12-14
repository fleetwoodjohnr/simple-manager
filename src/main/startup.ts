// Startup & Services (spec §21): what starts when you sign in or the computer starts, with what each is for, what it
// costs and whether turning it off is appropriate. Read without a password. Changes are your own settings only, each
// undone from Changes made here:
//  - a login app is turned off the way the XDG autostart spec provides: an entry in your autostart folder with
//    Hidden=true (a copy of a system entry, or your own entry with Hidden=true added);
//  - a service you installed for yourself (its unit file in your own systemd folder) is disabled with
//    `systemctl --user disable`, which takes effect at the next sign-in.
// System services, the desktop's own login programs and anything not recognised are review-only.
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LoginApp, SecurityOutcome, StartupStatus, UnitInfo } from '../shared/ipc-types'
import * as activity from './activity'
import * as changes from './changes'
import { runTool } from './exec'
import { detect } from './platform/detect'

const read = (f: string) => fs.readFile(f, 'utf8').catch(() => null)

export const configHome = () => process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
const dataHome = () => process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share')
const systemDirs = () => (process.env.XDG_CONFIG_DIRS || '/etc/xdg').split(':').filter((d) => path.isAbsolute(d)).map((d) => path.join(d, 'autostart'))
const userDir = () => path.join(configHome(), 'autostart')
/** An autostart entry's file name: what the spec matches user and system entries by. */
export const ENTRY = /^[A-Za-z0-9][A-Za-z0-9 _.+@-]{0,200}\.desktop$/

/** The [Desktop Entry] group's unlocalised keys. */
export function parseDesktop(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  let inEntry = false
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (t.startsWith('[')) {
      inEntry = t === '[Desktop Entry]'
      continue
    }
    const m = inEntry && t.match(/^([A-Za-z0-9-]+)\s*=\s*(.*)$/)
    if (m && !(m[1] in out)) out[m[1]] = m[2]
  }
  return out
}

/** The desktop's own login programs, and why each stays on. */
const DESKTOP_PART: [RegExp, string][] = [
  [/^(gnome-keyring|gcr-|polkit|kwalletd)/i, 'Unlocks your saved passwords and keys, and asks for your password when an app needs administrator rights.'],
  [/^(at-spi|orca)/i, 'Accessibility: screen readers and other assistive technology rely on it.'],
  [/^(org\.gnome\.SettingsDaemon|gsd-|xdg-user-dirs|user-dirs-update|gnome-initial-setup|ibus|xapp-sn-watcher|xembedsniproxy|org\.kde\.|kde|plasma|pulseaudio|pipewire)/i, 'Part of your desktop: settings, input methods, sound, your standard folders or the panel.'],
  [/^(localsearch|tracker)/i, 'The desktop’s file search: Files and the Activities search use it.'],
  [/^(spice-vdagent|vboxclient|vmware-user)/i, 'Guest tools for when this system runs in a virtual machine; elsewhere they exit at once.'],
  [/^sealertauto/i, 'Tells you when SELinux blocks something, so a security problem isn’t silent.'],
  [/^snap-userd/i, 'Starts the snap apps you set to start at sign-in.'],
  [/^geoclue/i, 'Lets the desktop ask you before an app learns your location.']
]

/** Whether an entry starts in this desktop, by the spec's keys and GNOME's own. */
export function startsIn(e: Record<string, string>, desktops: string[]): boolean {
  const list = (k: string) => (e[k] ?? '').split(';').filter(Boolean)
  if (e.Hidden === 'true' || e['X-GNOME-Autostart-enabled'] === 'false') return false
  if (list('OnlyShowIn').length && !list('OnlyShowIn').some((d) => desktops.includes(d))) return false
  return !list('NotShowIn').some((d) => desktops.includes(d))
}

/** TryExec: the entry is skipped when its program isn't installed. */
async function tryExecOk(t: string | undefined): Promise<boolean> {
  if (!t) return true
  const paths = path.isAbsolute(t) ? [t] : ['/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', path.join(os.homedir(), '.local', 'bin')].map((d) => path.join(d, t))
  for (const p of paths) if (await fs.access(p).then(() => true, () => false)) return true
  return false
}

/** GNOME's start conditions: "GSettings schema key" (starts while the key is true), "if-exists"/"unless-exists" a file
 * in your config folder. Anything else: assumed to start. */
async function conditionOk(c: string | undefined): Promise<boolean> {
  const f = (c ?? '').trim().split(/\s+/)
  if (f[0] === 'GSettings' && f.length === 3 && /^[\w.-]+$/.test(f[1]) && /^[\w-]+$/.test(f[2])) {
    const r = await runTool('gsettings', ['get', f[1], f[2]], { timeoutMs: 5000 })
    return r?.code === 0 ? r.stdout.trim() === 'true' : true
  }
  if ((f[0] === 'if-exists' || f[0] === 'unless-exists') && f[1] && !f[1].includes('..')) {
    const there = await fs.access(path.join(configHome(), f[1])).then(() => true, () => false)
    return f[0] === 'if-exists' ? there : !there
  }
  return true
}

async function appIds(): Promise<Set<string>> {
  const dirs = [path.join(dataHome(), 'applications'), path.join(dataHome(), 'flatpak', 'exports', 'share', 'applications'), '/var/lib/flatpak/exports/share/applications', ...(process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').map((d) => path.join(d, 'applications'))]
  const ids = new Set<string>()
  for (const d of dirs) for (const f of await fs.readdir(d).catch(() => [] as string[])) ids.add(f)
  return ids
}

async function loginApps(desktops: string[]): Promise<LoginApp[]> {
  const entries = new Map<string, { file: string; scope: 'user' | 'system'; e: Record<string, string>; system: Record<string, string> | null }>()
  for (const d of systemDirs().reverse()) // the first folder in XDG_CONFIG_DIRS wins
    for (const f of (await fs.readdir(d).catch(() => [] as string[])).filter((f) => ENTRY.test(f))) {
      const t = await read(path.join(d, f))
      if (t) entries.set(f, { file: path.join(d, f), scope: 'system', e: parseDesktop(t), system: parseDesktop(t) })
    }
  for (const f of (await fs.readdir(userDir()).catch(() => [] as string[])).filter((f) => ENTRY.test(f))) {
    const t = await read(path.join(userDir(), f))
    if (t) entries.set(f, { file: path.join(userDir(), f), scope: 'user', e: parseDesktop(t), system: entries.get(f)?.system ?? null })
  }
  const apps = await appIds()
  const recorded = await changes.list()
  return Promise.all([...entries].map(async ([id, { file, scope, e, system }]) => {
    const base = system ?? e
    const on = startsIn(e, desktops) && (await tryExecOk(e.TryExec)) && (await conditionOk(e.AutostartCondition ?? e['X-GNOME-Autostart-Condition']))
    const part = system ? (DESKTOP_PART.find(([re]) => re.test(id))?.[1] ?? (base['X-GNOME-Autostart-Phase'] || base['X-GNOME-AutoRestart'] === 'true' ? 'Part of your desktop: it starts in an early phase of sign-in.' : null)) : null
    const known = scope === 'user' && !system ? 'yours' : apps.has(id) ? 'app' : null
    const verdict: LoginApp['verdict'] = part ? 'protected' : known ? 'can-turn-off' : 'review'
    return {
      id,
      name: (e.Name || base.Name || id.replace(/\.desktop$/, '')).slice(0, 120),
      comment: (e.Comment || base.Comment || '').slice(0, 300) || null,
      command: (e.Exec || base.Exec || '').slice(0, 400) || null,
      from: scope === 'user' ? (system ? 'Your autostart folder, over a system entry' : 'Your autostart folder') : 'System autostart folder',
      file,
      on,
      verdict,
      why:
        verdict === 'protected'
          ? `${part} Keep it on.`
          : verdict === 'review'
            ? 'Not an app Simple Manager recognises (it has no entry in the app menu), so it’s left for you to review rather than offered to turn off.'
            : known === 'yours'
              ? 'Added to your own autostart folder, by you or an app you set to start at sign-in. Turning it off only stops it starting by itself; the app still works.'
              : 'An app from your app menu. Turning it off only stops it starting at sign-in; you can still open it.',
      changedHere: recorded.some((c) => c.key === `autostart:${id}`)
    }
  }))
}

/** `systemctl show` output for several units: one block per unit. */
export function parseShow(text: string): Record<string, string>[] {
  return text
    .split(/\n\s*\n/)
    .map((b) => Object.fromEntries(b.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])))
    .filter((o) => o.Id)
}

/** What kinds of system service it is unwise to stop, by name. */
const SYSTEM_KIND: [RegExp, string][] = [
  [/^(NetworkManager|wpa_supplicant|iwd|systemd-(resolved|networkd)|ModemManager|avahi-daemon|nftables|firewalld|ufw|chronyd|systemd-timesyncd)/, 'Networking or the firewall: turning it off can cut your connection or expose this computer.'],
  [/^(auditd|selinux|apparmor|polkit|sssd|fprintd|systemd-homed|rtkit-daemon|accounts-daemon|gdm|sddm|lightdm|display-manager|systemd-logind)/, 'Security, sign-in or the display manager: turning it off can lock you out or weaken protection.'],
  [/^(dnf|packagekit|dnf5-automatic|unattended-upgrades|fwupd|flatpak|snapd|rpm-ostree|apt-daily)/, 'Updates: turning it off leaves security fixes uninstalled.'],
  [/^(bluetooth|cups|upower|udisks2|thermald|tuned|power-profiles-daemon|switcheroo-control|bolt|irqbalance|smartd|iio-sensor-proxy|low-memory-monitor|systemd-oomd|alsa|nvidia|lvm2|mdmonitor|multipathd|systemd-cryptsetup|blk-availability|zram)/, 'Hardware, power, storage or encryption: turning it off can stop a device working or a drive unlocking.'],
  [/^(systemd-|dbus|getty|rsyslog|abrt|sshd)/, 'A core part of the system.']
]
const kind = (unit: string) => SYSTEM_KIND.find(([re]) => re.test(unit))?.[1] ?? null

async function units(user: boolean): Promise<UnitInfo[] | null> {
  const flag = user ? ['--user'] : []
  const files = await runTool('systemctl', [...flag, 'list-unit-files', '--type=service,timer,socket', '--state=enabled,linked', '--no-legend', '--no-pager'], { timeoutMs: 10_000 })
  if (files?.code !== 0) return null
  const names = files.stdout
    .split('\n')
    .map((l) => l.trim().split(/\s+/)[0])
    .filter((n) => /^[A-Za-z0-9@._:\\-]+\.(service|timer|socket)$/.test(n) && !n.includes('@.'))
    .slice(0, 300)
  if (!names.length) return []
  const show = await runTool('systemctl', [...flag, 'show', '--no-pager', '-p', 'Id,Description,ActiveState,SubState,FragmentPath,UnitFileState,MemoryCurrent,WantedBy,TriggeredBy', '--', ...names], { timeoutMs: 15_000 })
  const props = parseShow(show?.stdout ?? '')
  // The package that installed each unit file, in one call (rpm; dpkg-query elsewhere).
  const paths = [...new Set(props.map((p) => p.FragmentPath).filter((p) => p?.startsWith('/usr/')))]
  const owners = new Map<string, string>()
  const rpm = paths.length ? await runTool('rpm', ['-qf', '--queryformat', '%{NAME}\\n', '--', ...paths], { timeoutMs: 10_000 }) : null
  if (rpm) rpm.stdout.split('\n').forEach((n, i) => paths[i] && n && !n.includes(' ') && owners.set(paths[i], n.trim()))
  else if (paths.length) {
    const dpkg = await runTool('dpkg-query', ['-S', '--', ...paths], { timeoutMs: 10_000 })
    for (const l of dpkg?.stdout.split('\n') ?? []) {
      const m = l.match(/^([^:,]+)(?::[^:]+)?: (\/.+)$/)
      if (m) owners.set(m[2], m[1])
    }
  }
  const home = os.homedir()
  const recorded = user ? await changes.list() : []
  return props.map((p) => {
    const mem = Number(p.MemoryCurrent)
    const own = user && !!p.FragmentPath && (p.FragmentPath.startsWith(path.join(configHome(), 'systemd') + '/') || p.FragmentPath.startsWith(path.join(dataHome(), 'systemd') + '/') || p.FragmentPath.startsWith(path.join(home, '.config', 'systemd') + '/'))
    const k = user ? null : kind(p.Id)
    return {
      unit: p.Id.slice(0, 200),
      description: (p.Description || '').slice(0, 300),
      state: `${p.ActiveState}${p.SubState && p.SubState !== p.ActiveState ? ` (${p.SubState})` : ''}`.slice(0, 60),
      trigger: p.TriggeredBy ? `started by ${p.TriggeredBy.split(' ')[0]}` : p.WantedBy ? `${user ? 'at sign-in' : 'at start-up'} (${p.WantedBy.split(' ')[0]})` : user ? 'at sign-in' : 'at start-up',
      memory: Number.isFinite(mem) && mem > 0 && mem < 2 ** 60 ? mem : null,
      package: p.FragmentPath ? (owners.get(p.FragmentPath) ?? null) : null,
      file: p.FragmentPath || null,
      verdict: own ? 'can-turn-off' : user ? 'review' : k ? 'protected' : 'review',
      why: own
        ? 'A service you installed for yourself (its file is in your own systemd folder). Disabling it stops it starting at your next sign-in; it keeps running until then.'
        : user
          ? 'Installed with the system or a package for every user. Left for you to review.'
          : (k ?? 'A system service Simple Manager doesn’t recognise. System services are review-only here: changing them needs administrator rights.'),
      changedHere: recorded.some((c) => c.key === `user-unit:${p.Id}`)
    }
  })
}

export function parseTimers(json: string): StartupStatus['timers'] {
  try {
    const rows = JSON.parse(json) as { unit?: unknown; activates?: unknown; next?: unknown; last?: unknown }[]
    return rows
      .filter((r) => typeof r.unit === 'string')
      .map((r) => ({ unit: String(r.unit).slice(0, 200), activates: typeof r.activates === 'string' ? r.activates.slice(0, 200) : null, next: typeof r.next === 'number' && r.next > 0 ? Math.round(r.next / 1000) : null, last: typeof r.last === 'number' && r.last > 0 ? Math.round(r.last / 1000) : null }))
  } catch {
    return []
  }
}

export async function status(): Promise<StartupStatus> {
  const info = await detect()
  if (info.os.family !== 'linux')
    return { unavailable: 'Startup items are read on Linux only so far.', boot: null, loginApps: [], userServices: null, systemServices: null, timers: [], userTimers: [], notChecked: ['login items', 'scheduled tasks', 'services'] }
  const desktops = (process.env.XDG_CURRENT_DESKTOP || info.desktop.environment || '').split(':').filter(Boolean)
  const [apps, userServices, systemServices, timers, userTimers, analyze, blame] = await Promise.all([
    loginApps(desktops),
    units(true),
    units(false),
    runTool('systemctl', ['list-timers', '--all', '-o', 'json', '--no-pager'], { timeoutMs: 10_000 }),
    runTool('systemctl', ['--user', 'list-timers', '--all', '-o', 'json', '--no-pager'], { timeoutMs: 10_000 }),
    runTool('systemd-analyze', ['time'], { timeoutMs: 10_000 }),
    runTool('systemd-analyze', ['blame', '--no-pager'], { timeoutMs: 10_000 })
  ])
  const took = new Map<string, number>()
  for (const l of blame?.stdout.split('\n') ?? []) {
    const m = l.trim().match(/^((?:\d+min )?[\d.]+m?s) (\S+)$/)
    if (!m) continue
    const [, t, unit] = m
    const min = Number(t.match(/(\d+)min/)?.[1] ?? 0)
    const s = t.replace(/^\d+min /, '')
    took.set(unit, Math.round((min * 60 + (s.endsWith('ms') ? Number(s.slice(0, -2)) / 1000 : Number(s.slice(0, -1)))) * 10) / 10)
  }
  return {
    unavailable: null,
    boot: analyze?.code === 0 ? (analyze.stdout.split('\n')[0].match(/= ([^\n]+?)\s*$/)?.[1] ?? null) : null,
    loginApps: apps.sort((a, b) => Number(b.on) - Number(a.on) || a.name.localeCompare(b.name)),
    userServices,
    systemServices: systemServices?.map((u) => ({ ...u, startSeconds: took.get(u.unit) ?? null })) ?? null,
    timers: timers?.code === 0 ? parseTimers(timers.stdout) : [],
    userTimers: userTimers?.code === 0 ? parseTimers(userTimers.stdout) : [],
    notChecked: ['each program’s processor and memory use at start-up', 'what each service depends on', 'delayed start (not offered yet)', 'system services’ changes (review-only: they need administrator rights)']
  }
}

// ---------- Changes ----------

/** The Hidden=true version of an entry, with its other lines kept. */
export function hidden(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const start = lines.findIndex((l) => l.trim() === '[Desktop Entry]')
  if (start < 0) return `[Desktop Entry]\nType=Application\nHidden=true\n`
  const end = lines.findIndex((l, i) => i > start && l.trim().startsWith('['))
  const group = lines.slice(start + 1, end < 0 ? undefined : end).filter((l) => !/^\s*Hidden\s*=/.test(l))
  return [...lines.slice(0, start + 1), 'Hidden=true', ...group, ...(end < 0 ? [] : lines.slice(end))].join('\n')
}

export async function turnOff(req: unknown): Promise<SecurityOutcome> {
  const r = req as { kind?: unknown; id?: unknown }
  const info = await detect()
  if (info.os.family !== 'linux') return { ok: false, cancelled: false, message: 'Not available on this system yet.' }
  if (r?.kind === 'login' && typeof r.id === 'string' && ENTRY.test(r.id)) {
    const desktops = (process.env.XDG_CURRENT_DESKTOP || info.desktop.environment || '').split(':').filter(Boolean)
    const app = (await loginApps(desktops)).find((a) => a.id === r.id)
    if (!app) return { ok: false, cancelled: false, message: 'That login app is no longer there.' }
    if (app.verdict !== 'can-turn-off') return { ok: false, cancelled: false, message: app.why }
    if (!app.on) return { ok: true, value: null }
    const file = path.join(userDir(), r.id)
    const st = await fs.lstat(file).catch(() => null)
    if (st && !st.isFile()) return { ok: false, cancelled: false, message: 'Its entry in your autostart folder isn’t a plain file, so it’s left alone.' }
    const original = st ? await read(file) : null
    const wrote = original !== null ? hidden(original) : `[Desktop Entry]\nType=Application\nName=${app.name.replace(/\n/g, ' ')}\nHidden=true\n`
    try {
      await fs.mkdir(userDir(), { recursive: true })
      await fs.writeFile(file, wrote, { mode: 0o644 })
    } catch (e) {
      activity.record('startup', 'Turn off a login app', 'failed', `${app.name}: ${(e as Error).message}`)
      return { ok: false, cancelled: false, message: (e as Error).message }
    }
    await changes.record({ module: 'startup', key: `autostart:${r.id}`, title: `${app.name} no longer starts at sign-in`, label: `Turn off a login app: ${app.name}` }, { kind: 'autostart', id: r.id, wrote, original })
    activity.record('startup', 'Turn off a login app', 'ok', `${app.name} (${r.id})`)
    return { ok: true, value: null }
  }
  if (r?.kind === 'user-unit' && typeof r.id === 'string' && changes.UNIT.test(r.id)) {
    const u = (await units(true))?.find((x) => x.unit === r.id)
    if (!u) return { ok: false, cancelled: false, message: 'That service is no longer enabled.' }
    if (u.verdict !== 'can-turn-off') return { ok: false, cancelled: false, message: u.why }
    const res = await runTool('systemctl', ['--user', 'disable', '--', r.id], { timeoutMs: 15_000 })
    if (res?.code !== 0) {
      activity.record('startup', 'Disable a service of yours', 'failed', `${r.id}: ${res?.stderr.trim() || 'systemctl isn’t available'}`)
      return { ok: false, cancelled: false, message: res?.stderr.trim() || 'systemctl isn’t available.' }
    }
    await changes.record({ module: 'startup', key: `user-unit:${r.id}`, title: `${r.id} no longer starts at sign-in`, label: `Disable a service of yours: ${r.id}` }, { kind: 'user-unit', unit: r.id })
    activity.record('startup', 'Disable a service of yours', 'ok', r.id)
    return { ok: true, value: null }
  }
  return { ok: false, cancelled: false, message: 'Nothing to turn off was given.' }
}

/** Undo for a login app: only if the file is still exactly what was written. */
export async function restoreAutostart(id: string, wrote: string, original: string | null): Promise<void> {
  const file = path.join(userDir(), id)
  const now = await read(file)
  if (now !== null && now !== wrote) throw new Error('Its entry in your autostart folder has changed since, so it’s left as it is.')
  if (original === null) await fs.rm(file, { force: true })
  else await fs.writeFile(file, original, { mode: 0o644 })
}
