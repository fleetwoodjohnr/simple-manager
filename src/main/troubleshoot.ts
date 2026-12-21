// Troubleshooting (spec §29): guided checks for the problems people actually have, read-only. Each flow looks at one
// thing after another, says what it found at each step, and ends with what that most likely means and where to fix it.
// The checks change nothing. Two steps reach out: the internet flow looks up one name and opens one connection. Where the
// fix is one safe step you could do yourself (unmute, a volume, the Wi-Fi radio, restarting the sound system), the
// result offers it, from a fixed list of commands run as you (fix below).
import dns from 'node:dns'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { TroubleshootFix, TroubleshootFlow, TroubleshootResult, TroubleshootStep, TroubleshootVerdict } from '../shared/ipc-types'
import * as activity from './activity'
import { runTool } from './exec'
import * as dnsStatus from './dns'
import * as hardware from './hardware'
import * as performance from './performance'
import * as storage from './storage'
import * as vpn from './vpn'

export const FLOWS: TroubleshootFlow[] = [
  { id: 'internet', title: 'No internet', summary: 'Checks the connection, the route out, name lookups and a direct connection, to tell a dead connection from a name (DNS) problem.', reaches: 'Looks up one name (example.com) and opens a connection to 1.1.1.1 (Cloudflare) on port 443, sending nothing.' },
  { id: 'wifi', title: 'Wi-Fi problems', summary: 'Checks the Wi-Fi switch, whether the adapter is blocked, whether it is connected, and the signal.', reaches: null },
  { id: 'sound', title: 'No sound', summary: 'Checks the sound system, the chosen output, mute and volume.', reaches: null },
  { id: 'slow', title: 'Slow computer', summary: 'Checks memory, free space, what is using the processor, the power mode and whether it slowed itself down.', reaches: null },
  { id: 'hot', title: 'Overheating', summary: 'Checks the temperatures against their limits, whether the processor slowed itself, and what is working it hard.', reaches: null },
  { id: 'dns', title: 'Websites won’t load by name', summary: 'Checks the DNS service, which servers each network asks, encrypted-DNS settings and a VPN, then looks a name up.', reaches: 'Looks up one name (fedoraproject.org) through your DNS servers.' },
  { id: 'disk', title: 'Running out of space', summary: 'Checks how full each drive is, what cleanup could give back, and what is in the Trash.', reaches: null },
  { id: 'services', title: 'Something failed to start', summary: 'Lists the system and user services that failed, which often explains a missing feature after start-up.', reaches: null },
  { id: 'crashes', title: 'An app keeps crashing', summary: 'Lists the programs that crashed in the last week, from the system’s crash records.', reaches: null }
]

const step = (title: string, state: TroubleshootStep['state'], detail: string): TroubleshootStep => ({ title, state, detail })
const verdict = (state: TroubleshootVerdict['state'], title: string, text: string, goto?: TroubleshootVerdict['goto'], fix?: TroubleshootVerdict['fix']): TroubleshootVerdict => ({ state, title, text, ...(goto ? { goto } : {}), ...(fix ? { fix } : {}) })

const FIXES: Record<TroubleshootFix, { tool: string; args: string[]; done: string; failed: string }> = {
  'sound-restart': { tool: 'systemctl', args: ['--user', 'restart', '--', 'pipewire.service', 'pipewire-pulse.service', 'wireplumber.service'], done: 'Restarted the sound system', failed: 'Couldn’t restart the sound system' },
  unmute: { tool: 'wpctl', args: ['set-mute', '@DEFAULT_AUDIO_SINK@', '0'], done: 'Unmuted the sound output', failed: 'Couldn’t unmute the sound output' },
  volume: { tool: 'wpctl', args: ['set-volume', '@DEFAULT_AUDIO_SINK@', '0.5'], done: 'Set the sound output to 50%', failed: 'Couldn’t set the volume' },
  'wifi-on': { tool: 'nmcli', args: ['radio', 'wifi', 'on'], done: 'Turned Wi-Fi on', failed: 'Couldn’t turn Wi-Fi on' }
}

