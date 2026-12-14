// Security Center (spec §13). Firewall findings are Fedora Firewall GUI's rules, run unchanged in the sidecar; the rest
// come from facts any user can read. What couldn't be checked is listed, never shown as a pass. Fix Now covers what the
// reused rules can fix (through firewalld's own D-Bus API and polkit) and your own desktop settings; every fix can be
// undone, and one that could cut a connection into this computer reverts by itself unless kept.
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { SecurityChange, SecurityFinding, SecurityFix, SecurityOutcome, SecurityReport, Severity, SystemInfo } from '../shared/ipc-types'
import { firewallFinding, macFinding, secureBootFinding } from '../shared/status'
import * as activity from './activity'
import { runTool } from './exec'
import { detect } from './platform/detect'
import { call, SidecarError } from './sidecar'
import { atomicWrite, readJson, userFile } from './store'

type Advice = Omit<SecurityFinding, 'key' | 'severity' | 'title' | 'detail' | 'verified' | 'fix'>

const SEVERITIES: Severity[] = ['critical', 'serious', 'warning', 'low']
const FROM_FG = 'Fedora Firewall GUI’s rule, kept unchanged in Simple Manager. No outside benchmark is cited.'
const OWN = 'Simple Manager’s own rule. No outside benchmark is cited.'
const FW = { performance: 'None noticeable.', admin: 'Yes: firewall settings apply to everyone on this computer.', restart: 'No: firewalld applies changes at once.', source: FROM_FG }
const ZONE_FIX = 'Yes: put the connection back in its old zone.'

