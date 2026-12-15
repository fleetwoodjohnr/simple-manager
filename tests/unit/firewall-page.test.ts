import { describe, expect, it } from 'vitest'
import { addressOwners, judge, mergeWildcards, parseSs, toEvents, toFirewallDetails } from '../../src/main/firewall'
import { formatStrv, parseStrv } from '../../src/main/shell-extension'

// ss -H -tulnp as it prints them, other users' programs unnamed
const SS = `udp UNCONN 0      0                                0.0.0.0:5353  0.0.0.0:*
udp UNCONN 0      0                          127.0.0.53%lo:53    0.0.0.0:*
udp UNCONN 0      0      [fe80::352:c039:8fec:2a2d]%wlp3s0:546     [::]:* users:(("NetworkManager",pid=9,fd=3))
udp UNCONN 0      0                           100.64.0.7:3702  0.0.0.0:* users:(("wsdd",pid=7,fd=10))
udp UNCONN 0      0                                   [::]:5353     [::]:*
tcp LISTEN 0      128                              0.0.0.0:22    0.0.0.0:* users:(("sshd",pid=1,fd=3))
tcp LISTEN 0      128                                 [::]:22       [::]:* users:(("sshd",pid=1,fd=4))
tcp LISTEN 0      4096                           127.0.0.1:631   0.0.0.0:*
tcp LISTEN 0      511                                    *:47645       *:* users:(("app",pid=5,fd=20))
tcp LISTEN 0      5                                [::1]:8080     [::]:*
garbage line
tcp LISTEN 0 5 0.0.0.0:99999 0.0.0.0:*`

const details = toFirewallDetails({
  default_zone: 'home',
  panic_mode: false,
  log_denied: 'unicast',
  zones: {
    FedoraWorkstation: { interfaces: ['wlp3s0'], sources: [], target: 'default', services: ['dhcpv6-client', 'ssh'], ports: ['47000-48000/tcp'], protocols: [], source_ports: [], forward_ports: [], rich_rules: 0, trust: 'Balanced', description: 'd' },
    trusted: { interfaces: [], sources: ['10.0.0.0/8'], target: 'ACCEPT', services: [], ports: [], protocols: [], source_ports: [], forward_ports: [], rich_rules: 0 }
  },
  services: { 'dhcpv6-client': { label: 'DHCPv6 client', summary: 's', risk: 'low', ports: ['546/udp'] }, ssh: { label: 'SSH', summary: 's', risk: 'medium', ports: ['22/tcp'] } },
  connections: [{ name: 'Home Wi-Fi', type: '802-11-wireless', uuid: 'u', device: 'wlp3s0', zone: '' }, { name: 'x', type: 'y', device: 3 }],
  others: { home: { interfaces: [], sources: [], target: 'default', services: ['samba-client'], ports: [], protocols: [], source_ports: [], forward_ports: [], rich_rules: 0, trust: 'Trusting', description: 'h' } }
})

