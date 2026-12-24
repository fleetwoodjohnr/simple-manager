import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { flatpakCommand, fromBrew, fromFlatpak, fromPackageKit, fromWinget, infoField, sameBuild } from '../../src/main/updates'

describe('update sources', () => {
  it('maps the sidecar’s PackageKit list (Fedora 45, container)', () => {
    const [u] = fromPackageKit([
      { id: 'tzdata;2026f-1.fc45;noarch;updates', name: 'tzdata', version: '2026f-1.fc45', arch: 'noarch', repo: 'updates', summary: 'Timezone data', installed: '2026c-2.fc45', security: 'unknown', cves: [], bugs: ['https://bugzilla.redhat.com/show_bug.cgi?id=2562623'], restart: null, notes: 'Update to tzdata-2026f', issued: '2026-11-07' }
    ])
    expect(u).toMatchObject({ id: 'packagekit:tzdata;2026f-1.fc45;noarch;updates', key: 'packagekit:tzdata;noarch', installed: '2026c-2.fc45', available: '2026f-1.fc45', security: 'unknown', links: ['https://bugzilla.redhat.com/show_bug.cgi?id=2562623'] })
    expect(fromPackageKit([{ name: 'simple-mail', other_project: 'https://github.com/cutelyst/simple-mail' }])[0].blocked).toMatch(/another program that is also called simple-mail .*would replace the one you have/)
    expect(fromPackageKit([{ security: 'maybe', restart: 'reboot' }])[0]).toMatchObject({ security: 'unknown', restart: null })
  })

  it('reads flatpak remote-ls --updates (local test repo in a container) and flags unverified remotes', () => {
    const ls = 'org.smtest.App\t2.0\tstable\tx86_64\tsmtest\tapp/org.smtest.App/x86_64/stable\tabc123\t462 bytes\norg.freedesktop.Platform.GL.default\t\t24.08\tx86_64\tflathub\truntime/org.freedesktop.Platform.GL.default/x86_64/24.08\tdef456\t120 MB\nbad\t\t\t\t\t--ref\t\t\n'
    const items = fromFlatpak('user', ls, 'org.smtest.App/x86_64/stable\t1.0\n', new Set(['smtest']), new Map([['org.smtest.App', 'SM Test']]))
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ id: 'flatpak:user:app/org.smtest.App/x86_64/stable@abc123', key: 'flatpak:user:app/org.smtest.App/x86_64/stable', name: 'SM Test', kind: 'app', installed: '1.0', available: '2.0', size: '462 bytes' })
    expect(items[0].blocked).toMatch(/Signature checking is turned off for the Flatpak remote smtest/)
    expect(items[1]).toMatchObject({ kind: 'runtime', name: 'org.freedesktop.Platform.GL.default 24.08', blocked: null })
  })

  it('reads brew outdated --json=v2, pinned formulae blocked', () => {
    const items = fromBrew(JSON.stringify({ formulae: [{ name: 'wget', installed_versions: ['1.24.5'], current_version: '1.25.0', pinned: false }, { name: 'node', installed_versions: ['22.1.0'], current_version: '24.0.0', pinned: true }, { name: '--evil', current_version: '1' }], casks: [{ name: 'firefox', installed_versions: ['140.0'], current_version: '141.0' }] }))
    expect(items.map((i) => [i.key, i.kind, i.blocked !== null, i.experimental])).toEqual([
      ['brew:formula:wget', 'tool', false, true],
      ['brew:formula:node', 'tool', true, true],
      ['brew:cask:firefox', 'app', false, true]
    ])
    expect(fromBrew('not json')).toEqual([])
  })

  it('reads winget upgrade’s table (winget 1.11 on a GitHub Windows runner)', () => {
    const items = fromWinget(readFileSync('tests/fixtures/winget-upgrade-1.11.txt', 'utf8'))
    expect(items).toHaveLength(23)
    expect(items[0]).toMatchObject({ key: 'winget:ImageMagick.ImageMagick', name: 'ImageMagick 7.1.2-25 Q16-HDRI (64-bit) (2026-…', installed: '7.1.2.25', available: '7.1.2.37', blocked: null, experimental: true })
    expect(items.find((i) => i.key === 'winget:Anaconda.Miniconda3')).toMatchObject({ installed: 'py314_26.9.4-1', available: 'py314_26.10.0-0' })
    expect(items.find((i) => i.key === 'winget:Microsoft.AppInstaller')?.blocked).toMatch(/winget itself/)
    // as Windows prints it, \r\n (the fixture was saved from a log with LF only; on the runner every line came out empty)
    const crlf = readFileSync('tests/fixtures/winget-upgrade-1.11.txt', 'utf8').replace(/\n/g, '\r\n')
    expect(fromWinget(crlf)).toEqual(items)
    // Progress spinners (\r), wide characters, a heading without Source, rows that don't fit, other sources
    const table = 'Name     Id       Version Available\n' + '-'.repeat(40) + '\n'
    const odd = fromWinget(`   - \r   \\ \r${table}日本語 アプリ  Jp.App  1.0  1.1\nOld thing  Old.Thing  < 2.0  2.1\nBad  --evil  1  2\n\n2 upgrades available.\n`)
    expect(odd.map((i) => [i.key, i.name, i.installed, i.available])).toEqual([['winget:Jp.App', '日本語 アプリ', '1.0', '1.1']])
    expect(fromWinget(`Name Id Version Available Source\n${'-'.repeat(40)}\nSome App  Store.App  1.0  2.0  msstore\n`)).toEqual([])
    expect(fromWinget('No installed package found matching input criteria.')).toEqual([])
  })
})