/** What each finding means, by the part of its key before ':'. Written by hand for every rule that can be reported. */
export const ADVICE: Record<string, Advice> = {
  'open-zone': {
    ...FW,
    why: 'A zone rated permissive or fully open lets other devices on that network reach anything listening on this computer.',
    risk: 'Anyone on the same network, a café or hotel Wi-Fi for instance, could connect to file sharing, remote login or development servers running here.',
    recommended: 'Put this connection in a zone that allows only what you use, such as “public” for networks you don’t control.',
    benefit: 'Programs listening here stay out of reach of that network unless you allow them.',
    compatibility: 'Devices on that network can no longer reach services here that the new zone doesn’t allow, such as shared media or games.',
    reversible: ZONE_FIX
  },
  'wide-open': {
    ...FW,
    why: 'Every program that listens on a port above 1024 becomes reachable, including ones you didn’t know were listening.',
    risk: 'A development server, a debugging port or a misbehaving app is exposed to the network.',
    recommended: 'Close ports 1025–65535 and allow only the services you need.',
    benefit: 'Only what you allowed can be reached.',
    compatibility: 'Apps that relied on the open range (some games, KDE Connect, GSConnect) need their own service or port allowed.',
    reversible: 'Yes: add the range back.'
  },
  'samba-client': {
    ...FW,
    why: 'It lets in the replies that browsing Windows (SMB) file shares needs, which most networks don’t call for.',
    risk: 'A little more of this computer is reachable than you use.',
    recommended: 'Remove Samba client from the zone unless you open shared folders on this network.',
    benefit: 'One less opening.',
    compatibility: 'Browsing shared folders on this network stops working until you allow it again. If the zone also covers your VPN, both are affected.',
    reversible: 'Yes: allow Samba client again.'
  },
  'high-risk': {
    ...FW,
    why: 'Remote desktop, file servers, Telnet, FTP and similar services are common targets, and some send passwords unencrypted.',
    risk: 'Someone on that network could try passwords, read shared files, or take over the session.',
    recommended: 'Close each service you aren’t actively using on that network.',
    benefit: 'Fewer ways in.',
    compatibility: 'Whatever used the service from another device stops working there.',
    reversible: 'Yes: allow the service again.'
  },
  'medium-risk': {
    ...FW,
    why: 'These services are meant to be reached from other devices, which is fine on a network you trust and less so elsewhere.',
    risk: 'Other devices on the network can find this computer and try to use these services.',
    recommended: 'Keep them on networks you trust; close them on others.',
    benefit: 'Less to find on networks you don’t trust.',
    compatibility: 'Whatever used the service from another device stops working there.',
    reversible: 'Yes: allow the service again.'
  },
  'sshd-reachable': {
    ...FW,
    restart: 'No.',
    why: 'Remote login is open to the network. Without an SSH key, logins use your password, which can be guessed.',
    risk: 'Password guessing from the network, and full control of your account if it succeeds.',
    recommended: 'Turn the SSH server off if you don’t log in to this computer remotely; otherwise use SSH keys.',
    benefit: 'No remote login to attack.',
    compatibility: 'You (and scripts) can no longer log in to this computer from elsewhere.',
    reversible: 'Yes: turn the SSH server on again.'
  },
  'loose-default-zone': {
    ...FW,
    why: 'Each network you join for the first time gets the default zone until you choose another.',
    risk: 'A new public network starts with the same openings as your home network.',
    recommended: 'Use “public” (or another restrictive zone) as the default, and loosen it per trusted network.',
    benefit: 'Unknown networks start closed.',
    compatibility: 'On new networks, services here (such as shared media) aren’t reachable until you allow them for that network.',
    reversible: 'Yes: set the old default zone again.'
  },
  'logging-off': {
    ...FW,
    performance: 'A little more writing to the system journal while something is probing this computer.',
    why: 'Without a log, refused connections leave no trace.',
    risk: 'Probes and attacks go unnoticed.',
    recommended: 'Log refused unicast connections (firewalld’s LogDenied setting “unicast”).',
    benefit: 'You can see how often, and on which ports, something tries to get in.',
    compatibility: 'firewalld reloads to apply it (firewall-cmd(1)), so firewall changes made only for this session, not saved for after a restart, are dropped. Saved settings are kept.',
    reversible: 'Yes: turn logging off again (firewalld reloads again).'
  },
  'crypto-legacy': {
    source: 'crypto-policies(7), the system’s own manual, which calls LEGACY “less secure”.',
    why: 'LEGACY keeps old protocols and algorithms working for compatibility with old systems.',
    risk: 'Connections can be made with TLS 1.0 or 1.1, SHA-1 signatures, DSA or 3DES, which are easier to break or downgrade to.',
    recommended: 'Use the DEFAULT policy (update-crypto-policies --set DEFAULT).',
    benefit: 'Programs that follow the system policy refuse outdated protocols and algorithms.',
    compatibility: 'Old servers, VPNs or devices that only speak TLS 1.0/1.1 or use SHA-1 or 1024-bit keys stop connecting.',
    performance: 'None noticeable.',
    admin: 'Yes.',
    restart: 'Recommended: programs read the policy when they start, so those already running keep the old one (crypto-policies(7)).',
    reversible: 'Yes: set LEGACY again.'
  },
  'firewall-off': {
    source: OWN,
    why: 'The firewall is installed but not filtering anything.',
    risk: 'Every program listening on this computer can be reached from the network.',
    recommended: 'Start the firewall and have it start with the computer.',
    benefit: 'Only what you allow can be reached.',
    compatibility: 'Services other devices use here need to be allowed in the firewall.',
    performance: 'None noticeable.',
    admin: 'Yes.',
    restart: 'No.',
    reversible: 'Yes: stop it again.'
  },
  'no-firewall': {
    source: OWN,
    why: 'Without a firewall, anything listening on this computer can be reached from the network.',
    risk: 'A service you didn’t know was running is exposed on every network you join.',
    recommended: 'Install your system’s firewall (firewalld or UFW) and turn it on.',
    benefit: 'Only what you allow can be reached.',
    compatibility: 'Services other devices use here need to be allowed in the firewall.',
    performance: 'None noticeable.',
    admin: 'Yes.',
    restart: 'No.',
    reversible: 'Yes: uninstall it again.'
  },
  'selinux-permissive': {
    source: OWN,
    why: 'In permissive mode SELinux only logs what its policy forbids; it doesn’t stop it.',
    risk: 'A compromised service isn’t contained: it can reach whatever its user can.',
    recommended: 'Switch SELinux to enforcing, after checking its log for denials you’d need to fix first.',
    benefit: 'System services are confined to what their policy allows.',
    compatibility: 'Software that triggered denials in permissive mode stops working until its denials are fixed.',
    performance: 'None noticeable.',
    admin: 'Yes.',
    restart: 'No: setenforce 1 applies it at once. The setting in /etc/selinux/config takes effect at the next start.',
    reversible: 'Yes: switch back to permissive.'
  },
  'mac-off': {
    source: OWN,
    why: 'Neither SELinux nor AppArmor is active, so programs are limited only by normal file permissions.',
    risk: 'A compromised program can reach everything its user can.',
    recommended: 'Use the confinement your distribution supports (AppArmor or SELinux), if it supports one.',
    benefit: 'Services are confined to what their profile or policy allows.',
    compatibility: 'Programs without a profile are unaffected; others may need profile adjustments.',
    performance: 'None noticeable.',
    admin: 'Yes.',
    restart: 'Yes: it is turned on at boot.',
    reversible: 'Yes.'
  },
  'secure-boot-off': {
    source: OWN,
    why: 'The firmware starts boot software whether or not it is signed.',
    risk: 'Malware that replaces the boot loader or kernel would start before the system can check anything.',
    recommended: 'Turn Secure Boot on in the firmware settings.',
    benefit: 'Only signed boot software starts.',
    compatibility: 'Unsigned kernel modules (some graphics and VirtualBox drivers) need to be signed, or won’t load.',
    performance: 'None.',
    admin: 'Yes: it is set in the firmware, at startup.',
    restart: 'Yes.',
    reversible: 'Yes: turn it off in the firmware again.'
  },
  'disk-unencrypted': {
    source: OWN,
    why: 'Without encryption, anyone who has the drive can read it, without your password.',
    risk: 'A lost or stolen computer exposes your files, saved passwords and keys.',
    recommended: 'Encrypt the drive (LUKS). This is normally chosen when installing; encrypting in place is possible but needs a full backup first.',
    benefit: 'Your data can’t be read without the passphrase.',
    compatibility: 'A passphrase is asked at every start (unless unlocked by the TPM).',
    performance: 'Small on processors with AES instructions.',
    admin: 'Yes.',
    restart: 'Yes.',
    reversible: 'Only by decrypting again, which also needs a backup first.'
  },
  'screen-lock-off': {
    source: OWN,
    why: 'Automatic screen locking is turned off.',
    risk: 'Anyone at the computer while you are away has your session: files, mail, saved passwords.',
    recommended: 'Turn on automatic screen lock (Settings → Privacy & Security → Screen Lock).',
    benefit: 'An unattended computer locks itself.',
    compatibility: 'You type your password more often.',
    performance: 'None.',
    admin: 'No.',
    restart: 'No.',
    reversible: 'Yes.'
  },
  'screen-never-locks': {
    source: OWN,
    why: 'The screen is set never to blank, and it locks only after it blanks.',
    risk: 'A computer left unattended stays unlocked until you lock it or it suspends.',
    recommended: 'Set “Blank screen” to a few minutes (Settings → Power).',
    benefit: 'An unattended computer locks itself.',
    compatibility: 'The screen turns off while you read or watch without touching anything (video players normally prevent this).',
    performance: 'None; slightly less power use.',
    admin: 'No.',
    restart: 'No.',
    reversible: 'Yes.'
  },
  'auto-updates-off': {
    source: OWN,
    why: 'Security fixes for the system only arrive when someone installs them.',
    risk: 'Known, fixed holes stay open in the meantime.',
    recommended: 'Install security updates promptly (Updates), or have the system install them on a schedule (dnf5-automatic, unattended-upgrades).',
    benefit: 'Fixes arrive without waiting for you.',
    compatibility: 'An update can change behaviour while you work; some only take effect after a restart.',
    performance: 'Downloads and installs run in the background.',
    admin: 'Yes, to set up.',
    restart: 'No.',
    reversible: 'Yes.'
  }
}

