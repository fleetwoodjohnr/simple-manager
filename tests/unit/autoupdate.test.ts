import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type UpdateItem } from '../../src/shared/ipc-types'
import { major, notNowBecause, waitsBecause } from '../../src/shared/autoupdate'

const item = (o: Partial<UpdateItem>): UpdateItem => ({ id: 'i', key: 'flatpak:user:app/org.x.App/x86_64/stable', source: 'flatpak', name: 'App', kind: 'app', installed: '1.2.0', available: '1.3.0', origin: 'flathub', security: 'unknown', restart: 'app', notes: '', issued: null, size: null, links: [], blocked: null, skipped: false, experimental: false, ...o })

describe('automatic updates', () => {
  it('reads major versions', () => {
    expect([major('v2.1.0'), major('45'), major('1.0-3'), major('2026.1'), major('abc'), major(null)]).toEqual(['2', '45', '1', '2026', null, null])
  })

  it('installs only Flatpaks and signed release files, in the same major version', () => {
    expect(waitsBecause(item({}), [])).toBeNull()
    expect(waitsBecause(item({ installed: '45', available: '45' }), [])).toBeNull() // a newer build
    expect(waitsBecause(item({ available: null }), [])).toBeNull()
    expect(waitsBecause(item({ available: '2.0.0' }), [])).toMatch(/new major version/)
    expect(waitsBecause(item({ installed: null }), [])).toMatch(/can’t compare/)
    expect(waitsBecause(item({ source: 'github', trust: 'signed' }), [])).toBeNull()
    expect(waitsBecause(item({ source: 'custom', trust: 'digest' }), [])).toMatch(/not signed/)
    expect(waitsBecause(item({ source: 'github' }), [])).toMatch(/not signed/)
    expect(waitsBecause(item({ source: 'packagekit', security: 'yes' }), [])).toMatch(/System packages/)
    expect(waitsBecause(item({ source: 'tools' }), [])).toMatch(/Developer tools/)
    expect(waitsBecause(item({ source: 'brew' }), [])).toMatch(/Not updated automatically/)
    expect(waitsBecause(item({ key: 'flatpak:system:app/org.x.App/x86_64/stable' }), [])).toMatch(/for everyone on this computer/)
    expect(waitsBecause(item({}), ['flatpak:user:app/org.x.App/x86_64/stable'])).toBe('You update it yourself.')
    expect(waitsBecause(item({ skipped: true }), [])).toBe('You skipped this version.')
    expect(waitsBecause(item({ blocked: 'No.' }), [])).toBe('No.')
    expect(waitsBecause(item({ experimental: true }), [])).toMatch(/aren’t available/)
  })

  it('waits for power, the window, idleness and an unmetered network, as set', () => {
    const s = { ...DEFAULT_SETTINGS, autoUpdates: 'install' as const }
    const ok = { battery: false, idle: 0, metered: false }
    const at = (h: number) => new Date(2026, 11, 13, h, 30)
    expect(notNowBecause(s, at(12), ok)).toBeNull()
    expect(notNowBecause(s, at(12), { ...ok, battery: true })).toBe('the computer is on battery')
    expect(notNowBecause({ ...s, autoOnBattery: true }, at(12), { ...ok, battery: true })).toBeNull()
    expect(notNowBecause(s, at(12), { ...ok, metered: true })).toBe('the network is metered')
    expect(notNowBecause(s, at(12), { ...ok, metered: null })).toMatch(/can’t tell/)
    expect(notNowBecause({ ...s, autoUnmetered: false }, at(12), { ...ok, metered: null })).toBeNull()
    expect(notNowBecause({ ...s, autoIdle: true }, at(12), { ...ok, idle: 60 })).toBe('the computer is in use')
    expect(notNowBecause({ ...s, autoIdle: true }, at(12), { ...ok, idle: 600 })).toBeNull()
    const night = { ...s, autoFrom: 22, autoTo: 6 } // across midnight
    expect([at(23), at(2), at(6), at(12)].map((d) => notNowBecause(night, d, ok))).toEqual([null, null, 'it is outside 22:00–6:00', 'it is outside 22:00–6:00'])
    expect(notNowBecause({ ...s, autoFrom: 1, autoTo: 5 }, at(5), ok)).toBe('it is outside 1:00–5:00')
  })
})
