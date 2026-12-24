// What the system itself leaves behind (Linux): old log entries, crash dumps and installed packages' downloads. Their
// sizes are read here without rights; removing them is the administrator helper's clean-system, which takes only one of
// three fixed words and has its own ages (docs/PRIVILEGE_MODEL.md).
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Checked, SystemLeftover } from '../shared/ipc-types'
import * as activity from './activity'
import { runHelper } from './helper'
import { detect } from './platform/detect'

const PLACES: { id: SystemLeftover['id']; name: string; dirs: string[]; match: RegExp; days: number; text: string }[] = [
  { id: 'logs', name: 'Old system logs', dirs: ['/var/log/journal'], match: /\.journal~?$/, days: 14, text: 'What the system and programs noted more than 14 days ago. Newer entries stay, so recent problems can still be looked into.' },
  { id: 'crash-dumps', name: 'Old crash dumps', dirs: ['/var/lib/systemd/coredump'], match: /^core\./, days: 7, text: 'Copies of a program’s memory from when it crashed, over 7 days old. Only useful to a developer looking into that crash.' },
  { id: 'package-downloads', name: 'Installed packages’ downloads', dirs: ['/var/cache/libdnf5', '/var/cache/dnf', '/var/cache/zypp/packages', '/var/cache/apt/archives', '/var/cache/pacman/pkg'], match: /\.(rpm|deb|pkg\.tar\.\w+)$/, days: 0, text: 'Files the package manager downloaded and has installed. The installed programs aren’t touched.' }
]

async function sizeOf(dir: string, match: RegExp, before: number, depth = 0): Promise<number> {
  const entries = depth > 4 ? [] : await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  const sizes = await Promise.all(
    entries.map(async (e) => {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) return sizeOf(p, match, before, depth + 1)
      const st = e.isFile() && match.test(e.name) ? await fs.lstat(p).catch(() => null) : null
      return st && st.mtimeMs < before ? st.blocks * 512 : 0
    })
  )
  return sizes.reduce((a, n) => a + n, 0)
}

/** Those with something to remove; none where the administrator helper isn't installed (nothing could be done). */
export async function list(): Promise<SystemLeftover[]> {
  if (process.platform !== 'linux' || !(await detect()).install.privileged) return []
  const all = await Promise.all(PLACES.map(async ({ id, name, dirs, match, days, text }) => ({ id, name, text, bytes: (await Promise.all(dirs.map((d) => sizeOf(d, match, Date.now() - days * 86400_000)))).reduce((a, n) => a + n, 0) })))
  return all.filter((x) => x.bytes > 1_000_000)
}

export async function clean(which: unknown): Promise<Checked<{ freed: number }>> {
  const p = PLACES.find((x) => x.id === which)
  if (!p) return { ok: false, message: 'That isn’t something Simple Manager cleans up.' }
  const { install } = await detect()
  if (!install.privileged) return { ok: false, message: install.reason }
  const r = await runHelper('clean-system', p.id)
  if (!r.ok) {
    if (!r.cancelled) activity.record('storage', `Remove ${p.name.toLowerCase()}`, 'failed', r.message)
    return { ok: false, message: r.cancelled ? 'The password prompt was closed, so nothing was removed.' : r.message }
  }
  const freed = Number(r.value.freed) || 0
  activity.record('storage', `Remove ${p.name.toLowerCase()}`, 'ok', `About ${Math.round(freed / 1e6).toLocaleString()} MB freed`)
  return { ok: true, value: { freed } }
}