const UNDESCRIBED: Advice = Object.fromEntries(['why', 'risk', 'recommended', 'benefit', 'compatibility', 'performance', 'admin', 'restart', 'reversible', 'source'].map((k) => [k, 'Not described by Simple Manager yet.'])) as Advice

function finding(key: string, severity: Severity, title: string, detail: string, verified: string): SecurityFinding {
  return { key, severity, title, detail, ...(ADVICE[key.split(':')[0]] ?? UNDESCRIBED), verified, fix: null }
}

// --- Fix Now

type GsName = 'idle-delay' | 'lock-enabled'
/** The only desktop settings Fix Now writes, and what a value read back (to undo) must look like. */
const GS: Record<GsName, [schema: string, key: string, valid: RegExp]> = {
  'idle-delay': ['org.gnome.desktop.session', 'idle-delay', /^(uint32 )?\d{1,6}$/],
  'lock-enabled': ['org.gnome.desktop.screensaver', 'lock-enabled', /^(true|false)$/]
}
type Undo = { kind: 'firewall'; key: string; ports?: string[] } | { kind: 'gsettings'; name: GsName; value: string }
interface FixSpec {
  label: string
  does: string
  admin: boolean
  confirmSeconds?: number
  firewall?: true
  gs?: [GsName, string]
}

