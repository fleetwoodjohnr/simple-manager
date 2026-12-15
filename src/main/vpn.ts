// Security → VPN: the VPNs this computer has, Proton VPN's state, and what commonly breaks name lookups or the internet
// around a VPN (spec §15). Reading asks for nothing.
import type { Checked, DnsLink, DnsStatus, LookupResult, VpnConnection, VpnFinding, VpnStatus } from '../shared/ipc-types'
import * as activity from './activity'
import * as changes from './changes'
import { toDnsStatus } from './dns'
import { runTool } from './exec'
import { localSession } from './firewall'
import { call } from './sidecar'

// The names Proton VPN gives the connections that block traffic (its kill switch and IPv6 leak protection)
const LEFTOVER_NAME = /^pvpn(-routed)?-killswitch(-ipv6)?(-perm)?$/
const LEFTOVER_DEVICE = /^(pvpnksintrf|pvpnrouteintrf|ipv6leakintrf)[01]$/

const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '')

export function toConnections(raw: unknown): VpnConnection[] {
  return (Array.isArray(raw) ? (raw as Record<string, unknown>[]) : []).flatMap((c): VpnConnection[] => {
    const name = str(c?.name, 200)
    const uuid = str(c?.uuid, 36)
    const device = str(c?.device, 32)
    const type = str(c?.type, 32)
    const kind = LEFTOVER_NAME.test(name) || LEFTOVER_DEVICE.test(device) ? 'leftover' : name.startsWith('ProtonVPN ') || device === 'proton0' ? 'proton' : type === 'vpn' || type === 'wireguard' ? 'vpn' : type === 'tun' && device ? 'tunnel' : null
    return kind && changes.UUID.test(uuid) ? [{ name, uuid, device, kind, active: !!device }] : []
  })
}

const list = (c: VpnConnection[]) => c.map((x) => `“${x.name}”`).join(', ')
// resolved's routing domain "~.": this link takes every name ("." over D-Bus)
const takesAll = (l: DnsLink) => l.domains.some((d) => d === '.' || d === '~.')

export function findings(connections: VpnConnection[], dns: DnsStatus | null, killSwitch: VpnStatus['killSwitch'], protonInstalled: boolean): VpnFinding[] {
  const out: VpnFinding[] = []
  const left = connections.filter((c) => c.kind === 'leftover')
  if (left.length && !connections.some((c) => c.kind === 'proton' && c.active))
    out.push(
      killSwitch === 2
        ? { id: 'leftover', status: 'attention', title: 'Proton VPN’s permanent kill switch is blocking the internet', detail: 'That is what it’s set to do: nothing leaves this computer until Proton VPN is connected. Connect it, or turn the permanent kill switch off in Proton VPN’s settings.' }
        : { id: 'leftover', status: 'at-risk', title: 'Proton VPN left its blocking connections behind', detail: `${list(left)} can block the internet and name lookups, and no Proton tunnel is up.`, fix: 'restore' }
    )
  const up = connections.filter((c) => c.active && (c.kind === 'vpn' || c.kind === 'proton'))
  const resolved = dns?.resolved
  if (up.length && resolved) {
    const devices = up.map((c) => c.device)
    const tunnels = resolved.links.filter((l) => devices.includes(l.name))
    const others = resolved.links.filter((l) => !devices.includes(l.name) && l.defaultRoute && l.servers.length)
    if (!tunnels.some(takesAll) && others.length) {
      const pinned = dns.connections?.find((c) => c.ignoreAuto && !devices.includes(c.device) && (c.ipv4?.length || c.ipv6?.length))
      out.push({
        id: 'around',
        status: 'attention',
        title: 'Name lookups can go around the VPN',
        detail: `${list(up)} is connected but doesn’t take all lookups, so ${others.map((l) => l.name).join(', ')} is asked too.${pinned ? ` “${pinned.name}” has its own DNS servers chosen.` : ''} For a work VPN meant only for company names, that’s expected.`
      })
    }
    if (tunnels.some((l) => (l.dot || resolved.dot) === 'yes'))
      out.push({ id: 'strict', status: 'at-risk', title: 'Encrypted DNS is required while a VPN is connected', detail: 'VPN DNS servers often don’t offer DNS over TLS, so lookups through the tunnel fail when it’s required (the Strict DNS level). Balanced tries it and falls back.', fix: 'dns-level' })
  }
  if (protonInstalled && killSwitch === 0)
    out.push({ id: 'killswitch-off', status: 'unknown', title: 'Proton VPN’s kill switch is off', detail: 'If the tunnel drops, traffic goes out unprotected. You can turn it on in Proton VPN’s settings; while it’s on, a drop blocks the internet until it reconnects.' })
  return out
}

