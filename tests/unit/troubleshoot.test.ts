import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/hardware', () => ({}))
vi.mock('../../src/main/performance', () => ({}))
import { concludeInternet, concludeSound, concludeWifi, FLOWS, parseDefaultRoute, parseDevices, parseRfkill, parseWifiSignal, parseWpctlVolume, run } from '../../src/main/troubleshoot'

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
    expect(FLOWS.map((x) => x.id)).toEqual(['internet', 'wifi', 'sound', 'slow', 'hot'])
    expect(FLOWS.filter((x) => x.reaches).map((x) => x.id)).toEqual(['internet'])
    await expect(run('rm -rf')).rejects.toThrow('Unknown check')
    await expect(run(undefined)).rejects.toThrow('Unknown check')
  })
})