describe('flatpak info fields', () => {
  it('reads the Alt-id that names a registry’s build (Thunderbird from Fedora’s registry, this laptop)', () => {
    const text = '\nThunderbird - Email client\n\n          ID: net.thunderbird.Thunderbird\n     Version: 161.0\n      Commit: 44e00f86bedc2bf077cfc13e74f82bd5d076e6f3868bb7438a1deb2b4be87399\n        Date: 2026-12-02 15:38:25 +0000\n      Alt-id: eb5b267b14610838fc6cd834d43d038300ed9d892669478f34952b1c2f6984b2\n'
    expect(infoField(text, 'Alt-id')).toBe('eb5b267b14610838fc6cd834d43d038300ed9d892669478f34952b1c2f6984b2')
    expect(infoField(text, 'Version')).toBe('161.0')
    expect(infoField(text, 'Subject')).toBeNull()
    // remote-ls --updates lists it with the registry's id cut to 12 characters: the same build, so not offered
    expect(sameBuild(infoField(text, 'Alt-id'), 'eb5b267b1461')).toBe(true)
    expect(sameBuild(infoField(text, 'Alt-id'), 'e10a582b8000')).toBe(false)
    expect(sameBuild(null, 'eb5b267b1461')).toBe(false)
    expect(sameBuild('161.0', '161.0')).toBe(false) // a version, when remote-ls gave no commit, is never taken for one
  })
})

describe('flatpak update commands', () => {
  const ref = 'app/com.brave.Browser/x86_64/stable'
  it('pins the reviewed commit only for your own installs', () => {
    expect(flatpakCommand('/usr/bin/flatpak', 'user', ref, 'flathub', 'abc', false, 'Brave')).toMatchObject({ args: ['update', '-y', '--noninteractive', '--user', '--commit=abc', '--', ref], verify: { pinned: true, registry: false } })
  })
  it('never pins for system-wide installs, which Flatpak refuses from anyone but root (1.0.0 on this laptop: Brave, GNOME runtime)', () => {
    const c = flatpakCommand('/usr/bin/flatpak', 'system', ref, 'flathub', 'abc', false, 'Brave')
    expect(c.args).toEqual(['update', '-y', '--noninteractive', '--system', '--', ref])
    expect(c.args.some((a) => a.startsWith('--commit'))).toBe(false)
    expect(c.verify).toMatchObject({ scope: 'system', remote: 'flathub', commit: 'abc', pinned: false, registry: false })
  })
  it('never pins for a registry, checked by its Alt-id', () => {
    expect(flatpakCommand('/usr/bin/flatpak', 'user', 'app/net.thunderbird.Thunderbird/x86_64/stable', 'fedora', 'eb5b', true, 'Thunderbird')).toMatchObject({ args: ['update', '-y', '--noninteractive', '--user', '--', 'app/net.thunderbird.Thunderbird/x86_64/stable'], verify: { pinned: false, registry: true } })
  })
})
