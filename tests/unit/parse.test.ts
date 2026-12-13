import { describe, expect, it } from 'vitest'
import * as p from '../../src/main/platform/parse'

describe('os-release', () => {
  it('reads quoted and unquoted values', () => {
    const r = p.parseOsRelease('NAME="Fedora Linux"\nVERSION_ID=45\nID=fedora\nPRETTY_NAME="Fedora Linux 45 (Workstation Edition)"\n# comment\nVARIANT_ID=workstation\nX="a \\"q\\" b"')
    expect(r).toMatchObject({ NAME: 'Fedora Linux', VERSION_ID: '45', ID: 'fedora', VARIANT_ID: 'workstation', X: 'a "q" b' })
  })
  it('reads ID_LIKE lists and immutable variants', () => {
    const r = p.parseOsRelease("ID=linuxmint\nID_LIKE='ubuntu debian'")
    expect(r.ID_LIKE).toBe('ubuntu debian')
    expect(p.isImmutable({ VARIANT_ID: 'silverblue' }, false)).toBe(true)
    expect(p.isImmutable({ VARIANT_ID: 'workstation' }, false)).toBe(false)
    expect(p.isImmutable({}, true)).toBe(true)
  })
})

describe('desktop', () => {
  it('names the desktop and session', () => {
    expect(p.desktopFromEnv({ XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', XDG_SESSION_TYPE: 'wayland' })).toEqual({ environment: 'GNOME', session: 'wayland' })
    expect(p.desktopFromEnv({ XDG_CURRENT_DESKTOP: 'X-Cinnamon', DISPLAY: ':0' })).toEqual({ environment: 'Cinnamon', session: 'x11' })
    expect(p.desktopFromEnv({ XDG_CURRENT_DESKTOP: 'Niri' })).toEqual({ environment: 'Niri', session: null })
    expect(p.desktopFromEnv({})).toEqual({ environment: null, session: null })
  })
})

describe('mounts', () => {
  it('keeps wanted mounts, decodes escapes, last mount wins', () => {
    const text = 'sysfs /sys sysfs rw 0 0\n/dev/a / ext4 rw 0 0\n/dev/b / btrfs rw 0 0\n/dev/c /home btrfs rw 0 0\n/dev/d /media/My\\040Disk vfat rw 0 0'
    expect(p.parseMounts(text)).toEqual([
      { mount: '/', type: 'btrfs' },
      { mount: '/home', type: 'btrfs' }
    ])
    expect(p.parseMounts(text, ['/media/My Disk'])).toEqual([{ mount: '/media/My Disk', type: 'vfat' }])
  })
})

describe('accounts', () => {
  it('detects admin groups', () => {
    expect(p.isAdminFromGroups(['jrf', 'wheel'], 'linux')).toBe(true)
    expect(p.isAdminFromGroups(['jrf', 'users'], 'linux')).toBe(false)
    expect(p.isAdminFromGroups(['staff', 'admin'], 'macos')).toBe(true)
    expect(p.isWindowsAdmin('BUILTIN\\Administrators  Alias  S-1-5-32-544  Group used for deny only')).toBe(true)
    expect(p.isWindowsAdmin('BUILTIN\\Users  Alias  S-1-5-32-545')).toBe(false)
  })
})

describe('install kind', () => {
  const base = { packaged: true, execPath: '/opt/Simple Manager/simple-manager' }
  it('tells packages, AppImages and portable copies apart', () => {
    expect(p.installKind({ ...base, packaged: false, platform: 'linux' })).toBe('development')
    expect(p.installKind({ ...base, platform: 'linux', appImage: '/home/u/SM.AppImage', owner: 'rpm' })).toBe('appimage')
    expect(p.installKind({ ...base, platform: 'linux', owner: 'rpm' })).toBe('rpm')
    expect(p.installKind({ ...base, platform: 'linux', owner: null })).toBe('portable')
  })
  it('only counts Program Files itself as per-machine on Windows', () => {
    const pf = ['C:\\Program Files', 'C:\\Program Files (x86)']
    expect(p.installKind({ packaged: true, platform: 'win32', execPath: 'C:\\Program Files\\Simple Manager\\Simple Manager.exe', programFiles: pf })).toBe('windows-machine')
    expect(p.installKind({ packaged: true, platform: 'win32', execPath: 'C:\\Program Files Evil\\x.exe', programFiles: pf })).toBe('windows-user')
    expect(p.installKind({ packaged: true, platform: 'win32', execPath: 'C:\\Users\\u\\AppData\\Local\\Programs\\simple-manager\\x.exe', programFiles: pf })).toBe('windows-user')
  })
  it('macOS app bundles', () => {
    expect(p.installKind({ packaged: true, platform: 'darwin', execPath: '/Applications/Simple Manager.app/Contents/MacOS/Simple Manager' })).toBe('mac-app')
    expect(p.installKind({ packaged: true, platform: 'darwin', execPath: '/Users/u/Downloads/Simple Manager.app/Contents/MacOS/x' })).toBe('portable')
  })
})

describe('firmware and firewalls', () => {
  it('reads the SecureBoot EFI variable', () => {
    expect(p.secureBootFromEfivar(new Uint8Array([6, 0, 0, 0, 1]))).toBe(true)
    expect(p.secureBootFromEfivar(new Uint8Array([6, 0, 0, 0, 0]))).toBe(false)
    expect(p.secureBootFromEfivar(new Uint8Array([6, 0]))).toBe(null)
    expect(p.secureBootFromEfivar(null)).toBe(null)
  })
  it('parses firewall states', () => {
    expect(p.ufwEnabled('# comment\nENABLED=yes\n')).toBe(true)
    expect(p.ufwEnabled('ENABLED=no')).toBe(false)
    const on = 'Domain Profile Settings:\n------\nState                                 ON\n\nPrivate Profile Settings:\nState                                 ON\nPublic Profile Settings:\nState                                 ON\nOk.'
    expect(p.windowsFirewallOn(on)).toBe(true)
    expect(p.windowsFirewallOn(on.replace(/ON\nPublic/, 'OFF\nPublic'))).toBe(false)
    expect(p.windowsFirewallOn('garbage')).toBe(null)
    expect(p.macFirewallOn('Firewall is enabled. (State = 1)')).toBe(true)
    expect(p.macFirewallOn('Firewall is disabled. (State = 0)')).toBe(false)
    expect(p.windowsName('10.0.22631')).toEqual({ name: 'Windows 11', version: '10.0.22631' })
    expect(p.windowsName('10.0.19045').name).toBe('Windows 10')
  })
  it('reads MemAvailable', () => {
    expect(p.memAvailable('MemTotal:  100 kB\nMemAvailable:    2048 kB\n')).toBe(2048 * 1024)
    expect(p.memAvailable('')).toBe(null)
  })
})
