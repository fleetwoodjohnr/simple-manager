// Network & Internet → DNS (spec §15), read-only so far: what systemd-resolved and NetworkManager use, through the
// sidecar (no password).
import type { Checked, DnsChoice, DnsLink, DnsSettings, DnsStatus, SecurityOutcome } from '../shared/ipc-types'
import * as activity from './activity'
import * as changes from './changes'
import * as hardening from './hardening'
import { localSession } from './firewall'
import { detect } from './platform/detect'
import { call } from './sidecar'

const str = (v: unknown, max = 64) => (typeof v === 'string' ? v.slice(0, max) : '')
const strs = (v: unknown, max = 20) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, max).map((x) => x.slice(0, 260)) : [])
const settings = (r: Record<string, unknown>): DnsSettings => ({ dot: str(r.dot), dnssec: str(r.dnssec), dnssecSupported: r.dnssec_supported === true, llmnr: str(r.llmnr), mdns: str(r.mdns) })

/** The sidecar's answer, checked field by field. */
export function toDnsStatus(raw: unknown): DnsStatus {
  const r = (raw ?? {}) as Record<string, unknown>
  const res = r.resolved && typeof r.resolved === 'object' ? (r.resolved as Record<string, unknown>) : null
  const link = (l: Record<string, unknown>): DnsLink => ({ name: str(l.name), servers: strs(l.servers), current: typeof l.current === 'string' ? l.current : null, domains: strs(l.domains), defaultRoute: l.default_route === true, ...settings(l) })
  return {
    resolved: res && {
      mode: str(res.mode),
      servers: strs(res.servers),
      fallback: strs(res.fallback),
      current: typeof res.current === 'string' ? res.current : null,
      links: Array.isArray(res.links) ? (res.links as Record<string, unknown>[]).filter((l) => l && typeof l === 'object').map(link) : [],
      ...settings(res)
    },
    connections: Array.isArray(r.connections)
      ? (r.connections as Record<string, unknown>[])
          .filter((c) => c && typeof c.device === 'string')
          .map((c) => ({ name: str(c.name, 200), uuid: typeof c.uuid === 'string' && changes.UUID.test(c.uuid) ? c.uuid : null, device: str(c.device), type: str(c.type), ...(Array.isArray(c.ipv4) ? { ipv4: strs(c.ipv4), ipv6: strs(c.ipv6), ignoreAuto: c.ignore_auto === true, dot: str(c.dot) } : {}) }))
      : null,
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

/** Fedora Firewall GUI's provider pinning: one network's DNS from a preset, instead of the network's own, with DNS over
 * TLS tried or required; "automatic" goes back to the network's own. Applied now and saved with the network. It
 * reverts after 60 s unless kept: lookups may fail with the new servers. Only at the computer: applying it to the
 * interface (NetworkManager's network-control) is free there, and anywhere else asks every time, revert included. */
export async function setProvider(req: unknown): Promise<SecurityOutcome> {
  const r = (req ?? {}) as DnsChoice
  if (typeof r.uuid !== 'string' || !changes.UUID.test(r.uuid) || typeof r.provider !== 'string' || typeof r.always !== 'boolean') return refuse('That isn’t a change Simple Manager makes.')
  const info = await detect(true)
  if (!info.install.privileged) return refuse(info.install.reason)
  const local = await localSession()
  if (local !== true) return refuse(local === false ? 'This is a remote session: changing DNS from here could leave lookups broken with no way to undo it by itself. Change it at the computer.' : 'Whether you’re at this computer couldn’t be told, so DNS wasn’t changed.')
  const s = await status()
  const conn = s.ok ? s.value.connections?.find((c) => c.uuid === r.uuid) : undefined
  const p = s.ok ? s.value.providers.find((x) => x.id === r.provider) : undefined
  if (!conn || !p) return refuse('That network isn’t connected now, or that provider isn’t one Simple Manager offers.')
  const auto = p.ipv4.length + p.ipv6.length === 0
  const at = (a: string) => (p.name ? `${a}#${p.name}` : a)
  const want: changes.NetworkDns = {
    ipv4: { servers: p.ipv4.map(at), ignore_auto: !auto },
    ipv6: { servers: p.ipv6.map(at), ignore_auto: !auto },
    dot: auto || !p.name ? 'default' : r.always ? 'yes' : 'opportunistic'
  }
  if (!changes.validDns(want)) return refuse('That provider’s servers don’t look right, so nothing changed.')
  const short = p.label.split(' — ')[0]
  const label = auto ? `Use the network’s own DNS on “${conn.name}”` : `Use ${short} for DNS on “${conn.name}”${r.always ? ', always encrypted' : ''}`
  let res: { changed: boolean; partial: boolean; previous?: unknown; problem?: unknown }
  try {
    res = await call('network.dns', { uuid: r.uuid, ...want }, 180_000)
  } catch (e) {
    activity.record('network', label, changes.outcome(e), (e as Error).message)
    return changes.failed(e)
  }
  if (!res.changed) return { ok: true, value: null }
  const note = res.partial && typeof res.problem === 'string' ? res.problem.slice(0, 300) : undefined
  activity.record('network', label, note ? 'info' : 'ok', note ?? 'Applied now and saved with the network.')
  // The sidecar returns what it read before; without it there is nothing to put back
  if (!changes.validDns(res.previous)) return { ok: true, value: null }
  const c = await changes.record({ module: 'network', key: `dns:${r.uuid}`, title: `${conn.name} (${conn.device})`, label, note }, { kind: 'network-dns', uuid: r.uuid, dns: res.previous }, 60)
  return { ok: true, value: c }
}
