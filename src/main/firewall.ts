// Firewall reads beyond detection: firewalld through the sidecar, nftables through the administrator helper.
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Checked, FirewallDetails, FirewallEvents, FirewallPage, FirewallService, FirewallShield, FirewallZone, ListeningSocket, NetworkZone, NftState, SecurityOutcome, ZoneChange } from '../shared/ipc-types'
import * as activity from './activity'
import * as changes from './changes'
import { runTool } from './exec'
import { runHelper } from './helper'
import { detect } from './platform/detect'
import { call } from './sidecar'

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** The sidecar's answer, checked field by field (it relays what firewalld said). */
export function toFirewallDetails(raw: unknown): FirewallDetails {
  const r = (raw ?? {}) as Record<string, unknown>
  const zones = toZones(r.zones)
  const otherZones = toZones(r.others)
  const services: Record<string, FirewallService> = {}
  for (const [name, v] of Object.entries((r.services ?? {}) as Record<string, Record<string, unknown> | null>)) {
    if (!v) continue
    services[name] = {
      label: typeof v.label === 'string' ? v.label : name,
      summary: typeof v.summary === 'string' ? v.summary : '',
      risk: v.risk === 'low' || v.risk === 'high' ? v.risk : 'medium',
      ports: Array.isArray(v.ports) ? strs(v.ports) : null,
      advice: typeof v.advice === 'string' ? v.advice : '',
      common: v.common === true
    }
  }
  const connections = Array.isArray(r.connections)
    ? (r.connections as Record<string, unknown>[])
        .filter((c) => typeof c?.device === 'string')
        .map((c) => ({ name: String(c.name ?? ''), type: String(c.type ?? ''), device: String(c.device), uuid: typeof c.uuid === 'string' && changes.UUID.test(c.uuid) ? c.uuid : null, zone: typeof c.zone === 'string' ? c.zone : null }))
    : null
  return {
    defaultZone: typeof r.default_zone === 'string' ? r.default_zone : '',
    panicMode: r.panic_mode === true,
    zones,
    logDenied: typeof r.log_denied === 'string' ? r.log_denied : null,
    services,
    connections,
    otherZones,
    portNames: Object.fromEntries(Object.entries((r.port_names ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'))
  }
}

function toZones(raw: unknown): Record<string, FirewallZone> {
  const zones: Record<string, FirewallZone> = {}
  for (const [name, z] of Object.entries((raw ?? {}) as Record<string, Record<string, unknown>>)) {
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
  return zones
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
  const services = d
    ? await call<{ services?: unknown }>('firewall.services', {}, 15_000).then(
        (r) => (Array.isArray(r.services) ? (r.services as { name?: unknown; label?: unknown }[]).filter((x) => typeof x.name === 'string' && changes.NAME.test(x.name)).map((x) => ({ name: String(x.name), label: typeof x.label === 'string' ? x.label : String(x.name) })) : []),
        () => []
      )
    : []
  // Panic mode also ends when firewalld or the computer restarts: its record would only mislead
  if (d && !d.panicMode) await changes.forget((u) => u.kind === 'panic')
  return { details: fw, listening: listen, events, changes: await changes.list(), unavailable: d ? await mayChange(false) : null, allServices: services, shield: d ? await shield() : null }
}

/** Simple Manager's GNOME Shell extension (packaging/gnome-extension): the shield in the top bar. */
export const EXTENSION = 'simple-manager@fleetwoodjohnr.github.io'

/** A string array as gsettings prints it: ['a', "it's"] or @as []. */
export const parseStrv = (text: string): string[] => [...text.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g)].map((m) => (m[1] ?? m[2]).replace(/\\(.)/g, '$1'))
export const formatStrv = (list: string[]): string => `[${list.map((s) => `'${s.replace(/[\\']/g, '\\$&')}'`).join(', ')}]`

const shellSetting = (key: string) => runTool('gsettings', ['get', 'org.gnome.shell', key], { timeoutMs: 5000 }).then((r) => (r?.code === 0 ? r.stdout.trim() : null))

/** Offered on GNOME with firewalld, where the rpm or deb installed the extension; null elsewhere. Reading asks for nothing. */
export async function shield(): Promise<FirewallShield | null> {
  const info = await detect()
  const dirs = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean)
  if (!/gnome/i.test(info.desktop.environment ?? '') || info.firewall.backend !== 'firewalld') return null
  if (!dirs.some((d) => existsSync(path.join(d, 'gnome-shell', 'extensions', EXTENSION, 'metadata.json')))) return null
  const [enabled, disabled, allOff, shown] = await Promise.all([
    shellSetting('enabled-extensions'),
    shellSetting('disabled-extensions'),
    shellSetting('disable-user-extensions'),
    runTool('gnome-extensions', ['info', EXTENSION], { timeoutMs: 5000 })
  ])
  if (enabled === null) return null
  const on = parseStrv(enabled).includes(EXTENSION) && !parseStrv(disabled ?? '').includes(EXTENSION)
  // The running shell finds a newly installed extension only at the next login
  const state = shown?.code === 0 ? (/State:\s*(.+)/.exec(shown.stdout)?.[1].trim() ?? null) : null
  const note = !on
    ? null
    : allOff === 'true'
      ? 'GNOME’s extensions are turned off (Extensions app → Use Extensions), so it isn’t shown.'
      : state === null
        ? 'It appears after you log out and back in.'
        : ['ERROR', 'OUT OF DATE'].includes(state)
          ? `GNOME Shell couldn’t start it (${state.toLowerCase()}).`
          : null
  return { on, note }
}