/** One of the fixes a result offers: a fixed command, run as you. */
export async function fix(id: unknown): Promise<{ ok: boolean; message: string }> {
  const f = typeof id === 'string' ? FIXES[id as TroubleshootFix] : undefined
  if (!f || !Object.hasOwn(FIXES, id as string)) throw new Error('Invalid request')
  const r = await runTool(f.tool, f.args, { timeoutMs: 20_000 })
  const ok = r?.code === 0
  const message = ok ? `${f.done}.` : `${f.failed}: ${(r?.stderr || r?.stdout || `${f.tool} isn’t available`).trim().split('\n')[0]}`
  activity.record('troubleshooting', f.done, ok ? 'ok' : 'failed', ok ? undefined : message)
  return { ok, message }
}

// ---------- Parsers ----------

/** `wpctl get-volume @DEFAULT_AUDIO_SINK@`: "Volume: 0.45" or "Volume: 0.00 [MUTED]". */
export function parseWpctlVolume(text: string): { volume: number; muted: boolean } | null {
  const m = /^Volume:\s*([\d.]+)(\s*\[MUTED\])?/m.exec(text)
  return m ? { volume: Number(m[1]), muted: !!m[2] } : null
}

/** `rfkill list`: each radio with whether software or hardware blocks it. */
export function parseRfkill(text: string): { name: string; soft: boolean; hard: boolean }[] {
  return text
    .split(/\n(?=\d+:)/)
    .map((b) => {
      const name = /^\d+:\s*[^:]+:\s*(.+)$/m.exec(b)?.[1].trim()
      return name ? { name, soft: /Soft blocked:\s*yes/i.test(b), hard: /Hard blocked:\s*yes/i.test(b) } : null
    })
    .filter((r): r is { name: string; soft: boolean; hard: boolean } => !!r)
}

/** `nmcli -t -f DEVICE,TYPE,STATE device`. */
export function parseDevices(text: string): { device: string; type: string; state: string }[] {
  return text.split('\n').map((l) => l.split(':')).filter((p) => p.length >= 3 && p[0]).map((p) => ({ device: p[0], type: p[1], state: p.slice(2).join(':') }))
}

/** `nmcli -t -f IN-USE,SIGNAL,SSID dev wifi`: the signal (0–100) of the network in use. */
export function parseWifiSignal(text: string): number | null {
  for (const l of text.split('\n')) {
    const m = /^\*:(\d{1,3}):/.exec(l)
    if (m) return Math.min(100, Number(m[1]))
  }
  return null
}

/** `ip -j route show default`: is there a way out, and through which link. */
export function parseDefaultRoute(json: string): { gateway: string | null; dev: string | null } | null {
  try {
    const rows = JSON.parse(json) as { gateway?: unknown; dev?: unknown }[]
    const r = Array.isArray(rows) ? rows[0] : null
    return r ? { gateway: typeof r.gateway === 'string' ? r.gateway : null, dev: typeof r.dev === 'string' ? r.dev : null } : null
  } catch {
    return null
  }
}

// ---------- What each flow concludes from what it found ----------

type Fact = boolean | null // null: couldn't be told

export function concludeInternet(f: { link: Fact; route: Fact; lookup: Fact; direct: Fact }): TroubleshootVerdict {
  const net = { section: 'network', label: 'Open Network & Internet' }
  if (f.link === false) return verdict('found', 'This computer isn’t connected to a network', 'No network link has an address. Connect to Wi-Fi or plug in a cable. If you are connected and still see this, the router may not be handing out addresses.', net)
  if (f.route === false) return verdict('found', 'Connected, but with no way out', 'A link has an address, but nothing says where to send traffic for the internet. The router may be down, or its cable or signal is bad. Restarting the router is the usual fix.', net)
  if (f.lookup === false && f.direct === true) return verdict('found', 'The connection works, names don’t', 'A direct connection succeeds but looking up a name fails. That is a DNS problem: the DNS server in use isn’t answering, or a VPN left a setting behind. Check the DNS settings, and the VPN tab of the Security Center if you use a VPN.', { section: 'network', label: 'Open DNS settings' })
  if (f.lookup === false && f.direct === false) return verdict('found', 'Nothing gets out', 'Neither a name lookup nor a direct connection works, so traffic isn’t leaving. The router or your provider is the likely cause, or a firewall or VPN kill switch is blocking it.', net)
  if (f.lookup === true && f.direct === false) return verdict('found', 'Names resolve, but connections fail', 'Lookups work but a direct connection to a public address does not. A firewall, a VPN or a provider blocking that address could do this. Try another website to be sure.', net)
  if (f.lookup === true || f.direct === true) return verdict('fine', 'The internet is reachable', 'A name lookup and a connection both worked just now. If one site still fails, the problem is with that site.')
  return verdict('unclear', 'Couldn’t tell', 'The checks could not be completed on this system.')
}

