// What the system itself leaves behind (Linux): old log entries, crash dumps, installed packages' downloads and earlier snaps. Their
// sizes are read here without rights; removing them is the administrator helper's clean-system, which takes only one of
// four fixed words and has its own ages (docs/PRIVILEGE_MODEL.md).
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Checked, SystemLeftover } from '../shared/ipc-types'
import * as activity from './activity'
import { runTool, systemTool } from './exec'
import { runHelper } from './helper'
import { detect } from './platform/detect'

const DAY = 86400_000
/** The space of matching files in each folder, unchanged for its number of days. */
const files = (dirs: [string, number][], match: RegExp) => async () => (await Promise.all(dirs.map(([d, days]) => sizeOf(d, match, Date.now() - days * DAY)))).reduce((a, n) => a + n, 0)

const PLACES: { id: SystemLeftover['id']; name: string; bytes: () => Promise<number>; text: string }[] = [
  { id: 'logs', name: 'Old system logs', bytes: files([['/var/log/journal', 14]], /\.journal~?$/), text: 'What the system and programs noted more than 14 days ago. Newer entries stay, so recent problems can still be looked into.' },
  { id: 'crash-dumps', name: 'Old crash dumps', bytes: files([['/var/lib/systemd/coredump', 7]], /^core\./), text: 'Copies of a program’s memory from when it crashed, over 7 days old. Only useful to a developer looking into that crash.' },
  { id: 'package-downloads', name: 'Installed packages’ downloads', bytes: files([['/var/cache/libdnf5', 0], ['/var/cache/dnf5daemon-server', 1], ['/var/cache/dnf', 0], ['/var/cache/zypp/packages', 0], ['/var/cache/apt/archives', 0], ['/var/cache/pacman/pkg', 0]], /\.(rpm|deb|pkg\.tar\.\w+)$/), text: 'Files the package manager downloaded and has installed. The installed programs aren’t touched.' },
  { id: 'old-snaps', name: 'Earlier versions of snaps', bytes: snapBytes, text: 'Snap keeps the version before each update, in case you want to go back. The versions you use now stay, and so do snaps you turned off yourself.' }
]

/** `snap list --all`: the files of revisions marked disabled, of snaps that have another one in use (as the helper picks them). */
export function oldSnaps(listing: string): string[] {
  const rows = listing.split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((f) => f.length >= 6).map((f) => ({ name: f[0], rev: f[2], off: f.at(-1)!.split(',').includes('disabled') }))
  return rows.filter((r) => r.off && rows.some((x) => x.name === r.name && !x.off)).map((r) => `${r.name}_${r.rev}.snap`)
}
async function snapBytes(): Promise<number> {
  const r = systemTool('snap') ? await runTool('snap', ['list', '--all'], { timeoutMs: 20_000 }) : null
  const sizes = r?.code === 0 ? await Promise.all(oldSnaps(r.stdout).map((f) => fs.lstat(path.join('/var/lib/snapd/snaps', f)).then((st) => st.blocks * 512, () => 0))) : []
  return sizes.reduce((a, n) => a + n, 0)
}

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
  const all = await Promise.all(PLACES.map(async ({ id, name, bytes, text }) => ({ id, name, text, bytes: await bytes() })))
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
