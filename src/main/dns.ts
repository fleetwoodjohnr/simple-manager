// Network & Internet → DNS (spec §15), read-only so far: what systemd-resolved and NetworkManager use, through the
// sidecar (no password).
import type { Checked, DnsChoice, DnsLink, DnsSettings, DnsStatus, SecurityOutcome } from '../shared/ipc-types'
import * as activity from './activity'
import * as changes from './changes'
import * as hardening from './hardening'
import { localSession } from './firewall'
import { detect } from './platform/detect'
import { call } from './sidecar'

/** Where a DNS choice is saved: Wi-Fi, wired, mobile broadband. Never a VPN, WireGuard, or the dummy and bridge
 * connections VPN apps make for their kill switch (Proton's pvpn-killswitch-ipv6 holds DNS ::1 on purpose). The
 * sidecar refuses the others too. */
export const DNS_TYPES = ['802-11-wireless', '802-3-ethernet', 'gsm', 'cdma', 'pppoe']
const VPN_TYPES = ['vpn', 'wireguard', 'tun']

const str = (v: unknown, max = 64) => (typeof v === 'string' ? v.slice(0, max) : '')
const strs = (v: unknown, max = 20) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, max).map((x) => x.slice(0, 260)) : [])
const settings = (r: Record<string, unknown>): DnsSettings => ({ dot: str(r.dot), dnssec: str(r.dnssec), dnssecSupported: r.dnssec_supported === true, llmnr: str(r.llmnr), mdns: str(r.mdns) })

/** The sidecar's answer, checked field by field. */
export function toDnsStatus(raw: unknown): DnsStatus {
  const r = (raw ?? {}) as Record<string, unknown>
  const res = r.resolved && typeof r.resolved === 'object' ? (r.resolved as Record<string, unknown>) : null
  const link = (l: Record<string, unknown>): DnsLink => ({ name: str(l.name), servers: strs(l.servers), current: typeof l.current === 'string' ? l.current : null, domains: strs(l.domains), defaultRoute: l.default_route === true, ...settings(l) })
  const connections: DnsStatus['connections'] = Array.isArray(r.connections)
    ? (r.connections as Record<string, unknown>[])
        .filter((c) => c && typeof c.device === 'string')
        .map((c) => ({ name: str(c.name, 200), uuid: typeof c.uuid === 'string' && changes.UUID.test(c.uuid) ? c.uuid : null, device: str(c.device), type: str(c.type), ...(Array.isArray(c.ipv4) ? { ipv4: strs(c.ipv4), ipv6: strs(c.ipv6), ignoreAuto: c.ignore_auto === true, dot: str(c.dot) } : {}) }))
    : null
  const links = res && Array.isArray(res.links) ? (res.links as Record<string, unknown>[]).filter((l) => l && typeof l === 'object').map(link) : []
  // A VPN answers lookups while it's connected: by its connection type, or by holding resolved's catch-all domain "~."
  // on an interface that isn't one of your networks
  const own = new Set((connections ?? []).filter((c) => DNS_TYPES.includes(c.type)).map((c) => c.device))
  const vpn = (connections ?? []).find((c) => VPN_TYPES.includes(c.type))?.name ?? links.find((l) => l.domains.includes('~.') && !own.has(l.name))?.name ?? null
  return {
    resolved: res && {
      mode: str(res.mode),
      servers: strs(res.servers),
      fallback: strs(res.fallback),
      current: typeof res.current === 'string' ? res.current : null,
      links,
      ...settings(res)
    },
    connections,
    saved: Array.isArray(r.saved)
      ? (r.saved as Record<string, unknown>[])
          .filter((c) => c && typeof c.uuid === 'string' && changes.UUID.test(c.uuid) && DNS_TYPES.includes(str(c.type)))
          .map((c) => ({ name: str(c.name, 200), uuid: c.uuid as string, type: str(c.type) }))
          .slice(0, 100)
      : null,
    vpn,
    dropins: strs(r.dropins),
    level: null,
    firewallGuiInstalled: false,
    providers: Array.isArray(r.providers)
      ? (r.providers as Record<string, unknown>[])
          .filter((p) => p && /^[a-z0-9-]{1,32}$/.test(str(p.id)))
          .map((p) => ({ id: str(p.id), label: str(p.label, 200), detail: str(p.detail, 2000), ipv4: strs(p.ipv4, 8), ipv6: strs(p.ipv6, 8), name: str(p.name, 253) }))
      : [],
    unavailable: null,
    changes: []
  }
}

