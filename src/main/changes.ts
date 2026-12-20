// Changes made from Simple Manager's pages, kept so they can be undone: the Security Center's fixes (spec §13, Restore)
// and the Firewall page's (§14). One list for both. A change that could cut a connection reverts by itself unless kept
// in time, from this process: the sidecar that made it is still running, so firewalld's polkit keeps the password.
// Quitting first reverts it then; a crash or a killed app leaves it marked pending, and the next start reverts it.
import { randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import type { SecurityChange, SecurityOutcome } from '../shared/ipc-types'
import * as activity from './activity'
import { runTool } from './exec'
import { runHelper } from './helper'
import { detect } from './platform/detect'
import { call, SidecarError } from './sidecar'
import { atomicWrite, readJson, userFile } from './store'

export type GsName = 'idle-delay' | 'lock-enabled' | 'disable-camera' | 'disable-microphone' | 'location' | 'remember-recent-files' | 'remember-app-usage'
const BOOL = /^(true|false)$/
export const GS: Record<GsName, [schema: string, key: string, valid: RegExp]> = {
  'idle-delay': ['org.gnome.desktop.session', 'idle-delay', /^(uint32 )?\d{1,6}$/],
  'lock-enabled': ['org.gnome.desktop.screensaver', 'lock-enabled', BOOL],
  'disable-camera': ['org.gnome.desktop.privacy', 'disable-camera', BOOL],
  'disable-microphone': ['org.gnome.desktop.privacy', 'disable-microphone', BOOL],
  location: ['org.gnome.system.location', 'enabled', BOOL],
  'remember-recent-files': ['org.gnome.desktop.privacy', 'remember-recent-files', BOOL],
  'remember-app-usage': ['org.gnome.desktop.privacy', 'remember-app-usage', BOOL]
}
export const RANGES = ['1025-65535/tcp', '1025-65535/udp']
// The sidecar checks these again, and that firewalld has the zone and the service
export const NAME = /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,63}$/
export const PORT = /^(\d{1,5})(?:-(\d{1,5}))?\/(tcp|udp|sctp|dccp)$/
export const UNIT = /^[A-Za-z0-9@._:-]{1,200}\.(service|timer|socket)$/
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A NetworkManager connection's own DNS, as the sidecar's network.dns takes and returns it. */
export interface NetworkDns {
  ipv4: { servers: string[]; ignore_auto: boolean }
  ipv6: { servers: string[]; ignore_auto: boolean }
  dot: 'default' | 'no' | 'opportunistic' | 'yes'
}
const HOST = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/
/** "address" or "address#server-name", of the given IP version. */
const server = (s: unknown, v: 4 | 6) => typeof s === 'string' && isIP(s.split('#')[0]) === v && (!s.includes('#') || HOST.test(s.slice(s.indexOf('#') + 1)))
export function validDns(d: unknown): d is NetworkDns {
  const x = d as NetworkDns
  const fam = (f: NetworkDns['ipv4'] | undefined, v: 4 | 6) => !!f && Array.isArray(f.servers) && f.servers.length <= 8 && f.servers.every((s) => server(s, v)) && typeof f.ignore_auto === 'boolean'
  return !!x && fam(x.ipv4, 4) && fam(x.ipv6, 6) && ['default', 'no', 'opportunistic', 'yes'].includes(x.dot)
}

export type Undo =
  /** A Security Center firewall fix: the sidecar's security.undo. */
  | { kind: 'firewall'; key: string; ports?: string[] }
  | { kind: 'gsettings'; name: GsName; value: string }
  /** A service or port in a zone: undone by the opposite change. */
  | { kind: 'zone'; zone: string; op: 'add' | 'remove'; service?: string; port?: string }
  /** Panic mode: undone by turning it off. */
  | { kind: 'panic' }
  /** The default zone, as it was. */
  | { kind: 'default-zone'; zone: string }
  /** A network's zone, saved with its NetworkManager connection: undone by putting the old one back ("" = default). */
  | { kind: 'network-zone'; uuid: string; zone: string }
  /** A hardening level or local names, as it was: undone by the helper setting it back. */
  | { kind: 'hardening'; verb: 'dns-level' | 'crypto-level' | 'local-names'; value: string }
  /** A network's own DNS, as it was: undone by setting it back. */
  | { kind: 'network-dns'; uuid: string; dns: NetworkDns }
  /** Several networks' DNS (one choice for every saved network), each as it was. */
  | { kind: 'network-dns-many'; items: { uuid: string; dns: NetworkDns }[] }
  /** A login app turned off in your autostart folder: what was written, and the file before (null: there was none). */
  | { kind: 'autostart'; id: string; wrote: string; original: string | null }
  /** A service of yours disabled: undone by enabling it again. */
  | { kind: 'user-unit'; unit: string }

interface Stored extends SecurityChange {
  undo: Undo
  /** Activity's module: 'security' or 'firewall'. */
  module: string
  /** Made to revert by itself and not kept yet (records from before 0.10 have none: never reverted at start). */
  pending?: true
}

