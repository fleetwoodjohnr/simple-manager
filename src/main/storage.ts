// Storage & Cleanup (spec §19). What uses the space (a scan of your home folder in a worker thread: storage-scan.ts), and
// cleanup in the spec's four classes, conservative by design (docs/CLEANUP_SAFETY.md):
//  - Verified safe: only Simple Manager's own leftover downloads;
//  - Regenerable: known caches, and folders their program tagged as caches (CACHEDIR.TAG). Rebuilt when needed;
//  - Not needed any more: what development tools left behind (storage-dev.ts), never cleaned automatically;
//  - Requires review: old downloads and installer files in Downloads, duplicate copies, the Trash;
//  - Protected: everything else, never suggested.
// Each item is checked again just before. Caches and build folders (regenerable) are deleted after your review, since
// their programs make them again; everything else goes to the Trash (restorable from Files until it is emptied), and
// emptying the Trash is asked for separately. Every run is kept in a manifest.
import { app, shell } from 'electron'
import { toTrash } from './trash'
import { runTool } from './exec'
import { promises as fs, type Stats } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Worker } from 'node:worker_threads'
import type { CleanupItem, CleanupRun, DirView, DupGroupView, StorageStatus, TrashReview } from '../shared/ipc-types'
import * as activity from './activity'
import { downloads as ownDownloads } from './github'
import { type Found, inEnvironment, removeByTool, unused } from './storage-dev'
import { type DupGroup, type ScanResult, sameBytes, stampOf, validCacheTag } from './storage-scan'
import createWorker from './storage-worker?nodeWorker'
import { atomicWrite, getSettings, readJson, userFile } from './store'

const home = () => os.homedir()
// ---------- Drives and history ----------

