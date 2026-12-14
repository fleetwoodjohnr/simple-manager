import { describe, expect, it } from 'vitest'
import { toDnsStatus } from '../../src/main/dns'

describe('DNS status', () => {
  it('keeps what the sidecar read, field by field, and nothing else', () => {
    const d = toDnsStatus({
      resolved: { mode: 'stub', servers: [], fallback: [5], current: null, dot: 'opportunistic', dnssec: 'allow-downgrade', dnssec_supported: true, llmnr: 'no', mdns: 'resolve', links: [{ name: 'wlp3s0', servers: ['9.9.9.9'], current: '9.9.9.9', domains: [], default_route: true, dot: '', dnssec: 'yes', dnssec_supported: false }, null] },
      connections: [{ name: 'Home', device: 'wlp3s0', type: '802-11-wireless', ipv4: ['9.9.9.9#dns.quad9.net'], ipv6: [], ignore_auto: true, dot: 'opportunistic' }, { name: 'x', type: 'y' }, { name: 'Unread', device: 'eth0', type: '802-3-ethernet' }],
      dropins: ['90-firewall-gui.conf'],
      firewall_gui: { level: 'balanced', local_names: true }
    })
    expect(d.resolved).toMatchObject({ mode: 'stub', fallback: [], dot: 'opportunistic', dnssecSupported: true, links: [{ name: 'wlp3s0', servers: ['9.9.9.9'], current: '9.9.9.9', defaultRoute: true, dot: '', dnssec: 'yes', dnssecSupported: false }] })
    expect(d.connections).toEqual([
      { name: 'Home', uuid: null, device: 'wlp3s0', type: '802-11-wireless', ipv4: ['9.9.9.9#dns.quad9.net'], ipv6: [], ignoreAuto: true, dot: 'opportunistic' },
      { name: 'Unread', uuid: null, device: 'eth0', type: '802-3-ethernet' }
    ])
    expect(d.firewallGui).toEqual({ level: 'balanced', localNames: true })
    expect(toDnsStatus({})).toEqual({ resolved: null, connections: null, dropins: [], firewallGui: null, providers: [], unavailable: null, changes: [] })
  })
})