// The name from 0.4.0, when only the Security Center made changes: its records have no module
const file = () => userFile('security-changes.json')
const timers = new Map<string, NodeJS.Timeout>()
/** A change waits to be kept or undone by itself (its timer lives here, with the sidecar's authorization). */
export const awaitingKeep = () => timers.size > 0

function validUndo(u: Undo | undefined): boolean {
  switch (u?.kind) {
    case 'firewall':
      return typeof u.key === 'string' && (u.ports === undefined || (Array.isArray(u.ports) && u.ports.every((p) => RANGES.includes(p))))
    case 'gsettings':
      return u.name in GS && typeof u.value === 'string' && GS[u.name][2].test(u.value)
    case 'zone':
      return typeof u.zone === 'string' && NAME.test(u.zone) && (u.op === 'add' || u.op === 'remove') && (typeof u.service === 'string' ? NAME.test(u.service) && u.port === undefined : typeof u.port === 'string' && PORT.test(u.port))
    case 'panic':
      return true
    case 'default-zone':
      return typeof u.zone === 'string' && NAME.test(u.zone)
    case 'hardening':
      return (u.verb === 'local-names' ? ['on', 'off'] : ['off', 'basic', 'balanced', 'strict']).includes(u.value) && ['dns-level', 'crypto-level', 'local-names'].includes(u.verb)
    case 'network-dns':
      return typeof u.uuid === 'string' && UUID.test(u.uuid) && validDns(u.dns)
    case 'network-dns-many':
      return Array.isArray(u.items) && u.items.length > 0 && u.items.length <= 100 && u.items.every((i) => typeof i?.uuid === 'string' && UUID.test(i.uuid) && validDns(i.dns))
    case 'network-zone':
      return typeof u.uuid === 'string' && UUID.test(u.uuid) && typeof u.zone === 'string' && (u.zone === '' || NAME.test(u.zone))
    case 'autostart':
      return typeof u.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9 _.+@-]{0,200}\.desktop$/.test(u.id) && typeof u.wrote === 'string' && u.wrote.length < 65536 && (u.original === null || (typeof u.original === 'string' && u.original.length < 65536))
    case 'user-unit':
      return typeof u.unit === 'string' && UNIT.test(u.unit)
    default:
      return false
  }
}
function valid(c: unknown): c is Stored {
  const o = c as Stored
  return (
    typeof o?.id === 'string' && typeof o.key === 'string' && typeof o.title === 'string' && typeof o.label === 'string' && typeof o.at === 'number' &&
    (o.note === undefined || typeof o.note === 'string') && (o.module === undefined || ['security', 'firewall', 'network', 'privacy', 'startup'].includes(o.module)) && (o.pending === undefined || o.pending === true) && validUndo(o.undo)
  )
}
async function load(): Promise<Stored[]> {
  const raw = await readJson<unknown>(file(), [])
  return Array.isArray(raw) ? raw.filter(valid).map((c) => ({ ...c, module: c.module ?? 'security' })) : []
}
const save = (all: Stored[]) => atomicWrite(file(), JSON.stringify(all.slice(0, 50), null, 2))
/** What the pages show: the countdown runs only in the process that made the change (quitting reverts it; after a
 * crash, the next start does). */
const shown = ({ undo: _u, module: _m, pending: _p, ...c }: Stored): SecurityChange => ({ ...c, revertAt: timers.has(c.id) ? c.revertAt : null })

export const list = async (): Promise<SecurityChange[]> => (await load()).map(shown)

/** Puts a network's DNS back. A connection that's gone (a VPN app deletes its own when it disconnects, a network
 * forgotten since) has nothing to put back. */
async function restoreDns(uuid: string, dns: NetworkDns): Promise<void> {
  try {
    await call('network.dns', { uuid, ...dns }, 180_000)
  } catch (e) {
    if (!(e instanceof SidecarError && e.code === 'bad-request' && /no such connection/i.test(e.message))) throw e
  }
}

export function failed(e: unknown): SecurityOutcome {
  const cancelled = e instanceof SidecarError && e.code === 'cancelled'
  return { ok: false, cancelled, message: (e as Error).message }
}
export const outcome = (e: unknown) => (e instanceof SidecarError && e.code === 'cancelled' ? 'cancelled' : 'failed')

export async function setGs(name: GsName, value: string): Promise<void> {
  const [schema, key] = GS[name]
  const r = await runTool('gsettings', ['set', schema, key, value], { timeoutMs: 5000 })
  if (r?.code !== 0) throw new Error(`gsettings couldn’t change ${key}${r?.stderr ? `: ${r.stderr.trim()}` : ''}.`)
}

/** Keeps a change that was just made, so it can be undone; with confirmSeconds, it reverts by itself unless kept. */
export async function record(c: { module: string; key: string; title: string; label: string; note?: string }, undo: Undo, confirmSeconds?: number): Promise<SecurityChange> {
  const at = Date.now()
  const change: Stored = { id: randomUUID(), ...c, at, revertAt: confirmSeconds ? at + confirmSeconds * 1000 : null, undo, ...(confirmSeconds ? { pending: true as const } : {}) }
  if (!c.note) delete change.note
  await save([change, ...(await load())])
  if (confirmSeconds) timers.set(change.id, setTimeout(() => void undo_(change.id, 'timer'), confirmSeconds * 1000))
  return shown(change)
}