/** By the part of a finding's key before ':'. */
export const FIXES: Record<string, FixSpec> = {
  'wide-open': {
    firewall: true,
    admin: true,
    confirmSeconds: 60,
    label: 'Close ports 1025–65535',
    does: 'Removes the 1025–65535 TCP and UDP ranges this zone allows, now and after restarts (Fedora Firewall GUI’s fix). Services and single ports the zone allows stay open. Remote desktop and VNC often use ports in this range, so the change reverts by itself unless you keep it.'
  },
  'samba-client': { firewall: true, admin: true, label: 'Remove Samba client', does: 'Removes the Samba client service from this zone, now and after restarts (Fedora Firewall GUI’s fix). Nothing else in the zone changes.' },
  'logging-off': { firewall: true, admin: true, label: 'Log refused connections', does: 'Sets firewalld’s LogDenied to “unicast”: refused connections addressed to this computer are written to the system journal. firewalld reloads to apply it, which drops firewall changes made only for this session (ones not saved for after a restart).' },
  'screen-never-locks': { gs: ['idle-delay', '300'], admin: false, label: 'Blank after 5 minutes', does: 'Sets GNOME’s “Blank screen” to 5 minutes. With screen lock on, the screen then locks when it blanks.' },
  'screen-lock-off': { gs: ['lock-enabled', 'true'], admin: false, label: 'Turn on screen lock', does: 'Turns on GNOME’s automatic screen lock: the screen locks when it blanks.' }
}

export function fixFor(key: string, info: SystemInfo): SecurityFix | null {
  const f = FIXES[key.split(':')[0]]
  if (!f) return null
  // System settings only from an installed package (docs/PRIVILEGE_MODEL.md, rule 2); your own settings from any copy
  return { label: f.label, does: f.does, admin: f.admin, confirmSeconds: f.confirmSeconds ?? null, unavailable: f.firewall && !info.install.privileged ? info.install.reason : null }
}

interface Stored extends SecurityChange {
  undo: Undo
}
const RANGES = ['1025-65535/tcp', '1025-65535/udp']
const changesFile = () => userFile('security-changes.json')
const timers = new Map<string, NodeJS.Timeout>()

function validStored(c: unknown): c is Stored {
  const o = c as Stored
  const u = o?.undo as Undo | undefined
  return (
    typeof o?.id === 'string' && typeof o.key === 'string' && typeof o.title === 'string' && typeof o.label === 'string' && typeof o.at === 'number' && (o.note === undefined || typeof o.note === 'string') &&
    (u?.kind === 'firewall' ? typeof u.key === 'string' && (u.ports === undefined || (Array.isArray(u.ports) && u.ports.every((p) => RANGES.includes(p)))) : u?.kind === 'gsettings' && u.name in GS && typeof u.value === 'string' && GS[u.name][2].test(u.value))
  )
}
async function loadChanges(): Promise<Stored[]> {
  const raw = await readJson<unknown>(changesFile(), [])
  return Array.isArray(raw) ? raw.filter(validStored) : []
}
const saveChanges = (all: Stored[]) => atomicWrite(changesFile(), JSON.stringify(all.slice(0, 50), null, 2))
/** What the page shows: a change only reverts by itself while its timer runs (after a restart it simply stays). */
const shown = ({ undo: _u, ...c }: Stored): SecurityChange => ({ ...c, revertAt: timers.has(c.id) ? c.revertAt : null })

function failed(e: unknown): SecurityOutcome {
  const cancelled = e instanceof SidecarError && e.code === 'cancelled'
  return { ok: false, cancelled, message: (e as Error).message }
}

async function setGs(name: GsName, value: string): Promise<void> {
  const [schema, key] = GS[name]
  const r = await runTool('gsettings', ['set', schema, key, value], { timeoutMs: 5000 })
  if (r?.code !== 0) throw new Error(`gsettings couldn’t change ${key}${r?.stderr ? `: ${r.stderr.trim()}` : ''}.`)
}