describe('the Firewall page', () => {
  it('lists each listening socket once, with its address, port and (only your own) program', () => {
    const s = parseSs(SS)
    expect(s).toHaveLength(10)
    expect(s[2]).toEqual({ proto: 'udp', address: 'fe80::352:c039:8fec:2a2d%wlp3s0', port: 546, program: 'NetworkManager' })
    expect(s.find((x) => x.port === 631)).toEqual({ proto: 'tcp', address: '127.0.0.1', port: 631, program: null })
    expect(s.find((x) => x.port === 8080)?.address).toBe('::1')
  })

  it('judges reachability only from what firewalld says', () => {
    const owners = addressOwners(JSON.stringify([{ ifname: 'tailscale0', addr_info: [{ local: '100.64.0.7' }] }, { ifname: 'wlp3s0', addr_info: [{ local: '192.168.1.5' }] }]))
    const r = Object.fromEntries(parseSs(SS).map((s) => [`${s.proto} ${s.address} ${s.port}`, judge(s, details, owners)]))
    expect(r['udp 127.0.0.53%lo 53'].reach).toBe('local')
    expect(r['tcp 127.0.0.1 631'].reach).toBe('local')
    expect(r['tcp ::1 8080'].reach).toBe('local')
    expect(r['tcp 0.0.0.0 22']).toMatchObject({ reach: 'open', why: expect.stringContaining('zone “FedoraWorkstation” allows SSH') })
    // a range in the zone's ports; and a zone bound to sources only
    expect(r['tcp * 47645'].why).toBe('Other computers can connect: zone “FedoraWorkstation” allows port 47000-48000/tcp; zone “trusted” lets every connection in (from 10.0.0.0/8 only).')
    expect(r['udp fe80::352:c039:8fec:2a2d%wlp3s0 546'].why).toContain('allows DHCPv6 client')
    // mDNS: the trusted zone's sources still get in, nobody else
    expect(r['udp 0.0.0.0 5353'].why).toBe('Other computers can connect: zone “trusted” lets every connection in (from 10.0.0.0/8 only).')
    // tailscale0 is in no zone, and the default zone isn't active: not guessed
    expect(r['udp 100.64.0.7 3702']).toMatchObject({ reach: 'unknown', why: expect.stringContaining('tailscale0 is in no zone') })
  })

  it('says closed only when every zone that applies refuses it, and unknown when it can’t tell', () => {
    const one = { proto: 'udp' as const, address: '0.0.0.0', port: 5353, program: null }
    const wifiOnly = { ...details, zones: { FedoraWorkstation: details.zones.FedoraWorkstation } }
    expect(judge(one, wifiOnly).reach).toBe('closed')
    expect(judge(one, { ...wifiOnly, zones: { FedoraWorkstation: { ...details.zones.FedoraWorkstation, richRules: 2 } } })).toMatchObject({ reach: 'unknown', why: expect.stringContaining('rules Simple Manager can’t read yet') })
    expect(judge(one, { ...wifiOnly, services: { ...details.services, ssh: { ...details.services.ssh, ports: null } } }).reach).toBe('unknown')
    expect(judge(one, null).reach).toBe('unknown')
    expect(judge({ ...one, port: 22, proto: 'tcp' }, { ...details, panicMode: true }).reach).toBe('closed')
    expect(judge(one, { ...wifiOnly, zones: { FedoraWorkstation: { ...details.zones.FedoraWorkstation, protocols: ['udp'] } } }).reach).toBe('open')
  })

  it('shows a program on every IPv4 and IPv6 address once, when both are judged the same', () => {
    const all = parseSs(SS).map((s) => judge(s, details))
    const ssh = mergeWildcards(all).filter((s) => s.port === 22)
    expect(ssh).toEqual([expect.objectContaining({ address: '*', program: 'sshd', reach: 'open' })])
    // mDNS: unnamed on both, judged the same: merged too; different verdicts stay apart
    expect(mergeWildcards(all).filter((s) => s.port === 5353).map((s) => s.address)).toEqual(['*'])
    const v6open = all.map((s) => (s.address === '::' && s.port === 5353 ? { ...s, reach: 'closed' as const } : s))
    expect(mergeWildcards(v6open).filter((s) => s.port === 5353).map((s) => s.address)).toEqual(['0.0.0.0', '::'])
  })

  it('keeps well-typed details and events only', () => {
    // a NetworkManager id that isn't a UUID is never sent back for a change
    expect(details.connections).toEqual([{ name: 'Home Wi-Fi', type: '802-11-wireless', device: 'wlp3s0', uuid: null, zone: '' }])
    expect(details.otherZones.home).toMatchObject({ services: ['samba-client'], trust: 'Trusting', interfaces: [] })
    expect(details.zones.FedoraWorkstation.trust).toBe('Balanced')
    expect(details.logDenied).toBe('unicast')
    expect(toEvents({ total: 7, hourly: [1, -2, 'x', 6], top_ports: [['5353', 6, 'mDNS'], ['0', 1, null], 'bad'], limited: true })).toEqual({
      total: 7,
      hourly: [1, 0, 0, 6],
      topPorts: [{ port: 5353, count: 6, name: 'mDNS' }],
      limited: true
    })
  })
})

describe('GNOME extension lists (gsettings)', () => {
  it('reads and writes them unchanged, quotes and backslashes included', () => {
    expect(parseStrv('@as []')).toEqual([])
    const list = parseStrv(`['ding@rastersoft.com', "it's@x", 'a\\\\b@y']`)
    expect(list).toEqual(['ding@rastersoft.com', "it's@x", 'a\\b@y'])
    expect(parseStrv(formatStrv(list))).toEqual(list)
    expect(formatStrv(['a@b', "c'd"])).toBe(`['a@b', 'c\\'d']`)
  })
})