export function concludeWifi(f: { radios: { name: string; soft: boolean; hard: boolean }[] | null; enabled: Fact; adapter: Fact; connected: Fact; signal: number | null }): TroubleshootVerdict {
  const goto = { section: 'network', label: 'Open Network & Internet' }
  const wifi = f.radios?.find((r) => /wireless|wlan|wi-?fi/i.test(r.name))
  if (wifi?.hard) return verdict('found', 'A hardware switch turns Wi-Fi off', 'The laptop’s Wi-Fi key or switch is off. Slide the switch or press the Wi-Fi key (often with an aeroplane icon). Software can’t undo it.')
  if (f.adapter === false) return verdict('found', 'No Wi-Fi adapter is found', 'The system doesn’t see a Wi-Fi adapter. It may be missing a driver, be turned off in the BIOS, or be unplugged (USB adapters).', { section: 'hardware', label: 'Open Hardware' })
  if (wifi?.soft || f.enabled === false) return verdict('found', 'Wi-Fi is switched off', 'Wi-Fi is turned off in software (or airplane mode is on). Turn it on here, or from the network menu at the top right.', goto, { id: 'wifi-on', label: 'Turn Wi-Fi on' })
  if (f.connected === false) return verdict('found', 'Wi-Fi is on but not connected', 'The adapter works but isn’t connected to a network. Pick your network in the network menu. If it keeps failing, the password may have changed.', goto)
  if (f.signal !== null && f.signal < 30) return verdict('found', 'The signal is weak', `The signal is ${f.signal}%. Move closer to the router, or away from walls and microwaves. A weak signal causes slowness and drops.`, goto)
  if (f.connected === true) return verdict('fine', 'Wi-Fi looks fine', f.signal !== null ? `Connected, with a ${f.signal}% signal.` : 'Connected.')
  return verdict('unclear', 'Couldn’t tell', 'The checks could not be completed on this system.')
}

export function concludeSound(f: { server: Fact; sink: Fact; sinkVolume: { volume: number; muted: boolean } | null }): TroubleshootVerdict {
  if (f.server === false) return verdict('found', 'The sound system isn’t running', 'PipeWire (the program that plays sound) isn’t answering. Restarting it, or logging out and in, usually brings it back.', undefined, { id: 'sound-restart', label: 'Restart the sound system' })
  if (f.sink === false) return verdict('found', 'No sound output is chosen', 'The sound system runs, but has no speakers or headphones to play on. Plug in or reconnect the device, or pick one in the system’s Sound settings.')
  if (f.sinkVolume?.muted) return verdict('found', 'The output is muted', 'Sound is turned off (muted) on the chosen output. Unmute it here, with the volume key or in the Sound settings.', undefined, { id: 'unmute', label: 'Unmute' })
  if (f.sinkVolume && f.sinkVolume.volume < 0.02) return verdict('found', 'The volume is at zero', 'The chosen output is at zero volume. Turn it up here, with the volume key or in the Sound settings.', undefined, { id: 'volume', label: 'Set the volume to 50%' })
  if (f.sinkVolume) return verdict('fine', 'The sound settings look fine', `The output isn’t muted and the volume is ${Math.round(f.sinkVolume.volume * 100)}%. If an app is silent, check its own volume in the Sound settings, and that the right output (speakers or headphones) is chosen.`)
  return verdict('unclear', 'Couldn’t tell', 'The checks could not be completed on this system.')
}

/** `systemctl list-units --state=failed --plain --no-legend`: the unit names. */
export function parseFailedUnits(text: string): string[] {
  return text.split('\n').map((l) => l.trim().split(/\s+/)[0]).filter((u) => /^[\w@.:-]+\.(service|socket|mount|timer|path|target|swap|automount)$/.test(u ?? ''))
}