export async function fix(key: string): Promise<SecurityOutcome> {
  // The finding must be there now, with a fix this copy may make
  const f = (await report()).findings.find((x) => x.key === key)
  if (!f?.fix) return { ok: false, cancelled: false, message: 'This finding is no longer found, or has no fix here.' }
  if (f.fix.unavailable) return { ok: false, cancelled: false, message: f.fix.unavailable }
  const spec = FIXES[key.split(':')[0]]
  let undo: Undo
  let note: string | undefined
  try {
    if (spec.firewall) {
      // Up to 3 minutes: the system's password prompt
      const r = await call<{ changed: boolean; partial: boolean; ports?: unknown; problem?: unknown }>('security.fix', { key }, 180_000)
      if (!r.changed) return { ok: true, value: null }
      if (r.partial) note = typeof r.problem === 'string' ? `Only partly done, firewalld refused the rest: ${r.problem.slice(0, 300)}` : 'Changed for now, but not saved for after a restart: firewalld refused the permanent change.'
      // Which of the two ranges were closed, so undo opens exactly those again
      const ports = Array.isArray(r.ports) ? r.ports.filter((p): p is string => RANGES.includes(p as string)) : undefined
      undo = { kind: 'firewall', key, ...(ports?.length ? { ports } : {}) }
    } else {
      const [name, value] = spec.gs!
      const before = await gs(GS[name][0], GS[name][1])
      if (!before || !GS[name][2].test(before)) throw new Error('GNOME’s current setting couldn’t be read, so it couldn’t be undone later. Nothing changed.')
      await setGs(name, value)
      undo = { kind: 'gsettings', name, value: before }
    }
  } catch (e) {
    activity.record('security', f.fix.label, e instanceof SidecarError && e.code === 'cancelled' ? 'cancelled' : 'failed', (e as Error).message)
    return failed(e)
  }
  const at = Date.now()
  const change: Stored = { id: randomUUID(), key, title: f.title, label: f.fix.label, at, revertAt: spec.confirmSeconds ? at + spec.confirmSeconds * 1000 : null, undo, ...(note ? { note } : {}) }
  await saveChanges([change, ...(await loadChanges())])
  if (spec.confirmSeconds) timers.set(change.id, setTimeout(() => void undo_(change.id, true), spec.confirmSeconds * 1000))
  activity.record('security', f.fix.label, note ? 'info' : 'ok', `${f.title}. ${note ?? f.fix.does}`)
  return { ok: true, value: shown(change) }
}

export async function keep(id: string): Promise<void> {
  clearTimeout(timers.get(id))
  if (timers.delete(id)) activity.record('security', 'Kept a change', 'ok', (await loadChanges()).find((c) => c.id === id)?.label)
}

export const undo = (id: string) => undo_(id, false)

async function undo_(id: string, auto: boolean): Promise<SecurityOutcome> {
  clearTimeout(timers.get(id))
  timers.delete(id)
  const all = await loadChanges()
  const c = all.find((x) => x.id === id)
  if (!c) return { ok: false, cancelled: false, message: 'That change is no longer recorded.' }
  const action = `Undo: ${c.label}`
  try {
    if (c.undo.kind === 'firewall') {
      const info = await detect()
      if (!info.install.privileged) throw new Error(info.install.reason)
      await call('security.undo', { key: c.undo.key, ...(c.undo.ports ? { ports: c.undo.ports } : {}) }, 180_000)
    } else await setGs(c.undo.name, c.undo.value)
  } catch (e) {
    // Not undone: the change stays, which is the more restrictive state, and can still be undone from the list
    activity.record('security', action, e instanceof SidecarError && e.code === 'cancelled' ? 'cancelled' : 'failed', `${auto ? 'Not kept in time, but reverting it failed: ' : ''}${(e as Error).message}`)
    return failed(e)
  }
  await saveChanges((await loadChanges()).filter((x) => x.id !== id))
  activity.record('security', action, 'ok', auto ? `${c.title}: not kept in time, so it was reverted.` : c.title)
  return { ok: true, value: null }
}

const UNREAD: Record<string, string> = {
  connections: 'NetworkManager: Wi-Fi and wired connections are treated as virtual, so findings about them may be missing',
  sshd: 'the SSH server’s state: whether it can be reached isn’t judged',
  zones: 'firewalld’s zone settings: on this system firewalld shows them only after an administrator password, and checks never ask for one, so findings about open ports and services are missing',
  'zone-settings': 'a firewalld zone’s settings, so findings about that zone may be missing',
  log: 'firewalld’s logging setting',
  default: 'firewalld’s default zone',
  panic: 'firewalld’s panic mode'
}