export async function status(): Promise<Checked<VpnStatus>> {
  if (process.platform !== 'linux') return { ok: false, message: 'VPN status is available on Linux only, so far.' }
  try {
    const [v, d] = await Promise.all([call<Record<string, unknown>>('vpn.status', {}, 30_000), call('dns.status', {}, 20_000).then(toDnsStatus, () => null)])
    const connections = Array.isArray(v.connections) ? toConnections(v.connections) : null
    const p = v.proton && typeof v.proton === 'object' ? (v.proton as Record<string, unknown>) : null
    const killSwitch = v.killswitch === 0 || v.killswitch === 1 || v.killswitch === 2 ? v.killswitch : null
    return {
      ok: true,
      value: {
        connections,
        proton: p && { title: str(p.title), detail: str(p.detail), credential: str(p.credential_detail), lastProblem: str(p.last_problem), lastProblemAt: str(p.last_problem_time, 40) },
        killSwitch,
        findings: findings(connections ?? [], d, killSwitch, !!p)
      }
    }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

export async function lookup(): Promise<Checked<LookupResult>> {
  try {
    const r = await call<Record<string, unknown>>('vpn.lookup', {}, 20_000)
    return { ok: true, value: { ok: r.ok === true, name: str(r.name, 253), interface: str(r.interface, 32) || null, message: str(r.message) || null } }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

const refuse = (message: string) => ({ ok: false as const, message })
const LABEL = { retry: 'Connect Proton VPN again', disconnect: 'Disconnect Proton VPN', signout: 'Sign out of Proton VPN', open: 'Open Proton VPN' }

async function nmcli(args: string[]): Promise<void> {
  const r = await runTool('nmcli', ['--wait', '60', 'connection', ...args], { timeoutMs: 90_000 })
  if (r?.code !== 0) throw new Error(r?.stderr.trim().slice(0, 300) || 'NetworkManager didn’t answer.')
}

/** One thing done to a VPN. Connections are named by NetworkManager's uuid and checked against what status() lists. */
export async function act(req: unknown): Promise<Checked<string>> {
  const r = (req ?? {}) as { do?: unknown; uuid?: unknown }
  const what = r.do
  if (what !== 'up' && what !== 'down' && what !== 'restore' && what !== 'retry' && what !== 'disconnect' && what !== 'signout' && what !== 'open') return refuse('That isn’t something Simple Manager does.')
  if (what !== 'open') {
    const local = await localSession()
    if (local !== true) return refuse(local === false ? 'This is a remote session, and changing the VPN could cut it off. Do it at the computer.' : 'Whether you’re at this computer couldn’t be told, so nothing changed.')
  }
  let label = 'Change a VPN'
  try {
    let done: string
    if (what === 'up' || what === 'down') {
      const s = await status()
      const c = s.ok ? s.value.connections?.find((x) => x.uuid === r.uuid && x.kind === 'vpn') : undefined
      if (!c) return refuse('That VPN isn’t one Simple Manager lists now.')
      label = `${what === 'up' ? 'Connect' : 'Disconnect'} “${c.name}”`
      await nmcli([what, 'uuid', c.uuid])
      done = `${what === 'up' ? 'Connected' : 'Disconnected'}: ${c.name}.`
    } else if (what === 'restore') {
      label = 'Remove Proton VPN’s leftover blocking connections'
      const s = await status()
      // Only what the page offered: leftovers, no Proton tunnel, not the permanent kill switch
      if (!s.ok || !s.value.findings.some((f) => f.fix === 'restore')) return refuse('There is nothing of Proton VPN’s to remove now.')
      const left = s.value.connections!.filter((c) => c.kind === 'leftover')
      for (const c of left) {
        // Removing one can take another with it
        await nmcli(['delete', 'uuid', c.uuid]).catch(async (e) => {
          const now = await status()
          if (!now.ok || now.value.connections?.some((x) => x.uuid === c.uuid)) throw e
        })
      }
      done = `Removed ${list(left)}.`
    } else {
      label = LABEL[what]
      await call('vpn.proton', { action: what }, 180_000)
      done = { retry: 'Proton VPN is connected.', disconnect: 'Proton VPN is disconnected.', signout: 'Signed out. Sign in again in Proton VPN.', open: 'Proton VPN is opening.' }[what]
    }
    activity.record('network', label, 'ok')
    return { ok: true, value: done }
  } catch (e) {
    activity.record('network', label, 'failed', (e as Error).message)
    return refuse((e as Error).message)
  }
}