/** Turns the shield on or off: your own GNOME setting, so no password. GNOME's own switch for all extensions is left alone. */
export async function setShield(on: unknown): Promise<SecurityOutcome> {
  if (typeof on !== 'boolean') throw new Error('Invalid request')
  const label = on ? 'Show the firewall shield in the top bar' : 'Stop showing the firewall shield in the top bar'
  const [now, enabled, disabled] = await Promise.all([shield(), shellSetting('enabled-extensions'), shellSetting('disabled-extensions')])
  if (!now || enabled === null) return { ok: false, cancelled: false, message: 'The shield comes with the rpm and deb, on GNOME with firewalld.' }
  const others = (v: string | null) => parseStrv(v ?? '').filter((u) => u !== EXTENSION)
  const set = (key: string, list: string[]) => runTool('gsettings', ['set', 'org.gnome.shell', key, formatStrv(list)], { timeoutMs: 5000 })
  const results = await Promise.all([
    set('enabled-extensions', on ? [...others(enabled), EXTENSION] : others(enabled)),
    ...(on && parseStrv(disabled ?? '').includes(EXTENSION) ? [set('disabled-extensions', others(disabled))] : [])
  ])
  if (results.some((r) => r?.code !== 0)) {
    activity.record('firewall', label, 'failed', 'GNOME’s settings couldn’t be changed')
    return { ok: false, cancelled: false, message: 'GNOME’s settings couldn’t be changed.' }
  }
  activity.record('firewall', label, 'ok')
  return { ok: true, value: null }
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

const refuse = (message: string): SecurityOutcome => ({ ok: false, cancelled: false, message })

/** Changes go to firewalld only where it is the running firewall (spec §14: another manager's settings aren't
 * touched), and only from an installed package (docs/PRIVILEGE_MODEL.md, rule 2). */
async function mayChange(refresh = true): Promise<string | null> {
  const info = await detect(refresh)
  if (info.firewall.backend !== 'firewalld' || info.firewall.running !== true) return 'firewalld isn’t this computer’s running firewall, so Simple Manager doesn’t change it.'
  return info.install.privileged ? null : info.install.reason
}

/** Allow, or stop allowing, one service or port in one zone. Stopping reverts by itself after 60 s unless kept,
 * since it can cut a connection in use; allowing is reviewed first and can be undone. */
export async function change(req: unknown): Promise<SecurityOutcome> {
  const r = (req ?? {}) as ZoneChange
  const ok =
    typeof r.zone === 'string' && changes.NAME.test(r.zone) && (r.op === 'add' || r.op === 'remove') && (r.service === undefined) !== (r.port === undefined) &&
    (r.service === undefined || (typeof r.service === 'string' && changes.NAME.test(r.service))) && (r.port === undefined || (typeof r.port === 'string' && changes.PORT.test(r.port)))
  if (!ok) return refuse('That isn’t a change Simple Manager makes.')
  const why = await mayChange()
  if (why) return refuse(why)
  const what = r.service ? `service “${r.service}”` : `port ${r.port}`
  const label = r.op === 'add' ? `Allow ${what} in “${r.zone}”` : `Stop allowing ${what} in “${r.zone}”`
  let res: { changed: boolean; partial: boolean; problem?: unknown }
  try {
    // Up to 3 minutes: the system's password prompt, if it asks
    res = await call('firewall.change', { zone: r.zone, op: r.op, ...(r.service ? { service: r.service } : { port: r.port }) }, 180_000)
  } catch (e) {
    activity.record('firewall', label, changes.outcome(e), (e as Error).message)
    return changes.failed(e)
  }
  if (!res.changed) return { ok: true, value: null }
  const note = res.partial ? (typeof res.problem === 'string' ? `Only partly done: ${res.problem.slice(0, 300)}` : 'Changed for now, but not saved for after a restart: firewalld refused the permanent change.') : undefined
  const undo: changes.Undo = { kind: 'zone', zone: r.zone, op: r.op, ...(r.service ? { service: r.service } : { port: r.port }) }
  const c = await changes.record({ module: 'firewall', key: `zone:${r.zone}:${r.service ?? r.port}`, title: `Zone “${r.zone}”`, label, note }, undo, r.op === 'remove' ? 60 : undefined)
  activity.record('firewall', label, note ? 'info' : 'ok', note ?? 'Now and after restarts.')
  return { ok: true, value: c }
}

/** Whether this login session is at the computer (logind's Remote=no). null: can't tell. */
export async function localSession(): Promise<boolean | null> {
  const r = await runTool('loginctl', ['show-session', process.env.XDG_SESSION_ID || 'auto', '-p', 'Remote', '--value'], { timeoutMs: 5000 })
  const v = r?.code === 0 ? r.stdout.trim() : ''
  return v === 'no' ? true : v === 'yes' ? false : null
}

/** Panic mode drops every packet, in and out. Turned on only from a session at the computer, and it turns itself off
 * after 60 s unless kept: screen sharing into the desktop's own session counts as local, and would be cut off. The
 * revert reaches firewalld over the system bus, a local socket the firewall doesn't filter. Runtime only. */
export async function panic(on: unknown): Promise<SecurityOutcome> {
  if (typeof on !== 'boolean') return refuse('On or off.')
  const why = await mayChange()
  if (why) return refuse(why)
  if (on) {
    const local = await localSession()
    if (local !== true) return refuse(local === false ? 'This is a remote session: panic mode would cut it off, with no way back from here. Turn it on at the computer.' : 'Whether you’re at this computer couldn’t be told, and panic mode would cut off a remote session, so it wasn’t turned on.')
  }
  const label = on ? 'Turn on panic mode' : 'Turn off panic mode'
  let res: { changed: boolean }
  try {
    res = await call('firewall.panic', { on }, 180_000)
  } catch (e) {
    activity.record('firewall', label, changes.outcome(e), (e as Error).message)
    return changes.failed(e)
  }
  if (on) {
    if (!res.changed) return { ok: true, value: null }
    const c = await changes.record({ module: 'firewall', key: 'panic', title: 'All network traffic blocked', label }, { kind: 'panic' }, 60)
    activity.record('firewall', label, 'ok', 'Every packet in and out is dropped until it’s turned off, firewalld restarts or the computer restarts.')
    return { ok: true, value: c }
  }
  await changes.forget((u) => u.kind === 'panic')
  activity.record('firewall', label, 'ok', res.changed ? undefined : 'It was already off.')
  return { ok: true, value: null }
}

/** Put a network in a zone, saved with its NetworkManager connection (Fedora Firewall GUI's zone assignment). It
 * reverts by itself after 60 s unless kept: the new zone may not allow what the old one did. */
export async function networkZone(req: unknown): Promise<SecurityOutcome> {
  const r = (req ?? {}) as NetworkZone
  if (typeof r.uuid !== 'string' || !changes.UUID.test(r.uuid) || typeof r.zone !== 'string' || (r.zone !== '' && !changes.NAME.test(r.zone))) return refuse('That isn’t a change Simple Manager makes.')
  const why = await mayChange()
  if (why) return refuse(why)
  const d = await details()
  const conn = d?.ok ? d.value.connections?.find((c) => c.uuid === r.uuid) : undefined
  if (!conn) return refuse('That network isn’t saved on this computer any more.')
  const label = `Put “${conn.name}” in ${r.zone ? `zone “${r.zone}”` : 'the default zone'}`
  let res: { changed: boolean; partial: boolean; previous?: unknown; problem?: unknown }
  try {
    res = await call('network.zone', { uuid: r.uuid, zone: r.zone }, 180_000)
  } catch (e) {
    activity.record('firewall', label, changes.outcome(e), (e as Error).message)
    return changes.failed(e)
  }
  if (!res.changed) return { ok: true, value: null }
  const previous = typeof res.previous === 'string' && (res.previous === '' || changes.NAME.test(res.previous)) ? res.previous : null
  const note = res.partial && typeof res.problem === 'string' ? res.problem.slice(0, 300) : undefined
  activity.record('firewall', label, note ? 'info' : 'ok', note ?? `Was ${previous ? `“${previous}”` : 'the default zone'}.`)
  // The sidecar refuses to change a zone it couldn't put back, so previous is known
  if (previous === null) return { ok: true, value: null }
  // A network that isn't connected has no connection to cut, so it doesn't revert by itself
  const c = await changes.record({ module: 'firewall', key: `network:${r.uuid}`, title: conn.device ? `${conn.name} (${conn.device})` : conn.name, label, note }, { kind: 'network-zone', uuid: r.uuid, zone: previous }, conn.device ? 60 : undefined)
  return { ok: true, value: c }
}

/** The zone for networks without one of their own. It reverts after 60 s unless kept: it may cut the connection in use. */
export async function defaultZone(zone: unknown): Promise<SecurityOutcome> {
  if (typeof zone !== 'string' || !changes.NAME.test(zone)) return refuse('That isn’t a change Simple Manager makes.')
  const why = await mayChange()
  if (why) return refuse(why)
  const label = `Make “${zone}” the default zone`
  let res: { changed: boolean; previous?: unknown }
  try {
    res = await call('firewall.default_zone', { zone }, 180_000)
  } catch (e) {
    activity.record('firewall', label, changes.outcome(e), (e as Error).message)
    return changes.failed(e)
  }
  if (!res.changed || typeof res.previous !== 'string' || !changes.NAME.test(res.previous)) return { ok: true, value: null }
  activity.record('firewall', label, 'ok', `Was “${res.previous}”.`)
  const c = await changes.record({ module: 'firewall', key: 'default-zone', title: 'Default zone', label }, { kind: 'default-zone', zone: res.previous }, 60)
  return { ok: true, value: c }
}