/** The sidecar's answer, checked field by field. */
export function fromFirewall(raw: unknown): { findings: SecurityFinding[]; problems: string[] } {
  const r = (raw ?? {}) as { findings?: unknown; unread?: unknown }
  const unread = (Array.isArray(r.unread) ? r.unread : []).filter((k): k is string => typeof k === 'string')
  const verified = `Read from firewalld${unread.includes('connections') ? '' : ' and NetworkManager'}.`
  const findings = (Array.isArray(r.findings) ? r.findings : []).flatMap((f: Record<string, unknown>) =>
    typeof f?.id === 'string' && SEVERITIES.includes(f.severity as Severity) && typeof f.title === 'string' && typeof f.detail === 'string'
      ? [finding(f.id, f.severity as Severity, f.title, f.detail, verified)]
      : []
  )
  return { findings, problems: unread.map((k) => `Couldn’t read ${UNREAD[k] ?? k}.`) }
}

/** Whether `/` (and `/home`, when it is a separate device) sits on LUKS, through device-mapper; null: can't tell. */
export async function diskEncryption(root = '/'): Promise<{ mount: string; encrypted: boolean | null }[]> {
  const info = await fs.readFile(path.join(root, 'proc/self/mountinfo'), 'utf8').catch(() => '')
  const source = (target: string) => {
    let src: string | null = null
    for (const line of info.split('\n')) {
      const [a, b] = line.split(' - ')
      if (a?.split(' ')[4] === target && b) src = b.split(' ')[1] ?? null // the last mount on top wins
    }
    return src
  }
  const luks = async (name: string, depth = 0): Promise<boolean | null> => {
    const dev = path.join(root, 'sys/class/block', name)
    if (depth > 8 || !(await fs.stat(dev).catch(() => null))) return null
    const uuid = await fs.readFile(path.join(dev, 'dm/uuid'), 'utf8').catch(() => '')
    if (uuid.startsWith('CRYPT-')) return true
    const below = await fs.readdir(path.join(dev, 'slaves')).catch(() => [] as string[])
    const found = await Promise.all(below.map((n) => luks(n, depth + 1)))
    return found.includes(true) ? true : found.includes(null) ? null : false
  }
  const out: { mount: string; encrypted: boolean | null }[] = []
  const rootSrc = source('/')
  for (const mount of ['/', '/home']) {
    const src = source(mount)
    if (!src || (mount !== '/' && src === rootSrc)) continue
    if (!src.startsWith('/dev/')) {
      out.push({ mount, encrypted: null }) // ZFS, overlay, network: not judged
      continue
    }
    const real = await fs.realpath(path.join(root, src)).catch(() => path.join(root, src))
    out.push({ mount, encrypted: await luks(path.basename(real)) })
  }
  return out
}

const gs = async (schema: string, key: string) => {
  const r = await runTool('gsettings', ['get', schema, key], { timeoutMs: 5000 })
  return r?.code === 0 ? r.stdout.trim() : null
}

/** dnf5-automatic's apply_updates: /etc overrides the shipped defaults. */
async function dnfApplies(): Promise<boolean> {
  let apply = false
  for (const f of ['/usr/share/dnf5/dnf5-plugins/automatic.conf', '/etc/dnf/automatic.conf']) {
    const m = /^\s*apply_updates\s*=\s*(\S+)/m.exec((await fs.readFile(f, 'utf8').catch(() => '')) ?? '')
    if (m) apply = /^(1|yes|true|on)$/i.test(m[1])
  }
  return apply
}

type Part = { findings: SecurityFinding[]; checked: string[]; notChecked: string[]; problems: string[] }
const part = (): Part => ({ findings: [], checked: [], notChecked: [], problems: [] })
/** A check that ran is listed as checked whatever it found. */
const flag = (p: Part, what: string, f: SecurityFinding) => (p.checked.push(what), p.findings.push(f))

