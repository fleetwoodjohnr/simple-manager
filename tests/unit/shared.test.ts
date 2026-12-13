import { describe, expect, it } from 'vitest'
import { redact } from '../../src/shared/redact'
import { csvCell, toCsv } from '../../src/shared/csv'
import { firewallFinding, macFinding, secureBootFinding, nftFinding } from '../../src/shared/status'
import { isSafeExternalUrl } from '../../src/shared/urls'
import { rank, score } from '../../src/renderer/app/search'
import type { SystemInfo } from '../../src/shared/ipc-types'

describe('redact', () => {
  it('removes tokens, keys, passwords and URL credentials', () => {
    const out = redact(
      'token ghp_abcdefghijklmnopqrstuvwxyz0123 and github_pat_11ABCDEFG0123456789_abcdefghij\nAuthorization: Bearer abc.def.ghijklmnop\npassword=hunter2 api_key: "xyz"\nhttps://user:pw@example.com/x\n-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----'
    )
    for (const secret of ['ghp_abc', 'github_pat_11', 'abc.def.ghijklmnop', 'hunter2', 'xyz', 'user:pw', 'AAAA']) expect(out).not.toContain(secret)
    expect(out).toContain('https://[removed]@example.com/x')
  })
  it('leaves ordinary text alone', () => {
    expect(redact('Installed Firefox 128.0 from Flathub')).toBe('Installed Firefox 128.0 from Flathub')
  })
})

describe('csv', () => {
  it('quotes and neutralizes formulas', () => {
    expect(csvCell('plain')).toBe('plain')
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
    expect(csvCell('-1')).toBe("'-1")
    expect(toCsv([['a', 'b'], ['1', '2']])).toBe('a,b\r\n1,2\r\n')
  })
})

describe('urls', () => {
  it('only web and mail links', () => {
    expect(isSafeExternalUrl('https://github.com/x')).toBe(true)
    expect(isSafeExternalUrl('file:///etc/passwd')).toBe(false)
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false)
  })
})

const info = (patch: Partial<SystemInfo>): SystemInfo =>
  ({
    os: { family: 'linux', name: 'Fedora', version: '45', kernel: '', id: 'fedora', idLike: [], variant: null, immutable: false },
    firewall: { backend: 'firewalld', running: true },
    security: { selinux: 'enforcing', apparmor: null, secureBoot: true },
    ...patch
  }) as SystemInfo

describe('status findings', () => {
  it('firewall', () => {
    expect(firewallFinding(info({})).status).toBe('protected')
    expect(firewallFinding(info({ firewall: { backend: 'firewalld', running: false } })).status).toBe('at-risk')
    expect(firewallFinding(info({ firewall: { backend: 'nftables', running: null } })).status).toBe('unknown')
    expect(firewallFinding(info({ firewall: { backend: null, running: null } })).status).toBe('attention')
  })
  it('confinement and secure boot', () => {
    expect(macFinding(info({}))?.status).toBe('protected')
    expect(macFinding(info({ security: { selinux: null, apparmor: true, secureBoot: null } }))?.label).toBe('AppArmor on')
    expect(macFinding(info({ security: { selinux: 'permissive', apparmor: null, secureBoot: null } }))?.status).toBe('attention')
    expect(secureBootFinding(info({ security: { selinux: null, apparmor: null, secureBoot: 'unsupported' } }))?.status).toBe('unsupported')
    expect(secureBootFinding(info({ security: { selinux: null, apparmor: null, secureBoot: null } }))?.status).toBe('unknown')
    expect(macFinding(info({ os: { ...info({}).os, family: 'windows' } }))).toBe(null)
  })
})

describe('palette search', () => {
  const items = [
    { label: 'Storage & Cleanup', keywords: ['free up storage', 'disk space'] },
    { label: 'Hardware', keywords: ['check my battery', 'battery health'] },
    { label: 'Updates', keywords: ['update all my applications', 'add a github application'] },
    { label: 'Applications', keywords: ['install firefox', 'install an application'] }
  ]
  it('finds sections from plain phrases', () => {
    expect(rank('free up storage', items)[0].label).toBe('Storage & Cleanup')
    expect(rank('Check my battery', items)[0].label).toBe('Hardware')
    expect(rank('update all my applications', items)[0].label).toBe('Updates')
    expect(rank('install vlc', items)[0].label).toBe('Applications')
    expect(rank('stor', items)[0].label).toBe('Storage & Cleanup')
    expect(score('zzz', items[0])).toBe(0)
  })
})

describe('nftables finding', () => {
  const chain = (policy: string) => ({ family: 'inet', table: 'filter', name: 'input', policy })
  it('reads the helper summary without guessing', () => {
    expect(nftFinding({ installed: true, tables: 0, inputChains: [] })).toMatchObject({ status: 'at-risk', label: 'Off' })
    expect(nftFinding({ installed: true, tables: 1, inputChains: [chain('drop')] })).toMatchObject({ status: 'protected', detail: expect.stringContaining('inet filter input') })
    expect(nftFinding({ installed: true, tables: 1, inputChains: [chain('accept')] })).toMatchObject({ status: 'unknown' })
    expect(nftFinding({ installed: true, error: 'Operation not permitted' })).toMatchObject({ status: 'unknown', detail: expect.stringContaining('Operation not permitted') })
    expect(nftFinding({ installed: false })).toMatchObject({ status: 'unknown' })
  })
})