/** `coredumpctl list --json=short`: crashes per program, most first. */
export function parseCoredumps(json: string): { exe: string; count: number; last: number }[] {
  try {
    const rows = JSON.parse(json) as { exe?: unknown; time?: unknown }[]
    const by = new Map<string, { exe: string; count: number; last: number }>()
    for (const r of Array.isArray(rows) ? rows : []) {
      if (typeof r?.exe !== 'string' || typeof r.time !== 'number') continue
      const e = by.get(r.exe) ?? { exe: r.exe, count: 0, last: 0 }
      e.count++
      e.last = Math.max(e.last, Math.floor(r.time / 1000)) // microseconds
      by.set(r.exe, e)
    }
    return [...by.values()].sort((a, b) => b.count - a.count || b.last - a.last)
  } catch {
    return []
  }
}

export function concludeDns(f: { resolved: Fact; servers: Fact; strict: string | null; vpn: string | null; lookup: Fact }): TroubleshootVerdict {
  const goto = { section: 'network', label: 'Open DNS settings' }
  if (f.lookup === true) return verdict('fine', 'Names are found', `A test lookup worked just now${f.vpn ? `, through “${f.vpn}”` : ''}. If one site still fails, the problem is with that site.`)
  if (f.resolved === false) return verdict('found', 'The DNS service isn’t running', 'systemd-resolved, which turns names into addresses, isn’t running. Restarting the computer usually brings it back.')
  if (f.servers === false) return verdict('found', 'No network has DNS servers', 'None of your networks says which DNS servers to ask. Reconnect to the network, or choose a DNS provider under Network & Internet.', goto)
  if (f.lookup === false && f.vpn) return verdict('found', `“${f.vpn}” isn’t answering lookups`, 'A VPN answers lookups while it is connected, and it didn’t answer. Disconnect and connect it again; if Proton VPN left blocking connections behind, the Security Center’s VPN tab can remove them.', { section: 'security', label: 'Open the Security Center' })
  if (f.lookup === false && f.strict) return verdict('found', 'Encrypted DNS is required, and it fails', `“${f.strict}” requires encrypted lookups (DNS over TLS), and the lookup failed. Some networks block it. Choose “When the server supports it”, or another provider.`, goto)
  if (f.lookup === false) return verdict('found', 'The DNS servers aren’t answering', 'The servers your network uses didn’t answer. Choose another DNS provider under Network & Internet, or restart the router.', goto)
  return verdict('unclear', 'Couldn’t tell', 'The checks could not be completed on this system.')
}

// ---------- Gathering (the part that touches the system) ----------

const failed = (e: unknown) => (e as Error).message

async function internet(): Promise<TroubleshootResult> {
  const steps: TroubleshootStep[] = []
  const links = Object.entries(os.networkInterfaces()).flatMap(([name, list]) => (list ?? []).filter((a) => !a.internal && a.family === 'IPv4' && !a.address.startsWith('169.254.')).map(() => name))
  const link = links.length > 0
  steps.push(step('A network link has an address', link ? 'ok' : 'problem', link ? `Connected through ${[...new Set(links)].join(', ')}.` : 'No link has an address (apart from this computer itself).'))
  let route: Fact = null
  if (process.platform === 'linux') {
    const r = await runTool('ip', ['-j', 'route', 'show', 'default'], { timeoutMs: 5000 })
    const d = r?.code === 0 ? parseDefaultRoute(r.stdout) : null
    route = r?.code === 0 ? d !== null : null
    steps.push(step('There is a way out (a default route)', route === null ? 'unknown' : route ? 'ok' : 'problem', d ? `Traffic leaves through ${d.dev ?? 'a link'}${d.gateway ? ` to ${d.gateway}` : ''}.` : route === false ? 'No default route.' : 'The routing table couldn’t be read.'))
  } else steps.push(step('There is a way out (a default route)', 'skipped', 'Not checked on this system.'))
  let lookup: Fact
  try {
    await Promise.race([dns.promises.lookup('example.com'), new Promise<never>((_, no) => setTimeout(() => no(new Error('no answer in 5 seconds')), 5000))])
    lookup = true
    steps.push(step('A name can be looked up', 'ok', 'example.com was found.'))
  } catch (e) {
    lookup = false
    steps.push(step('A name can be looked up', 'problem', `example.com wasn’t found: ${failed(e)}.`))
  }
  const direct = await new Promise<boolean>((resolve) => {
    const s = net.connect({ host: '1.1.1.1', port: 443, timeout: 4000 })
    s.once('connect', () => (s.destroy(), resolve(true)))
    for (const ev of ['error', 'timeout'] as const) s.once(ev, () => (s.destroy(), resolve(false)))
  })
  steps.push(step('A direct connection works (no names involved)', direct ? 'ok' : 'problem', direct ? 'Connected to 1.1.1.1.' : 'Couldn’t connect to 1.1.1.1 within 4 seconds.'))
  return { flow: 'internet', steps, verdict: concludeInternet({ link, route, lookup, direct }), at: Date.now() }
}

