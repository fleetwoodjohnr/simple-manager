import { describe, expect, it } from 'vitest'
import { toDnsStatus } from '../../src/main/dns'

describe('DNS status', () => {
  it('keeps what the sidecar read, field by field, and nothing else', () => {
    const d = toDnsStatus({
      resolved: { mode: 'stub', servers: [], fallback: [5], current: null, dot: 'opportunistic', dnssec: 'allow-downgrade', dnssec_supported: true, llmnr: 'no', mdns: 'resolve', links: [{ name: 'wlp3s0', servers: ['9.9.9.9'], current: '9.9.9.9', domains: [], default_route: true, dot: '', dnssec: 'yes', dnssec_supported: false }, null] },
      connections: [{ name: 'Home', device: 'wlp3s0', type: '802-11-wireless', ipv4: ['9.9.9.9#dns.quad9.net'], ipv6: [], ignore_auto: true, dot: 'opportunistic' }, { name: 'x', type: 'y' }, { name: 'Unread', device: 'eth0', type: '802-3-ethernet' }],
      dropins: ['90-firewall-gui.conf']
    })
    expect(d.resolved).toMatchObject({ mode: 'stub', fallback: [], dot: 'opportunistic', dnssecSupported: true, links: [{ name: 'wlp3s0', servers: ['9.9.9.9'], current: '9.9.9.9', defaultRoute: true, dot: '', dnssec: 'yes', dnssecSupported: false }] })
    expect(d.connections).toEqual([
      { name: 'Home', uuid: null, device: 'wlp3s0', type: '802-11-wireless', ipv4: ['9.9.9.9#dns.quad9.net'], ipv6: [], ignoreAuto: true, dot: 'opportunistic' },
      { name: 'Unread', uuid: null, device: 'eth0', type: '802-3-ethernet' }
    ])
    expect(toDnsStatus({})).toEqual({ resolved: null, connections: null, saved: null, vpn: null, dropins: [], level: null, firewallGuiInstalled: false, providers: [], unavailable: null, changes: [] })
  })

  it('lists only the networks a DNS choice is saved to, never a VPN or its kill switch', () => {
    const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
    const d = toDnsStatus({
      saved: [
        { name: 'Home', uuid: u(1), type: '802-11-wireless' },
        { name: 'Desk', uuid: u(2), type: '802-3-ethernet' },
        { name: 'pvpn-killswitch-ipv6', uuid: u(3), type: 'dummy' },
        { name: 'ProtonVPN NL#1', uuid: u(4), type: 'wireguard' },
        { name: 'Bad', uuid: 'not-a-uuid', type: '802-11-wireless' }
      ]
    })
    expect(d.saved).toEqual([
      { name: 'Home', uuid: u(1), type: '802-11-wireless' },
      { name: 'Desk', uuid: u(2), type: '802-3-ethernet' }
    ])
  })

  it('names the VPN answering lookups: by its type, or by the catch-all domain on an interface that is not one of your networks', () => {
    const wifi = { name: 'Home', device: 'wlp3s0', type: '802-11-wireless' }
    expect(toDnsStatus({ connections: [wifi, { name: 'ProtonVPN NL#1', device: 'proton0', type: 'wireguard' }] }).vpn).toBe('ProtonVPN NL#1')
    const links = (name: string) => ({ resolved: { links: [{ name, servers: ['10.2.0.1'], domains: ['~.'], default_route: true }] } })
    expect(toDnsStatus({ ...links('tun0'), connections: [wifi] }).vpn).toBe('tun0')
    expect(toDnsStatus({ ...links('wlp3s0'), connections: [wifi] }).vpn).toBeNull() // your own network holding "~." is no VPN
  })
})
