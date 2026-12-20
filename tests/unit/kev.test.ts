import { beforeEach, describe, expect, it, vi } from 'vitest'

// cisa.gov and the disk, in memory
const files = new Map<string, string>()
const web = { body: '' as string, status: 200 }
vi.mock('../../src/main/custom', () => ({ get: async () => new Response(web.body, { status: web.status }) }))
vi.mock('../../src/main/store', () => ({
  userFile: (n: string) => `/mem/${n}`,
  readJson: async (f: string, fallback: unknown) => (files.has(f) ? JSON.parse(files.get(f)!) : fallback),
  atomicWrite: async (f: string, d: string) => void files.set(f, d)
}))
const dnf = { out: null as string | null }
vi.mock('../../src/main/exec', () => ({ scanner: () => null, run: async () => null, packageDb: <T>(fn: () => Promise<T>) => fn(), runTool: async (name: string) => (name === 'dnf5' && dnf.out !== null ? { code: 0, stdout: dnf.out, stderr: '' } : null) }))
vi.mock('../../src/main/sidecar', () => ({ SidecarError: Error, call: async () => Promise.reject(new Error('no sidecar here')) }))
vi.mock('../../src/main/activity', () => ({ record: () => {} }))
vi.mock('../../src/main/platform/detect', () => ({
  detect: async () => ({ os: { family: 'linux' }, desktop: { environment: null }, packageManagers: [{ id: 'dnf5' }], firewall: { backend: null, running: null }, security: { selinux: null, apparmor: null, secureBoot: null }, install: { privileged: false, reason: '' } })
}))

const kev = await import('../../src/main/kev')
const security = await import('../../src/main/security')

const filler = Array.from({ length: 120 }, (_, i) => ({ cveID: `CVE-2020-${1000 + i}`, vulnerabilityName: 'Old one', dateAdded: '2021-11-03' }))
const CATALOG = { title: 'CISA Catalog of Known Exploited Vulnerabilities', catalogVersion: '2026.12.11', dateReleased: '2026-12-11T20:18:40.5654Z', count: 122, vulnerabilities: [...filler, { cveID: 'CVE-2026-53655', vulnerabilityName: 'node-tar File Smuggling', dateAdded: '2026-12-10' }, { cveID: '../etc', vulnerabilityName: 'x' }] }

beforeEach(() => {
  files.clear()
  dnf.out = null
  web.body = JSON.stringify(CATALOG)
  web.status = 200
})

