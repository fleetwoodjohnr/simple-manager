// Moving to the Trash without GNOME's file services. Electron's shell.trashItem goes through GIO, whose GVFS hooks wait
// up to 25 s on gvfsd-metadata after every move; with a jammed GVFS (a million files just trashed) each item stalled.
// On Linux, an item on the same filesystem as the home Trash is moved as the freedesktop.org Trash spec describes:
// its info file is created first (O_EXCL reserves the name), then the item is renamed into Trash/files. Anywhere else
// (another drive, another system) it's shell.trashItem as before.
import { shell } from 'electron'
import { promises as fs, constants } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const trashDir = () => path.join(process.env.XDG_DATA_HOME && path.isAbsolute(process.env.XDG_DATA_HOME) ? process.env.XDG_DATA_HOME : path.join(os.homedir(), '.local', 'share'), 'Trash')

/** Trash/files and Trash/info, made if missing; null if either is a link or not a folder of this user's. */
async function homeTrash(): Promise<{ files: string; info: string } | null> {
  const root = trashDir()
  const files = path.join(root, 'files')
  const info = path.join(root, 'info')
  await fs.mkdir(root, { recursive: true, mode: 0o700 }).catch(() => undefined)
  for (const d of [root, files, info]) {
    await fs.mkdir(d, { mode: 0o700 }).catch(() => undefined)
    const st = await fs.lstat(d).catch(() => null)
    if (!st?.isDirectory() || st.uid !== process.getuid?.()) return null
  }
  return { files, info }
}

/** The Trash spec's Path=: the absolute path, percent-encoded except for "/". */
export const trashInfoPath = (p: string) => p.split('/').map(encodeURIComponent).join('/')

/** The Trash spec's DeletionDate=: local time, YYYY-MM-DDThh:mm:ss. */
export function deletionDate(d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

export async function toTrash(item: string): Promise<void> {
  if (process.platform !== 'linux' || !path.isAbsolute(item)) return shell.trashItem(item)
  const t = await homeTrash()
  if (!t) return shell.trashItem(item)
  const base = path.basename(item)
  const body = `[Trash Info]\nPath=${trashInfoPath(item)}\nDeletionDate=${deletionDate(new Date())}\n`
  for (let n = 1; n <= 1000; n++) {
    const name = n === 1 ? base : `${base}.${n}`
    let handle
    try {
      handle = await fs.open(path.join(t.info, `${name}.trashinfo`), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw e
    }
    try {
      await handle.writeFile(body)
    } finally {
      await handle.close()
    }
    const dest = path.join(t.files, name)
    // A name taken in files/ without an info file (left by something else): try the next one
    if (await fs.lstat(dest).then(() => true, () => false)) {
      await fs.rm(path.join(t.info, `${name}.trashinfo`), { force: true })
      continue
    }
    try {
      await fs.rename(item, dest)
      return
    } catch (e) {
      await fs.rm(path.join(t.info, `${name}.trashinfo`), { force: true })
      if ((e as NodeJS.ErrnoException).code === 'EXDEV') return shell.trashItem(item)
      throw e
    }
  }
  throw new Error('The Trash has too many items with this name.')
}
