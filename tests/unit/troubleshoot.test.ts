import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/hardware', () => ({}))
vi.mock('../../src/main/performance', () => ({}))
vi.mock('../../src/main/dns', () => ({}))
vi.mock('../../src/main/storage', () => ({}))
vi.mock('../../src/main/vpn', () => ({}))
const ran: [string, string[]][] = []
const answer = { code: 0, stdout: '', stderr: '' }
vi.mock('../../src/main/exec', () => ({ runTool: async (tool: string, args: string[]) => (ran.push([tool, args]), answer) }))
vi.mock('../../src/main/activity', () => ({ record: () => {} }))
import { fix, concludeDns, concludeInternet, concludeSound, concludeWifi, FLOWS, parseCoredumps, parseDefaultRoute, parseDevices, parseFailedUnits, parseRfkill, parseWifiSignal, parseWpctlVolume, run } from '../../src/main/troubleshoot'

describe('troubleshooting readings', () => {
  it('reads wpctl, rfkill, nmcli and ip output', () => {
    expect(parseWpctlVolume('Volume: 0.45\n')).toEqual({ volume: 0.45, muted: false })
    expect(parseWpctlVolume('Volume: 0.00 [MUTED]')).toEqual({ volume: 0, muted: true })
    expect(parseWpctlVolume('Could not connect')).toBeNull()
    const rf = '0: hci0: Bluetooth\n\tSoft blocked: no\n\tHard blocked: no\n1: phy0: Wireless LAN\n\tSoft blocked: yes\n\tHard blocked: no\n'
    expect(parseRfkill(rf)).toEqual([{ name: 'Bluetooth', soft: false, hard: false }, { name: 'Wireless LAN', soft: true, hard: false }])
    expect(parseDevices('wlp3s0:wifi:connected\nlo:loopback:connected (externally)\n')).toEqual([{ device: 'wlp3s0', type: 'wifi', state: 'connected' }, { device: 'lo', type: 'loopback', state: 'connected (externally)' }])
    expect(parseWifiSignal(' :80:Other\n*:62:Mine\n :20:Far')).toBe(62)
    expect(parseWifiSignal(' :80:Other')).toBeNull()
    expect(parseDefaultRoute('[{"dst":"default","gateway":"192.168.1.1","dev":"wlan0"}]')).toEqual({ gateway: '192.168.1.1', dev: 'wlan0' })
    expect(parseDefaultRoute('[]')).toBeNull()
    expect(parseDefaultRoute('x')).toBeNull()
  })
})

describe('what each flow concludes', () => {
  const t = true
  const f = false
  it('tells a dead connection from a name problem', () => {
    const c = (link: boolean | null, route: boolean | null, lookup: boolean | null, direct: boolean | null) => concludeInternet({ link, route, lookup, direct })
    expect(c(f, null, f, f).title).toBe('This computer isn’t connected to a network')
    expect(c(t, f, f, f).title).toBe('Connected, but with no way out')
    expect(c(t, t, f, t).title).toBe('The connection works, names don’t')
    expect(c(t, t, f, t).goto?.section).toBe('network')
    expect(c(t, t, f, f).title).toBe('Nothing gets out')
    expect(c(t, t, t, f).title).toBe('Names resolve, but connections fail')
    expect(c(t, t, t, t).state).toBe('fine')
    expect(c(t, null, null, null).state).toBe('unclear')
  })
  it('finds the Wi-Fi problem in the order a person would check it', () => {
    const base = { radios: [{ name: 'Wireless LAN', soft: false, hard: false }], enabled: true as boolean | null, adapter: true as boolean | null, connected: true as boolean | null, signal: 70 as number | null }
    expect(concludeWifi({ ...base, radios: [{ name: 'Wireless LAN', soft: false, hard: true }] }).title).toBe('A hardware switch turns Wi-Fi off')
    expect(concludeWifi({ ...base, adapter: false }).title).toBe('No Wi-Fi adapter is found')
    expect(concludeWifi({ ...base, enabled: false }).title).toBe('Wi-Fi is switched off')
    expect(concludeWifi({ ...base, connected: false }).title).toBe('Wi-Fi is on but not connected')
    expect(concludeWifi({ ...base, signal: 12 }).title).toBe('The signal is weak')
    expect(concludeWifi(base).state).toBe('fine')
    expect(concludeWifi({ radios: null, enabled: null, adapter: null, connected: null, signal: null }).state).toBe('unclear')
  })
  it('finds why there is no sound', () => {
    expect(concludeSound({ server: f, sink: null, sinkVolume: null }).title).toBe('The sound system isn’t running')
    expect(concludeSound({ server: t, sink: f, sinkVolume: null }).title).toBe('No sound output is chosen')
    expect(concludeSound({ server: t, sink: t, sinkVolume: { volume: 0.5, muted: true } }).title).toBe('The output is muted')
    expect(concludeSound({ server: t, sink: t, sinkVolume: { volume: 0, muted: false } }).title).toBe('The volume is at zero')
    expect(concludeSound({ server: t, sink: t, sinkVolume: { volume: 0.5, muted: false } }).state).toBe('fine')
  })
  it('knows its flows, and refuses an unknown one', async () => {
    expect(FLOWS.map((x) => x.id)).toEqual(['internet', 'wifi', 'sound', 'slow', 'hot', 'dns', 'disk', 'services', 'crashes'])
    expect(FLOWS.filter((x) => x.reaches).map((x) => x.id)).toEqual(['internet', 'dns'])
    await expect(run('rm -rf')).rejects.toThrow('Unknown check')
    await expect(run(undefined)).rejects.toThrow('Unknown check')
  })
})

