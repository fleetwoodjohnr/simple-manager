// CLIVE, Desktop Studio's assistant, as a chat inside Simple Manager. It is CLIVE's own service on the session bus that
// reads, plans and acts; this only passes a message in, shows what CLIVE says, and passes the person's yes or no back.
// Its models, keys and which apps it may use stay in Desktop Studio. The sidecar checks each request again.
import type { Checked, LocalInsight } from '../shared/ipc-types'
import * as activity from './activity'
import { call as sidecar } from './sidecar'

const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** The sidecar's clive.call params for a request from the page, or null. */
export function toParams(c: unknown): { op: string; params: Record<string, unknown> } | null {
  const r = (c ?? {}) as Record<string, unknown>
  switch (r.op) {
    case 'state':
    case 'cancel':
    case 'history':
      return { op: r.op, params: {} }
    case 'submit':
      return text(r.message, 8000) && (r.conversation === undefined || r.conversation === '' || text(r.conversation, 100)) ? { op: 'submit', params: { message: r.message, conversation: r.conversation ?? '' } } : null
    case 'approve':
      return text(r.id, 100) && Number.isInteger(r.version) ? { op: 'approve', params: { id: r.id, version: r.version } } : null
    case 'confirm':
      return text(r.id, 100) && typeof r.approved === 'boolean' ? { op: 'confirm', params: { id: r.id, approved: r.approved } } : null
    case 'view':
      return r.conversation === '' || text(r.conversation, 100) ? { op: 'view', params: { conversation: r.conversation } } : null
    case 'delete':
      return text(r.conversation, 100) ? { op: 'delete', params: { conversation: r.conversation } } : null
    default:
      return null
  }
}

// what is written in the activity log: the kind of step, never what was said or asked
const LOGGED: Record<string, string> = { submit: 'Sent a message to CLIVE', approve: 'Approved a CLIVE plan', cancel: 'Stopped CLIVE', delete: 'Deleted a CLIVE conversation' }

export async function call(request: unknown): Promise<Checked<unknown>> {
  const r = toParams(request)
  if (!r) throw new Error('Invalid request')
  const label = r.op === 'confirm' ? (r.params.approved ? 'Allowed CLIVE’s next steps' : 'Refused CLIVE’s next steps') : LOGGED[r.op]
  try {
    const value = await sidecar<unknown>('clive.call', r)
    if (label) activity.record('desktop', label, 'ok')
    return { ok: true, value }
  } catch (e) {
    if (label) activity.record('desktop', label, 'failed', (e as Error).message)
    return { ok: false, message: (e as Error).message }
  }
}

// Separate dispatcher. The caller selects one tool and cannot supply evidence, file paths or actions.
// Never forward these reports to the external chat service.
export async function inspect(tool: unknown): Promise<Checked<LocalInsight>> {
  if (tool !== 'health' && tool !== 'system' && tool !== 'desktop' && tool !== 'cleanup') throw new Error('Invalid report')
  try {
    const context = tool === 'health' ? (await import('./checkup')).lastSummary()
      : tool === 'cleanup' ? await (await import('./storage')).cleanupSummary() : {}
    if (!context) return { ok: false, message: tool === 'health'
      ? 'Run System Checkup first. Reports are kept only during this session.'
      : 'Complete a home scan in Storage & Cleanup first.' }
    const value = await sidecar<LocalInsight>('clive.inspect', { tool, context })
    if (value.kind !== tool) throw new Error('Invalid report')
    return { ok: true, value }
  } catch {
    return { ok: false, message: 'The local report is unavailable. Check the Linux sidecar and desktop configuration.' }
  }
}