const REAL_FS = new Set(['ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'f2fs', 'vfat', 'exfat', 'ntfs', 'ntfs3', 'fuseblk', 'zfs', 'bcachefs', 'jfs', 'reiserfs', 'hfsplus', 'apfs'])

export function realMounts(mounts: string): { mount: string; type: string }[] {
  return mounts
    .split('\n')
    .map((l) => l.split(' '))
    .filter((f) => f.length > 3 && REAL_FS.has(f[2]))
    .map((f) => ({ mount: f[1].replace(/\\040/g, ' '), type: f[2] }))
}

export async function drives(): Promise<StorageStatus['drives']> {
  const list = process.platform === 'linux' ? realMounts(await fs.readFile('/proc/self/mounts', 'utf8').catch(() => '')) : [{ mount: process.platform === 'win32' ? path.parse(process.env.SystemRoot || 'C:\\').root : '/', type: '' }]
  const seen = new Set<string>()
  const out: StorageStatus['drives'] = []
  for (const m of list) {
    const s = await fs.statfs(m.mount).catch(() => null)
    if (!s || !s.blocks) continue
    const key = `${s.type}:${s.blocks}:${s.bfree}`
    if (seen.has(key)) continue // btrfs subvolumes of one filesystem
    seen.add(key)
    out.push({ mount: m.mount, type: m.type, total: s.blocks * s.bsize, free: s.bavail * s.bsize })
  }
  return out
}

const HISTORY = () => userFile('storage-history.json')
/** One reading a day of each drive's used space, kept for 400 days. */
async function history(now: StorageStatus['drives']): Promise<StorageStatus['history']> {
  const day = new Date().toISOString().slice(0, 10)
  const raw = await readJson<unknown>(HISTORY(), [])
  const list = (Array.isArray(raw) ? raw : []).filter((h): h is StorageStatus['history'][number] => typeof h?.day === 'string' && typeof h.used === 'object' && h.used !== null)
  if (list.at(-1)?.day !== day && now.length) {
    list.push({ day, used: Object.fromEntries(now.map((d) => [d.mount, d.total - d.free])) })
    await atomicWrite(HISTORY(), JSON.stringify(list.slice(-400)))
  }
  return list.slice(-400)
}

// ---------- Scanning ----------

let last: ScanResult | null = null
/** Another drive's scan, kept apart: cleanup, duplicates and insights are about your home folder only. */
let drive: ScanResult | null = null
export const scanned = () => last !== null
let running: { worker: Worker; progress: { done: number; of: number }; kind: 'scan' | 'dups' } | null = null

function inWorker<T>(data: unknown, kind: 'scan' | 'dups'): Promise<T> {
  if (running) return Promise.reject(new Error('A scan is already running.'))
  return new Promise<T>((resolve, reject) => {
    const worker = createWorker({ workerData: data })
    running = { worker, progress: { done: 0, of: 0 }, kind }
    const finish = () => {
      running = null
      void worker.terminate()
    }
    worker.on('message', (m: { type: string; done?: number; of?: number; result?: T; message?: string }) => {
      if (m.type === 'progress' && running) running.progress = { done: m.done ?? 0, of: m.of ?? 0 }
      else if (m.type === 'done') (finish(), resolve(m.result as T))
      else if (m.type === 'error') (finish(), reject(new Error(m.message)))
    })
    worker.on('error', (e) => (finish(), reject(e)))
    worker.on('exit', (code) => running?.worker === worker && (finish(), reject(new Error(`The scan stopped (${code}).`))))
  })
}

/** A cleanup or the Trash, running on in main after you leave the page. */
type Job = { kind: 'clean' | 'trash-review' | 'trash-empty'; done: number; of: number; name?: string }
let cleanJob: Job | null = null
let trashJob: Job | null = null
export const progress = (): StorageStatus['progress'] => (running ? { kind: running.kind, ...running.progress } : cleanJob ? { ...cleanJob } : trashJob ? { ...trashJob } : null)
export function stop(): void {
  running?.worker.postMessage('stop')
}

export async function scanHome(): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    last = await inWorker<ScanResult>({ job: 'scan', root: home() }, 'scan')
    activity.record('storage', 'Scan your home folder', 'info', `${last.totals.files} files, ${last.totals.dirs} folders`)
    return { ok: true }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

/** Another mounted drive, by its mount point as the drive list shows it; read-only, like the home scan. */
export async function scanDrive(mount: unknown): Promise<{ ok: true } | { ok: false; message: string }> {
  if (process.platform !== 'linux') return { ok: false, message: 'Scanning other drives is Linux only for now.' }
  if (typeof mount !== 'string' || !(await drives()).some((d) => d.mount === mount)) return { ok: false, message: 'That drive isn’t mounted any more.' }
  try {
    drive = await inWorker<ScanResult>({ job: 'scan', root: mount }, 'scan')
    activity.record('storage', `Scan ${mount}`, 'info', `${drive.totals.files} files, ${drive.totals.dirs} folders`)
    return { ok: true }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

/** A folder's contents from the last scan (of home, or of the drive): its subfolders and biggest files, for the treemap and the folder list. */
export function dir(rel: unknown, which: unknown = 'home'): DirView | null {
  const last = which === 'drive' ? drive : homeScan()
  if (!last || typeof rel !== 'string' || !(rel in last.dirs)) return null
  const n = last.dirs[rel]
  const kids = n.dirs.map((name) => {
    const r = rel ? path.join(rel, name) : name
    const c = last!.dirs[r]
    return { name, rel: r, size: c.size, alloc: c.alloc, files: c.files, folder: true }
  })
  const files = n.top.map((f) => ({ name: f.name, rel: null, size: f.size, alloc: f.alloc, files: 1, folder: false }))
  const shown = files.reduce((a, f) => a + f.alloc, 0)
  const rest = n.ownAlloc - shown
  return {
    rel,
    path: rel ? path.join(last.root, rel) : last.root,
    size: n.size,
    alloc: n.alloc,
    files: n.files,
    items: [...kids, ...files, ...(rest > 0 ? [{ name: 'Smaller files', rel: null, size: rest, alloc: rest, files: 0, folder: false }] : [])]
      .filter((i) => i.alloc > 0)
      .sort((a, b) => b.alloc - a.alloc)
  }
}

// ---------- Cleanup ----------

interface Known {
  key: string
  rel: string
  name: string
  what: string
  performance: string
  functionality: string
  /** Processes whose running makes cleaning unsafe (they hold the cache open). */
  app?: { name: string; process: RegExp }
}
const SHADERS = { performance: 'Games and 3D apps may stutter briefly the first time they draw things again, while the shaders are compiled again.', functionality: 'None.' }
const DOWNLOADED = (tool: string) => ({ performance: `${tool} downloads what it needs again, the next time it needs it.`, functionality: 'None; installed programs and projects keep working.' })
export const KNOWN: Known[] = [
  { key: 'thumbnails', rel: '.cache/thumbnails', name: 'Thumbnails', what: 'Small previews of your pictures, videos and documents.', performance: 'Files and the file chooser show previews a little more slowly until they’re made again.', functionality: 'None.' },
  { key: 'mesa', rel: '.cache/mesa_shader_cache', name: 'Graphics shader cache (Mesa)', what: 'Graphics programs compiled for your graphics chip.', ...SHADERS },
  { key: 'mesa-db', rel: '.cache/mesa_shader_cache_db', name: 'Graphics shader cache (Mesa, database)', what: 'Graphics programs compiled for your graphics chip.', ...SHADERS },
  { key: 'nvidia', rel: '.cache/nvidia', name: 'Graphics shader cache (NVIDIA)', what: 'Graphics programs compiled for your graphics chip.', ...SHADERS },
  { key: 'pip', rel: '.cache/pip', name: 'pip’s download cache', what: 'Python packages pip downloaded.', ...DOWNLOADED('pip') },
  { key: 'npm', rel: '.npm/_cacache', name: 'npm’s download cache', what: 'JavaScript packages npm downloaded.', ...DOWNLOADED('npm') },
  { key: 'yarn', rel: '.cache/yarn', name: 'Yarn’s download cache', what: 'JavaScript packages Yarn downloaded.', ...DOWNLOADED('Yarn') },
  { key: 'cargo', rel: '.cargo/registry/cache', name: 'Cargo’s download cache', what: 'Rust crates cargo downloaded.', ...DOWNLOADED('cargo') },
  { key: 'go', rel: '.cache/go-build', name: 'Go’s build cache', what: 'Compiled Go packages.', performance: 'The next Go build takes longer.', functionality: 'None.' }
]
/** Browser caches, per profile: [folder pattern under home, browser, its processes]. */
const BROWSERS: [RegExp, string, RegExp][] = [
  [/^(\.var\/app\/org\.mozilla\.firefox\/)?\.?cache\/mozilla\/firefox\/[^/]+\/cache2$/, 'Firefox', /^(firefox|firefox-bin|GeckoMain)$/],
  [/^(\.var\/app\/com\.google\.Chrome\/)?\.?cache\/google-chrome\/[^/]+\/(Cache|Code Cache|GPUCache)$/, 'Google Chrome', /^(chrome|google-chrome)$/],
  [/^(\.var\/app\/org\.chromium\.Chromium\/)?\.?cache\/chromium\/[^/]+\/(Cache|Code Cache|GPUCache)$/, 'Chromium', /^(chromium|chromium-browser)$/],
  [/^(\.var\/app\/com\.brave\.Browser\/)?\.?cache\/BraveSoftware\/Brave-Browser\/[^/]+\/(Cache|Code Cache|GPUCache)$/, 'Brave', /^(brave|brave-browser)$/],
  [/^(\.var\/app\/com\.microsoft\.Edge\/)?\.?cache\/microsoft-edge\/[^/]+\/(Cache|Code Cache|GPUCache)$/, 'Microsoft Edge', /^msedge$/]
]
/** Holds browser profiles' caches, listed one by one above: never offered whole. */
const BROWSERS_AT = ['.cache/mozilla', '.cache/google-chrome', '.cache/chromium', '.cache/BraveSoftware', '.cache/microsoft-edge']
const INSTALLER = /\.(rpm|deb|iso|exe|msi|dmg|pkg|flatpakref|run)$/i
const OLD_DAYS = 90
/** Name, folders, and what to say where part of it can go from the cleanup list (the rest: the program that made it). */
const INSIGHTS: [string, string[], string?][] = [
  ['Virtual machines', ['.local/share/gnome-boxes/images', '.var/app/org.gnome.Boxes/data/gnome-boxes/images', '.local/share/libvirt/images', 'VirtualBox VMs']],
  ['Containers (Podman, Toolbx, Distrobox)', ['.local/share/containers/storage'], 'Volumes you gave a name hold your containers’ data, so they’re never offered: “podman volume ls” shows them.'],
  ['Flatpak apps installed for you', ['.local/share/flatpak']],
  ['Development tools', ['.rustup', '.cargo', '.npm', '.platformio', '.local/share/uv', '.local/share/pnpm', 'go', '.m2', '.gradle', '.local/share/virtualenvs', '.pyenv', '.nvm'], 'What you use every day, such as your default Rust, stays.'],
  ['Offline mail', ['.thunderbird', '.var/app/net.thunderbird.Thunderbird', '.var/app/org.mozilla.Thunderbird', '.local/share/evolution', '.local/share/simple-mail']],
  ['AI tools and models', ['.lmstudio', '.ollama', '.cache/huggingface', '.codex', '.claude', '.local/share/claude'], 'Remove models in the program that downloaded them.'],
  ['Steam games', ['.local/share/Steam', '.var/app/com.valvesoftware.Steam']]
]

// Read at most 16 process names concurrently and only if a browser cache matched this scan.
// A vanished process is fine. An incomplete view of running processes cannot authorize cleanup.
async function processNames(): Promise<Set<string> | null> {
  const pids = await fs.readdir('/proc').catch(() => null)
  if (!pids) return null
  const names = new Set<string>()
  const numeric = pids.filter((pid) => /^\d+$/.test(pid))
  let complete = true
  for (let i = 0; i < numeric.length; i += 16) {
    await Promise.all(numeric.slice(i, i + 16).map(async (pid) => {
      try {
        names.add((await fs.readFile(`/proc/${pid}/comm`, 'utf8')).trim())
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code
        if (code !== 'ENOENT' && code !== 'ESRCH') complete = false
      }
    }))
  }
  return complete ? names : null
}

/** Your Downloads folder, or null when it isn't a real folder strictly inside home (xdg-user-dirs turns a folder off by
 * pointing it at home itself: its contents would then be your whole home). */
async function downloadsDir(): Promise<string | null> {
  const conf = await fs.readFile(path.join(process.env.XDG_CONFIG_HOME || path.join(home(), '.config'), 'user-dirs.dirs'), 'utf8').catch(() => '')
  const m = conf.match(/^XDG_DOWNLOAD_DIR="([^"\n]*)"/m)
  const d = path.resolve(m ? m[1].replace(/^\$HOME/, home()) : path.join(home(), 'Downloads'))
  return (await safePath(d)) === null && (await fs.lstat(d)).isDirectory() ? d : null
}

const rel = (p: string) => path.relative(home(), p)
const space = (st: Stats) => (process.platform === 'win32' ? st.size : st.blocks * 512)

/** Folders whose program marked them a cache (CACHEDIR.TAG) are offered only in your own folders, never inside app data
 * (a hidden folder on the way: container image layers and installed tools carry the tag too), and never a Python
 * environment, which may hold packages installed by hand: by its usual names here, by what is in it in inEnvironment. */
export const taggedOk = (r: string) => !path.dirname(r).split('/').some((p) => p.startsWith('.') || p === 'node_modules') && !/^\.?venv$/.test(path.basename(r))

/** The cleanup list, worked out now from the last scan and the files as they are. Paths are never taken from the page.
 * Linux only for now: the caches it knows are where Linux programs keep them. */
export async function items(): Promise<CleanupItem[]> {
  return (await offered()).map(({ run: _, ...i }) => ({ removal: i.class === 'regenerable' ? 'delete' : 'trash', recommended: i.class !== 'review', used: null, group: null, ...i }))
}
async function offered(): Promise<Found[]> {
  const excluded = (await getSettings()).cleanupExclude
  // Neither what is in a folder you excluded, nor a folder that holds one
  const kept = (i: Found) => !excluded.map((x) => x.replace(/\/+$/, '')).some((x) => i.path === x || i.path.startsWith(`${x}/`) || x.startsWith(`${i.path}/`))
  return (await found()).filter(kept)
}

async function found(): Promise<Found[]> {
  if (process.platform !== 'linux') return []
  const out: Found[] = []
  let procs: Set<string> | null | undefined
  // Verified safe: Simple Manager's own downloads left behind (closed between download and install). Any it still
  // uses are under 15 minutes old.
  const own = ownDownloads()
  for (const f of await fs.readdir(own).catch(() => [] as string[])) {
    const p = path.join(own, f)
    const st = await fs.lstat(p).catch(() => null)
    if (!st?.isFile() || Date.now() - st.mtimeMs < 24 * 3600_000) continue
    out.push({ id: `own:${f}`, class: 'safe', name: f, path: p, bytes: space(st), found: 'A file Simple Manager downloaded for an install or update and didn’t remove (it was closed before it could).', why: 'Simple Manager deletes its downloads once they’re installed or after 15 minutes unused; this one is over a day old, so nothing uses it.', performance: 'None.', functionality: 'None. It’s downloaded again if ever needed.', recovery: 'Moved to the Trash.', blockedBy: null, stamp: stampOf(st) })
  }
  if (!last) return out
  const found: Found[] = []
  for (const k of KNOWN) {
    const b = last.dirs[k.rel]?.alloc
    if (b) found.push({ id: `cache:${k.key}`, class: 'regenerable', name: k.name, path: path.join(home(), k.rel), bytes: b, found: k.what, why: 'A cache: the program that made it makes it again when it needs it.', performance: k.performance, functionality: k.functionality, recovery: 'Deleted for good (not to the Trash); the program makes a new one when it needs it.', blockedBy: null, stamp: null })
  }
  const tagged: [string, number][] = []
  for (const [r, n] of Object.entries(last.dirs)) {
    if (n.cacheTag && r && taggedOk(r)) tagged.push([r, n.alloc])
    const browser = BROWSERS.find(([re]) => re.test(r))
    if (!browser) continue
    if (procs === undefined) procs = await processNames()
    const open = procs && [...procs].some((p) => browser[2].test(p))
    found.push({ id: `browser:${r}`, class: 'regenerable', name: `${browser[1]} cache (${path.basename(r)})`, path: path.join(home(), r), bytes: n.alloc, found: `Copies of web pages and files ${browser[1]} downloaded, kept to load sites faster.`, why: 'A cache: the browser fills it again as you browse. Your bookmarks, passwords, history and sign-ins are kept elsewhere and aren’t touched.', performance: 'Sites you visit load a little more slowly the first time again.', functionality: 'None.', recovery: 'Deleted for good (not to the Trash); the browser starts a new one.', blockedBy: procs === null ? 'Could not verify that the browser is closed.' : open ? `${browser[1]} is open: close it first, so it isn’t using the cache while it’s moved.` : null, stamp: null })
  }
  // The outermost tagged folders, not overlapping anything listed already.
  const near = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
  for (const [r, b] of tagged) {
    if (found.some((o) => near(rel(o.path), r)) || tagged.some(([t]) => t !== r && r.startsWith(`${t}/`)) || (await inEnvironment(home(), r))) continue
    found.push({ id: `tag:${r}`, class: 'regenerable', name: r, path: path.join(home(), r), bytes: b, found: 'A folder its program marked as a cache (CACHEDIR.TAG), such as a project’s build output.', why: 'The program that made it declares it can be made again.', performance: 'The next build in that project takes longer.', functionality: 'Programs built into this folder stop working until you build them again.', recovery: 'Deleted for good (not to the Trash): build the project again to get it back.', blockedBy: null, stamp: null })
  }
  found.push(...(await unused(home(), last, [...BROWSERS_AT, ...found.map((o) => rel(o.path)), ...tagged.map(([r]) => r)], (r) => ownFile(r) && !r.split('/').some((p) => p.startsWith('.')))))
  // The scan may be older than the last cleanup: list only what is still there.
  const there = await Promise.all(found.map((o) => fs.lstat(o.path).then((st) => st.isDirectory() || st.isFile(), () => false)))
  for (const [i, candidate] of found.entries()) {
    if (candidate.run?.tool === 'podman') {
      out.push(candidate) // asked of podman just now, not taken from the scan
      continue
    }
    if (!there[i]) continue
    // A single file (an old version of a tool) isn't in the scan's folders: it carries its own stamp
    candidate.stamp = last.dirs[rel(candidate.path)]?.stamp ?? candidate.stamp
    if (!candidate.stamp) continue
    out.push(candidate)
  }
  // Requires review: in Downloads (its top level), installers, and anything not changed for 90 days. A folder's age is
  // the newest change anywhere inside it, from the scan; folders the scan left out (under 1 MB) aren't listed.
  const dl = await downloadsDir().catch(() => null)
  for (const f of dl ? await fs.readdir(dl).catch(() => [] as string[]) : []) {
    const p = path.join(dl!, f)
    const st = await fs.lstat(p).catch(() => null)
    if (!st || !(st.isFile() || st.isDirectory())) continue
    const node = st.isDirectory() ? last.dirs[rel(p)] : null
    if (st.isDirectory() && !node) continue
    const b = node ? node.alloc : space(st)
    const changed = node ? node.newest : st.mtimeMs
    const installer = st.isFile() && INSTALLER.test(f)
    const days = Math.floor((Date.now() - changed) / 86400_000)
    if (!b || (!installer && days < OLD_DAYS)) continue
    out.push({
      id: `download:${f}`,
      class: 'review',
      name: f,
      path: p,
      bytes: b,
      found: installer ? 'An installer or disk image in your Downloads folder.' : `In your Downloads folder; ${node ? 'nothing in it has' : 'it hasn’t'} changed for ${days} days.`,
      why: installer ? 'Once installed, an installer is usually not needed; you may still want it to install again elsewhere.' : 'Old downloads are often forgotten, but only you know whether you still need it.',
      performance: 'None.',
      functionality: 'None, unless you still use it.',
      recovery: 'Moved to the Trash: restore it from Files until you empty the Trash.',
      blockedBy: null,
      stamp: node ? node.stamp ?? null : stampOf(st)
    })
  }
  return out.sort((a, b) => b.bytes - a.bytes)
}

/** Inside home, no symbolic link on the way, and the path is its own real path. null: safe. */
async function safePath(p: string): Promise<string | null> {
  const r = path.relative(home(), p)
  if (!r || r.startsWith('..') || path.isAbsolute(r)) return 'It isn’t inside your home folder.'
  let cur = home()
  for (const part of r.split(path.sep)) {
    cur = path.join(cur, part)
    const st = await fs.lstat(cur).catch(() => null)
    if (!st) return 'It’s no longer there.'
    if (st.isSymbolicLink()) return 'A symbolic link is on its path, so it’s left alone.'
  }
  // Home itself may sit behind a link (/home -> /var/home on Fedora Atomic): compare with its real path.
  const real = await fs.realpath(home()).catch(() => null)
  return real && (await fs.realpath(p).catch(() => null)) === path.join(real, r) ? null : 'Its real location differs, so it’s left alone.'
}

const RUNS = () => userFile('cleanup-history.json')
async function runs(): Promise<CleanupRun[]> {
  const raw = await readJson<unknown>(RUNS(), [])
  return Array.isArray(raw) ? (raw as CleanupRun[]).filter((r) => typeof r?.at === 'number' && Array.isArray(r.items)) : []
}
async function keepRun(run: CleanupRun) {
  await atomicWrite(RUNS(), JSON.stringify([run, ...(await runs())].slice(0, 50), null, 2))
}

/** Moves the chosen items to the Trash. The list is worked out again; a file must still be the one you reviewed
 * (its stamp: device, inode, size, time) and is checked once more just before it's moved. Folders get the path checks:
 * inside home, no symbolic link on the way, real path unchanged. Moving frees no space until the Trash is emptied. */
let cleaning = false
let stopping = false
/** Stop asks a cleanup to stop before the next item; what was already moved stays moved (in the Trash). */
export const stopClean = () => void (stopping = cleaning)

export async function clean(req: unknown): Promise<{ ok: true; run: CleanupRun } | { ok: false; message: string }> {
  const list = (Array.isArray(req) ? req : []).filter((x): x is { id: string; stamp: string | null } => typeof x?.id === 'string').slice(0, 500)
  if (!list.length) return { ok: false, message: 'Nothing was chosen.' }
  if (cleaning) return { ok: false, message: 'A cleanup is already running.' }
  cleaning = true
  stopping = false
  try {
    return await cleanList(list)
  } finally {
    cleaning = stopping = false
  }
}

async function cleanList(list: { id: string; stamp: string | null }[]): Promise<{ ok: true; run: CleanupRun }> {
  const now = await offered()
  const run: CleanupRun = { at: Date.now(), items: [] }
  cleanJob = { kind: 'clean', done: 0, of: list.length }
  for (const want of list) {
    const it = now.find((i) => i.id === want.id)
    cleanJob = { kind: 'clean', done: run.items.length, of: list.length, name: it?.name }
    // Caches and build output are made again by their program: deleted, not left to fill the Trash
    const deletes = (it?.removal ?? (it?.class === 'regenerable' ? 'delete' : 'trash')) === 'delete'
    const done = (ok: boolean, message: string | null) => run.items.push({ name: it?.name ?? want.id, path: it?.path ?? '', class: it?.class ?? 'review', bytes: ok ? (it?.bytes ?? 0) : 0, ok, message, ...(deletes ? { deleted: true } : {}) })
    if (stopping) {
      done(false, 'Stopped before it was moved.')
      continue
    }
    if (!it) {
      done(false, 'No longer offered (it changed or went since the list was made).')
      continue
    }
    if (it.run?.tool === 'podman') {
      const no = it.stamp !== want.stamp ? 'It changed since you reviewed it, so it’s left alone.' : await removeByTool(it)
      done(!no, no)
      continue
    }
    const unsafe = it.blockedBy ?? await safePath(it.path)
    if (unsafe) {
      done(false, unsafe)
      continue
    }
    if (it.id.startsWith('tag:') && !(await validCacheTag(it.path))) {
      done(false, 'The cache marker is missing or invalid. Scan again.')
      continue
    }
    if (/^(tag|dev):/.test(it.id) && (await inEnvironment(home(), rel(it.path)))) {
      done(false, 'It’s a Python environment, so it’s left alone.')
      continue
    }
    if (!it.stamp || it.stamp !== want.stamp || (await fs.lstat(it.path).then(stampOf, () => null)) !== it.stamp) {
      done(false, 'It changed just now, so it’s left alone.')
      continue
    }
    try {
      if (it.run) {
        const no = await removeByTool(it)
        done(!no, no)
      } else if (deletes) {
        const r = await homeFiles(['delete', it.path])
        if (r.ok) done(true, null)
        else done(false, `Not deleted: ${r.reason}.`)
      } else {
        await toTrash(it.path)
        done(true, null)
      }
    } catch (e) {
      done(false, (e as Error).message)
    }
  }
  cleanJob = null
  await keepRun(run)
  const ok = run.items.filter((i) => i.ok)
  activity.record('storage', stopping ? 'Clean up (stopped)' : 'Clean up', ok.length === run.items.length ? 'ok' : ok.length ? 'info' : 'failed', `${cleanSummary(run)}: ${run.items.map((i) => `${i.name}${i.ok ? (i.deleted ? ' (deleted)' : '') : ` (not done: ${i.message})`}`).join('; ')}`.slice(0, 2000))
  return { ok: true, run }
}

/** "3 moved to the Trash, 2 deleted for good of 6", as said in the activity log. */
export function cleanSummary(run: CleanupRun): string {
  const trashed = run.items.filter((i) => i.ok && !i.deleted).length
  const deleted = run.items.filter((i) => i.ok && i.deleted).length
  const parts = [trashed ? `${trashed} moved to the Trash (the space comes back when the Trash is emptied)` : '', deleted ? `${deleted} deleted for good${run.items.some((i) => i.ok && i.deleted && i.class !== 'regenerable') ? '' : ' (made again when needed)'}` : ''].filter(Boolean)
  return `${parts.join(', ') || 'nothing done'}, of ${run.items.length}`
}

// ---------- Files in home, through py/home_trash.py ----------

const REFUSED: Record<string, string> = {
  'too-many': 'it holds more than 5 million files and folders',
  mount: 'another drive is mounted inside it',
  'not-yours': 'something in it isn’t yours',
  changed: 'it changed while it was being read',
  odd: 'there’s a device file in it',
  deep: 'it’s nested too deep',
  error: 'it couldn’t be read safely (a link where a folder should be, or no permission)'
}

/** home_trash.py in a fresh process, which never follows a link: its last line is the answer, the lines before are
 * progress. No time limit worth the name: a build folder or a Trash can hold millions of files. */
async function homeFiles(args: string[], opts: { input?: string; onProgress?: (o: Record<string, unknown>) => void } = {}): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; reason: string }> {
  const script = path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'py', 'home_trash.py')
  const onLine = opts.onProgress
    ? (l: string) => {
        try {
          opts.onProgress!(JSON.parse(l))
        } catch {
          // not progress
        }
      }
    : undefined
  const r = await runTool('python3', ['-I', '-B', script, ...args], { timeoutMs: 6 * 60 * 60_000, maxBytes: 256 * 1024 * 1024, input: opts.input, onLine })
  if (!r) return { ok: false, reason: 'python3 isn’t installed' }
  let out: Record<string, unknown> | null = null
  try {
    out = JSON.parse(r.stdout.trim().split('\n').pop() ?? '')
  } catch {
    // no answer
  }
  if (r.code === 0 && out && !('refused' in out)) return { ok: true, value: out }
  if (r.timedOut) return { ok: false, reason: 'it took more than six hours' }
  return { ok: false, reason: REFUSED[String(out?.refused)] ?? REFUSED.error }
}

/** One of the largest files of the last home scan: open it, show it in its folder, or move it to the Trash. Only a
 * file that list holds, still the same (a regular file, its size and time unchanged, no link on its path). Opening
 * a program file is refused: Show in folder instead. */
export async function largestAction(req: unknown): Promise<{ ok: true } | { ok: false; message: string }> {
  const r = req as { op?: unknown; path?: unknown }
  const f = last?.largest.find((x) => x.path === r?.path)
  if (!f || !['open', 'show', 'trash'].includes(r.op as string)) return { ok: false, message: 'That file isn’t in the last scan’s list. Scan again.' }
  const unsafe = await safePath(f.path)
  if (unsafe) return { ok: false, message: unsafe }
  const st = await fs.lstat(f.path).catch(() => null)
  if (!st?.isFile() || st.mtimeMs !== f.mtime || st.size !== f.size) return { ok: false, message: `${path.basename(f.path)} changed since the scan. Scan again.` }
  if (r.op === 'show') return shell.showItemInFolder(f.path), { ok: true }
  if (r.op === 'open') {
    if (st.mode & 0o111) return { ok: false, message: 'It’s a program, so it isn’t opened from here. Use Show in folder.' }
    const err = await shell.openPath(f.path)
    return err ? { ok: false, message: err } : { ok: true }
  }
  try {
    await toTrash(f.path)
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
  last!.largest = last!.largest.filter((x) => x !== f)
  await keepRun({ at: Date.now(), items: [{ name: path.basename(f.path), path: f.path, class: 'review', bytes: f.alloc, ok: true, message: 'One of the largest files' }] })
  activity.record('storage', 'Move a large file to the Trash', 'ok', f.path)
  return { ok: true }
}

// ---------- Trash ----------

// No renderer-supplied paths: home_trash.py opens the home Trash from home without following links. The page only
// counts the top-level items (cheap); every entry is walked when you ask to empty it, with progress, and emptying
// removes only the items still as reviewed (one changed or added since stays, named).

const GB = 1024 ** 3
const size = (n: number) => (n >= GB ? `${(n / GB).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`)

/** The last review, kept here: the page gets its digest and summary, never the list itself. */
let reviewed: { review: string; list: unknown[]; items: number; bytes: number; left: [string, string][] } | null = null
/** What the last emptying did, until the next review. */
let trashResult: string | null = null

async function trashStatus(): Promise<StorageStatus['trash']> {
  if (process.platform !== 'linux') return null
  if (trashJob) return { items: trashJob.of, result: null }
  const r = await homeFiles(['count'])
  if (!r.ok || !Number.isSafeInteger(r.value.items)) return { items: null, result: `The Trash couldn’t be checked: ${r.ok ? REFUSED.error : r.reason}.` }
  return { items: r.value.items as number, result: trashResult }
}

const pairs = (x: unknown): [string, string][] => (Array.isArray(x) ? x.filter((p): p is [string, string] => Array.isArray(p) && typeof p[0] === 'string' && typeof p[1] === 'string') : [])

export async function reviewTrash(): Promise<{ ok: true; value: TrashReview } | { ok: false; message: string }> {
  if (process.platform !== 'linux') return { ok: false, message: 'The Trash is emptied here on Linux only.' }
  if (trashJob) return { ok: false, message: 'The Trash is already being checked or emptied.' }
  trashJob = { kind: 'trash-review', done: 0, of: 0 }
  trashResult = null
  reviewed = null
  try {
    const r = await homeFiles(['review'], { onProgress: (o) => typeof o.progress === 'number' && trashJob && (trashJob.done = o.progress) })
    if (!r.ok) return { ok: false, message: `The Trash wasn’t checked: ${r.reason}.` }
    const v = r.value
    if (typeof v.review !== 'string' || !/^[0-9a-f]{64}$/.test(v.review) || !Array.isArray(v.list) || !Number.isSafeInteger(v.items) || !Number.isSafeInteger(v.bytes)) {
      return { ok: false, message: `The Trash wasn’t checked: ${REFUSED.error}.` }
    }
    reviewed = { review: v.review, list: v.list, items: v.items as number, bytes: v.bytes as number, left: pairs(v.left) }
    return { ok: true, value: { review: reviewed.review, items: reviewed.items, bytes: reviewed.bytes, left: reviewed.left.slice(0, 50) } }
  } finally {
    trashJob = null
  }
}

export async function emptyTrash(review: unknown): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  if (trashJob || !reviewed || typeof review !== 'string' || review !== reviewed.review) {
    return { ok: false, message: 'Review the current Trash before emptying it.' }
  }
  const lot = reviewed
  reviewed = null
  trashJob = { kind: 'trash-empty', done: 0, of: lot.items }
  try {
    const r = await homeFiles(['empty'], { input: JSON.stringify({ review: lot.review, list: lot.list }), onProgress: (o) => typeof o.removed === 'number' && trashJob && (trashJob.done = o.removed) })
    if (!r.ok) {
      trashResult = `The Trash wasn’t emptied: ${r.reason}. Nothing was deleted.`
      activity.record('storage', 'Empty the Trash', 'failed', trashResult)
      return { ok: false, message: trashResult }
    }
    const removed = Number(r.value.removed) || 0
    // What the review couldn't check never reached the emptying: it's still there too
    const left = [...lot.left, ...pairs(r.value.left)]
    trashResult = `${left.length ? `${removed} of ${lot.items + lot.left.length} items` : `All ${removed} items`} deleted, ${size(Number(r.value.bytes) || 0)} freed.${left.length ? ` Left in the Trash: ${left.slice(0, 10).map(([n, why]) => `${n} (${why})`).join('; ')}${left.length > 10 ? ` and ${left.length - 10} more` : ''}.` : ''}`
    activity.record('storage', 'Empty the Trash', left.length ? 'info' : 'ok', trashResult)
    return { ok: true, message: trashResult }
  } finally {
    trashJob = null
  }
}

// ---------- Duplicates ----------

let dupGroups: DupGroup[] = []

/** Your own files only: the scan already leaves out hidden folders; this also leaves out app data whose folder isn't
 * hidden (virtual machines, Go, Steam, Snap apps' data, node_modules). Moving a copy out of those breaks the program. */
export const ownFile = (r: string) => !r.split('/').some((p) => p === 'node_modules' || p === 'snap') && !INSIGHTS.some(([, rels]) => rels.some((x) => r === x || r.startsWith(`${x}/`)))

/** Linux only for now: on macOS and Windows app data (Library, AppData, a Photos library) sits among your files. */
export async function findDuplicates(): Promise<{ ok: true; groups: DupGroupView[] } | { ok: false; message: string }> {
  if (process.platform !== 'linux') return { ok: false, message: 'Duplicates are looked for on Linux only for now.' }
  if (!last) return { ok: false, message: 'Scan your home folder first.' }
  try {
    dupGroups = await inWorker<DupGroup[]>({ job: 'dups', files: last.dupCandidates.filter((f) => ownFile(rel(f.path))) }, 'dups')
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
  return { ok: true, groups: dupGroups.slice(0, 200).map((g) => ({ size: g.size, files: g.files.map((f) => ({ path: f.path, mtime: f.mtime })) })) }
}

/** Moves one copy to the Trash after checking, byte for byte, that the copy you keep is still the same. */
export async function trashCopy(req: unknown): Promise<{ ok: true } | { ok: false; message: string }> {
  if (process.platform !== 'linux') return { ok: false, message: 'Duplicates are looked for on Linux only for now.' }
  const r = req as { path?: unknown; keep?: unknown }
  if (typeof r?.path !== 'string' || typeof r.keep !== 'string' || r.path === r.keep) return { ok: false, message: 'Choose a copy to keep and one to move.' }
  const g = dupGroups.find((x) => x.files.some((f) => f.path === r.path) && x.files.some((f) => f.path === r.keep))
  if (!g) return { ok: false, message: 'Those aren’t copies found by the last search.' }
  for (const p of [r.path, r.keep]) {
    const unsafe = await safePath(p)
    if (unsafe) return { ok: false, message: unsafe }
    const f = g.files.find((x) => x.path === p)!
    const st = await fs.lstat(p).catch(() => null)
    if (!st || st.ino !== f.ino || st.dev !== f.dev || st.mtimeMs !== f.mtime || st.size !== g.size) return { ok: false, message: `${path.basename(p)} changed since the search. Search again.` }
  }
  if (!(await sameBytes(r.path, r.keep))) return { ok: false, message: 'They’re no longer identical. Search again.' }
  try {
    await toTrash(r.path)
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
  g.files = g.files.filter((f) => f.path !== r.path)
  await keepRun({ at: Date.now(), items: [{ name: path.basename(r.path), path: r.path, class: 'review', bytes: g.size, ok: true, message: `A copy of ${r.keep}` }] })
  activity.record('storage', 'Move a duplicate to the Trash', 'ok', `${r.path} (identical to ${r.keep})`)
  return { ok: true }
}

// ---------- The page ----------

const homeScan = () => last
const summary = (r: ScanResult) => ({ root: r.root, at: r.at, totals: r.totals, skipped: { mounts: r.skipped.mounts.slice(0, 20), unreadable: r.skipped.unreadable, symlinks: r.skipped.symlinks }, types: Object.entries(r.types).map(([name, t]) => ({ name, ...t })).sort((a, b) => b.size - a.size), largest: r.largest })

export async function status(): Promise<StorageStatus> {
  const d = await drives()
  const insights = last
    ? INSIGHTS.map(([name, rels, note]) => ({ name, note: note ?? null, bytes: rels.reduce((a, r) => a + (last!.dirs[r]?.alloc ?? 0), 0), where: rels.filter((r) => last!.dirs[r]?.alloc).map((r) => path.join(home(), r)) })).filter((i) => i.bytes > 0)
    : []
  return {
    drives: d,
    history: await history(d),
    home: home(),
    scan: last ? summary(last) : null,
    drive: drive ? summary(drive) : null,
    insights,
    trash: await trashStatus(),
    runs: (await runs()).slice(0, 10),
    snapshots: process.platform === 'linux' ? await fs.access('/.snapshots').then(() => true, () => false) : false,
    cleanupHere: process.platform === 'linux',
    progress: progress()
  }
}
