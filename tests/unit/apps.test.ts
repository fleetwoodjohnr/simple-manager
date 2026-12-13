import { describe, expect, it } from 'vitest'
import { removalArgv, removalSupport, safeArg, toInventory } from '../../src/main/apps'

// Shaped like real `sm-native inventory` output (Fedora 45, trimmed).
const RAW = {
  device: { hostname: 'fedora', os_name: 'Fedora Linux 45', platform: { os: 'linux', arch: 'x86_64' } },
  scanned_at: '2026-12-13T12:04:00Z',
  hidden_packages: 2670,
  notes: [],
  apps: [
    {
      id: 'rpm:gnome-boxes',
      name: 'Boxes',
      version: '50.0-8.fc45',
      source: 'rpm',
      native_id: 'gnome-boxes',
      kind: 'desktop',
      system: true,
      repository: 'fedora',
      install_size: 6514787,
      path: null,
      locations: [{ kind: 'config', path: '/home/u/.config/gnome-boxes', origin: 'inferred' }],
      github: null,
      confidence: 'probable',
      evidence: ['RPM package gnome-boxes 50.0-8.fc45 x86_64']
    },
    { id: 'flatpak:org.gimp.GIMP', name: 'GNU Image Manipulation Program', version: '3.0.4', source: 'flatpak', native_id: 'org.gimp.GIMP', kind: 'desktop', system: false, confidence: 'confirmed', evidence: [], locations: [] },
    { id: 'cargo:cargo-audit', name: 'cargo-audit', version: '0.21.0', source: 'cargo', native_id: 'cargo-audit', kind: 'command_line', github: { repo: 'rustsec/rustsec' }, evidence: [] },
    { id: 'manual:dotfiles', name: 'Shell and command-line settings', source: 'manual', native_id: 'dotfiles', kind: 'settings', evidence: [] },
    { id: 'custom:/opt/x/x', name: 'X', source: 'custom', native_id: '/opt/x/x', kind: 'desktop', path: '/opt/x/x', evidence: [] },
    { id: 'rpm:bad', name: 'no native id', source: 'rpm', kind: 'desktop' },
    { name: 'no id', source: 'rpm', native_id: 'x', kind: 'desktop' }
  ]
}

describe('inventory', () => {
  it('keeps apps and tools, checked field by field, and drops settings-only and malformed entries', () => {
    const inv = toInventory(RAW, 'linux')
    expect(inv.hiddenPackages).toBe(2670)
    expect(inv.apps.map((a) => a.id)).toEqual(['rpm:gnome-boxes', 'flatpak:org.gimp.GIMP', 'cargo:cargo-audit', 'custom:/opt/x/x'])
    const boxes = inv.apps[0]
    expect(boxes).toMatchObject({ name: 'Boxes', nativeId: 'gnome-boxes', system: true, size: 6514787, repository: 'fedora', confidence: 'probable', dataFolders: ['/home/u/.config/gnome-boxes'], removal: { how: 'packagekit' } })
    expect(inv.apps[2]).toMatchObject({ github: 'rustsec/rustsec', confidence: 'unknown', removal: { how: 'cargo' } })
    expect(inv.apps[3].removal).toMatchObject({ how: 'none' })
    expect(toInventory(null).apps).toEqual([])
  })
})

