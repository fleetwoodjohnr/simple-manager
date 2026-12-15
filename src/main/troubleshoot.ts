// Troubleshooting (spec §29): guided checks for the problems people actually have, read-only. Each flow looks at one
// thing after another, says what it found at each step, and ends with what that most likely means and where to fix it.
// Nothing here changes anything. Two steps reach out: the internet flow looks up one name and opens one connection.
import dns from 'node:dns'
import net from 'node:net'
import os from 'node:os'
import type { TroubleshootFlow, TroubleshootResult, TroubleshootStep, TroubleshootVerdict } from '../shared/ipc-types'
import { runTool } from './exec'
import * as hardware from './hardware'
import * as performance from './performance'

export const FLOWS: TroubleshootFlow[] = [
  { id: 'internet', title: 'No internet', summary: 'Checks the connection, the route out, name lookups and a direct connection, to tell a dead connection from a name (DNS) problem.', reaches: 'Looks up one name (example.com) and opens a connection to 1.1.1.1 (Cloudflare) on port 443, sending nothing.' },
  { id: 'wifi', title: 'Wi-Fi problems', summary: 'Checks the Wi-Fi switch, whether the adapter is blocked, whether it is connected, and the signal.', reaches: null },
  { id: 'sound', title: 'No sound', summary: 'Checks the sound system, the chosen output, mute and volume.', reaches: null },
  { id: 'slow', title: 'Slow computer', summary: 'Checks memory, free space, what is using the processor, the power mode and whether it slowed itself down.', reaches: null },
  { id: 'hot', title: 'Overheating', summary: 'Checks the temperatures against their limits, whether the processor slowed itself, and what is working it hard.', reaches: null }
]

const step = (title: string, state: TroubleshootStep['state'], detail: string): TroubleshootStep => ({ title, state, detail })
const verdict = (state: TroubleshootVerdict['state'], title: string, text: string, goto?: TroubleshootVerdict['goto']): TroubleshootVerdict => ({ state, title, text, ...(goto ? { goto } : {}) })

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
  if (wifi?.soft || f.enabled === false) return verdict('found', 'Wi-Fi is switched off', 'Wi-Fi is turned off in software. Turn it on from the network menu at the top right, or with airplane mode off.', goto)
  if (f.connected === false) return verdict('found', 'Wi-Fi is on but not connected', 'The adapter works but isn’t connected to a network. Pick your network in the network menu. If it keeps failing, the password may have changed.', goto)
  if (f.signal !== null && f.signal < 30) return verdict('found', 'The signal is weak', `The signal is ${f.signal}%. Move closer to the router, or away from walls and microwaves. A weak signal causes slowness and drops.`, goto)
  if (f.connected === true) return verdict('fine', 'Wi-Fi looks fine', f.signal !== null ? `Connected, with a ${f.signal}% signal.` : 'Connected.')
  return verdict('unclear', 'Couldn’t tell', 'The checks could not be completed on this system.')
}

export function concludeSound(f: { server: Fact; sink: Fact; sinkVolume: { volume: number; muted: boolean } | null }): TroubleshootVerdict {
  if (f.server === false) return verdict('found', 'The sound system isn’t running', 'PipeWire (the program that plays sound) isn’t answering. Restarting it, or logging out and in, usually brings it back.')
  if (f.sink === false) return verdict('found', 'No sound output is chosen', 'The sound system runs, but has no speakers or headphones to play on. Plug in or reconnect the device, or pick one in the system’s Sound settings.')
  if (f.sinkVolume?.muted) return verdict('found', 'The output is muted', 'Sound is turned off (muted) on the chosen output. Unmute it with the volume key or in the Sound settings.')
  if (f.sinkVolume && f.sinkVolume.volume < 0.02) return verdict('found', 'The volume is at zero', 'The chosen output is at zero volume. Turn it up with the volume key or in the Sound settings.')
  if (f.sinkVolume) return verdict('fine', 'The sound settings look fine', `The output isn’t muted and the volume is ${Math.round(f.sinkVolume.volume * 100)}%. If an app is silent, check its own volume in the Sound settings, and that the right output (speakers or headphones) is chosen.`)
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

const RUN: Record<TroubleshootFlow['id'], () => Promise<TroubleshootResult>> = { internet, wifi, sound, slow, hot }

export async function run(id: unknown): Promise<TroubleshootResult> {
  if (typeof id !== 'string' || !FLOWS.some((f) => f.id === id)) throw new Error('Unknown check')
  return RUN[id as TroubleshootFlow['id']]()
}
