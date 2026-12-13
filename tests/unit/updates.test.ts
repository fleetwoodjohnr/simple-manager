import { describe, expect, it } from 'vitest'
import { fromBrew, fromFlatpak, fromPackageKit } from '../../src/main/updates'

describe('update sources', () => {
  it('maps the sidecar’s PackageKit list (Fedora 45, container)', () => {
    const [u] = fromPackageKit([
      { id: 'tzdata;2026f-1.fc45;noarch;updates', name: 'tzdata', version: '2026f-1.fc45', arch: 'noarch', repo: 'updates', summary: 'Timezone data', installed: '2026c-2.fc45', security: 'unknown', cves: [], bugs: ['https://bugzilla.redhat.com/show_bug.cgi?id=2562623'], restart: null, notes: 'Update to tzdata-2026f', issued: '2026-11-07' }
    ])
    expect(u).toMatchObject({ id: 'packagekit:tzdata;2026f-1.fc45;noarch;updates', key: 'packagekit:tzdata;noarch', installed: '2026c-2.fc45', available: '2026f-1.fc45', security: 'unknown', links: ['https://bugzilla.redhat.com/show_bug.cgi?id=2562623'] })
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
})