/** Drops records that no longer describe the system (panic mode turned off from the Firewall page, say). */
export async function forget(which: (u: Undo) => boolean): Promise<void> {
  const all = await load()
  for (const c of all.filter((c) => which(c.undo))) clearTimeout(timers.get(c.id)), timers.delete(c.id)
  await save(all.filter((c) => !which(c.undo)))
}

export async function keep(id: string): Promise<void> {
  clearTimeout(timers.get(id))
  const all = await load()
  const c = all.find((x) => x.id === id)
  if (c?.pending) await save(all.map((x) => (x.id === id ? { ...x, pending: undefined, revertAt: null } : x)))
  if (timers.delete(id)) activity.record(c?.module ?? 'security', 'Kept a change', 'ok', c?.label)
}

/** Quitting: every change still waiting to be kept is reverted now, while this process still has the authorization
 * that made it. One that fails stays pending, for the next start. */
export async function revertWaiting(): Promise<void> {
  for (const id of [...timers.keys()]) await undo_(id, 'quit')
}

/** At start: changes that waited to be kept when Simple Manager last closed (it crashed or was killed). Each is tried
 * once; one that can't be reverted stays in the list, and the history says why. */
export async function revertLeftOver(): Promise<void> {
  const all = await load()
  const left = all.filter((c) => c.pending && !timers.has(c.id))
  if (!left.length) return
  await save(all.map((c) => (left.includes(c) ? { ...c, pending: undefined, revertAt: null } : c)))
  for (const c of left) await undo_(c.id, 'start')
}

export const undo = (id: string) => undo_(id, false)

const WHY = { timer: 'not kept in time', quit: 'not kept before Simple Manager quit', start: 'not kept before Simple Manager last closed' }
async function undo_(id: string, auto: false | keyof typeof WHY): Promise<SecurityOutcome> {
  clearTimeout(timers.get(id))
  timers.delete(id)
  const c = (await load()).find((x) => x.id === id)
  if (!c) return { ok: false, cancelled: false, message: 'That change is no longer recorded.' }
  const action = `Undo: ${c.label}`
  const u = c.undo
  try {
    if (u.kind === 'gsettings') await setGs(u.name, u.value)
    else if (u.kind === 'autostart') await (await import('./startup')).restoreAutostart(u.id, u.wrote, u.original)
    else if (u.kind === 'user-unit') {
      const r = await runTool('systemctl', ['--user', 'enable', '--', u.unit], { timeoutMs: 15_000 })
      if (r?.code !== 0) throw new Error(r?.stderr.trim() || 'systemctl isn’t available.')
    } else {
      const info = await detect()
      if (!info.install.privileged) throw new Error(info.install.reason)
      // Up to 3 minutes: the system's password prompt, if it asks
      if (u.kind === 'firewall') await call('security.undo', { key: u.key, ...(u.ports ? { ports: u.ports } : {}) }, 180_000)
      else if (u.kind === 'zone') await call('firewall.change', { zone: u.zone, op: u.op === 'add' ? 'remove' : 'add', ...(u.service ? { service: u.service } : { port: u.port }) }, 180_000)
      else if (u.kind === 'default-zone') await call('firewall.default_zone', { zone: u.zone }, 180_000)
      else if (u.kind === 'network-zone') await call('network.zone', { uuid: u.uuid, zone: u.zone }, 180_000)
      else if (u.kind === 'network-dns') await restoreDns(u.uuid, u.dns)
      else if (u.kind === 'network-dns-many') {
        // Every network tried; the first failure is reported, and the record stays to try again (those already put
        // back are left as they are)
        const failures: unknown[] = []
        for (const i of u.items) await restoreDns(i.uuid, i.dns).catch((e) => failures.push(e))
        if (failures.length) throw failures[0]
      }
      else if (u.kind === 'hardening') {
        const r = await runHelper(u.verb, u.value)
        if (!r.ok) throw r.cancelled ? new SidecarError('cancelled', r.message) : new Error(r.message)
      }
      else await call('firewall.panic', { on: false }, 180_000)
    }
  } catch (e) {
    // Not undone: the change stays, and can still be undone from the list. Only closing changes revert by
    // themselves, so a failed revert leaves the more closed state.
    activity.record(c.module, action, outcome(e), `${auto ? `${WHY[auto][0].toUpperCase()}${WHY[auto].slice(1)}, but reverting it failed: ` : ''}${(e as Error).message}`)
    return failed(e)
  }
  await save((await load()).filter((x) => x.id !== id))
  activity.record(c.module, action, 'ok', auto ? `${c.title}: ${WHY[auto]}, so it was reverted.` : c.title)
  return { ok: true, value: null }
}