describe('the newer flows', () => {
  it('reads failed units and crash records', () => {
    expect(parseFailedUnits('● nfs-server.service loaded failed failed NFS server\nfoo@bar.service loaded failed failed x\n\njunk line\n')).toEqual(['foo@bar.service'])
    expect(parseFailedUnits('nfs-server.service loaded failed failed NFS server\n')).toEqual(['nfs-server.service'])
    const j = JSON.stringify([{ time: 1796783597755774, exe: '/usr/bin/a' }, { time: 1796783600000000, exe: '/usr/bin/b' }, { time: 1796783700000000, exe: '/usr/bin/a' }, { exe: 3 }])
    expect(parseCoredumps(j)).toEqual([{ exe: '/usr/bin/a', count: 2, last: 1796783700000 }, { exe: '/usr/bin/b', count: 1, last: 1796783600000 }])
    expect(parseCoredumps('not json')).toEqual([])
  })
  it('concludes DNS problems from evidence, most specific first', () => {
    const base = { resolved: true as boolean | null, servers: true as boolean | null, strict: null as string | null, vpn: null as string | null, lookup: false as boolean | null }
    expect(concludeDns({ ...base, lookup: true }).state).toBe('fine')
    expect(concludeDns({ ...base, resolved: false }).title).toBe('The DNS service isn’t running')
    expect(concludeDns({ ...base, servers: false }).title).toBe('No network has DNS servers')
    expect(concludeDns({ ...base, vpn: 'ProtonVPN NL#1', strict: 'Home' }).title).toContain('ProtonVPN NL#1')
    expect(concludeDns({ ...base, strict: 'Home' }).title).toBe('Encrypted DNS is required, and it fails')
    expect(concludeDns(base).title).toBe('The DNS servers aren’t answering')
    expect(concludeDns({ ...base, lookup: null }).state).toBe('unclear')
  })
  it('lists the new flows, and only the DNS one reaches outside', () => {
    const ids = FLOWS.map((f) => f.id)
    for (const id of ['dns', 'disk', 'services', 'crashes']) expect(ids).toContain(id)
    expect(FLOWS.filter((f) => ['disk', 'services', 'crashes'].includes(f.id)).every((f) => f.reaches === null)).toBe(true)
  })
})

describe('fixes offered in place', () => {
  it('a muted output, zero volume, a stopped sound system and Wi-Fi off each offer their one-step fix', () => {
    const vol = (volume: number, muted: boolean) => concludeSound({ server: true, sink: true, sinkVolume: { volume, muted } }).fix?.id
    expect([vol(0.4, true), vol(0, false), vol(0.4, false)]).toEqual(['unmute', 'volume', undefined])
    expect(concludeSound({ server: false, sink: null, sinkVolume: null }).fix?.id).toBe('sound-restart')
    const base = { radios: [], enabled: true, adapter: true, connected: true, signal: 70 }
    expect(concludeWifi({ ...base, enabled: false }).fix?.id).toBe('wifi-on')
    expect(concludeWifi({ ...base, radios: [{ name: 'Wireless LAN', soft: false, hard: true }] }).fix).toBeUndefined() // a hardware switch: software can't
  })
  it('runs only its fixed command, and says when it failed', async () => {
    expect(await fix('unmute')).toEqual({ ok: true, message: 'Unmuted the sound output.' })
    expect(ran.at(-1)).toEqual(['wpctl', ['set-mute', '@DEFAULT_AUDIO_SINK@', '0']])
    await fix('wifi-on')
    expect(ran.at(-1)).toEqual(['nmcli', ['radio', 'wifi', 'on']])
    for (const bad of ['toString', '__proto__', 'rm', 3, null]) await expect(fix(bad)).rejects.toThrow('Invalid request')
    answer.code = 1
    answer.stderr = 'Error: No sink\nmore'
    expect(await fix('volume')).toEqual({ ok: false, message: 'Couldn’t set the volume: Error: No sink' })
  })
})

