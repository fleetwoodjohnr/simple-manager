import { app } from 'electron'
import { promises as fs, constants as fsc } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { DEFAULT_SETTINGS, type Settings } from '../shared/ipc-types'

/**
 * Atomic write: write a sibling temp file, fsync it, then rename over the target.
 * A crash mid-write leaves either the old file or the new one, never a torn file. (From Simple Cell.)
 */
export async function atomicWrite(target: string, data: Uint8Array | string, mode = 0o600): Promise<void> {
  const dir = path.dirname(target)
  await fs.mkdir(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(target)}.${crypto.randomBytes(6).toString('hex')}.tmp`)
  try {
    const fh = await fs.open(tmp, fsc.O_CREAT | fsc.O_WRONLY | fsc.O_TRUNC | fsc.O_EXCL, mode)
    try {
      await fh.writeFile(data)
      await fh.sync()
    } finally {
      await fh.close()
    }
    await replace(tmp, target)
  } catch (err) {
    await fs.rm(tmp, { force: true })
    throw err
  }
  if (process.platform !== 'win32') {
    const d = await fs.open(dir, 'r').catch(() => null)
    await d?.sync().catch(() => {})
    await d?.close()
  }
}

/** Windows refuses to replace a file that something else has open for a moment: retry for ~3 s. */
async function replace(from: string, to: string): Promise<void> {
  for (let wait = 10; ; wait += 10) {
    try {
      return await fs.rename(from, to)
    } catch (e) {
      if (process.platform !== 'win32' || wait > 250 || !['EPERM', 'EACCES', 'EBUSY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e
      await new Promise((r) => setTimeout(r, wait))
    }
  }
}

export const userFile = (name: string) => path.join(app.getPath('userData'), name)

export async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

let settingsCache: Settings | null = null

export async function getSettings(): Promise<Settings> {
  if (!settingsCache) settingsCache = sanitizeSettings(await readJson<unknown>(userFile('settings.json'), {}), DEFAULT_SETTINGS)
  return settingsCache
}

export const MAX_FILE_MB = [25, 100, 400, 2000]

/** Keeps only known keys whose value has the default's type; anything else is dropped. */
export function sanitizeSettings(patch: unknown, base: Settings): Settings {
  const next: Settings = { ...base }
  if (typeof patch !== 'object' || !patch) return next
  const allowed: Partial<Record<keyof Settings, readonly unknown[]>> = { theme: ['system', 'light', 'dark'], mode: ['simple', 'advanced'], updateChannel: ['stable', 'beta'], autoUpdates: ['off', 'notify', 'install'], temperatureUnit: ['C', 'F'] }
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    if (!(key in patch)) continue
    const value = (patch as Record<string, unknown>)[key]
    const expected = DEFAULT_SETTINGS[key]
    const ok = Array.isArray(expected) ? Array.isArray(value) && value.every((v) => typeof v === 'string') : typeof value === typeof expected
    if (!ok || (allowed[key] && !allowed[key]!.includes(value))) continue
    if (key === 'uiScale' && !(typeof value === 'number' && value >= 0.75 && value <= 2)) continue
    if (key === 'malwareMaxFileMB' && !MAX_FILE_MB.includes(value as number)) continue
    if ((key === 'autoFrom' || key === 'autoTo') && !(Number.isInteger(value) && (value as number) >= -1 && (value as number) <= 23)) continue
    // Exclusions: absolute paths only, no control characters, a bounded list (each is checked again where it's used)
    if ((key === 'cleanupExclude' || key === 'malwareExclude') && !((value as string[]).length <= 200 && (value as string[]).every((p) => path.isAbsolute(p) && p.length <= 4096 && !/[\x00-\x1f]/.test(p)))) continue
    ;(next as unknown as Record<string, unknown>)[key] = value
  }
  return next
}

export async function setSettings(patch: unknown): Promise<Settings> {
  const next = sanitizeSettings(patch, await getSettings())
  settingsCache = next
  await atomicWrite(userFile('settings.json'), JSON.stringify(next, null, 2))
  return next
}
