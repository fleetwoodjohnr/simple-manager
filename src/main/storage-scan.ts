// The storage scanner (spec §19), run in a worker thread by storage.ts. Pure Node: no Electron, so it is tested directly.
// - lstat only: symbolic links are counted as links, never followed;
// - it stays on the filesystem it started on: another mount inside the folder is listed, not entered;
// - a file with several hard links is counted once (by device and inode), so the total is space actually used;
// - two sizes: logical (what the file says) and allocated (blocks on disk; smaller for sparse files). Compression,
//   reflinks and snapshots share blocks in ways only the filesystem's own tools (and root) can measure: not measured.
import { createHash } from 'node:crypto'
import { constants, promises as fs, type Stats } from 'node:fs'
import path from 'node:path'

export const stampOf = (st: Stats) => [st.dev, st.ino, st.size, st.mode, st.mtimeMs, st.ctimeMs].join(':')

export async function validCacheTag(dir: string): Promise<boolean> {
  const f = await fs.open(path.join(dir, 'CACHEDIR.TAG'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null)
  if (!f) return false
  try {
    const st = await f.stat()
    if (!st.isFile() || st.size >= 4096) return false
    const buf = Buffer.alloc(CACHEDIR_SIGNATURE.length)
    await f.read(buf)
    return buf.toString() === CACHEDIR_SIGNATURE
  } catch {
    return false
  } finally {
    await f.close()
  }
}

export interface DirNode {
  stamp?: string
  /** Totals for everything below, this folder included. */
  size: number
  alloc: number
  files: number
  /** Child folders' names (those kept: see minDir). */
  dirs: string[]
  /** The latest change anywhere below (a folder's own time only changes when entries are added or removed in it). */
  newest: number
  /** The latest reading of any file below (0: none), as far as the drive records it. */
  used: number
  /** The biggest files directly in this folder. */
  top: { name: string; size: number; alloc: number }[]
  /** Size of the files directly in this folder. */
  own: number
  ownAlloc: number
  /** It carries a valid CACHEDIR.TAG: the program that made it declares it a cache. */
  cacheTag?: true
}

export interface ScanResult {
  root: string
  dev: number
  at: number
  /** Keyed by path relative to root ('' is the root). Folders using under minDir are left out (their space is in
   * their parent's totals): a home folder can hold a hundred thousand folders. */
  dirs: Record<string, DirNode>
  largest: { path: string; size: number; alloc: number; mtime: number }[]
  types: Record<string, { size: number; files: number }>
  totals: { files: number; dirs: number; size: number; alloc: number; sparse: number; hardLinked: number }
  skipped: { mounts: string[]; unreadable: number; symlinks: number; special: number }
  /** Files of 1 MB and more outside hidden and cache-tagged folders: what the duplicate finder compares. */
  dupCandidates: { path: string; size: number; dev: number; ino: number; mtime: number }[]
  /** rust-toolchain files in your own folders: the Rust versions your projects ask for. */
  toolchainFiles: string[]
}

/** The Cache Directory Tagging Specification's signature (bford.info/cachedir). */
export const CACHEDIR_SIGNATURE = 'Signature: 8a477f597d28d172789f06886806bc55'

const TYPES: [string, RegExp][] = [
  ['Pictures', /\.(jpe?g|png|gif|webp|heic|heif|tiff?|bmp|svg|raw|cr2|nef|arw|dng|avif)$/i],
  ['Videos', /\.(mp4|mkv|mov|avi|webm|m4v|wmv|flv|mpe?g|3gp)$/i],
  ['Music and audio', /\.(mp3|flac|ogg|opus|m4a|aac|wav|wma|aiff?)$/i],
  ['Documents', /\.(pdf|docx?|xlsx?|pptx?|odt|ods|odp|txt|md|rtf|epub|csv)$/i],
  ['Archives', /\.(zip|tar|gz|tgz|xz|bz2|zst|7z|rar)$/i],
  ['Disk images and installers', /\.(iso|img|qcow2|vdi|vmdk|vhdx?|raw|rpm|deb|appimage|flatpak|exe|msi|dmg|pkg|snap)$/i],
  ['Code', /\.(js|mjs|ts|tsx|jsx|py|rs|go|c|h|cpp|hpp|java|kt|rb|php|sh|json|ya?ml|toml|html|css|lock)$/i]
]
export const fileType = (name: string) => TYPES.find(([, re]) => re.test(name))?.[0] ?? 'Other'

/** Is it a hidden path (a part starting with "."), app data rather than your own files? */
const hidden = (rel: string) => rel.split(path.sep).some((p) => p.startsWith('.'))

export async function scan(root: string, opts: { onProgress?: (files: number, bytes: number) => void; signal?: { stop: boolean }; minDir?: number } = {}): Promise<ScanResult> {
  const minDir = opts.minDir ?? 1_000_000
  const top = await fs.lstat(root)
  if (!top.isDirectory()) throw new Error(`${root} isn’t a folder.`)
  const res: ScanResult = {
    root,
    dev: top.dev,
    at: Date.now(),
    dirs: {},
    largest: [],
    types: {},
    totals: { files: 0, dirs: 0, size: 0, alloc: 0, sparse: 0, hardLinked: 0 },
    skipped: { mounts: [], unreadable: 0, symlinks: 0, special: 0 },
    dupCandidates: [],
    toolchainFiles: []
  }
  const seen = new Set<string>() // dev:ino of files with more than one link
  const order: string[] = []
  const stack = ['']
  let lastReport = 0
  while (stack.length) {
    if (opts.signal?.stop) throw new Error('Stopped.')
    const rel = stack.pop()!
    const abs = rel ? path.join(root, rel) : root
    const node: DirNode = { size: 0, alloc: 0, files: 0, dirs: [], newest: 0, used: 0, top: [], own: 0, ownAlloc: 0 }
    res.dirs[rel] = node
    const folder = await fs.lstat(abs).catch(() => null)
    if (!folder?.isDirectory() || folder.dev !== res.dev) {
      res.skipped.unreadable++
      continue
    }
    node.stamp = stampOf(folder)
    node.newest = folder.mtimeMs
    order.push(rel)
    res.totals.dirs++
    let entries: import('node:fs').Dirent[]
    try {
      entries = await fs.readdir(abs, { withFileTypes: true })
    } catch {
      res.skipped.unreadable++
      continue
    }
    // lstat in batches: a folder can hold tens of thousands of entries
    for (let i = 0; i < entries.length; i += 128) {
      const batch = entries.slice(i, i + 128)
      const stats = await Promise.all(batch.map((e) => fs.lstat(path.join(abs, e.name)).catch(() => null)))
      batch.forEach((e, j) => {
        const st = stats[j]
        const childRel = rel ? path.join(rel, e.name) : e.name
        if (!st) return void res.skipped.unreadable++
        if (st.isSymbolicLink()) return void res.skipped.symlinks++
        if (st.isDirectory()) {
          if (st.dev !== res.dev) return void res.skipped.mounts.push(path.join(root, childRel))
          node.dirs.push(e.name)
          stack.push(childRel)
          return
        }
        if (!st.isFile()) return void res.skipped.special++
        if (e.name === 'CACHEDIR.TAG' && st.size < 4096) node.cacheTag = true // confirmed below by its content
        if ((e.name === 'rust-toolchain' || e.name === 'rust-toolchain.toml') && st.size < 65536 && !hidden(childRel)) res.toolchainFiles.push(path.join(root, childRel))
        file(node, childRel, e.name, st)
      })
    }
    if (node.cacheTag && !(await validCacheTag(abs))) delete node.cacheTag
    if (opts.onProgress && Date.now() - lastReport > 250) {
      lastReport = Date.now()
      opts.onProgress(res.totals.files, res.totals.alloc)
    }
  }
  function file(node: DirNode, rel: string, name: string, st: Stats) {
    // Allocated blocks: Windows reports none, so the logical size stands in there.
    node.used = Math.max(node.used, st.atimeMs) // before hard links are left out: reading one name reads them all
    const alloc = typeof st.blocks === 'number' && st.blocks >= 0 && process.platform !== 'win32' ? st.blocks * 512 : st.size
    if (st.nlink > 1) {
      const key = `${st.dev}:${st.ino}`
      if (seen.has(key)) {
        res.totals.hardLinked += st.size
        return
      }
      seen.add(key)
    }
    res.totals.files++
    res.totals.size += st.size
    res.totals.alloc += alloc
    if (alloc < st.size) res.totals.sparse += st.size - alloc
    node.files++
    node.own += st.size
    node.ownAlloc += alloc
    node.newest = Math.max(node.newest, st.mtimeMs)
    node.top.push({ name, size: st.size, alloc })
    if (node.top.length > 16) node.top = node.top.sort((a, b) => b.alloc - a.alloc).slice(0, 8)
    const t = (res.types[fileType(name)] ??= { size: 0, files: 0 })
    t.size += alloc
    t.files++
    res.largest.push({ path: path.join(res.root, rel), size: st.size, alloc, mtime: st.mtimeMs })
    if (res.largest.length > 1000) res.largest = res.largest.sort((a, b) => b.alloc - a.alloc).slice(0, 200)
    if (st.size >= 1_000_000 && !hidden(rel)) res.dupCandidates.push({ path: path.join(res.root, rel), size: st.size, dev: st.dev, ino: st.ino, mtime: st.mtimeMs })
  }
  // Build output and caches (inside a tagged folder) aren't your files: they're offered as caches, not as duplicates.
  const tagged = order.filter((r) => res.dirs[r].cacheTag).map((r) => path.join(root, r) + path.sep)
  if (tagged.length) res.dupCandidates = res.dupCandidates.filter((f) => !tagged.some((t) => f.path.startsWith(t)))
  // Totals bottom-up: deepest folders first. A folder never uses less than one inside it, so leaving out the small
  // ones never orphans a big one.
  for (const rel of order.reverse()) {
    const n = res.dirs[rel]
    n.size += n.own
    n.alloc += n.ownAlloc
    n.top = n.top.sort((a, b) => b.alloc - a.alloc).slice(0, 8)
    if (rel === '') continue
    const parent = res.dirs[path.dirname(rel) === '.' ? '' : path.dirname(rel)]
    parent.size += n.size
    parent.alloc += n.alloc
    parent.files += n.files
    parent.newest = Math.max(parent.newest, n.newest)
    parent.used = Math.max(parent.used, n.used)
    if (n.alloc < minDir) delete res.dirs[rel]
  }
  for (const [rel, n] of Object.entries(res.dirs)) n.dirs = n.dirs.filter((d) => (rel ? path.join(rel, d) : d) in res.dirs)
  res.largest = res.largest.sort((a, b) => b.alloc - a.alloc).slice(0, 200)
  return res
}

async function hashOf(file: string, size: number, partial: boolean): Promise<string> {
  const h = createHash('sha256')
  const fd = await fs.open(file, 'r')
  try {
    if (partial) {
      // The first and last 64 KB: files that share a header (videos from one camera) usually differ at the end.
      const n = Math.min(65536, size)
      const buf = Buffer.alloc(n)
      await fd.read(buf, 0, n, 0)
      h.update(buf)
      if (size > n) {
        await fd.read(buf, 0, n, size - n)
        h.update(buf)
      }
    } else for await (const chunk of fd.createReadStream({ autoClose: false })) h.update(chunk as Buffer)
  } finally {
    await fd.close()
  }
  return h.digest('hex')
}

/** Byte-for-byte comparison, the last word before a copy is moved to the Trash. */
export async function sameBytes(a: string, b: string): Promise<boolean> {
  const [fa, fb] = await Promise.all([fs.open(a, 'r'), fs.open(b, 'r')])
  try {
    const [sa, sb] = await Promise.all([fa.stat(), fb.stat()])
    if (sa.size !== sb.size) return false
    const x = Buffer.alloc(1 << 20)
    const y = Buffer.alloc(1 << 20)
    for (let pos = 0; pos < sa.size; ) {
      const [ra, rb] = await Promise.all([fa.read(x, 0, x.length, pos), fb.read(y, 0, y.length, pos)])
      // A file that shrinks while being read (bytesRead 0) isn't the same file any more
      if (ra.bytesRead === 0 || ra.bytesRead !== rb.bytesRead || !x.subarray(0, ra.bytesRead).equals(y.subarray(0, rb.bytesRead))) return false
      pos += ra.bytesRead
    }
    return true
  } finally {
    await Promise.all([fa.close(), fb.close()])
  }
}

export interface DupGroup {
  size: number
  hash: string
  files: { path: string; mtime: number; dev: number; ino: number }[]
}

/** Files with the same content: same size, then the same partial hash, then the same full SHA-256. Hard links to one
 * file aren't copies and are left out. */
export async function duplicates(files: ScanResult['dupCandidates'], opts: { onProgress?: (done: number, total: number) => void; signal?: { stop: boolean } } = {}): Promise<DupGroup[]> {
  const bySize = new Map<number, typeof files>()
  for (const f of files) bySize.set(f.size, [...(bySize.get(f.size) ?? []), f])
  const groups: DupGroup[] = []
  const tied = [...bySize.values()].map((g) => g.filter((f, i) => g.findIndex((x) => x.dev === f.dev && x.ino === f.ino) === i)).filter((g) => g.length > 1)
  let done = 0
  const total = tied.reduce((a, g) => a + g.length, 0)
  /** The lists of files whose hash agrees (unreadable files drop out). */
  const alike = async (list: typeof files, partial: boolean) => {
    const m = new Map<string, typeof files>()
    for (const f of list) {
      const h = await hashOf(f.path, f.size, partial).catch(() => null)
      if (h) m.set(h, [...(m.get(h) ?? []), f])
    }
    return [...m].filter(([, l]) => l.length > 1)
  }
  for (const g of tied) {
    if (opts.signal?.stop) throw new Error('Stopped.')
    for (const [partialHash, same] of await alike(g, true)) {
      // Up to 128 KB the first and last 64 KB are the whole file: the partial hash is already a full one
      const full = g[0].size <= 131072 ? [[partialHash, same] as const] : await alike(same, false)
      for (const [hash, l] of full) groups.push({ size: g[0].size, hash, files: l.map(({ path, mtime, dev, ino }) => ({ path, mtime, dev, ino })) })
    }
    done += g.length
    opts.onProgress?.(done, total)
  }
  return groups.sort((a, b) => b.size * (b.files.length - 1) - a.size * (a.files.length - 1))
}