async function wifi(): Promise<TroubleshootResult> {
  if (process.platform !== 'linux') return unavailable('wifi', 'This check reads NetworkManager, which is Linux only. On this system use the network settings.')
  const steps: TroubleshootStep[] = []
  const rf = await runTool('rfkill', ['list'], { timeoutMs: 5000 })
  const radios = rf?.code === 0 ? parseRfkill(rf.stdout) : null
  const w = radios?.find((r) => /wireless|wlan|wi-?fi/i.test(r.name))
  steps.push(step('Wi-Fi isn’t blocked by a switch', !radios ? 'unknown' : !w ? 'unknown' : w.hard || w.soft ? 'problem' : 'ok', !radios ? 'rfkill isn’t available.' : !w ? 'No Wi-Fi radio is listed.' : w.hard ? 'Blocked by a hardware switch.' : w.soft ? 'Blocked in software.' : 'Not blocked.'))
  const radio = await runTool('nmcli', ['-t', '-f', 'WIFI', 'radio'], { timeoutMs: 5000 })
  const devs = await runTool('nmcli', ['-t', '-f', 'DEVICE,TYPE,STATE', 'device'], { timeoutMs: 5000 })
  const list = devs?.code === 0 ? parseDevices(devs.stdout).filter((d) => d.type === 'wifi') : null
  const adapter: Fact = list ? list.length > 0 : null
  steps.push(step('A Wi-Fi adapter is found', adapter === null ? 'unknown' : adapter ? 'ok' : 'problem', list?.length ? list.map((d) => d.device).join(', ') : adapter === false ? 'No Wi-Fi adapter is listed.' : 'NetworkManager couldn’t be read.'))
  const enabled: Fact = radio?.code === 0 ? radio.stdout.trim() === 'enabled' : null
  steps.push(step('Wi-Fi is switched on', enabled === null ? 'unknown' : enabled ? 'ok' : 'problem', enabled === null ? 'Couldn’t be read.' : enabled ? 'On.' : 'Off in NetworkManager.'))
  const connected: Fact = list ? (list.length ? list.some((d) => d.state.startsWith('connected')) : null) : null
  steps.push(step('It is connected to a network', connected === null ? 'unknown' : connected ? 'ok' : 'problem', connected === null ? 'Couldn’t be read.' : connected ? 'Connected.' : 'Not connected.'))
  let signal: number | null = null
  if (connected) {
    const s = await runTool('nmcli', ['-t', '-f', 'IN-USE,SIGNAL,SSID', 'dev', 'wifi'], { timeoutMs: 8000 })
    signal = s?.code === 0 ? parseWifiSignal(s.stdout) : null
    steps.push(step('The signal is strong enough', signal === null ? 'unknown' : signal >= 30 ? 'ok' : 'problem', signal === null ? 'The signal couldn’t be read.' : `${signal}%.`))
  }
  return { flow: 'wifi', steps, verdict: concludeWifi({ radios, enabled, adapter, connected, signal }), at: Date.now() }
}

