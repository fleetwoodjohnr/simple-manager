// sm-py, the Linux sidecar (py/sm_py.py): reused Python backends behind JSON lines over stdio. Started on first use,
// as the user, with a clean environment; restarted on the next call if it stops.
import { app } from 'electron'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import path from 'node:path'
import { cleanEnv, systemTool } from './exec'

const PROTOCOL = 1
const MAX_LINE = 16 * 1024 * 1024

export class SidecarError extends Error {
  constructor(
    public code: string,
    message: string
  ) {
    super(message)
  }
}

let child: ChildProcessWithoutNullStreams | null = null
let ready: Promise<void> | null = null
let nextId = 1
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; proc: ChildProcessWithoutNullStreams | null }>()

const script = () => path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'py', 'sm_py.py')

function stopAll(error: SidecarError, proc: ChildProcessWithoutNullStreams) {
  for (const [id, w] of waiting) {
    if (w.proc !== proc) continue // a call to the one started after it
    clearTimeout(w.timer)
    w.reject(error)
    waiting.delete(id)
  }
}

function start() {
  const python = systemTool('python3')
  if (!python) throw new SidecarError('missing-dependency', 'Python 3 is not installed.')
  const proc = spawn(python, ['-I', script()], { env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'] })
  child = proc
  let buf = ''
  proc.stdout.setEncoding('utf8').on('data', (d: string) => {
    buf += d
    if (buf.length > MAX_LINE) return void proc.kill()
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      let msg: { id?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } }
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      const w = typeof msg.id === 'number' ? waiting.get(msg.id) : undefined
      if (!w) continue
      waiting.delete(msg.id as number)
      clearTimeout(w.timer)
      if (msg.error) w.reject(new SidecarError(String(msg.error.code ?? 'failed'), String(msg.error.message ?? 'failed')))
      else w.resolve(msg.result)
    }
  })
  proc.stderr.setEncoding('utf8').on('data', (d: string) => console.error('sm-py:', d.trim()))
  proc.on('error', (e) => console.error('sm-py:', e))
  proc.on('exit', () => {
    if (child === proc) child = ready = null
    stopAll(new SidecarError('stopped', 'The background helper stopped unexpectedly.'), proc)
  })
}

function send<T>(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<T> {
  if (!child) start()
  const id = nextId++
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id)
      reject(new SidecarError('timeout', `No answer within ${Math.round(timeoutMs / 1000)} seconds.`))
    }, timeoutMs)
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, timer, proc: child })
    child!.stdin.write(JSON.stringify({ id, method, params }) + '\n')
  })
}

async function handshake() {
  const h = await send<{ protocol: number; gi: boolean }>('hello', {}, 10_000)
  if (h.protocol !== PROTOCOL) throw new SidecarError('protocol', 'The background helper is from another version of Simple Manager. Reinstall Simple Manager.')
  if (!h.gi) throw new SidecarError('missing-dependency', 'Python’s GObject bindings (python3-gobject or python3-gi) are not installed.')
}

/** Starts the sidecar afresh at its next call (it reads where the desktop data lives when it starts). Waits for the old
 * one to exit, so its exit can't reject the new one's calls. */
export async function restart(): Promise<void> {
  const proc = child
  if (!proc) return
  child = ready = null
  await new Promise<void>((resolve) => {
    proc.once('exit', () => resolve())
    proc.kill()
  })
}

export async function call<T>(method: string, params: Record<string, unknown> = {}, timeoutMs = 10_000): Promise<T> {
  if (process.platform !== 'linux') throw new SidecarError('unsupported', 'Only used on Linux.')
  ready ??= handshake().catch((e) => {
    ready = null
    throw e
  })
  await ready
  return send<T>(method, params, timeoutMs)
}
