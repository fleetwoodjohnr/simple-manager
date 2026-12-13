// Capability detection (spec §3): what this computer is and which mechanisms Simple Manager can use on it.
// Read-only and unprivileged. Anything that can't be read is reported as unknown (null), never guessed.
import { app } from 'electron'
import { promises as fs, statSync } from 'node:fs'
import os from 'node:os'
import type { SystemInfo, ToolInfo } from '../../shared/ipc-types'
import { anyTool, runTool, systemTool } from '../exec'
import * as p from './parse'

const read = (f: string) => fs.readFile(f, 'utf8').catch(() => null)
const exists = (f: string) =>
  fs.access(f).then(
    () => true,
    () => false
  )

const LINUX_PMS: [string, string][] = [
  ['dnf5', 'DNF5'],
  ['dnf', 'DNF'],
  ['apt-get', 'APT'],
  ['pacman', 'Pacman'],
  ['zypper', 'Zypper'],
  ['rpm-ostree', 'rpm-ostree'],
  ['flatpak', 'Flatpak'],
  ['snap', 'Snap']
]
const WINDOWS_PMS: [string, string][] = [
  ['winget', 'WinGet'],
  ['scoop', 'Scoop'],
  ['choco', 'Chocolatey']
]
const MAC_PMS: [string, string][] = [
  ['brew', 'Homebrew'],
  ['port', 'MacPorts'],
  ['mas', 'Mac App Store (mas)']
]
const DEV_TOOLS: [string, string][] = [
  ['pip3', 'pip'],
  ['pipx', 'pipx'],
  ['uv', 'uv'],
  ['npm', 'npm'],
  ['cargo', 'Cargo'],
  ['gem', 'RubyGems']
]

function tools(list: [string, string][]): ToolInfo[] {
  const out: ToolInfo[] = []
  for (const [id, label] of list) {
    const t = anyTool(id)
    if (t) out.push({ id, label, path: t.path, scope: t.scope })
  }
  // DNF5 is installed as both dnf5 and dnf on current Fedora: show one.
  return out.some((t) => t.id === 'dnf5') ? out.filter((t) => t.id !== 'dnf') : out
}

export const HELPER_PATH = '/usr/libexec/simple-manager/simple-manager-helper'

/** The helper may run as root only if nobody but root can change it. */
function helperTrusted(): boolean {
  try {
    const st = statSync(HELPER_PATH)
    return st.isFile() && st.uid === 0 && (st.mode & 0o022) === 0
  } catch {
    return false
  }
}

async function linuxOwner(execPath: string): Promise<'rpm' | 'deb' | 'pacman' | null> {
  if ((await runTool('rpm', ['-qf', '--', execPath]))?.code === 0) return 'rpm'
  if ((await runTool('dpkg-query', ['-S', '--', execPath]))?.code === 0) return 'deb'
  if ((await runTool('pacman', ['-Qqo', '--', execPath]))?.code === 0) return 'pacman'
  return null
}

async function linuxInfo(): Promise<Partial<SystemInfo>> {
  const rel = p.parseOsRelease((await read('/etc/os-release')) ?? (await read('/usr/lib/os-release')) ?? '')
  const [enforce, apparmor, efiSb, resolvLink, mounts, hwmon, power, tpm, groups] = await Promise.all([
    read('/sys/fs/selinux/enforce'),
    read('/sys/module/apparmor/parameters/enabled'),
    fs.readFile('/sys/firmware/efi/efivars/SecureBoot-8be4df61-93ca-11d2-aa0d-00e098032b8c').catch(() => null),
    fs.readlink('/etc/resolv.conf').catch(() => ''),
    read('/proc/mounts'),
    fs.readdir('/sys/class/hwmon').catch(() => []),
    fs.readdir('/sys/class/power_supply').catch(() => []),
    exists('/sys/class/tpm/tpm0'),
    runTool('id', ['-Gn'])
  ])
  const efi = await exists('/sys/firmware/efi')

  let firewall: SystemInfo['firewall'] = { backend: null, running: null }
  if (systemTool('firewall-cmd')) {
    const r = await runTool('systemctl', ['is-active', 'firewalld.service'])
    firewall = { backend: 'firewalld', running: r ? r.stdout.trim() === 'active' : null }
  } else if (systemTool('ufw')) {
    const conf = await read('/etc/ufw/ufw.conf')
    firewall = { backend: 'ufw', running: conf === null ? null : p.ufwEnabled(conf) }
  } else if (systemTool('nft')) {
    firewall = { backend: 'nftables', running: null } // listing the ruleset needs root: reported as unknown
  }

  const dns: SystemInfo['dns'] = {
    backend: resolvLink.includes('systemd/resolve') ? 'systemd-resolved' : systemTool('nmcli') ? 'networkmanager' : 'resolv.conf'
  }

  return {
    os: {
      family: 'linux',
      name: rel.PRETTY_NAME || rel.NAME || 'Linux',
      version: rel.VERSION_ID ?? '',
      kernel: os.release(),
      id: rel.ID ?? null,
      idLike: (rel.ID_LIKE ?? '').split(/\s+/).filter(Boolean),
      variant: rel.VARIANT_ID ?? null,
      immutable: p.isImmutable(rel, await exists('/run/ostree-booted'))
    },
    desktop: p.desktopFromEnv(process.env),
    packageManagers: tools(LINUX_PMS),
    firewall,
    dns,
    filesystems: mounts ? p.parseMounts(mounts) : [],
    hardware: { sensors: hwmon.length > 0, battery: power.some((n) => n.startsWith('BAT')), smartctl: !!systemTool('smartctl'), tpm },
    security: {
      selinux: enforce === null ? null : enforce.trim() === '1' ? 'enforcing' : 'permissive',
      apparmor: apparmor === null ? null : apparmor.trim() === 'Y',
      secureBoot: !efi ? 'unsupported' : p.secureBootFromEfivar(efiSb)
    },
    user: { name: os.userInfo().username, admin: groups?.code === 0 ? p.isAdminFromGroups(groups.stdout.trim().split(/\s+/), 'linux') : null }
  }
}

