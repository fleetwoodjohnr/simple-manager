import { describe, expect, it } from 'vitest'
import type { InstalledApp } from '../../src/shared/ipc-types'
import { candidates, latestTag, movedId, parseRepo, sameApp, sameVersion, suiteRepo, target, upstreamVersion, versionIn } from '../../src/main/github'

const app = (o: Partial<InstalledApp>): InstalledApp => ({ id: 'x', name: 'X', version: '1.0', source: 'rpm', nativeId: 'x', kind: 'desktop', system: false, repository: null, size: null, path: null, publisher: null, category: null, github: null, confidence: 'probable', evidence: [], dataFolders: [], removal: { how: 'none', reason: '' }, ...o })

describe('GitHub apps', () => {
  it('reads a project from what people paste, and nothing else', () => {
    for (const ok of ['https://github.com/fleetwoodjohnr/simple-cell', 'github.com/fleetwoodjohnr/simple-cell/', 'https://github.com/fleetwoodjohnr/simple-cell.git', 'https://github.com/fleetwoodjohnr/simple-cell/releases/tag/v0.3.0', 'fleetwoodjohnr/simple-cell'])
      expect(parseRepo(ok)).toBe('fleetwoodjohnr/simple-cell')
    for (const bad of ['', 'simple-cell', 'https://gitlab.com/a/b', 'https://github.com/a', '-x/y', 'a/..', 'a/.', 'a b/c', 'https://github.com.evil.example/a/b', 'git@github.com:a/b'])
      expect(parseRepo(bad), bad).toBeNull()
  })

  it('compares package versions without the epoch or the packager’s release', () => {
    expect(upstreamVersion('0.3.0-1', 'rpm')).toBe('0.3.0')
    expect(upstreamVersion('2:1.4.0-3.fc45', 'rpm')).toBe('1.4.0')
    expect(upstreamVersion('1.2.3-1ubuntu2', 'dpkg')).toBe('1.2.3')
    expect(upstreamVersion('1.0.0-beta.1', 'app_image')).toBe('1.0.0-beta.1')
  })

  it('finds the release version in a signed file name, whole', () => {
    expect(versionIn('Simple-Vault_1.4.0_linux-x86_64.AppImage', '1.4.0')).toBe(true)
    expect(versionIn('simple-pod-0.5.0-1.x86_64.rpm', '0.5.0')).toBe(true)
    expect(versionIn('SimpleCAD-0.12.0.AppImage', '0.12.0')).toBe(true)
    expect(versionIn('app-v2.0.1-x86_64.AppImage', '2.0.1')).toBe(true)
    expect(versionIn('app-2.0.1.1.AppImage', '2.0.1')).toBe(false)
    expect(versionIn('Simple-Vault_1.3.0_linux-x86_64.AppImage', '1.4.0')).toBe(false) // an old release re-tagged
    expect(versionIn('Simple-Vault_1.4.0_linux-x86_64.AppImage', '1.4')).toBe(false)
    expect(versionIn('Simple-Vault_11.4.0_linux-x86_64.AppImage', '1.4.0')).toBe(false)
  })

  it('reads the latest release from where github.com sends you, for that project only', () => {
    expect(latestTag('balena-io/etcher', 'https://github.com/balena-io/etcher/releases/tag/v2.1.12')).toBe('v2.1.12')
    expect(latestTag('Balena-io/Etcher', 'https://github.com/balena-io/etcher/releases/tag/v2.1.12%2B1')).toBe('v2.1.12+1')
    for (const no of [null, 'https://github.com/balena-io/etcher/releases', 'https://github.com/other/etcher/releases/tag/v3', 'https://github.com.evil.example/balena-io/etcher/releases/tag/v3', 'https://github.com/balena-io/etcher/releases/tag/%zz'])
      expect(latestTag('balena-io/etcher', no), String(no)).toBeNull()
    expect([sameVersion('v1.2.0', '1.2.0'), sameVersion('1.2.0', '1.2'), sameVersion('v1.2.0-beta.1', '1.2.0')]).toEqual([true, false, false])
  })

  it('replaces an AppImage only with the same app', () => {
    expect(sameApp('Simple-Vault_1.4.0_linux-x86_64.AppImage', 'Simple-Vault_1.3.0_linux-x86_64.AppImage', 'Simple-Vault', '1.4.0')).toBe(true)
    expect(sameApp('Simple-Vault_1.4.0_linux-x86_64.AppImage', 'Simple-Vault-Reader_1.3.0_linux-x86_64.AppImage', 'Simple-Vault-Reader', '1.4.0')).toBe(false)
    expect(sameApp('Simple-Vault-Reader_1.4.0_linux-x86_64.AppImage', 'Simple-Vault_1.3.0_linux-x86_64.AppImage', 'Simple-Vault', '1.4.0')).toBe(false)
    // Tauri apps' release files start with the platform
    expect(sameApp('linux-x86_64-Simple.Connect_0.1.1_amd64.AppImage', 'Simple.Connect_0.1.0_amd64.AppImage', 'Simple Connect', '0.1.1')).toBe(true)
    expect(sameApp('linux-x86_64-Simple.Share_0.3.2_amd64.AppImage', 'Simple.Connect_0.1.0_amd64.AppImage', 'Simple Connect', '0.3.2')).toBe(false)
    expect(sameApp('SmGhTest-1.1.0-arm64.AppImage', 'SmGhTest-1.0.0.AppImage', 'SmGhTest', '1.1.0')).toBe(true)
    expect(sameApp('SmGhTest-1.1.0.AppImage', 'SmGhTest-1.0.0.AppImage', 'SmGhTest', '1.1.0')).toBe(true)
    expect(sameApp('Tool-v2.0.1-x86_64.AppImage', 'Tool-v2.0.0-x86_64.AppImage', 'Tool', '2.0.1')).toBe(true)
    expect(sameApp('tool-x86_64.AppImage', 'tool-x86_64.AppImage', 'tool-x86_64', '2.0')).toBe(true) // no version in the name: same file name only
    expect(sameApp('other-x86_64.AppImage', 'tool-x86_64.AppImage', 'tool-x86_64', '2.0')).toBe(false)
  })

  it('follows an AppImage to its new file name', () => {
    expect(movedId('appimage:/home/u/Applications/X-1.0.AppImage', '/home/u/Applications/X-1.0.AppImage', '/home/u/Applications/X-1.1.AppImage')).toBe('appimage:/home/u/Applications/X-1.1.AppImage')
    expect(movedId('rpm:x', '/usr/bin/x', '/tmp/y')).toBeNull()
  })

  it('updates only what a release file can replace', () => {
    expect(target(app({ repository: '@commandline' }), 'linux')).toMatchObject({ format: 'rpm', how: 'packagekit', refused: null })
    expect(target(app({ repository: 'updates' }), 'linux').refused).toMatch(/updates repository/)
    expect(target(app({ repository: null }), 'linux').refused).toMatch(/couldn’t tell where it was installed from/) // fails closed
    expect(target(app({ repository: '<unknown>' }), 'linux')).toMatchObject({ format: 'rpm', how: 'packagekit', refused: null }) // rpm -i
    // Suite packages name no project page: recognized by their package name (rpm or deb only)
    expect(suiteRepo(app({ nativeId: 'simple-connect' }))).toBe('fleetwoodjohnr/simple-connect')
    expect(suiteRepo(app({ nativeId: 'simple-share', source: 'dpkg' }))).toBe('fleetwoodjohnr/simple-share')
    expect(suiteRepo(app({ nativeId: 'simple-share', source: 'flatpak' }))).toBeNull()
    for (const [name, repo] of [['simple-files', 'simple-files'], ['simple-id', 'simple-id'], ['simple-mail', 'simple-mail'], ['simple-games', 'simple-game']]) expect(suiteRepo(app({ nativeId: name }))).toBe(`fleetwoodjohnr/${repo}`)
    expect(suiteRepo(app({ nativeId: 'firefox' }))).toBeNull()
    expect(target(app({ source: 'dpkg' }), 'linux')).toMatchObject({ format: 'deb', how: 'packagekit' })
    expect(target(app({ source: 'app_image', path: '/home/u/Applications/X-1.0.AppImage' }), 'linux')).toMatchObject({ format: 'appimage', how: 'appimage' })
    expect(target(app({ source: 'flatpak' }), 'linux').refused).toMatch(/Flatpak/)
    expect(target(app({ source: 'custom' }), 'linux').refused).toBeTruthy()
    expect(target(app({ source: 'arp' }), 'win32')).toMatchObject({ how: null, refused: null }) // told about, not installed
    expect(target(app({ nativeId: 'simple-manager', repository: '@commandline' }), 'linux').refused).toMatch(/updates itself/)
  })

  it('checks apps whose package names their GitHub project, as found on a real laptop (1.0.0 checked only the Suite)', () => {
    const apps = [
      app({ id: 'etcher', nativeId: 'balena-etcher', repository: '@commandline', github: 'balena-io/etcher' }),
      app({ id: 'cell', nativeId: 'renamed-cell', repository: '@commandline', github: 'someone/cell' }),
      app({ id: 'connect', nativeId: 'simple-connect', repository: '@commandline' }),
      app({ id: 'gh', nativeId: 'gh', repository: 'updates', github: 'cli/cli' }), // a repository's: target() refuses it later
      app({ id: 'deb', nativeId: 'tool', source: 'dpkg', github: 'some/tool' }), // apt can't say it came from a file
      app({ id: 'brave', nativeId: 'com.brave.Browser', source: 'flatpak', github: 'brave/brave-browser' }),
      app({ id: 'odd', nativeId: 'odd', repository: '@commandline', github: '../etc' })
    ]
    const { wanted, problems } = candidates(apps, [])
    expect(wanted.map((w) => [w.a.id, w.g.repo, !!w.detected])).toEqual([
      ['etcher', 'balena-io/etcher', true],
      ['cell', 'someone/cell', true],
      ['connect', 'fleetwoodjohnr/simple-connect', false],
      ['gh', 'cli/cli', true]
    ])
    expect(problems).toEqual([])
    expect(wanted.filter((w) => !target(w.a, 'linux').refused).map((w) => w.a.id)).toEqual(['etcher', 'cell', 'connect'])
    // one you added keeps your settings, and isn't added twice
    const mine = { appId: 'etcher', repo: 'balena-io/etcher', name: 'Etcher', channel: 'beta' as const, pattern: null, version: null }
    expect(candidates(apps, [mine]).wanted.filter((w) => w.a.id === 'etcher')).toEqual([{ a: apps[0], g: mine }])
  })
})
