// Firewall reads beyond detection: firewalld through the sidecar, nftables through the administrator helper.
import type { Checked, FirewallDetails, FirewallEvents, FirewallPage, FirewallService, FirewallZone, ListeningSocket, NftState } from '../shared/ipc-types'
import * as activity from './activity'
import { runTool } from './exec'
import { runHelper } from './helper'
import { detect } from './platform/detect'
import { call } from './sidecar'

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** The sidecar's answer, checked field by field (it relays what firewalld said). */
export function toFirewallDetails(raw: unknown): FirewallDetails {
  const r = (raw ?? {}) as Record<string, unknown>
  const zones: Record<string, FirewallZone> = {}
  for (const [name, z] of Object.entries((r.zones ?? {}) as Record<string, Record<string, unknown>>)) {
    zones[name] = {
      interfaces: strs(z?.interfaces),
      sources: strs(z?.sources),
      target: typeof z?.target === 'string' ? z.target : null,
      services: strs(z?.services),
      ports: strs(z?.ports),
      protocols: strs(z?.protocols),
      sourcePorts: strs(z?.source_ports),
      forwardPorts: strs(z?.forward_ports),
      richRules: typeof z?.rich_rules === 'number' ? z.rich_rules : 0,
      description: typeof z?.description === 'string' ? z.description : '',
      trust: typeof z?.trust === 'string' ? z.trust : ''
    }
  }
  const services: Record<string, FirewallService> = {}
  for (const [name, v] of Object.entries((r.services ?? {}) as Record<string, Record<string, unknown> | null>)) {
    if (!v) continue
    services[name] = {
      label: typeof v.label === 'string' ? v.label : name,
      summary: typeof v.summary === 'string' ? v.summary : '',
      risk: v.risk === 'low' || v.risk === 'high' ? v.risk : 'medium',
      ports: Array.isArray(v.ports) ? strs(v.ports) : null
    }
  }
  const connections = Array.isArray(r.connections)
    ? (r.connections as Record<string, unknown>[]).filter((c) => typeof c?.device === 'string').map((c) => ({ name: String(c.name ?? ''), type: String(c.type ?? ''), device: String(c.device) }))
    : null
  return {
    defaultZone: typeof r.default_zone === 'string' ? r.default_zone : '',
    panicMode: r.panic_mode === true,
    zones,
    logDenied: typeof r.log_denied === 'string' ? r.log_denied : null,
    services,
    connections
  }
}

/** ss -H -tulnp: one line per listening socket. Other users' programs aren't named (ss shows them to root only). */
export function parseSs(text: string): Omit<ListeningSocket, 'reach' | 'why'>[] {
  const out: Omit<ListeningSocket, 'reach' | 'why'>[] = []
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/)
    if (f.length < 5 || (f[0] !== 'tcp' && f[0] !== 'udp')) continue
    const local = f[4]
    const at = local.lastIndexOf(':')
    const port = Number(local.slice(at + 1))
    if (at < 1 || !Number.isInteger(port) || port < 1 || port > 65535) continue
    const address = local.slice(0, at).replace(/[[\]]/g, '')
    const program = /users:\(\("([^"]{1,64})"/.exec(f.slice(6).join(' '))?.[1] ?? null
    if (!out.some((o) => o.proto === f[0] && o.address === address && o.port === port)) out.push({ proto: f[0], address, port, program })
  }
  return out
}

const LOOPBACK = /^(127\.|::1$|::ffff:127\.|localhost$)/

/** "8000-9000/tcp" covers 8443/tcp. */
function covers(spec: string, port: number, proto: string): boolean {
  const m = /^(\d+)(?:-(\d+))?\/(\w+)$/.exec(spec)
  return !!m && m[3] === proto && port >= Number(m[1]) && port <= Number(m[2] ?? m[1])
}

/** Whether other computers can reach a listening socket through firewalld's active zones. Only what firewalld says
 * is judged: rich rules, policies and forwarding are named as what can't be, never guessed. */