async function sound(): Promise<TroubleshootResult> {
  if (process.platform !== 'linux') return unavailable('sound', 'This check reads PipeWire, which is Linux only. On this system use the sound settings.')
  const steps: TroubleshootStep[] = []
  const status = await runTool('wpctl', ['status'], { timeoutMs: 5000 })
  const server: Fact = status ? status.code === 0 : null
  steps.push(step('The sound system is running', server === null ? 'unknown' : server ? 'ok' : 'problem', server === null ? 'wpctl isn’t installed, so PipeWire couldn’t be asked.' : server ? 'PipeWire answers.' : 'PipeWire isn’t answering.'))
  const vol = server ? await runTool('wpctl', ['get-volume', '@DEFAULT_AUDIO_SINK@'], { timeoutMs: 5000 }) : null
  const sinkVolume = vol?.code === 0 ? parseWpctlVolume(vol.stdout) : null
  const sink: Fact = server ? sinkVolume !== null : null
  steps.push(step('An output is chosen', sink === null ? 'unknown' : sink ? 'ok' : 'problem', sink ? 'The default output is set.' : sink === false ? 'There is no default output.' : 'Not checked.'))
  steps.push(step('It isn’t muted', !sinkVolume ? 'unknown' : sinkVolume.muted ? 'problem' : 'ok', !sinkVolume ? 'Not checked.' : sinkVolume.muted ? 'Muted.' : 'Not muted.'))
  steps.push(step('The volume isn’t at zero', !sinkVolume ? 'unknown' : sinkVolume.volume < 0.02 ? 'problem' : 'ok', sinkVolume ? `${Math.round(sinkVolume.volume * 100)}%.` : 'Not checked.'))
  return { flow: 'sound', steps, verdict: concludeSound({ server, sink, sinkVolume }), at: Date.now() }
}

const unavailable = (flow: TroubleshootResult['flow'], why: string): TroubleshootResult => ({ flow, steps: [], verdict: verdict('unclear', 'Not available here', why), at: Date.now() })

async function slow(): Promise<TroubleshootResult> {
  const a = await performance.advice()
  const found = [...a.items.filter((i) => i.level === 'warn'), ...a.items.filter((i) => i.level === 'info')]
  const goto = { section: 'performance', label: 'Open Performance' }
  const steps = [...found.map((i) => step(i.title, i.level === 'warn' ? 'problem' : 'unknown', `${i.evidence} ${i.recommendation}`.trim())), ...(found.length ? [] : a.checked.map((c) => step(c, 'ok', 'Nothing wrong found.')))]
  const first = found[0]
  const v = first ? verdict('found', first.title, `${first.evidence} ${first.recommendation}`.trim(), goto) : a.checked.length ? verdict('fine', 'Nothing obvious is slowing it down', `Checked: ${a.checked.join(', ')}. If it still feels slow, look at what is using the processor in Performance.`, goto) : verdict('unclear', 'Couldn’t tell', 'The checks could not be completed on this system.')
  return { flow: 'slow', steps, verdict: v, at: Date.now() }
}

async function hot(): Promise<TroubleshootResult> {
  const h = await hardware.status()
  const steps: TroubleshootStep[] = []
  const near = h.sensors.filter((s) => s.critical && s.celsius >= s.critical - 10)
  for (const s of h.sensors.slice(0, 12)) steps.push(step(`${s.label} (${s.chip})`, s.critical && s.celsius >= s.critical - 10 ? 'problem' : 'ok', `${Math.round(s.celsius)} °C${s.critical ? `, its limit is ${Math.round(s.critical)} °C` : ''}.`))
  if (!h.sensors.length) steps.push(step('Temperature sensors', 'unknown', 'No sensors are readable on this system.'))
  const a = await performance.advice().catch(() => null)
  const throttled = a?.items.find((i) => i.key === 'throttling')
  if (throttled) steps.push(step('The processor slowed itself to cool down', 'problem', throttled.evidence))
  return {
    flow: 'hot',
    steps,
    verdict: near.length
      ? verdict('found', `${near[0].label} is close to its limit`, `${near.map((s) => `${s.label} ${Math.round(s.celsius)} °C`).join(', ')}. Check the vents and fans for dust, keep the computer off soft surfaces, and see what is working the processor in Performance.`, { section: 'performance', label: 'Open Performance' })
      : throttled
        ? verdict('found', 'It has slowed itself down to stay cool', 'The temperatures are fine now, but the processor has had to slow down before. Dust in the vents, a hot room or a long heavy task are the usual causes.', { section: 'performance', label: 'Open Performance' })
        : h.sensors.length
          ? verdict('fine', 'The temperatures look fine', 'Every sensor is well below its limit, and the processor hasn’t had to slow itself down.')
          : verdict('unclear', 'Couldn’t tell', 'No temperature sensors can be read here.'),
    at: Date.now()
  }
}

