// The activity history (spec §25): one JSON line per action, secrets removed before anything is written.
import { promises as fs } from 'node:fs'
import crypto from 'node:crypto'
import type { ActivityEntry, Outcome } from '../shared/ipc-types'
import { redact } from '../shared/redact'
import { atomicWrite, userFile } from './store'

const FILE = () => userFile('activity.jsonl')
const KEEP = 5000 // ponytail: fixed cap, oldest dropped first; make it a setting if anyone needs longer history
let queue: Promise<void> = Promise.resolve()

export function record(module: string, action: string, outcome: Outcome, detail?: string): void {
  const entry: ActivityEntry = { id: crypto.randomUUID(), time: Date.now(), module, action: redact(action), outcome, ...(detail ? { detail: redact(detail).slice(0, 4000) } : {}) }
  // Appends are serialized so two actions finishing together can't interleave their lines.
  queue = queue
    .then(async () => {
      await fs.appendFile(FILE(), JSON.stringify(entry) + '\n', { mode: 0o600 })
      const st = await fs.stat(FILE())
      if (st.size > 4 * 1024 * 1024) {
        const lines = (await fs.readFile(FILE(), 'utf8')).trimEnd().split('\n')
        await atomicWrite(FILE(), lines.slice(-KEEP).join('\n') + '\n')
      }
    })
    .catch((e) => console.error('Activity log write failed:', e))
}

export async function list(): Promise<ActivityEntry[]> {
  await queue
  const text = await fs.readFile(FILE(), 'utf8').catch(() => '')
  const out: ActivityEntry[] = []
  for (const line of text.split('\n')) {
    try {
      if (line) out.push(JSON.parse(line) as ActivityEntry)
    } catch {
      /* a torn last line after a crash: skip it */
    }
  }
  return out.reverse()
}