export function judge(s: Omit<ListeningSocket, 'reach' | 'why'>, d: FirewallDetails | null, owners: Record<string, string> = {}): ListeningSocket {
  const [address, scope] = s.address.split('%')
  const iface = scope ?? owners[address] // a socket bound to one interface's address
  if (LOOPBACK.test(address) || iface === 'lo') return { ...s, reach: 'local', why: 'Only programs on this computer can connect.' }
  if (!d) return { ...s, reach: 'unknown', why: 'firewalld’s zones weren’t read, so whether other computers can connect isn’t known.' }
  if (d.panicMode) return { ...s, reach: 'closed', why: 'Panic mode blocks all network traffic.' }
  let zones = Object.entries(d.zones).filter(([, z]) => (iface ? z.interfaces.includes(iface) : z.interfaces.length || z.sources.length))
  if (iface && !zones.length) {
    // An interface in no zone gets firewalld's default zone
    if (!d.zones[d.defaultZone]) return { ...s, reach: 'unknown', why: `${iface} is in no zone, so firewalld’s default zone “${d.defaultZone}” applies, and it isn’t active, so it wasn’t read.` }
    zones = [[d.defaultZone, d.zones[d.defaultZone]]]
  }
  const open: string[] = []
  const unsure: string[] = []
  for (const [name, z] of zones) {
    const from = z.sources.length && !z.interfaces.length ? ` (from ${z.sources.join(', ')} only)` : ''
    if (z.target === 'ACCEPT') open.push(`zone “${name}” lets every connection in${from}`)
    else if (z.protocols.includes(s.proto)) open.push(`zone “${name}” allows all ${s.proto.toUpperCase()}${from}`)
    else {
      const port = z.ports.find((p) => covers(p, s.port, s.proto))
      const svc = z.services.find((n) => d.services[n]?.ports?.some((p) => covers(p, s.port, s.proto)))
      if (port) open.push(`zone “${name}” allows port ${port}${from}`)
      else if (svc) open.push(`zone “${name}” allows ${d.services[svc].label}${from}`)
      else if (z.richRules || z.services.some((n) => !d.services[n] || d.services[n].ports === null)) unsure.push(name)
    }
  }
  if (open.length) return { ...s, reach: 'open', why: `Other computers can connect: ${open.join('; ')}.` }
  if (unsure.length) return { ...s, reach: 'unknown', why: `No zone lists it, but ${unsure.map((n) => `“${n}”`).join(', ')} has rules Simple Manager can’t read yet.` }
  if (!zones.length) return { ...s, reach: 'unknown', why: iface ? `firewalld has no active zone for ${iface}.` : 'firewalld has no active zone.' }
  return { ...s, reach: 'closed', why: 'The firewall refuses other computers’ connections to it.' }
}

/** ip -j addr: which interface each local address belongs to. */
export function addressOwners(json: string): Record<string, string> {
  const owners: Record<string, string> = {}
  try {
    for (const link of JSON.parse(json) as { ifname?: unknown; addr_info?: { local?: unknown }[] }[]) {
      for (const a of link.addr_info ?? []) if (typeof link.ifname === 'string' && typeof a.local === 'string') owners[a.local] = link.ifname
    }
  } catch {
    // unread: sockets on one address are then judged against every active zone
  }
  return owners
}

async function listening(d: FirewallDetails | null): Promise<Checked<ListeningSocket[]>> {
  const ip = await runTool('ip', ['-j', 'addr', 'show'], { timeoutMs: 10_000 })
  const owners = ip?.code === 0 ? addressOwners(ip.stdout) : {}
  const r = await runTool('ss', ['-H', '-tulnp'], { timeoutMs: 10_000 })
  if (!r) return { ok: false, message: 'ss (from iproute2) isn’t installed, so listening programs couldn’t be listed.' }
  if (r.code !== 0) return { ok: false, message: `ss couldn’t list listening programs${r.stderr ? `: ${r.stderr.trim()}` : ''}.` }
  const order = { open: 0, unknown: 1, closed: 2, local: 3 }
  return { ok: true, value: mergeWildcards(parseSs(r.stdout).map((s) => judge(s, d, owners))).sort((a, b) => order[a.reach] - order[b.reach] || a.port - b.port || a.proto.localeCompare(b.proto)) }
}

