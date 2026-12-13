// Turning detected facts into the status vocabulary. Each rule states its evidence in `detail`; unknown stays unknown.
import type { FirewallDetails, FirewallZone, NftState, Status, SystemInfo } from './ipc-types'

export interface Finding {
  status: Status
  label: string
  detail: string
}

const FIREWALL_NAMES: Record<string, string> = { firewalld: 'firewalld', ufw: 'UFW', nftables: 'nftables', windows: 'Windows Defender Firewall', macos: 'the macOS application firewall' }

export function firewallFinding(info: SystemInfo): Finding {
  const { backend, running } = info.firewall
  if (!backend) return { status: 'attention', label: 'No firewall found', detail: 'No supported firewall is installed, so incoming connections are not filtered by one.' }
  const name = FIREWALL_NAMES[backend]
  if (running === true) return { status: 'protected', label: 'On', detail: `${name} is running.` }
  if (running === false) return { status: 'at-risk', label: 'Off', detail: `${name} is installed but not running.` }
  return { status: 'unknown', label: 'Unable to verify', detail: `${name} is installed, but its state can only be read with administrator rights.` }
}

/** nftables, from the helper's ruleset summary. Rules are not interpreted yet: only base chains on the input hook.
 *  'inet' covers IPv4 and IPv6, 'ip' IPv4 only, 'ip6' IPv6 only; arp/bridge/netdev input is not host IP traffic. */
export function nftFinding(s: NftState): Finding {
  if (!s.installed) return { status: 'unknown', label: 'Unable to verify', detail: 'The administrator helper could not find the nft program.' }
  if (s.error) return { status: 'unknown', label: 'Unable to verify', detail: `nftables could not be read: ${s.error}` }
  const chains = (s.inputChains ?? []).filter((c) => ['inet', 'ip', 'ip6'].includes(c.family))
  const drops = (fam: string) => chains.some((c) => c.policy === 'drop' && (c.family === 'inet' || c.family === fam))
  const v4 = drops('ip')
  const v6 = drops('ip6')
  const where = chains.filter((c) => c.policy === 'drop').map((c) => `${c.family} ${c.table} ${c.name}`).join(', ')
  if (v4 && v6) return { status: 'protected', label: 'On', detail: `nftables drops incoming connections unless a rule allows them (${where}).` }
  if (v4 || v6) return { status: 'attention', label: v4 ? 'IPv4 only' : 'IPv6 only', detail: `nftables drops unlisted incoming ${v4 ? 'IPv4' : 'IPv6'} connections (${where}), but not ${v4 ? 'IPv6' : 'IPv4'} ones.` }
  if (s.legacyIptables) return { status: 'unknown', label: 'Unable to verify', detail: 'Legacy iptables rules are loaded. Simple Manager can’t read those yet.' }
  if (chains.length) return { status: 'unknown', label: 'Unable to verify', detail: 'nftables has rules for incoming connections but lets them in by default. Simple Manager can’t yet tell what those rules block.' }
  return { status: 'at-risk', label: 'Off', detail: 'No nftables or legacy iptables rules filter incoming connections.' }
}

/** What a firewalld zone lets in. `everything`: its target accepts all incoming connections. */
export function zoneOpenings(z: FirewallZone): { everything: boolean; items: string[] } {
  const items = [
    ...z.services,
    ...z.ports,
    ...z.protocols.map((p) => `protocol ${p}`),
    ...z.sourcePorts.map((p) => `from port ${p}`),
    ...z.forwardPorts.map((p) => `forwarded ${p}`),
    ...(z.richRules ? [`${z.richRules} custom ${z.richRules === 1 ? 'rule' : 'rules'} Simple Manager can’t describe yet`] : [])
  ]
  return { everything: z.target === 'ACCEPT', items }
}

/** firewalld is running; with zone details, a zone that accepts everything makes it not a protection on that network. */
export function firewalldFinding(info: SystemInfo, details: FirewallDetails | null): Finding {
  const base = firewallFinding(info)
  if (!details || base.status !== 'protected') return base
  const open = Object.entries(details.zones).filter(([, z]) => zoneOpenings(z).everything)
  if (!open.length) return base
  const on = open.flatMap(([, z]) => [...z.interfaces, ...z.sources])
  return {
    status: 'attention',
    label: 'Partly open',
    detail: `firewalld is running, but zone ${open.map(([n]) => `“${n}”`).join(', ')} lets every incoming connection in${on.length ? ` (on ${on.join(', ')})` : ''}.`
  }
}

/** Mandatory access control: SELinux or AppArmor confine programs beyond normal file permissions (Linux only). */
export function macFinding(info: SystemInfo): Finding | null {
  if (info.os.family !== 'linux') return null
  const { selinux, apparmor } = info.security
  if (selinux === 'enforcing') return { status: 'protected', label: 'SELinux enforcing', detail: 'SELinux confines system services and blocks actions its policy does not allow.' }
  if (apparmor) return { status: 'protected', label: 'AppArmor on', detail: 'AppArmor confines the programs that have a profile.' }
  if (selinux === 'permissive') return { status: 'attention', label: 'SELinux permissive', detail: 'SELinux only logs what it would block; it does not block it.' }
  return { status: 'attention', label: 'Not active', detail: 'Neither SELinux nor AppArmor is active, so programs are limited only by normal file permissions.' }
}

export function secureBootFinding(info: SystemInfo): Finding | null {
  if (info.os.family !== 'linux') return null // read on Windows and macOS from M5 (needs their own tools)
  const sb = info.security.secureBoot
  if (sb === 'unsupported') return { status: 'unsupported', label: 'Not available', detail: 'This computer started in legacy BIOS mode, which has no Secure Boot.' }
  if (sb === true) return { status: 'protected', label: 'On', detail: 'The firmware only starts boot software signed by a trusted key.' }
  if (sb === false) return { status: 'attention', label: 'Off', detail: 'The firmware starts boot software whether or not it is signed.' }
  return { status: 'unknown', label: 'Unable to verify', detail: 'The Secure Boot setting could not be read.' }
}