async function linuxChecks(info: SystemInfo): Promise<Part> {
  const p = part()
  for (const d of await diskEncryption()) {
    const where = d.mount === '/' ? 'The system drive' : `${d.mount} (a separate drive)`
    if (d.encrypted === true) p.checked.push(`disk encryption (${d.mount}: LUKS)`)
    else if (d.encrypted === false) flag(p, `disk encryption (${d.mount}: not encrypted)`, finding(`disk-unencrypted:${d.mount}`, 'warning', `${where} isn’t encrypted`, `No LUKS encryption was found under ${d.mount}. Drives that encrypt themselves in hardware aren’t detected.`, 'Read from /proc/self/mountinfo and /sys/class/block.'))
    else p.notChecked.push(`disk encryption of ${d.mount} (its storage isn’t a plain device Simple Manager can trace)`)
  }

  if (/gnome/i.test(info.desktop.environment ?? '')) {
    const [lock, idle] = await Promise.all([gs('org.gnome.desktop.screensaver', 'lock-enabled'), gs('org.gnome.desktop.session', 'idle-delay')])
    const delay = idle ? Number(/(\d+)$/.exec(idle)?.[1]) : NaN
    if (lock === 'false') flag(p, 'screen lock (off)', finding('screen-lock-off', 'warning', 'The screen doesn’t lock by itself', 'GNOME’s automatic screen lock is off.', 'Read from GNOME’s settings (gsettings).'))
    else if (lock === 'true' && delay === 0) flag(p, 'screen lock (on, but the screen never blanks)', finding('screen-never-locks', 'low', 'The screen never locks by itself', 'Screen lock is on, but “Blank screen” is set to Never, so the screen locks only when you lock it or the computer suspends.', 'Read from GNOME’s settings (gsettings).'))
    else if (lock === 'true' && delay > 0) p.checked.push(`screen lock (after ${Math.round(delay / 60) || 1} min idle)`)
    else p.notChecked.push('screen locking (GNOME’s settings couldn’t be read)')
  } else p.notChecked.push('screen locking (read on GNOME only so far)')

  // Fedora and RHEL's system-wide policy; any user can read which one is set
  const policy = (await fs.readFile('/etc/crypto-policies/state/current', 'utf8').catch(() => null))?.trim()
  if (policy && /^LEGACY(:|$)/.test(policy)) flag(p, `system crypto policy (${policy})`, finding('crypto-legacy', 'warning', 'The system crypto policy is LEGACY', `The system-wide crypto policy is ${policy}, which allows TLS 1.0 and 1.1, SHA-1 signatures, DSA and 3DES.`, 'Read from /etc/crypto-policies/state/current.'))
  else if (policy) p.checked.push(`system crypto policy (${policy})`)

  const has = (id: string) => info.packageManagers.some((m) => m.id === id)
  if (info.os.immutable) p.notChecked.push('automatic system updates (image-based systems aren’t read yet)')
  else if (has('dnf') || has('dnf5')) {
    const r = await runTool('systemctl', ['is-enabled', 'dnf5-automatic.timer', 'dnf-automatic.timer', 'dnf-automatic-install.timer'], { timeoutMs: 5000 })
    const [d5, d4, d4i] = (r?.stdout ?? '').split('\n').map((s) => s.trim() === 'enabled')
    const gnome = (await gs('org.gnome.software', 'download-updates')) === 'true'
    if (d4i || ((d5 || d4) && (await dnfApplies()))) p.checked.push(`automatic system updates (${d5 ? 'dnf5-automatic' : 'dnf-automatic'})`)
    else
      flag(
        p,
        `automatic system updates (${d5 || d4 ? 'downloaded, not installed' : 'off'})`,
        finding('auto-updates-off', 'low', 'System updates aren’t installed automatically', (d5 || d4 ? 'dnf-automatic runs, but only downloads updates (apply_updates is off).' : 'Neither dnf5-automatic nor dnf-automatic is turned on.') + (gnome ? ' GNOME Software downloads them; they install when you restart and choose to.' : ''), 'Read from systemd, /etc/dnf/automatic.conf and GNOME’s settings.')
      )
  } else if (has('apt-get')) {
    const r = await runTool('apt-config', ['dump', 'APT::Periodic::Unattended-Upgrade'], { timeoutMs: 5000 })
    const on = /APT::Periodic::Unattended-Upgrade\s+"([1-9]\d*)"/.test(r?.stdout ?? '') && !!(await fs.stat('/usr/bin/unattended-upgrade').catch(() => null))
    if (r?.code !== 0) p.notChecked.push('automatic system updates (apt-config couldn’t be read)')
    else if (on) p.checked.push('automatic system updates (unattended-upgrades)')
    else flag(p, 'automatic system updates (off)', finding('auto-updates-off', 'low', 'System updates aren’t installed automatically', 'unattended-upgrades isn’t installed or isn’t turned on.', 'Read from apt-config.'))
  } else p.notChecked.push('automatic system updates (read for dnf and apt systems so far)')
  return p
}