export async function status(): Promise<Checked<DnsStatus>> {
  try {
    const info = await detect()
    if (info.os.family !== 'linux') return { ok: false, message: 'Reading DNS settings is available on Linux only, so far.' }
    const [d, h] = await Promise.all([call('dns.status', {}, 20_000), hardening.status()])
    const l = h.firewallGui ?? h.own
    return { ok: true, value: { ...toDnsStatus(d), level: l && { dns: l.dns, localNames: l.localNames, byFirewallGui: !!h.firewallGui }, firewallGuiInstalled: h.firewallGuiInstalled, unavailable: info.install.privileged ? null : info.install.reason, changes: h.changes } }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

const refuse = (message: string): SecurityOutcome => ({ ok: false, cancelled: false, message })

/** Fedora Firewall GUI's provider pinning, for every saved Wi-Fi, wired and mobile broadband network: their DNS from
 * a preset instead of each network's own, with DNS over TLS tried or required; "automatic" goes back to the networks'
 * own. Saved with each network and applied now to those connected. A VPN's own connections are never changed: while one
 * is connected it keeps answering lookups. It reverts after 60 s unless kept: lookups may fail with the new servers.
 * Only at the computer: applying it to the interface (NetworkManager's network-control) is free there, and anywhere
 * else asks every time, revert included. */
export async function setProvider(req: unknown): Promise<SecurityOutcome> {
  const r = (req ?? {}) as DnsChoice
  if (typeof r.provider !== 'string' || typeof r.always !== 'boolean') return refuse('That isn’t a change Simple Manager makes.')
  const info = await detect(true)
  if (!info.install.privileged) return refuse(info.install.reason)
  const local = await localSession()
  if (local !== true) return refuse(local === false ? 'This is a remote session: changing DNS from here could leave lookups broken with no way to undo it by itself. Change it at the computer.' : 'Whether you’re at this computer couldn’t be told, so DNS wasn’t changed.')
  const s = await status()
  const p = s.ok ? s.value.providers.find((x) => x.id === r.provider) : undefined
  const saved = (s.ok ? (s.value.saved ?? []) : []).filter((c) => DNS_TYPES.includes(c.type))
  if (!p) return refuse('That provider isn’t one Simple Manager offers.')
  if (!saved.length) return refuse('No saved Wi-Fi, wired or mobile broadband network was found, so nothing changed.')
  const auto = p.ipv4.length + p.ipv6.length === 0
  const at = (a: string) => (p.name ? `${a}#${p.name}` : a)
  const want: changes.NetworkDns = {
    ipv4: { servers: p.ipv4.map(at), ignore_auto: !auto },
    ipv6: { servers: p.ipv6.map(at), ignore_auto: !auto },
    dot: auto || !p.name ? 'default' : r.always ? 'yes' : 'opportunistic'
  }
  if (!changes.validDns(want)) return refuse('That provider’s servers don’t look right, so nothing changed.')
  const short = p.label.split(' — ')[0]
  const every = `every saved network (${saved.length})`
  const label = auto ? `Use each network’s own DNS on ${every}` : `Use ${short} for DNS on ${every}${r.always ? ', always encrypted' : ''}`
  const previous: { uuid: string; dns: changes.NetworkDns }[] = []
  const problems: string[] = []
  for (const c of saved) {
    let res: { changed: boolean; partial: boolean; previous?: unknown; problem?: unknown }
    try {
      res = await call('network.dns', { uuid: c.uuid, ...want }, 180_000)
    } catch (e) {
      // The password refused: stop, keeping what was already changed undoable
      if (changes.outcome(e) === 'cancelled') {
        if (!previous.length) {
          activity.record('network', label, 'cancelled', (e as Error).message)
          return changes.failed(e)
        }
        problems.push(`Stopped before the rest: ${(e as Error).message}`)
        break
      }
      problems.push(`${c.name}: ${(e as Error).message}`)
      continue
    }
    if (res.changed && changes.validDns(res.previous)) previous.push({ uuid: c.uuid, dns: res.previous })
    if (res.partial && typeof res.problem === 'string') problems.push(`${c.name}: ${res.problem}`)
  }
  const note = problems.length ? problems.join(' ').slice(0, 600) : undefined
  if (!previous.length) {
    if (note) activity.record('network', label, 'failed', note)
    return note ? refuse(note) : { ok: true, value: null }
  }
  activity.record('network', label, note ? 'info' : 'ok', note ?? `Saved with ${previous.length === 1 ? 'one network' : `${previous.length} networks`} and applied to those connected now.`)
  const c = await changes.record({ module: 'network', key: 'dns:all', title: `DNS on ${previous.length === 1 ? 'one network' : `${previous.length} networks`}`, label, note }, { kind: 'network-dns-many', items: previous }, 60)
  return { ok: true, value: c }
}
