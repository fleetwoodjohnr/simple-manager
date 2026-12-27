import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JavaScript of the GNOME extension
import * as logic from '../../packaging/gnome-extension/studio/castLogic.js'

const { FAST, directDevice, doorRule, homeAdapter, isCastSound, letsFind, letsIn, routeDevice, screens, streams, tvAddress } = logic
const unit = (id: string, state: string, about = 'GNOME Network Displays stream for Living room') => [`gnome-network-displays-stream-${id}.service`, about, 'loaded', state, 'running', '', '/x', 0, '', '/']

describe('casting', () => {
  it('lists the screens by name and gives a nameless one a name', () => {
    expect(screens([{ uuid: 'b', 'display-name': 'TV  \n two' }, { uuid: 'a', 'display-name': 'Beamer' }, { uuid: 'c', 'display-name': '' }, { 'display-name': 'no id' }])).toEqual([
      { uuid: 'a', name: 'Beamer' }, { uuid: 'b', name: 'TV two' }, { uuid: 'c', name: 'Unnamed screen' }])
    expect(screens(null)).toEqual([])
    const tv = (uuid: string, protocol: number, name = 'TV') => ({ uuid, 'display-name': name, protocol })
    expect(screens([tv('a', 3), tv('b', 5), tv('c', 5, 'Beamer')]).map((s: { name: string }) => s.name)).toEqual(['Beamer', 'TV (Google Cast)', 'TV (Wi-Fi Direct)'])
  })

  it('offers Google Cast devices through the quick way, and only those with a sound address', () => {
    const tv = (uuid: string, protocol: number, name = 'TV') => ({ uuid, 'display-name': name, protocol })
    const device = { id: 'x', name: 'TV\u0007 one', ip: '192.168.1.20', port: 8009 }
    expect(screens([tv('a', 5, 'TV one'), tv('b', 4, 'TV one'), tv('c', 3, 'Beamer')], [device])).toEqual([
      { uuid: 'c', name: 'Beamer' }, { uuid: 'x', name: 'TV one (Google Cast)', ip: '192.168.1.20', port: 8009 }, { uuid: 'b', name: 'TV one (home network)' }])
    expect(screens([tv('a', 5)], null)).toEqual([{ uuid: 'a', name: 'TV' }]) // the program for it doesn't work here
    expect(screens([tv('a', 5)], [{ ...device, ip: '--help' }, { ...device, port: '8009; x' }, { ...device, port: 0 }])).toEqual([])
    expect(['gnome_network_displays_1', 'simple_manager_cast', 'alsa_output.pci', undefined].map(isCastSound)).toEqual([true, true, false, false])
    const fast = (state: string) => streams([[FAST, 'Casting to Living room', 'loaded', state]]).live
    expect([fast('activating'), fast('active'), fast('failed')]).toEqual([{ unit: FAST, name: 'Living room', answered: false }, { unit: FAST, name: 'Living room', answered: true }, null])
  })

  it('finds the cast that runs, and what a crash left behind', () => {
    expect(streams([unit('1', 'failed'), unit('2', 'active'), ['ssh.service', '', '', 'active']])).toEqual({
      live: { unit: 'gnome-network-displays-stream-2.service', name: 'Living room' }, failed: ['gnome-network-displays-stream-1.service'] })
    expect(streams([unit('1', 'inactive')])).toEqual({ live: null, failed: [] })
    expect(streams([unit('1', 'active', 'something else')]).live.name).toBe('the screen')
  })

  it('reads the address of a screen on the home network, and none over Wi-Fi Direct', () => {
    expect(tvAddress('gnome-network-displays://sink?name=Living%20room&ip=192.168.1.20&protocol=5')).toBe('192.168.1.20')
    expect(tvAddress('gnome-network-displays://sink?ip=fe80::1%25wlp3s0&protocol=4')).toBe('fe80::1')
    expect(tvAddress('gnome-network-displays://sink?protocol=3&device=/org/freedesktop/NetworkManager/Devices/3&peer=/a/b')).toBeNull()
    expect(tvAddress(undefined)).toBeNull()
  })

  it('takes nothing but an address into the firewall rule', () => {
    for (const bad of ['1.2.3.4%22%20accept%20rule', '0.0.0.0/0', '300.1.1.1', '1.2.3', 'tv.example.org', '::/0', '%zz', '', 'a:b', '1.2.3.4%0Aaccept'])
      expect(tvAddress(`gnome-network-displays://sink?ip=${bad}`), bad).toBeNull()
    expect(tvAddress('gnome-network-displays://sink?name=x%26ip=1.2.3.4')).toBeNull()
    expect(doorRule('192.168.1.20')).toBe('rule family="ipv4" source address="192.168.1.20" port port="1025-65535" protocol="tcp" accept')
    expect(doorRule('fe80::1')).toContain('family="ipv6"')
  })

  it('leaves a firewall alone that lets the screen in already', () => {
    expect(letsIn({ target: 'default', ports: [['47645', 'tcp']] })).toBe(false)
    expect(letsIn({ target: 'default', ports: [['1025-65535', 'udp']] })).toBe(false)
    expect(letsIn({ target: 'default', ports: [['1025-65535', 'udp'], ['1025-65535', 'tcp']] })).toBe(true) // Fedora Workstation as it comes
    expect(letsIn({ target: 'ACCEPT', ports: [] })).toBe(true)
    expect(letsIn({ target: 'ACCEPT', ports: [], rules_str: ['rule priority="32767" reject'] })).toBe(false) // a hotspot's zone
    expect(letsIn({})).toBe(false)
  })

  it('knows the adapter an address is reached through', () => {
    expect(routeDevice('192.168.1.20 dev wlp3s0 src 192.168.1.5 uid 1000 \n    cache')).toBe('wlp3s0')
    expect(routeDevice('RTNETLINK answers: Network is unreachable')).toBeNull()
  })

  it('knows a Wi-Fi Direct cast from one over the home network', () => {
    expect(directDevice('gnome-network-displays://sink?peer=/org/freedesktop/NetworkManager/WifiP2PPeer/1&protocol=3&device=/org/freedesktop/NetworkManager/Devices/4')).toBe('/org/freedesktop/NetworkManager/Devices/4')
    expect(['gnome-network-displays://sink?protocol=5&ip=192.168.1.20', 'gnome-network-displays://sink?name=x&device=/etc/passwd', null].map(directDevice)).toEqual([null, null, null])
  })

  it('looks at the home network, not at a VPN or its kill switch', () => {
    const routes = 'default dev pvpnksintrf0 proto static metric 98\ndefault via 192.168.1.1 dev wlp3s0 proto dhcp src 192.168.1.5 metric 600 \n'
    expect(homeAdapter(routes, (name: string) => name === 'wlp3s0')).toBe('wlp3s0')
    expect(homeAdapter(routes, () => false)).toBe('pvpnksintrf0')
    expect(homeAdapter('', () => true)).toBeNull()
  })

  it('tells whether the firewall hides screens on the home network', () => {
    expect([{ services: ['cockpit', 'dhcpv6-client'], ports: [['47645', 'tcp'], ['5353', 'tcp']] }, { target: 'ACCEPT', rules_str: ['rule priority="32767" reject'] }, null].map(letsFind)).toEqual([false, false, false])
    expect([{ services: ['mdns'] }, { ports: [['1025-65535', 'udp']] }, { ports: [['5353', 'udp']] }, { target: 'ACCEPT' }].map(letsFind)).toEqual([true, true, true, true])
  })
})