function detected(info: SystemInfo, firewalld: boolean): Part {
  const p = part()
  const fw = firewallFinding(info)
  if (fw.status === 'at-risk') flag(p, 'firewall (off)', finding('firewall-off', 'serious', 'The firewall is off', fw.detail, 'Read from the system’s firewall service.'))
  else if (fw.status === 'attention') flag(p, 'firewall (none found)', finding('no-firewall', 'warning', 'No firewall found', fw.detail, 'Looked for firewalld, UFW and nftables.'))
  else if (fw.status === 'unknown') p.notChecked.push(`the firewall (${fw.detail})`)
  else if (!firewalld) p.checked.push(`firewall (${fw.detail.replace(/\.$/, '')})`)

  const mac = macFinding(info)
  if (mac?.status === 'protected') p.checked.push(mac.label)
  else if (mac && info.security.selinux === 'permissive') flag(p, 'SELinux (permissive)', finding('selinux-permissive', 'warning', 'SELinux only logs, it doesn’t block', mac.detail, 'Read from /sys/fs/selinux/enforce.'))
  else if (mac) flag(p, 'SELinux and AppArmor (neither active)', finding('mac-off', 'low', 'No SELinux or AppArmor', mac.detail, 'Read from /sys/fs/selinux and /sys/module/apparmor.'))

  const sb = secureBootFinding(info)
  if (sb?.status === 'protected') p.checked.push('Secure Boot (on)')
  else if (sb?.status === 'unsupported') p.checked.push('Secure Boot (not available: the computer started in legacy BIOS mode)')
  else if (sb?.status === 'attention') flag(p, 'Secure Boot (off)', finding('secure-boot-off', 'low', 'Secure Boot is off', sb.detail, 'Read from the firmware’s SecureBoot variable (efivarfs).'))
  else if (sb) p.notChecked.push('Secure Boot (its setting couldn’t be read)')
  return p
}

const ALWAYS_LATER = [
  'accounts (administrators, guest, automatic login)',
  'which listening programs other computers can reach: the Firewall page lists them, but they aren’t judged here yet',
  'known vulnerable software (security updates for system packages are marked in Updates)',
  'DNS encryption, DNS leaks and VPN',
  'startup entries and browser extensions'
]
const OS_LATER: Record<SystemInfo['os']['family'], string[]> = {
  linux: ['SSH server settings (only administrators can read them)'],
  windows: ['Microsoft Defender', 'SmartScreen', 'User Account Control', 'BitLocker', 'Secure Boot', 'automatic updates'],
  macos: ['Gatekeeper', 'System Integrity Protection', 'XProtect', 'FileVault', 'automatic updates']
}

export async function report(): Promise<SecurityReport> {
  const info = await detect(true) // Check again re-reads everything
  const firewalld = info.firewall.backend === 'firewalld' && info.firewall.running === true
  const parts: Part[] = [detected(info, firewalld)]
  if (firewalld) {
    const p = part()
    try {
      const fw = fromFirewall(await call('security.firewall'))
      p.findings.push(...fw.findings)
      p.problems.push(...fw.problems)
      p.checked.push('firewall zones, open services and SSH (Fedora Firewall GUI’s rules)')
    } catch (e) {
      p.problems.push(`Couldn’t judge the firewall’s zones: ${(e as Error).message}`)
    }
    parts.push(p)
  } else if (info.os.family === 'linux') parts.push({ ...part(), notChecked: ['which services the firewall lets in, and whether the SSH server can be reached (read through firewalld only so far)'] })
  if (info.os.family === 'linux') parts.push(await linuxChecks(info))
  const findings = parts.flatMap((p) => p.findings).sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.title.localeCompare(b.title))
  const strs = (k: 'checked' | 'notChecked' | 'problems') => parts.flatMap((p) => p[k])
  for (const f of findings) f.fix = fixFor(f.key, info)
  const changes = (await loadChanges()).map(shown)
  return { findings, checked: strs('checked'), notChecked: [...strs('notChecked'), ...OS_LATER[info.os.family], ...ALWAYS_LATER], problems: strs('problems'), changes, checkedAt: Date.now() }
}
