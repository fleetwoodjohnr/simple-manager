// DNS protection levels, local network names, and the crypto policy with SSH (Fedora Firewall GUI's Hardening page),
// through the helper's fixed verbs; and taking over that app's settings. Reading asks for nothing: the state files
// are world-readable. Each change can be restored; a strict DNS level reverts by itself unless kept.
import { promises as fs } from 'node:fs'
import type { HardeningChange, HardeningLevel, HardeningStatus, SecurityOutcome } from '../shared/ipc-types'
import * as activity from './activity'
import * as changes from './changes'
import { runHelper } from './helper'
import { detect } from './platform/detect'

export const LEVELS: HardeningLevel[] = ['off', 'basic', 'balanced', 'strict']
const STATE = '/etc/simple-manager/hardening.json'
const FFGUI_STATE = '/etc/firewall-gui/hardening.json'
// The ones an ordinary user can see; its SSH file is in a directory only root can read
const FFGUI_FILES = ['/etc/systemd/resolved.conf.d/90-firewall-gui.conf', '/etc/NetworkManager/conf.d/90-firewall-gui-mdns.conf', FFGUI_STATE]
const POLICY = '/etc/crypto-policies/state/current'
export const NO_POLICIES = 'This system has no crypto policies (update-crypto-policies, on Fedora and RHEL), so this level can’t be set here.'
const LABEL: Record<HardeningLevel, string> = { off: 'Off', basic: 'Basic', balanced: 'Balanced', strict: 'Strict' }

const level = (v: unknown): HardeningLevel | null => (LEVELS.includes(v as HardeningLevel) ? (v as HardeningLevel) : null)
const readJson = async (f: string): Promise<Record<string, unknown> | null> => {
  try {
    const v = JSON.parse(await fs.readFile(f, 'utf8'))
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null
  } catch {
    return null
  }
}

export function toHardening(own: Record<string, unknown> | null, ffgui: Record<string, unknown> | null, ffguiFiles: boolean, policy: string | null): Omit<HardeningStatus, 'unavailable' | 'changes' | 'firewallGuiInstalled'> {
  const part = (o: Record<string, unknown> | null) => {
    const dns = (o?.dns ?? {}) as Record<string, unknown>
    const c = (o?.crypto ?? {}) as Record<string, unknown>
    const prev = typeof c.previous_policy === 'string' && /^[A-Z][A-Z0-9:_-]{0,80}$/.test(c.previous_policy) ? c.previous_policy : null
    return { dns: level(dns.level) ?? 'off', localNames: dns.local_names === true, crypto: level(c.level) ?? 'off', sshPasswordsOff: c.ssh_password_auth_disabled === true, sshNote: typeof c.ssh_skipped_reason === 'string' ? c.ssh_skipped_reason.slice(0, 400) : null, previousPolicy: prev }
  }
  return {
    own: own ? { ...part(own), adopted: own.adopted_from === 'firewall-gui' } : null,
    firewallGui: ffguiFiles ? part(ffgui) : null,
    policy: policy && /^[A-Z][A-Z0-9:_-]{0,80}$/.test(policy) ? policy : null
  }
}

export async function status(): Promise<HardeningStatus> {
  const info = await detect()
  if (info.os.family !== 'linux') return { own: null, firewallGui: null, firewallGuiInstalled: false, policy: null, unavailable: 'Linux only.', changes: [] }
  const exists = (f: string) => fs.access(f).then(() => true, () => false)
  const [own, ffgui, present, policy, installed] = await Promise.all([
    readJson(STATE),
    readJson(FFGUI_STATE),
    Promise.all(FFGUI_FILES.map(exists)).then((a) => a.some(Boolean)),
    fs.readFile(POLICY, 'utf8').then((s) => s.trim(), () => null),
    exists('/usr/libexec/firewall-gui-helper')
  ])
  return { ...toHardening(own, ffgui, present, policy), firewallGuiInstalled: installed, unavailable: info.install.privileged ? null : info.install.reason, changes: await changes.list() }
}

const refuse = (message: string): SecurityOutcome => ({ ok: false, cancelled: false, message })

async function may(): Promise<string | null> {
  const info = await detect(true)
  if (info.os.family !== 'linux') return 'Linux only.'
  return info.install.privileged ? null : info.install.reason
}

/** One level, or local names on or off, through the helper. Restored from "Changes made here"; strict DNS reverts
 * after 60 s unless kept, since lookups fail on networks that don't allow encrypted DNS. */
export async function set(req: unknown): Promise<SecurityOutcome> {
  const r = (req ?? {}) as HardeningChange
  const valid = (r.what === 'dns' || r.what === 'crypto') ? level(r.level) !== null : r.what === 'local-names' && typeof r.on === 'boolean'
  if (!valid) return refuse('That isn’t a change Simple Manager makes.')
  const why = await may()
  if (why) return refuse(why)
  const s = await status()
  if (s.firewallGui) return refuse('Fedora Firewall GUI’s settings are still here: take them over first (Security Center).')
  if (r.what === 'crypto' && !s.policy) return refuse(NO_POLICIES)
  const now = s.own ?? toHardening({}, null, false, null).own!
  const [verb, arg, before, label] =
    r.what === 'dns'
      ? (['dns-level', r.level!, now.dns, `DNS protection: ${LABEL[r.level!]}`] as const)
      : r.what === 'crypto'
        ? (['crypto-level', r.level!, now.crypto, `Encryption and SSH: ${LABEL[r.level!]}`] as const)
        : (['local-names', r.on ? 'on' : 'off', now.localNames ? 'on' : 'off', r.on ? 'Find names on the local network' : 'Stop finding names on the local network'] as const)
  if (arg === before) return { ok: true, value: null }
  const out = await runHelper(verb, arg)
  if (!out.ok) {
    activity.record('security', label, out.cancelled ? 'cancelled' : 'failed', out.message)
    return out
  }
  const note = r.what === 'dns' && out.value.applied_now === false ? 'Saved; systemd-resolved isn’t running, so it applies when it starts.' : r.what === 'crypto' ? 'Programs pick up a crypto policy when they start: restart when convenient.' : undefined
  activity.record('security', label, 'ok', note ?? 'Done.')
  const c = await changes.record({ module: 'security', key: `hardening:${verb}`, title: 'System hardening', label, note }, { kind: 'hardening', verb, value: before }, r.what === 'dns' && r.level === 'strict' ? 60 : undefined)
  return { ok: true, value: c }
}

/** Fedora Firewall GUI's settings become Simple Manager's, with nothing changing in effect (the helper checks). */
export async function adopt(): Promise<SecurityOutcome> {
  const why = await may()
  if (why) return refuse(why)
  const label = 'Take over Fedora Firewall GUI’s settings'
  const out = await runHelper('adopt-firewall-gui')
  if (!out.ok) {
    activity.record('security', label, out.cancelled ? 'cancelled' : 'failed', out.message)
    return out
  }
  activity.record('security', label, 'ok', 'Its DNS level, local names, crypto policy and SSH settings are Simple Manager’s now; its files were removed.')
  return { ok: true, value: null }
}