/** A program listening on every IPv4 and every IPv6 address, judged the same for both: one row, "*". */
export function mergeWildcards(all: ListeningSocket[]): ListeningSocket[] {
  const same = (a: ListeningSocket, b: ListeningSocket) => a.proto === b.proto && a.port === b.port && a.program === b.program && a.reach === b.reach && a.why === b.why
  const v6 = all.filter((s) => s.address === '::')
  return all.flatMap((s) => {
    if (s.address === '::' && all.some((o) => o.address === '0.0.0.0' && same(o, s))) return []
    return s.address === '0.0.0.0' && v6.some((o) => same(o, s)) ? [{ ...s, address: '*' }] : [s]
  })
}

export function toEvents(raw: unknown): FirewallEvents {
  const r = (raw ?? {}) as Record<string, unknown>
  const hourly = Array.isArray(r.hourly) ? r.hourly.map((n) => (typeof n === 'number' && n >= 0 ? n : 0)) : []
  const top = Array.isArray(r.top_ports) ? (r.top_ports as unknown[][]) : []
  return {
    total: typeof r.total === 'number' ? r.total : 0,
    hourly,
    topPorts: top.filter((t) => Array.isArray(t)).map(([port, count, name]) => ({ port: Number(port), count: Number(count), name: typeof name === 'string' ? name : null })).filter((t) => t.port > 0 && t.count > 0),
    limited: r.limited === true
  }
}

/** Everything the Firewall page shows. Read-only, and never asks for a password. */
export async function page(): Promise<FirewallPage> {
  const fw = await details()
  const d = fw?.ok ? fw.value : null
  const [listen, events] = await Promise.all([
    process.platform === 'linux' ? listening(d) : Promise.resolve<Checked<ListeningSocket[]>>({ ok: false, message: 'Listing listening programs is available on Linux only, so far.' }),
    d && d.logDenied && d.logDenied !== 'off'
      ? call('firewall.events', {}, 30_000).then((e): Checked<FirewallEvents> => ({ ok: true, value: toEvents(e) }), (e: Error): Checked<FirewallEvents> => ({ ok: false, message: e.message }))
      : Promise.resolve(null)
  ])
  return { details: fw, listening: listen, events }
}

export async function details(): Promise<Checked<FirewallDetails> | null> {
  const info = await detect()
  if (info.firewall.backend !== 'firewalld' || info.firewall.running !== true) return null
  try {
    return { ok: true, value: toFirewallDetails(await call('firewall.summary')) }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

export function toNftState(o: Record<string, unknown>): NftState {
  const chains = Array.isArray(o.input_chains) ? (o.input_chains as Record<string, unknown>[]) : []
  return {
    installed: o.installed === true,
    ...(typeof o.error === 'string' ? { error: o.error } : {}),
    ...(typeof o.tables === 'number' ? { tables: o.tables } : {}),
    legacyIptables: o.legacy_iptables === true,
    inputChains: chains.map((c) => ({ family: String(c?.family ?? ''), table: String(c?.table ?? ''), name: String(c?.name ?? ''), policy: String(c?.policy ?? '') }))
  }
}

export async function checkNft(): Promise<Checked<NftState>> {
  const info = await detect()
  if (info.firewall.backend !== 'nftables') return { ok: false, message: 'This computer does not use nftables directly.' }
  if (!info.install.privileged) return { ok: false, message: info.install.reason }
  const r = await runHelper('nft-state')
  if (!r.ok) {
    activity.record('firewall', 'Check nftables with administrator rights', r.cancelled ? 'cancelled' : 'failed', r.message)
    return { ok: false, message: r.message }
  }
  const state = toNftState(r.value)
  activity.record('firewall', 'Checked nftables with administrator rights', 'ok', state.error ?? `${state.tables ?? 0} tables, ${state.inputChains?.length ?? 0} input chains`)
  return { ok: true, value: state }
}