async function dnsFlow(): Promise<TroubleshootResult> {
  if (process.platform !== 'linux') return unavailable('dns', 'This check reads systemd-resolved, which is Linux only.')
  const steps: TroubleshootStep[] = []
  const s = await dnsStatus.status()
  const d = s.ok ? s.value : null
  const resolved: Fact = d ? d.resolved !== null : null
  steps.push(step('The DNS service is running', resolved === null ? 'unknown' : resolved ? 'ok' : 'problem', resolved === null ? `Couldn’t be read${s.ok ? '' : `: ${s.message}`}.` : resolved ? 'systemd-resolved answers.' : 'systemd-resolved isn’t running.'))
  const links = d?.resolved?.links.filter((l) => l.servers.length) ?? []
  const servers: Fact = d?.resolved ? links.length > 0 || d.resolved.servers.length > 0 : null
  steps.push(step('A network has DNS servers', servers === null ? 'unknown' : servers ? 'ok' : 'problem', links.length ? links.map((l) => `${l.name}: ${l.servers.slice(0, 2).join(', ')}`).join('; ') : servers ? `For every network: ${d!.resolved!.servers.join(', ')}` : 'None found.'))
  const strictLink = d?.resolved ? links.find((l) => (l.dot || d.resolved!.dot) === 'yes') : undefined
  const strict = strictLink ? (d!.connections?.find((c) => c.device === strictLink.name)?.name ?? strictLink.name) : null
  steps.push(step('Encrypted DNS isn’t forced where it can’t work', strict ? 'unknown' : 'ok', strict ? `“${strict}” requires DNS over TLS.` : 'Not required, or tried and allowed to fall back.'))
  steps.push(step('A VPN is answering lookups', d?.vpn ? 'unknown' : 'ok', d?.vpn ? `“${d.vpn}” is connected and answers lookups.` : 'No VPN is connected.'))
  const l = await vpn.lookup()
  const lookup: Fact = l.ok ? l.value.ok : null
  steps.push(step('A name can be looked up', lookup === null ? 'unknown' : lookup ? 'ok' : 'problem', l.ok ? (l.value.ok ? `${l.value.name} was found${l.value.interface ? ` (answered over ${l.value.interface})` : ''}.` : `${l.value.name} wasn’t found${l.value.message ? `: ${l.value.message}` : ''}.`) : `The test couldn’t run: ${l.message}`))
  return { flow: 'dns', steps, verdict: concludeDns({ resolved, servers, strict, vpn: d?.vpn ?? null, lookup }), at: Date.now() }
}

const GB = 1024 ** 3
const size = (n: number) => (n >= GB ? `${(n / GB).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`)

async function disk(): Promise<TroubleshootResult> {
  const steps: TroubleshootStep[] = []
  const drives = await storage.drives()
  const full = drives.filter((d) => d.total && (d.total < 5 * GB ? d.free / d.total < 0.05 : d.free / d.total < 0.05 || d.free < 5 * GB))
  for (const d of drives) steps.push(step(`${d.mount}`, full.includes(d) ? 'problem' : 'ok', `${size(d.free)} free of ${size(d.total)} (${Math.round((d.free / d.total) * 100)}%).`))
  const items = storage.scanned() ? await storage.items() : null
  const can = items?.filter((i) => i.class !== 'review' && !i.blockedBy).reduce((a, i) => a + i.bytes, 0) ?? null
  const review = items?.filter((i) => i.class === 'review').reduce((a, i) => a + i.bytes, 0) ?? null
  steps.push(step('Caches and leftovers that can go', can === null ? 'unknown' : can > 500 * 1024 ** 2 ? 'problem' : 'ok', can === null ? 'Scan your home folder under Storage & Cleanup to find out.' : `${size(can)}${review ? `, and ${size(review)} of old downloads and installers for you to review` : ''}.`))
  const goto = { section: 'storage', label: 'Open Storage & Cleanup' }
  return {
    flow: 'disk',
    steps,
    verdict: full.length
      ? verdict('found', `${full[0].mount} is nearly full`, `${size(full[0].free)} left. ${can ? `Cleanup can give back about ${size(can)}; ` : ''}empty the Trash after cleaning, and look at the largest folders in the storage map.`, goto)
      : can && can > 500 * 1024 ** 2
        ? verdict('fine', 'There is enough space', `No drive is nearly full. ${size(can)} of caches could still go if you want the space.`, goto)
        : verdict('fine', 'There is enough space', 'No drive is nearly full.'),
    at: Date.now()
  }
}

