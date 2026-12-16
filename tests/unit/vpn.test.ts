import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {} }))

import { findings, toConnections } from '../../src/main/vpn'
import type { DnsLink, DnsStatus } from '../../src/shared/ipc-types'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const row = (name: string, type: string, device: string, n = 1) => ({ name, type, uuid: id(n), device })
const link = (name: string, o: Partial<DnsLink> = {}): DnsLink => ({ name, servers: ['10.0.0.1'], current: null, domains: [], defaultRoute: true, dot: '', dnssec: '', dnssecSupported: false, llmnr: '', mdns: '', ...o })
const dns = (links: DnsLink[], dot = 'opportunistic'): DnsStatus => ({
  resolved: { mode: 'stub', servers: [], fallback: [], current: null, links, dot, dnssec: 'no', dnssecSupported: false, llmnr: 'no', mdns: 'no' },
  connections: [{ name: 'Cafe', uuid: id(9), device: 'wlan0', type: '802-11-wireless', ipv4: ['9.9.9.9'], ignoreAuto: true }],
  saved: [], vpn: null, dropins: [], level: null, firewallGuiInstalled: false, providers: [], unavailable: null, changes: []
})
const kinds = (rows: unknown[]) => toConnections(rows).map((c) => [c.kind, c.active])
const ids = (rows: unknown[], d: DnsStatus | null = null, killSwitch: 0 | 1 | 2 = 1, proton = true) => findings(toConnections(rows), d, killSwitch, proton).map((f) => f.id)

describe('VPN connections', () => {
  it('tells Proton’s blocking connections from tunnels, other VPNs and unrelated devices', () => {
    expect(
      kinds([
        row('pvpn-killswitch', 'dummy', 'pvpnksintrf0'),
        row('pvpn-routed-killswitch-perm', 'dummy', ''),
        row('pvpn-killswitch-ipv6', 'dummy', 'ipv6leakintrf0'),
        row('ProtonVPN NL#1', 'wireguard', 'proton0'),
        row('Work', 'vpn', ''),
        row('Home', 'wireguard', 'wg0'),
        row('tailscale0', 'tun', 'tailscale0'),
        row('lab-dummy', 'dummy', 'dummy0'),
        { ...row('bad', 'vpn', ''), uuid: '--all' }
      ])
    ).toEqual([['leftover', true], ['leftover', false], ['leftover', true], ['proton', true], ['vpn', false], ['vpn', true], ['tunnel', true]])
  })
})

describe('VPN checks', () => {
  const blocked = [row('pvpn-killswitch', 'dummy', 'pvpnksintrf0')]
  const up = [row('ProtonVPN NL#1', 'wireguard', 'proton0')]

  it('offers to restore leftovers only without a Proton tunnel and without the permanent kill switch', () => {
    expect(findings(toConnections(blocked), null, 1, true)).toMatchObject([{ id: 'leftover', status: 'at-risk', fix: 'restore' }])
    expect(findings(toConnections(blocked), null, 2, true)[0].fix).toBeUndefined()
    expect(ids([...blocked, ...up])).toEqual([])
  })

  it('says when lookups can go around the tunnel, not when the tunnel takes every name', () => {
    expect(ids(up, dns([link('proton0', { domains: ['.'] }), link('wlan0')]))).toEqual([])
    const around = findings(toConnections(up), dns([link('proton0'), link('wlan0')]), 1, true)
    expect(around.map((f) => f.id)).toEqual(['around'])
    expect(around[0].detail).toContain('“Cafe” has its own DNS servers')
    expect(ids([], dns([link('wlan0')]))).toEqual([])
  })

  it('says when encrypted DNS is required on a tunnel', () => {
    const d = dns([link('proton0', { domains: ['~.'] }), link('wlan0')], 'yes')
    expect(findings(toConnections(up), d, 1, true)).toMatchObject([{ id: 'strict', fix: 'dns-level' }])
  })

  it('mentions the kill switch being off only when Proton VPN is installed', () => {
    expect(ids([], null, 0)).toEqual(['killswitch-off'])
    expect(ids([], null, 0, false)).toEqual([])
  })
})
