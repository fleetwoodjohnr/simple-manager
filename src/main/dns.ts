// Network & Internet → DNS (spec §15), read-only so far: what systemd-resolved and NetworkManager use, through the
// sidecar (no password).
import type { Checked, DnsLink, DnsSettings, DnsStatus } from '../shared/ipc-types'
import { call } from './sidecar'

const str = (v: unknown, max = 64) => (typeof v === 'string' ? v.slice(0, max) : '')
const strs = (v: unknown, max = 20) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, max).map((x) => x.slice(0, 260)) : [])
const settings = (r: Record<string, unknown>): DnsSettings => ({ dot: str(r.dot), dnssec: str(r.dnssec), dnssecSupported: r.dnssec_supported === true, llmnr: str(r.llmnr), mdns: str(r.mdns) })

/** The sidecar's answer, checked field by field. */
export function toDnsStatus(raw: unknown): DnsStatus {
  const r = (raw ?? {}) as Record<string, unknown>
  const res = r.resolved && typeof r.resolved === 'object' ? (r.resolved as Record<string, unknown>) : null
  const link = (l: Record<string, unknown>): DnsLink => ({ name: str(l.name), servers: strs(l.servers), current: typeof l.current === 'string' ? l.current : null, domains: strs(l.domains), defaultRoute: l.default_route === true, ...settings(l) })
  const fg = r.firewall_gui && typeof r.firewall_gui === 'object' ? (r.firewall_gui as Record<string, unknown>) : null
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
          .map((c) => ({ name: str(c.name, 200), device: str(c.device), type: str(c.type), ...(Array.isArray(c.ipv4) ? { ipv4: strs(c.ipv4), ipv6: strs(c.ipv6), ignoreAuto: c.ignore_auto === true, dot: str(c.dot) } : {}) }))
      : null,
    dropins: strs(r.dropins),
    firewallGui: fg && { level: typeof fg.level === 'string' ? fg.level : null, localNames: fg.local_names === true }
  }
}

export async function status(): Promise<Checked<DnsStatus>> {
  if (process.platform !== 'linux') return { ok: false, message: 'Reading DNS settings is available on Linux only, so far.' }
  try {
    return { ok: true, value: toDnsStatus(await call('dns.status', {}, 20_000)) }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}