describe('CISA’s list of exploited vulnerabilities', () => {
  it('keeps the catalog’s CVEs, its version and date, and refuses what isn’t it', () => {
    const c = kev.toCatalog(CATALOG, 5)!
    expect(c).toMatchObject({ version: '2026.12.11', released: '2026-12-11T20:18:40.565Z', fetchedAt: 5 })
    expect(c.entries['CVE-2026-53655']).toEqual({ name: 'node-tar File Smuggling', added: '2026-12-10' })
    expect(Object.keys(c.entries)).toHaveLength(121)
    for (const bad of [null, {}, { ...CATALOG, vulnerabilities: filler.slice(0, 5) }, { ...CATALOG, catalogVersion: '<b>' }, { ...CATALOG, dateReleased: 'soon' }]) expect(kev.toCatalog(bad, 5)).toBeNull()
  })

  it('finds CVEs where Fedora puts them: in its Bugzilla titles', () => {
    const json = JSON.stringify([
      { Name: 'FEDORA-2026-1', Title: 'nodejs24-24.11.1-1.fc45', references: [{ Title: 'CVE-2026-53655 nodejs24: node-tar: File smuggling [fedora-all]', Id: '2498654', Type: 'bugzilla' }, { Title: 'CVE-2026-53655 again', Id: '1', Type: 'bugzilla' }] },
      { Name: 'FEDORA-2026-2', Title: 'kernel-7.3.8-300.fc45', references: [] },
      { Name: 'DSA-1', Title: 'x', references: [{ Id: 'CVE-2025-0001', Type: 'cve' }] },
      { Title: 'no name' }
    ])
    expect(kev.toAdvisories(json)).toEqual([
      { id: 'FEDORA-2026-1', title: 'nodejs24-24.11.1-1.fc45', cves: ['CVE-2026-53655'] },
      { id: 'FEDORA-2026-2', title: 'kernel-7.3.8-300.fc45', cves: [] },
      { id: 'DSA-1', title: 'x', cves: ['CVE-2025-0001'] }
    ])
    expect(kev.toAdvisories('Error: no cache')).toBeNull()
  })

  it('downloads it only whole and well-formed, and keeps it', async () => {
    web.status = 404
    expect(await kev.download()).toMatchObject({ ok: false })
    web.status = 200
    web.body = '{"vulnerabilities": []}'
    expect(await kev.download()).toMatchObject({ ok: false, message: expect.stringContaining('doesn’t look like') })
    web.body = 'x'.repeat(33 * 1024 * 1024)
    expect(await kev.download()).toMatchObject({ ok: false, message: expect.stringContaining('bigger') })
    expect(await kev.cached()).toBeNull()
    web.body = JSON.stringify(CATALOG)
    expect(await kev.download()).toMatchObject({ ok: true, value: { version: '2026.12.11' } })
    expect((await kev.cached())?.entries['CVE-2026-53655']).toBeTruthy()
  })

  it('in the Security Center: a waiting update that fixes a listed CVE is a finding; one naming no CVE isn’t read as clear', async () => {
    let r = await security.report()
    expect(r.exploited).toEqual({ catalog: null })
    expect(r.notChecked).toContain('whether updates waiting fix vulnerabilities attackers are using (download CISA’s list below)')
    await kev.download()
    // dnf5's lists couldn't be read: said, not taken as none
    r = await security.report()
    expect(r.problems.join(' ')).toContain('couldn’t be read from dnf5')
    dnf.out = JSON.stringify([
      { Name: 'FEDORA-2026-1', Title: 'nodejs24-24.11.1-1.fc45', references: [{ Title: 'CVE-2026-53655 nodejs24: node-tar [fedora-all]', Type: 'bugzilla' }, { Title: 'CVE-2026-99999 not listed', Type: 'bugzilla' }] },
      { Name: 'FEDORA-2026-2', Title: 'kernel-7.3.8-300.fc45', references: [] }
    ])
    r = await security.report()
    const f = r.findings.find((x) => x.key === 'exploited')!
    expect(f).toMatchObject({ severity: 'critical', title: '1 update waiting fixes vulnerabilities attackers are using', detail: 'nodejs24-24.11.1-1.fc45: CVE-2026-53655 (node-tar File Smuggling)' })
    expect(r.checked).toContain('Updates waiting against CISA’s list of exploited vulnerabilities (Dec 11, 2026): 2 security advisories, 1 naming no CVE, so not matched')
    expect(r.exploited?.catalog?.version).toBe('2026.12.11')
  })
})

describe('known vulnerabilities from waiting updates', () => {
  it('lists only updates whose metadata names CVEs, attacks first, skipped ones left out', async () => {
    const kev = await import('../../src/main/kev')
    const u = (name: string, links: string[], notes = '', skipped = false) => ({ id: name, key: name, source: 'packagekit' as const, name, kind: 'system' as const, installed: '1', available: '2', origin: 'updates', security: 'yes' as const, restart: null, notes, issued: null, size: null, links, blocked: null, skipped, experimental: false })
    const catalog = { version: '1', released: '', fetchedAt: 0, entries: { 'CVE-2026-0002': { name: 'x', added: '' } } }
    const list = kev.vulnerable([
      u('openssl', ['https://access.redhat.com/security/cve/CVE-2026-0001']),
      u('curl', ['https://bugzilla.redhat.com/1'], 'Fixes CVE-2026-0002 and CVE-2026-0003'),
      u('tzdata', ['https://bugzilla.redhat.com/2']),
      u('skipped', ['CVE-2026-0009'], '', true)
    ], catalog)
    expect(list.map((v) => [v.name, v.cves, v.exploited])).toEqual([
      ['curl', ['CVE-2026-0002', 'CVE-2026-0003'], ['CVE-2026-0002']],
      ['openssl', ['CVE-2026-0001'], []]
    ])
    expect(kev.vulnerable([u('openssl', ['CVE-2026-0001'])], null)[0].exploited).toEqual([])
  })
})
