// Pure parsing for platform detection: no I/O, so every rule here has a unit test (tests/unit/parse.test.ts).
import type { InstallKind } from '../../shared/ipc-types'

/** os-release(5): KEY=value lines, values optionally quoted with shell-style escapes. */
export function parseOsRelease(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim())
    if (!m) continue
    let v = m[2]
    const q = v[0]
    if ((q === '"' || q === "'") && v.endsWith(q) && v.length >= 2) {
      v = v.slice(1, -1)
      if (q === '"') v = v.replace(/\\(["\\`$])/g, '$1')
    }
    out[m[1]] = v
  }
  return out
}

const IMMUTABLE_VARIANTS = new Set(['silverblue', 'kinoite', 'sericea', 'onyx', 'cosmic-atomic', 'sway-atomic', 'budgie-atomic', 'iot', 'coreos'])

export function isImmutable(rel: Record<string, string>, ostreeBooted: boolean): boolean {
  return ostreeBooted || IMMUTABLE_VARIANTS.has(rel.VARIANT_ID ?? '')
}

/** Windows 11 still reports NT 10.0; the build number tells them apart (11 starts at 22000). */
export function windowsName(release: string): { name: string; version: string } {
  const build = Number(release.split('.')[2] ?? 0)
  return { name: build >= 22000 ? 'Windows 11' : 'Windows 10', version: release }
}

export function desktopFromEnv(env: Record<string, string | undefined>): { environment: string | null; session: 'wayland' | 'x11' | null } {
  // XDG_CURRENT_DESKTOP is a colon list, most specific first ("ubuntu:GNOME", "KDE", "Hyprland").
  const raw = env.XDG_CURRENT_DESKTOP || env.XDG_SESSION_DESKTOP || env.DESKTOP_SESSION || ''
  const names = raw.split(':').filter(Boolean)
  const known: Record<string, string> = { gnome: 'GNOME', kde: 'KDE Plasma', 'x-cinnamon': 'Cinnamon', cinnamon: 'Cinnamon', xfce: 'XFCE', cosmic: 'COSMIC', hyprland: 'Hyprland', sway: 'Sway', mate: 'MATE', lxqt: 'LXQt', budgie: 'Budgie', pantheon: 'Pantheon' }
  let environment: string | null = null
  for (const n of names) {
    const k = known[n.toLowerCase()]
    if (k) {
      environment = k
      break
    }
  }
  if (!environment && names.length) environment = names[names.length - 1]
  const t = (env.XDG_SESSION_TYPE || '').toLowerCase()
  const session = t === 'wayland' || env.WAYLAND_DISPLAY ? 'wayland' : t === 'x11' || env.DISPLAY ? 'x11' : null
  return { environment, session }
}

/** /proc/mounts lines for the mount points people care about; octal escapes (\040 = space) decoded. */
export function parseMounts(text: string, wanted = ['/', '/home', '/boot', '/boot/efi', '/var']): { mount: string; type: string }[] {
  const out: { mount: string; type: string }[] = []
  for (const line of text.split('\n')) {
    const [, mnt, type] = line.split(' ')
    if (!mnt || !type) continue
    const mount = mnt.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)))
    if (wanted.includes(mount)) {
      const i = out.findIndex((m) => m.mount === mount)
      if (i >= 0) out.splice(i, 1) // later lines overmount earlier ones
      out.push({ mount, type })
    }
  }
  return out.sort((a, b) => wanted.indexOf(a.mount) - wanted.indexOf(b.mount))
}

export const ADMIN_GROUPS = { linux: ['wheel', 'sudo', 'admin'], macos: ['admin'] }

export function isAdminFromGroups(groups: string[], family: 'linux' | 'macos'): boolean {
  return groups.some((g) => ADMIN_GROUPS[family].includes(g))
}

/** `whoami /groups` lists BUILTIN\Administrators (S-1-5-32-544) for accounts that can elevate, even when UAC filters it. */
export const isWindowsAdmin = (whoamiGroups: string) => /S-1-5-32-544\b/.test(whoamiGroups)

/**
 * How this copy was installed, which decides whether it may use privileged helpers (they must sit in a folder only an
 * administrator can change). `owner` is the package that owns the executable (rpm -qf / dpkg -S / pacman -Qo), if any.
 */
export function installKind(a: {
  packaged: boolean
  platform: NodeJS.Platform
  execPath: string
  appImage?: string
  owner?: 'rpm' | 'deb' | 'pacman' | null
  programFiles?: string[]
}): InstallKind {
  if (!a.packaged) return 'development'
  if (a.platform === 'linux') {
    if (a.appImage) return 'appimage'
    if (a.owner) return a.owner
    return 'portable'
  }
  if (a.platform === 'win32') {
    const p = a.execPath.toLowerCase()
    return (a.programFiles ?? []).some((d) => d && p.startsWith(d.toLowerCase().replace(/[\\/]*$/, '\\'))) ? 'windows-machine' : 'windows-user'
  }
  if (a.platform === 'darwin') return a.execPath.startsWith('/Applications/') ? 'mac-app' : 'portable'
  return 'unknown'
}

/** The EFI SecureBoot variable: 4 attribute bytes, then one data byte (1 = on). */
export function secureBootFromEfivar(bytes: Uint8Array | null): boolean | null {
  if (!bytes || bytes.length < 5) return null
  return bytes[4] === 1
}

/** `firewall-cmd`-free check of `/etc/ufw/ufw.conf`: ENABLED=yes means ufw loads its rules at boot. */
export const ufwEnabled = (conf: string) => /^\s*ENABLED\s*=\s*yes\s*$/m.test(conf)

/** `netsh advfirewall show allprofiles state`: on only if every profile reports ON. */
export function windowsFirewallOn(netsh: string): boolean | null {
  const states = [...netsh.matchAll(/^State\s+(ON|OFF)\s*$/gim)].map((m) => m[1].toUpperCase())
  return states.length ? states.every((s) => s === 'ON') : null
}

/** socketfilterfw --getglobalstate: "Firewall is enabled. (State = 1)" or 2 (block all). */
export function macFirewallOn(out: string): boolean | null {
  const m = /State = (\d)/.exec(out)
  return m ? m[1] !== '0' : null
}

/** /proc/meminfo values are in kB. */
export function memAvailable(meminfo: string): number | null {
  const m = /^MemAvailable:\s+(\d+) kB$/m.exec(meminfo)
  return m ? Number(m[1]) * 1024 : null
}