async function windowsInfo(): Promise<Partial<SystemInfo>> {
  const w = p.windowsName(os.release())
  const [fw, who] = await Promise.all([runTool('netsh', ['advfirewall', 'show', 'allprofiles', 'state']), runTool('whoami', ['/groups'])])
  return {
    os: { family: 'windows', name: w.name, version: w.version, kernel: os.release(), id: null, idLike: [], variant: null, immutable: false },
    desktop: { environment: 'Windows', session: null },
    packageManagers: tools(WINDOWS_PMS),
    firewall: { backend: 'windows', running: fw?.code === 0 ? p.windowsFirewallOn(fw.stdout) : null },
    dns: { backend: 'windows' },
    filesystems: [],
    hardware: { sensors: false, battery: false, smartctl: !!anyTool('smartctl'), tpm: null },
    security: { selinux: null, apparmor: null, secureBoot: null },
    user: { name: os.userInfo().username, admin: who?.code === 0 ? p.isWindowsAdmin(who.stdout) : null }
  }
}

async function macInfo(): Promise<Partial<SystemInfo>> {
  const [ver, fw, groups] = await Promise.all([runTool('sw_vers', ['-productVersion']), runTool('socketfilterfw', ['--getglobalstate']), runTool('id', ['-Gn'])])
  const version = ver?.stdout.trim() ?? ''
  return {
    os: { family: 'macos', name: `macOS ${version}`.trim(), version, kernel: os.release(), id: null, idLike: [], variant: null, immutable: false },
    desktop: { environment: 'macOS', session: null },
    packageManagers: tools(MAC_PMS),
    firewall: { backend: 'macos', running: fw?.code === 0 ? p.macFirewallOn(fw.stdout) : null },
    dns: { backend: 'macos' },
    filesystems: [],
    hardware: { sensors: false, battery: false, smartctl: !!anyTool('smartctl'), tpm: null },
    security: { selinux: null, apparmor: null, secureBoot: null },
    user: { name: os.userInfo().username, admin: groups?.code === 0 ? p.isAdminFromGroups(groups.stdout.trim().split(/\s+/), 'macos') : null }
  }
}

async function installInfo(): Promise<SystemInfo['install']> {
  const kind = p.installKind({
    packaged: app.isPackaged,
    platform: process.platform,
    execPath: process.execPath,
    appImage: process.env.APPIMAGE,
    owner: process.platform === 'linux' && app.isPackaged && !process.env.APPIMAGE ? await linuxOwner(process.execPath) : null,
    programFiles: [process.env.ProgramFiles ?? '', process.env['ProgramFiles(x86)'] ?? '']
  })
  const reasons: Record<string, string> = {
    development: 'This is a development build. System changes need an installed package.',
    appimage: 'AppImage builds can only view system settings: a program inside a user-writable file must never run with administrator rights. Install the RPM or DEB package to change system settings.',
    portable: 'This copy runs from a folder you can change, so it can only view system settings. Install the package for your system to change them.',
    'windows-user': 'Installed for this user only, so it can only view system settings. Install it for all users to change them.',
    'mac-app': 'macOS changes are made in System Settings: Simple Manager shows their state and opens the right page.',
    unknown: 'Simple Manager could not tell how it was installed, so it only views system settings.'
  }
  if (kind === 'rpm' || kind === 'deb' || kind === 'pacman') {
    return helperTrusted()
      ? { kind, privileged: true, reason: 'System changes ask for your password through the system’s own prompt.' }
      : { kind, privileged: false, reason: 'The administrator helper is not installed or has been changed, so Simple Manager only views system settings. Reinstall the package to restore it.' }
  }
  if (kind === 'windows-machine') return { kind, privileged: false, reason: 'Administrator changes on Windows arrive in a later version.' }
  return { kind, privileged: false, reason: reasons[kind] ?? reasons.unknown }
}

let cached: Promise<SystemInfo> | null = null

export function detect(refresh = false): Promise<SystemInfo> {
  if (!cached || refresh) {
    cached = (async () => {
      const base = process.platform === 'win32' ? await windowsInfo() : process.platform === 'darwin' ? await macInfo() : await linuxInfo()
      return { ...(base as SystemInfo), arch: process.arch, developerTools: tools(DEV_TOOLS), install: await installInfo(), detectedAt: Date.now() }
    })()
    cached.catch(() => (cached = null))
  }
  return cached
}
