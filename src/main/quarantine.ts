// Malware quarantine (M8.13): a file ClamAV flagged, moved where it can't run. Only a file from this session's scan
// alerts is accepted (the renderer can't name others), and only after ClamAV flags that one file again. The move is
// bound to the file that was checked (same device and inode before and after), and nothing follows links.
import { app } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { constants as fsc, promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import path from 'node:path'
import type { Checked, QuarantineItem } from '../shared/ipc-types'
import * as activity from './activity'
import { ClamReport, launchClam } from './clamav'
import { cleanEnv } from './exec'
import * as malware from './malware'
import { atomicWrite, readJson } from './store'

const ID = /^[0-9a-f-]{36}$/
export const folder = () => path.join(process.env.XDG_DATA_HOME || path.join(app.getPath('home'), '.local/share'), 'simple-manager', 'quarantine')

async function hashOf(fh: FileHandle): Promise<string> {
  const h = createHash('sha256')
  for await (const chunk of fh.createReadStream({ start: 0, autoClose: false })) h.update(chunk as Buffer)
  return h.digest('hex')
}

function validItem(x: unknown): x is QuarantineItem {
  const i = x as QuarantineItem
  return !!i && typeof i.id === 'string' && ID.test(i.id) && typeof i.original === 'string' && path.isAbsolute(i.original) && typeof i.sha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(i.sha256) && typeof i.size === 'number' && typeof i.detection === 'string' && typeof i.engine === 'string' && typeof i.at === 'number' && typeof i.mode === 'number'
}

export async function list(): Promise<QuarantineItem[]> {
  const names = await fs.readdir(folder()).catch(() => [] as string[])
  const out: QuarantineItem[] = []
  for (const n of names.filter((x) => x.endsWith('.json'))) {
    const i = await readJson<unknown>(path.join(folder(), n), null)
    if (validItem(i) && n === `${i.id}.json`) out.push(i)
  }
  return out.sort((a, b) => b.at - a.at)
}

/** Moves a file across: rename on the same drive; otherwise a copy, checked by hash, then the original removed. */
async function move(from: string, to: string, sha256: string): Promise<void> {
  try {
    return await fs.rename(from, to)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
  }
  await fs.copyFile(from, to, fsc.COPYFILE_EXCL)
  const fh = await fs.open(to, fsc.O_RDONLY | fsc.O_NOFOLLOW)
  const same = await hashOf(fh).finally(() => fh.close())
  if (same !== sha256) {
    await fs.rm(to, { force: true })
    throw new Error('The copy didn’t match the file, so it wasn’t moved.')
  }
  await fs.unlink(from)
}

/** ClamAV checks the file once more; only a signature or heuristic alert on that very file counts. */
async function stillFlagged(file: string): Promise<{ name: string; engine: string } | null> {
  const exe = malware.scanner()
  const info = await malware.engine(exe)
  if (!exe || info.unavailable) throw new Error(info.unavailable || 'ClamAV isn’t available.')
  const r = await launchClam(exe, cleanEnv(), new ClamReport('file', info, [file], [])).finished
  const hit = r.phase === 'completed' && r.reported ? r.alerts.find((a) => a.file === file && a.kind !== 'limit') : undefined
  return hit ? { name: hit.name, engine: `ClamAV ${info.version} (definitions ${info.definitions ?? 'unknown'})` } : null
}

export async function add(file: unknown): Promise<Checked<QuarantineItem>> {
  const scan = malware.status()
  if (typeof file !== 'string' || !scan?.finished || !scan.alerts.some((a) => a.file === file && a.kind !== 'limit')) return { ok: false, message: 'That file isn’t one the last scan flagged. Scan again.' }
  if (malware.busy()) return { ok: false, message: 'Wait for the scan in progress to finish.' }
  const st = await fs.lstat(file).catch(() => null)
  if (!st?.isFile()) return { ok: false, message: 'It isn’t a regular file any more (moved, deleted or replaced by a link).' }
  if (process.getuid && st.uid !== process.getuid()) return { ok: false, message: 'It belongs to another user, so Simple Manager can’t move it. Ask an administrator.' }
  if (st.nlink > 1) return { ok: false, message: 'The file has other names (hard links), so moving one would leave the others. Delete it from a file manager.' }
  let flagged: Awaited<ReturnType<typeof stillFlagged>>
  try {
    flagged = await stillFlagged(file)
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
  if (!flagged) return { ok: false, message: 'ClamAV didn’t flag it this time (changed, or definitions updated), so it wasn’t moved.' }
  const fh = await fs.open(file, fsc.O_RDONLY | fsc.O_NOFOLLOW).catch(() => null)
  if (!fh) return { ok: false, message: 'It couldn’t be opened.' }
  let sha256: string
  try {
    const now = await fh.stat()
    if (now.ino !== st.ino || now.dev !== st.dev) return { ok: false, message: 'It was replaced while being checked. Scan again.' }
    sha256 = await hashOf(fh)
  } finally {
    await fh.close()
  }
  const id = randomUUID()
  const dir = folder()
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  await fs.chmod(dir, 0o700)
  const dest = path.join(dir, id)
  try {
    await move(file, dest, sha256)
  } catch (e) {
    return { ok: false, message: `It couldn’t be moved: ${(e as Error).message}` }
  }
  await fs.chmod(dest, 0o400)
  // Restore checks the folder by its real path, so it is stored that way (a home behind a link: macOS /var, Silverblue /home)
  const original = path.join(await fs.realpath(path.dirname(file)).catch(() => path.dirname(file)), path.basename(file))
  const item: QuarantineItem = { id, original, sha256, size: st.size, detection: flagged.name, engine: flagged.engine, at: Date.now(), mode: st.mode & 0o777 }
  await atomicWrite(path.join(dir, `${id}.json`), JSON.stringify(item, null, 2))
  malware.dropAlert(file)
  activity.record('security', 'Quarantined a file ClamAV flagged', 'ok', flagged.name)
  return { ok: true, value: item }
}

async function stored(id: unknown): Promise<QuarantineItem | null> {
  return typeof id === 'string' && ID.test(id) ? ((await list()).find((i) => i.id === id) ?? null) : null
}

/** Back where it was, unchanged, only if nothing has taken its place: the person confirmed the warning first. */
export async function restore(id: unknown): Promise<Checked<null>> {
  const i = await stored(id)
  if (!i) return { ok: false, message: 'That file isn’t in quarantine.' }
  const parent = path.dirname(i.original)
  if ((await fs.realpath(parent).catch(() => null)) !== parent) return { ok: false, message: `${parent} isn’t there any more (or is now a link), so it wasn’t restored.` }
  if (await fs.lstat(i.original).then(() => true, () => false)) return { ok: false, message: 'Something else is in its place now, so it wasn’t restored.' }
  const file = path.join(folder(), i.id)
  const fh = await fs.open(file, fsc.O_RDONLY | fsc.O_NOFOLLOW).catch(() => null)
  if (!fh) return { ok: false, message: 'The quarantined copy is missing.' }
  const sha = await hashOf(fh).finally(() => fh.close())
  if (sha !== i.sha256) return { ok: false, message: 'The quarantined copy changed, so it wasn’t restored.' }
  try {
    await fs.chmod(file, 0o600)
    await move(file, i.original, i.sha256)
    await fs.chmod(i.original, i.mode & 0o777)
  } catch (e) {
    await fs.chmod(file, 0o400).catch(() => {})
    return { ok: false, message: `It couldn’t be restored: ${(e as Error).message}` }
  }
  await fs.rm(path.join(folder(), `${i.id}.json`), { force: true })
  activity.record('security', 'Restored a quarantined file', 'ok', i.detection)
  return { ok: true, value: null }
}

export async function remove(id: unknown): Promise<Checked<null>> {
  const i = await stored(id)
  if (!i) return { ok: false, message: 'That file isn’t in quarantine.' }
  await fs.rm(path.join(folder(), i.id), { force: true })
  await fs.rm(path.join(folder(), `${i.id}.json`), { force: true })
  activity.record('security', 'Deleted a quarantined file', 'ok', i.detection)
  return { ok: true, value: null }
}