describe('removal support', () => {
  it('uses the right tool for each source and platform', () => {
    expect(removalSupport('dpkg', 'cowsay', null, 'linux')).toEqual({ how: 'packagekit' })
    expect(removalSupport('rpm', 'cowsay', null, 'darwin').how).toBe('none')
    expect(removalSupport('flatpak', 'org.gimp.GIMP', null, 'linux')).toEqual({ how: 'flatpak' })
    expect(removalSupport('arp', '{GUID}', null, 'win32')).toEqual({ how: 'winget', experimental: true })
    expect(removalSupport('brew_cask', 'firefox', null, 'darwin')).toEqual({ how: 'brew', experimental: true })
    expect(removalSupport('app_bundle', 'org.x', '/Applications/X.app', 'darwin')).toEqual({ how: 'trash', experimental: true })
    expect(removalSupport('app_bundle', 'org.x', '/Users/u/Downloads/X.app', 'darwin').how).toBe('none')
    expect(removalSupport('app_image', '/home/u/Apps/x.AppImage', '/home/u/Apps/x.AppImage', 'linux')).toEqual({ how: 'trash' })
    expect(removalSupport('choco', 'git', null, 'win32').how).toBe('none')
    expect(removalSupport('git_clone', '/home/u/src/x', '/home/u/src/x', 'linux').how).toBe('none')
  })

  it('never offers to remove Simple Manager itself or a name that looks like an option', () => {
    expect(removalSupport('rpm', 'simple-manager', null, 'linux').how).toBe('none')
    expect(removalSupport('arp', '{8f2e-guid}', null, 'win32', 'Simple Manager').how).toBe('none')
    expect(removalSupport('cargo', '--force', null, 'linux').how).toBe('none')
    expect(removalSupport('rpm', 'a\nb', null, 'linux').how).toBe('none')
  })
})

describe('removal argv', () => {
  it('puts the name after -- so it is never read as an option', () => {
    expect(removalArgv('flatpak', 'flatpak', 'org.gimp.GIMP', 'system')).toEqual(['uninstall', '-y', '--system', '--', 'org.gimp.GIMP'])
    expect(removalArgv('flatpak', 'flatpak', 'org.gimp.GIMP')).toEqual(['uninstall', '-y', '--user', '--', 'org.gimp.GIMP'])
    expect(removalArgv('cargo', 'cargo', 'ripgrep')).toEqual(['uninstall', '--', 'ripgrep'])
    expect(removalArgv('pipx', 'pipx', 'black')).toEqual(['uninstall', '--', 'black'])
    expect(removalArgv('npm', 'npm', '@angular/cli')).toEqual(['uninstall', '--global', '--', '@angular/cli'])
    expect(removalArgv('brew', 'brew_cask', 'firefox')).toEqual(['uninstall', '--cask', '--', 'firefox'])
    expect(removalArgv('brew', 'brew', 'wget')).toEqual(['uninstall', '--', 'wget'])
    expect(removalArgv('snap', 'snap', 'hello')).toEqual(['remove', '--', 'hello'])
  })

  it('refuses names that could be options or carry control characters', () => {
    expect(removalArgv('cargo', 'cargo', '--path=/')).toBeNull()
    expect(removalArgv('winget', 'arp', '-h')).toBeNull()
    expect(removalArgv('pipx', 'pipx', 'x\u0000y')).toBeNull()
    expect(safeArg('Mozilla Firefox 120.0 (x64 en-US)')).toBe(true)
    expect(safeArg('')).toBe(false)
  })
})

describe('packaged sm-native architecture', async () => {
  const { binaryArch } = await import('../../scripts/check-native-arch')
  const elf = (machine: number) => {
    const b = Buffer.alloc(64)
    b.writeUInt32BE(0x7f454c46, 0)
    b.writeUInt16LE(machine, 18)
    return b
  }
  const pe = (machine: number) => {
    const b = Buffer.alloc(256)
    b.write('MZ', 0, 'latin1')
    b.writeUInt32LE(0x80, 0x3c)
    b.writeUInt16LE(machine, 0x84)
    return b
  }
  const macho = (cpu: number) => {
    const b = Buffer.alloc(32)
    b.writeUInt32LE(0xfeedfacf, 0)
    b.writeUInt32LE(cpu, 4)
    return b
  }
  it('reads the CPU from ELF, PE and Mach-O headers', () => {
    expect([binaryArch(elf(0x3e)), binaryArch(elf(0xb7)), binaryArch(elf(0x28))]).toEqual(['x64', 'arm64', null])
    expect([binaryArch(pe(0x8664)), binaryArch(pe(0xaa64))]).toEqual(['x64', 'arm64'])
    expect([binaryArch(macho(0x01000007)), binaryArch(macho(0x0100000c))]).toEqual(['x64', 'arm64'])
    expect(binaryArch(Buffer.from('#!/bin/sh\n'.padEnd(64)))).toBeNull()
  })
})
