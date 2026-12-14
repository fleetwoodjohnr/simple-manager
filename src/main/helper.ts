// simple-manager-helper (Linux, root through pkexec): fixed verbs only (packaging/helper, docs/PRIVILEGE_MODEL.md).
import { run, systemTool } from './exec'
import { HELPER_PATH } from './platform/detect'

export const HELPER_PROTOCOL = 2
export type HelperVerb = 'nft-state' | 'dns-level' | 'local-names' | 'crypto-level' | 'adopt-firewall-gui'
/** The only arguments each verb takes; the helper checks them again. */
const ARGS: Record<HelperVerb, readonly string[] | null> = {
  'nft-state': null,
  'dns-level': ['off', 'basic', 'balanced', 'strict'],
  'local-names': ['on', 'off'],
  'crypto-level': ['off', 'basic', 'balanced', 'strict'],
  'adopt-firewall-gui': null
}

export type HelperResult = { ok: true; value: Record<string, unknown> } | { ok: false; cancelled: boolean; message: string }

/** pkexec exit codes: 126 the user dismissed the password prompt, 127 not authorized. */
export function parseHelperOutput(code: number | null, stdout: string): HelperResult {
  if (code === 126) return { ok: false, cancelled: true, message: 'The password prompt was closed, so nothing was checked.' }
  if (code === 127) return { ok: false, cancelled: false, message: 'Your account is not allowed to do this. Ask an administrator.' }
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

/** Runs one verb as root. The caller has already checked that this install may (install.privileged). */
export async function runHelper(verb: HelperVerb, arg?: string): Promise<HelperResult> {
  const allowed = ARGS[verb]
  if (allowed === undefined || (allowed ? !arg || !allowed.includes(arg) : arg !== undefined)) return { ok: false, cancelled: false, message: 'That isn’t something the administrator helper does.' }
  const pkexec = systemTool('pkexec')
  if (!pkexec) return { ok: false, cancelled: false, message: 'pkexec (polkit) is not installed.' }
  // Two minutes: the user is typing a password.
  // Three minutes: the user is typing a password, then services restart
  const r = await run(pkexec, [HELPER_PATH, verb, ...(arg ? [arg] : [])], { timeoutMs: 180_000, maxBytes: 1024 * 1024 })
  return parseHelperOutput(r.code, r.stdout)
}
