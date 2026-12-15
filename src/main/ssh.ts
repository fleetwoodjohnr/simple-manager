// The SSH server (other computers signing in to this one), on or off. The state is read with systemctl as you; changing
// it is the helper's `ssh-server` verb, so it asks for one password (systemctl itself would ask once per step).
import type { SecurityOutcome, SshServer } from '../shared/ipc-types'
import * as activity from './activity'
import { runTool } from './exec'
import { localSession } from './firewall'
import { runHelper } from './helper'
import { detect } from './platform/detect'

// sshd on Fedora, RHEL, Arch and SUSE; ssh on Debian and Ubuntu, where a socket may start it
const UNITS = ['sshd.service', 'ssh.service', 'sshd.socket', 'ssh.socket']

/** From `systemctl show`: null when no SSH server is installed. `units` are those that run or start with the computer,
 * which is what turning it off has to stop: a socket left on would still answer. */
export function parseSsh(show: string): Omit<SshServer, 'unavailable'> | null {
  const units = new Map<string, Record<string, string>>()
  for (const block of show.split(/\n\s*\n/)) {
    const p = Object.fromEntries(block.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
    // An alias answers with the real unit's Id, so each is listed once
    if (p.LoadState === 'loaded' && UNITS.includes(p.Id)) units.set(p.Id, p)
  }
  if (![...units.keys()].some((id) => id.endsWith('.service'))) return null
  const all = [...units.values()]
  const running = all.some((u) => !['inactive', 'failed'].includes(u.ActiveState))
  const atBoot = all.some((u) => u.UnitFileState.startsWith('enabled'))
  return { on: running || atBoot, running, atBoot }
}

async function read() {
  if (process.platform !== 'linux') return null
  const r = await runTool('systemctl', ['show', '--no-pager', '-p', 'Id,LoadState,ActiveState,UnitFileState', '--', ...UNITS], { timeoutMs: 10_000 })
  return r?.code === 0 ? parseSsh(r.stdout) : null
}

export async function status(): Promise<SshServer | null> {
  const s = await read()
  if (!s) return null
  const { install } = await detect()
  return { ...s, unavailable: install.privileged ? null : install.reason }
}

const refuse = (message: string, cancelled = false): SecurityOutcome => ({ ok: false, cancelled, message })

/** Off: stopped now and not started with the computer, sockets included. On: both again. Sessions signed in stay. */
export async function set(on: unknown): Promise<SecurityOutcome> {
  if (typeof on !== 'boolean') return refuse('On or off.')
  const { install } = await detect()
  if (!install.privileged) return refuse(install.reason)
  const local = await localSession()
  if (local !== true) return refuse(local === false ? 'This is a remote session: change the SSH server at the computer, so you can’t lock yourself out.' : 'Whether you’re at this computer couldn’t be told, so nothing changed.')
  const now = await read()
  if (!now) return refuse('No SSH server is installed.')
  const label = on ? 'Turn on the SSH server' : 'Turn off the SSH server'
  const r = await runHelper('ssh-server', on ? 'on' : 'off')
  if (!r.ok) {
    const message = r.cancelled ? 'The password prompt was closed, so nothing changed.' : r.message
    activity.record('security', label, r.cancelled ? 'cancelled' : 'failed', message)
    return refuse(message, r.cancelled)
  }
  activity.record('security', label, 'ok', on ? 'It runs and starts with the computer.' : 'Stopped, and no longer started with the computer.')
  return { ok: true, value: null }
}