async function services(): Promise<TroubleshootResult> {
  if (process.platform !== 'linux') return unavailable('services', 'This check reads systemd, which is Linux only.')
  const steps: TroubleshootStep[] = []
  const lists: string[][] = []
  for (const scope of [[], ['--user']]) {
    const r = await runTool('systemctl', [...scope, 'list-units', '--state=failed', '--plain', '--no-legend', '--no-pager'], { timeoutMs: 10_000 })
    const units = r?.code === 0 ? parseFailedUnits(r.stdout) : null
    lists.push(units ?? [])
    steps.push(step(scope.length ? 'Your own services' : 'System services', units === null ? 'unknown' : units.length ? 'problem' : 'ok', units === null ? 'systemd couldn’t be asked.' : units.length ? `Failed: ${units.join(', ')}.` : 'None failed.'))
  }
  const failed = lists.flat()
  return {
    flow: 'services',
    steps,
    verdict: failed.length
      ? verdict('found', `${failed.length === 1 ? failed[0] : `${failed.length} services`} failed`, 'A failed service is a part of the system that stopped or never started. Startup & Services shows what each does; its log says why it failed. A restart often clears a one-off failure.', { section: 'startup', label: 'Open Startup & Services' })
      : steps.some((s) => s.state === 'unknown') ? verdict('unclear', 'Couldn’t tell', 'systemd couldn’t be asked.') : verdict('fine', 'Nothing failed', 'Every system service and every service of yours is running or stopped as expected.'),
    at: Date.now()
  }
}

async function crashes(): Promise<TroubleshootResult> {
  if (process.platform !== 'linux') return unavailable('crashes', 'This check reads systemd-coredump, which is Linux only.')
  const r = await runTool('coredumpctl', ['list', '--json=short', '--since=-7d', '--no-pager', '-q'], { timeoutMs: 15_000 })
  // No crash in the period: coredumpctl exits 1 with nothing printed
  if (!r) return unavailable('crashes', 'systemd-coredump isn’t installed, so crashes aren’t recorded here.')
  const list = r.code === 0 ? parseCoredumps(r.stdout) : r.stdout.trim() ? null : []
  if (list === null) return unavailable('crashes', 'The crash records couldn’t be read.')
  const name = (exe: string) => exe.split('/').at(-1) ?? exe
  // A copy inside your home folder (one you built or unpacked) is told apart: it isn't what the verdict is about
  const inHome = (exe: string) => exe.startsWith(os.homedir() + path.sep)
  const steps = list.length ? list.slice(0, 10).map((c) => step(name(c.exe), 'problem', `${c.count} crash${c.count === 1 ? '' : 'es'}, last ${new Date(c.last).toLocaleString()}. ${c.exe}${inHome(c.exe) ? ' (a copy in your home folder, not one installed for everyone)' : ''}`)) : [step('Crashes in the last 7 days', 'ok', 'None recorded.')]
  const top = list.find((c) => !inHome(c.exe))
  return {
    flow: 'crashes',
    steps,
    verdict: top
      ? verdict('found', `${name(top.exe)} crashed ${top.count === 1 ? 'once' : `${top.count} times`} this week`, `Updating the app is the usual fix, since crashes are often fixed in newer versions. If it keeps happening, reset its settings or report it to its makers with what you were doing; \`coredumpctl info ${name(top.exe)}\` shows the details they need.`, { section: 'updates', label: 'Open Updates' })
      : list.length
        ? verdict('fine', 'Only copies in your home folder crashed', 'The programs that crashed run from inside your home folder, such as ones you build or unpacked yourself. If you don’t use one, remove that copy. Nothing installed for the whole system crashed.')
        : verdict('fine', 'No crashes recorded', 'No program crashed in the last 7 days, as far as the system recorded.'),
    at: Date.now()
  }
}

const RUN: Record<TroubleshootFlow['id'], () => Promise<TroubleshootResult>> = { internet, wifi, sound, slow, hot, dns: dnsFlow, disk, services, crashes }

export async function run(id: unknown): Promise<TroubleshootResult> {
  if (typeof id !== 'string' || !FLOWS.some((f) => f.id === id)) throw new Error('Unknown check')
  return RUN[id as TroubleshootFlow['id']]()
}
