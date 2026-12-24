// simple-manager-helper (Linux, root through pkexec): fixed verbs only (packaging/helper, docs/PRIVILEGE_MODEL.md).
import { promises as fs } from 'node:fs'
import { run, systemTool } from './exec'
import { HELPER_PATH } from './platform/detect'

export const HELPER_PROTOCOL = 6
export type HelperVerb = 'nft-state' | 'dns-level' | 'local-names' | 'crypto-level' | 'adopt-firewall-gui' | 'ssh-server' | 'restore-points' | 'restore-point' | 'clean-system'
/** The only arguments each verb takes; the helper checks them again. */
const ARGS: Record<HelperVerb, readonly string[] | null> = {
  'nft-state': null,
  'dns-level': ['off', 'basic', 'balanced', 'strict'],
  'local-names': ['on', 'off'],
  'crypto-level': ['off', 'basic', 'balanced', 'strict'],
  'adopt-firewall-gui': null,
  'ssh-server': ['on', 'off'],
  'restore-points': null,
  'restore-point': null,
  'clean-system': ['logs', 'crash-dumps', 'package-downloads']
}

export type HelperResult = { ok: true; value: Record<string, unknown> } | { ok: false; cancelled: boolean; message: string }

/** pkexec exit codes: 126 the user dismissed the password prompt, 127 not authorized. */
export function parseHelperOutput(code: number | null, stdout: string, stderr = ''): HelperResult {
  if (code === 126) return { ok: false, cancelled: true, message: 'The password prompt was closed, so nothing was checked.' }
  // 127 is also pkexec failing for another reason, which it says
  if (code === 127) return { ok: false, cancelled: false, message: !stderr.trim() || /not authorized/i.test(stderr) ? 'Your account is not allowed to do this. Ask an administrator.' : stderr.trim().slice(-300) }
  let out: unknown
  try {
    out = JSON.parse(stdout.trim().split('\n').pop() ?? '')
  } catch {
    return { ok: false, cancelled: false, message: 'The administrator helper gave an answer Simple Manager could not read.' }
  }
  if (!out || typeof out !== 'object' || Array.isArray(out)) return { ok: false, cancelled: false, message: 'The administrator helper gave an answer Simple Manager could not read.' }
  const o = out as Record<string, unknown>
  if (typeof o.error === 'string') return { ok: false, cancelled: false, message: `The administrator helper refused: ${o.error}` }
  if (o.protocol !== HELPER_PROTOCOL) return { ok: false, cancelled: false, message: 'The administrator helper is from another version. Reinstall Simple Manager to update it.' }
  if (code !== 0) return { ok: false, cancelled: false, message: `The administrator helper failed (exit ${code}).` }
  return { ok: true, value: o }
}

/** Electron's app.relaunch() (how 0.6.1 restarted after updating itself) leaves "no new privileges" set on the new copy,
 * under which pkexec can't become root: only opening the app afresh helps. */
export const cantElevate = (status: string) => /^NoNewPrivs:\s*1$/m.test(status)

/** Runs one verb as root. The caller has already checked that this install may (install.privileged). */
export async function runHelper(verb: HelperVerb, arg?: string): Promise<HelperResult> {
  const allowed = ARGS[verb]
  if (allowed === undefined || (allowed ? !arg || !allowed.includes(arg) : arg !== undefined)) return { ok: false, cancelled: false, message: 'That isn’t something the administrator helper does.' }
  const pkexec = systemTool('pkexec')
  if (!pkexec) return { ok: false, cancelled: false, message: 'pkexec (polkit) is not installed.' }
  if (cantElevate(await fs.readFile('/proc/self/status', 'utf8').catch(() => ''))) return { ok: false, cancelled: false, message: 'Quit Simple Manager and open it again: as it was restarted after updating, it can’t ask for administrator rights.' }
  // Three minutes: the user is typing a password, then services restart. A Timeshift snapshot in rsync mode copies the
  // whole system the first time, and the helper gives it an hour.
  const r = await run(pkexec, [HELPER_PATH, verb, ...(arg ? [arg] : [])], { timeoutMs: verb === 'restore-point' ? 65 * 60_000 : verb === 'clean-system' ? 13 * 60_000 : 180_000, maxBytes: 1024 * 1024 })
  return parseHelperOutput(r.code, r.stdout, r.stderr)
}
