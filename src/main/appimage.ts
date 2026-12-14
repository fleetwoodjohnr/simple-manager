/**
 * For an AppImage Simple Manager lists: open it, and an app menu entry of its own that follows the file when an update
 * renames it and goes when the file is removed. Callers pass paths from Simple Manager's own scan, never from a page.
 */
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Checked } from '../shared/ipc-types'

const menuDir = () => path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'applications')
/** One entry per path, so it can be found again to move or delete it. */
export const entryFor = (file: string) => path.join(menuDir(), `simple-manager-${createHash('sha256').update(file).digest('hex').slice(0, 12)}.desktop`)
/** Rather than escape them twice over (a desktop entry's Exec rules), such paths get no entry. */
const unfit = (file: string) => /[\x00-\x1f\x7f"`$\\%]/.test(file)
const exec = (file: string) => `Exec="${file}" %U`

async function write(dest: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(dest), { recursive: true })
  const tmp = `${dest}.${randomUUID().slice(0, 8)}.tmp`
  await fs.writeFile(tmp, text, { mode: 0o644 })
  await fs.rename(tmp, dest)
}

export async function addToMenu(file: string, name: string): Promise<Checked<string>> {
  if (unfit(file)) return { ok: false, message: `${file} has characters an app menu entry can’t hold. Rename the file, then try again.` }
  const label = name.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\\/g, '\\\\')
  const text = ['[Desktop Entry]', 'Type=Application', `Name=${label}`, 'Comment=An AppImage, added to the menu by Simple Manager', exec(file), 'Icon=application-x-executable', 'Terminal=false', ''].join('\n')
  try {
    await write(entryFor(file), text)
    return { ok: true, value: `${name} is in your app menu.` }
  } catch (e) {
    return { ok: false, message: `Couldn’t add it to the app menu: ${(e as Error).message}` }
  }
}

/** After an update gave the AppImage a new file name (`to`), or after it was removed (`to` null). */
export async function moved(from: string, to: string | null): Promise<void> {
  if (to === from) return
  const old = entryFor(from)
  const text = await fs.readFile(old, 'utf8').catch(() => null)
  if (text === null) return
  if (to && !unfit(to)) await write(entryFor(to), text.replace(/^Exec=.*$/m, exec(to)))
  await fs.rm(old, { force: true })
}

/** Simple Manager's own surroundings, which the app mustn't inherit: its AppImage runtime, Electron, Node, test settings. */
const OURS = /^(APPIMAGE|APPDIR|ARGV0|OWD|LD_LIBRARY_PATH|LD_PRELOAD|ELECTRON_.*|CHROME_.*|NODE_.*|SIMPLE_MANAGER_.*|SM_.*)$/

export function open(file: string, name: string): Promise<Checked<string>> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !OURS.test(k)))
  return new Promise((resolve) => {
    const child = spawn(file, [], { cwd: os.homedir(), env, detached: true, stdio: 'ignore' })
    child.once('error', (e) => resolve({ ok: false, message: `${name} couldn’t be started: ${e.message}` }))
    child.once('spawn', () => {
      child.unref()
      resolve({ ok: true, value: `${name} is starting.` })
    })
  })
}
