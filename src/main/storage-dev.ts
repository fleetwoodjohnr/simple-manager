// What development tools leave behind (docs/CLEANUP_SAFETY.md, the "Not needed any more" class): Rust toolchains, stopped
// containers and unused images, node_modules, build folders git ignores, and downloads tools fetch again. Every item
// is for you to choose, never for the nightly cleanup. What a program manages is removed by that program (rustup,
// podman), never forced; the rest goes through storage.ts's own checks.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { CleanupItem } from '../shared/ipc-types'
import { anyTool, run, runTool, systemTool } from './exec'
import type { ScanResult } from './storage-scan'

/** An item before storage.ts fills in what its class implies. run: the program that removes it, instead of a path. */
export type Found = Omit<CleanupItem, 'removal' | 'recommended' | 'used' | 'group'> & Partial<Pick<CleanupItem, 'removal' | 'recommended' | 'used' | 'group'>> & { run?: { tool: 'podman' | 'rustup'; args: string[]; gone: string[] | null } }

const DAY = 86400_000
/** Not read for this long counts as unused: "Select recommended" takes it. */
const UNUSED_DAYS = 30
const MIN = 10_000_000
const MIN_UNKNOWN = 50_000_000
export const G = { rust: 'Rust toolchains', containers: 'Stopped containers', images: 'Container images', projects: 'Project folders', downloads: 'Downloads of development tools', caches: 'Other caches' }

const AGAIN = (tool: string) => ({ performance: `${tool} downloads what it needs again, the next time it needs it.`, functionality: 'None until then; it needs the internet for it.' })
/** Downloads their tool fetches again. Settings and the tools themselves (PlatformIO's penv, uv's tools) aren't in it. */
const DOWNLOADS: { rel: string | RegExp; name: string; what: string; performance: string; functionality: string }[] = [
  { rel: '.cargo/registry/src', name: 'Cargo’s unpacked sources', what: 'Rust crates, unpacked from cargo’s downloads.', performance: 'The next build unpacks (or downloads) the crates it needs again.', functionality: 'None.' },
  { rel: '.cargo/git', name: 'Cargo’s git downloads', what: 'Rust crates cargo fetched from git.', ...AGAIN('cargo') },
  { rel: '.platformio/packages', name: 'PlatformIO’s toolchains and frameworks', what: 'Compilers, uploaders and frameworks for your boards. PlatformIO itself and its settings stay.', ...AGAIN('PlatformIO') },
  { rel: '.platformio/tools', name: 'PlatformIO’s tools', what: 'Compilers and debuggers PlatformIO unpacked.', ...AGAIN('PlatformIO') },
  { rel: '.platformio/dist', name: 'PlatformIO’s downloaded archives', what: 'The archives its tools were unpacked from.', ...AGAIN('PlatformIO') },
  { rel: '.platformio/.cache', name: 'PlatformIO’s cache', what: 'Downloads and build results PlatformIO kept.', ...AGAIN('PlatformIO') },
  { rel: '.cache/uv', name: 'uv’s cache', what: 'Python packages uv downloaded.', ...AGAIN('uv') },
  { rel: '.npm/_npx', name: 'npx’s programs', what: 'JavaScript programs npx downloaded to run once.', ...AGAIN('npx') },
  { rel: '.cache/ms-playwright', name: 'Playwright’s browsers', what: 'Browsers Playwright downloaded for testing web pages.', performance: 'None.', functionality: 'Playwright tests fail until you run “npx playwright install”.' },
  { rel: '.cache/puppeteer', name: 'Puppeteer’s browsers', what: 'Browsers Puppeteer downloaded.', performance: 'None.', functionality: 'Puppeteer scripts fail until you run “npx puppeteer browsers install”.' },
  { rel: '.cache/Cypress', name: 'Cypress’s program', what: 'The Cypress app its npm package downloaded.', performance: 'None.', functionality: 'Cypress tests fail until you run “npx cypress install”.' },
  { rel: '.cache/cargo-xwin', name: 'cargo-xwin’s Windows files', what: 'Microsoft’s libraries, downloaded to build Windows programs.', ...AGAIN('cargo-xwin') },
  { rel: '.cache/electron', name: 'Electron’s downloads', what: 'Copies of Electron, downloaded to build apps.', ...AGAIN('Electron') },
  { rel: '.cache/electron-builder', name: 'electron-builder’s tools', what: 'Packaging tools electron-builder downloaded.', ...AGAIN('electron-builder') },
  { rel: '.cache/tauri', name: 'Tauri’s tools', what: 'Packaging tools Tauri downloaded.', ...AGAIN('Tauri') },
  { rel: '.cache/node-gyp', name: 'node-gyp’s headers', what: 'Node.js headers, downloaded to build native modules.', ...AGAIN('node-gyp') },
  { rel: '.local/share/pnpm/store', name: 'pnpm’s store', what: 'JavaScript packages pnpm downloaded.', ...AGAIN('pnpm') },
  { rel: '.gradle/caches', name: 'Gradle’s cache', what: 'Java and Android packages and build results.', ...AGAIN('Gradle') },
  { rel: 'go/pkg/mod', name: 'Go’s downloaded modules', what: 'Go packages your projects use.', ...AGAIN('Go') },
  { rel: '.cache/gnome-software', name: 'GNOME Software’s cache', what: 'App pictures and descriptions.', ...AGAIN('GNOME Software') },
  { rel: /^\.cache\/[^/]+-updater$/, name: 'Old update downloads', what: 'An app’s own updater kept the last version it downloaded.', performance: 'None.', functionality: 'None: the app is already installed, and downloads its next update in full.' }
]
const BUILD = new Set(['build', 'dist', 'out', 'target', 'release', '.next', '.nuxt', '.pio', '_build', 'cmake-build-debug', 'cmake-build-release'])
const LOCKS = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb']

/** What can't be known is null. Reading any file in it counts; just listing it doesn't (the scan itself never reads). */
const usedOf = (n: { used: number; newest: number } | undefined, atimes: boolean) => (n && atimes ? Math.max(n.used, n.newest) || null : null)
const old = (used: number | null) => used !== null && Date.now() - used >= UNUSED_DAYS * DAY
const under = (a: string, b: string) => a === b || a.startsWith(`${b}/`)
const exists = (p: string) => fs.lstat(p).then(() => true, () => false)

/** Whether the drive holding dir records when files are read (it doesn't when mounted noatime). */
export function recordsReads(mounts: string, dir: string): boolean {
  const best = mounts
    .split('\n')
    .map((l) => l.split(' '))
    .filter((f) => f.length > 3 && under(dir, f[1] === '/' ? '' : f[1]))
    .sort((a, b) => b[1].length - a[1].length)[0]
  return !!best && !best[3].split(',').includes('noatime')
}

/** A Python (or conda) environment, whatever its name: it may hold packages installed by hand. Also true inside one. */
export async function inEnvironment(home: string, rel: string): Promise<boolean> {
  const parts = rel.split('/')
  for (let i = 1; i <= parts.length; i++) {
    const p = path.join(home, ...parts.slice(0, i))
    if ((await exists(path.join(p, 'pyvenv.cfg'))) || (await exists(path.join(p, 'conda-meta')))) return true
  }
  return false
}

/** What your running programs are, where they run, what they were started with and the files they hold open. */
async function processes(): Promise<string[]> {
  const pids = (await fs.readdir('/proc').catch(() => [] as string[])).filter((p) => /^\d+$/.test(p) && Number(p) !== process.pid)
  const out: string[] = []
  const link = (p: string) => fs.readlink(p).then((l) => void out.push(l), () => {})
  for (let i = 0; i < pids.length; i += 16)
    await Promise.all(
      pids.slice(i, i + 16).map(async (pid) => {
        await Promise.all([link(`/proc/${pid}/exe`), link(`/proc/${pid}/cwd`), fs.readFile(`/proc/${pid}/cmdline`, 'utf8').then((c) => void out.push(...c.split('\0')), () => {})])
        for (const fd of await fs.readdir(`/proc/${pid}/fd`).catch(() => [] as string[])) await link(`/proc/${pid}/fd/${fd}`)
      })
    )
  return out
}
/** Is a running program in it, or using a file in it? */
export const inUse = (running: string[], dir: string) => running.some((s) => under(s, dir) || s.includes(`${dir}/`))

// ---------- Rust ----------

/** The toolchains rustup's settings name: the default, and each folder's override. null: no default could be read. */
export function namedBySettings(toml: string): string[] | null {
  const def = toml.match(/^default_toolchain\s*=\s*"([^"]+)"/m)?.[1]
  if (!def) return null
  const overrides = toml.split(/^\[overrides\]\s*$/m)[1]?.split(/^\[/m)[0] ?? ''
  return [def, ...[...overrides.matchAll(/=\s*"([^"]+)"/g)].map((m) => m[1])]
}
/** The toolchain a rust-toolchain(.toml) file asks for. */
export const namedByProject = (text: string) => text.match(/^\s*channel\s*=\s*["']([^"']+)["']/m)?.[1] ?? (/^\s*\[/m.test(text) ? null : text.trim().split('\n')[0]?.trim() || null)
export const keepsToolchain = (name: string, named: string[]) => named.some((n) => name === n || name.startsWith(`${n}-`))

async function rust(home: string, scan: ScanResult, atimes: boolean): Promise<Found[]> {
  if (!anyTool('rustup')) return []
  const settings = await fs.readFile(path.join(home, '.rustup/settings.toml'), 'utf8').catch(() => '')
  const named = namedBySettings(settings)
  if (!named) return []
  for (const f of scan.toolchainFiles) {
    const text = await fs.readFile(f, 'utf8').catch(() => null)
    const n = text === null ? null : namedByProject(text)
    if (n) named.push(n)
  }
  return (scan.dirs['.rustup/toolchains']?.dirs ?? [])
    .filter((name) => /^[\w.][\w.+-]*$/.test(name) && !keepsToolchain(name, named))
    .map((name) => {
      const rel = `.rustup/toolchains/${name}`
      const n = scan.dirs[rel]
      const used = usedOf(n, atimes)
      return {
        id: `rust:${name}`, class: 'unused' as const, group: G.rust, name: `Rust ${name}`, path: path.join(home, rel), bytes: n.alloc, used, recommended: old(used), removal: 'delete' as const, stamp: n.stamp ?? null, blockedBy: null,
        found: 'A Rust compiler that isn’t your default, and that no project here asks for.',
        why: 'rustup uses it only for a command that names it, such as “cargo +nightly”.',
        performance: 'None.',
        functionality: `Commands that name it (“cargo +${name.split('-')[0]}”, cargo fuzz for nightly) stop working until you install it again.`,
        recovery: `Removed by rustup. Get it back with “rustup toolchain install ${name}”.`,
        run: { tool: 'rustup' as const, args: ['toolchain', 'uninstall', name], gone: null }
      }
    })
}

// ---------- Podman ----------

interface PsRow { Id: string; Names?: string[]; State: string; Pod?: string; IsInfra?: boolean; Image?: string; ExitedAt?: number; StartedAt?: number; Labels?: Record<string, string> | null; Size?: { rwSize?: number } | null }
interface ImageRow { Id: string; Names?: string[] | null; RepoDigests?: string[] | null; Size: number; Containers?: number; Created?: number; History?: string[] | null }

const UNITS: Record<string, number> = { B: 1, kB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }
/** What only this image uses, from `podman system df -v`: images share layers, so their sizes don't add up. */
export function uniqueSizes(table: string): Map<string, number> {
  const out = new Map<string, number>()
  for (const l of table.split('\n')) {
    const m = l.match(/\s([0-9a-f]{12})\s.*\s([\d.]+)([kMGT]?B)\s+\d+\s*$/)
    if (m) out.set(m[1], Math.round(Number(m[2]) * UNITS[m[3]]))
  }
  return out
}

/** Stopped containers. Never one that runs, belongs to a pod or a system service, or is a Toolbx or Distrobox (you
 * install programs in those). */
export function stopped(rows: PsRow[]): Found[] {
  return rows
    .filter((c) => /^[0-9a-f]{64}$/.test(c.Id) && (c.State === 'exited' || c.State === 'created') && !c.Pod && !c.IsInfra)
    .filter((c) => !Object.entries(c.Labels ?? {}).some(([k, v]) => k === 'com.github.containers.toolbox' || k === 'PODMAN_SYSTEMD_UNIT' || (k === 'manager' && v === 'distrobox')))
    .map((c) => {
      const name = c.Names?.[0] ?? c.Id.slice(0, 12)
      const at = Math.max(c.ExitedAt ?? 0, c.StartedAt ?? 0) * 1000
      return {
        id: `container:${c.Id}`, class: 'unused' as const, group: G.containers, name, path: `/podman/containers/${name}`, bytes: c.Size?.rwSize ?? 0, used: at > 0 ? at : null, recommended: false, removal: 'delete' as const, stamp: `${c.Id}:${c.State}:${c.StartedAt ?? 0}`, blockedBy: null,
        found: `A stopped container made from ${c.Image ?? 'an image that’s gone'}.`,
        why: 'It isn’t running. Containers are usually made anew from their image when needed.',
        performance: 'None.',
        functionality: 'You can’t start this container again. Its volumes stay.',
        recovery: 'Can’t be undone: files written inside the container (not in a volume) are lost.',
        run: { tool: 'podman' as const, args: ['rm', c.Id], gone: ['container', 'exists', c.Id] }
      }
    })
}

/** Images no container uses. */
export function unusedImages(rows: ImageRow[], unique: Map<string, number>, got: Map<string, number>): Found[] {
  const seen = new Set<string>()
  return rows
    .filter((i) => /^[0-9a-f]{64}$/.test(i.Id) && i.Containers === 0 && !seen.has(i.Id) && seen.add(i.Id))
    .map((i) => {
      const names = (i.Names ?? []).filter((n) => /^[\w.][\w.:/@-]*$/.test(n)).sort()
      const from = (i.RepoDigests ?? []).some((d) => !d.startsWith('localhost/'))
      const name = names[0] ?? `${i.History?.[0] ? `Old ${i.History[0].replace(/:[^:/]*$/, '')}` : 'Unnamed image'} (${i.Id.slice(0, 12)})`
      const only = unique.get(i.Id.slice(0, 12))
      const since = got.get(i.Id) ?? null
      return {
        id: `image:${i.Id}`, class: 'unused' as const, group: G.images, name, path: `/podman/images/${names[0] ?? i.Id}`, bytes: only ?? i.Size, used: null, recommended: from && names.length > 0 && old(since), removal: 'delete' as const, stamp: `${i.Id}:${names.join(',')}`, blockedBy: null,
        found: `${from ? 'A downloaded image' : names.length ? 'An image built on this computer' : 'An image an earlier build on this computer left without a name'}${since ? `, here since ${new Date(since).toLocaleDateString()}` : ''}. No container uses it; Podman doesn’t record when one last did.${only !== undefined && only < i.Size * 0.9 ? ` ${Math.round(i.Size / 1e6).toLocaleString()} MB in all; the rest is shared with other images and is freed with the last of them.` : ''}`,
        why: 'Containers are made from images. Without a container, it only waits to be used.',
        performance: from ? 'The next container from it downloads it again.' : 'The next use builds it again, which can take long.',
        functionality: from ? 'None.' : 'What uses it by name fails until you build it again.',
        recovery: from ? `Get it back with “podman pull ${names[0] ?? 'its name'}”.` : 'Can’t be downloaded: it has to be built again from its project.',
        run: { tool: 'podman' as const, args: ['rmi', ...(names.length ? names : [i.Id])], gone: ['image', 'exists', i.Id] }
      }
    })
}

async function podman(home: string): Promise<Found[]> {
  // Its storage first: podman makes one when asked anything
  if (!systemTool('podman') || !(await exists(path.join(home, '.local/share/containers/storage')))) return []
  const json = async <T>(args: string[]): Promise<T[]> => {
    const r = await runTool('podman', args, { timeoutMs: 60_000 })
    try {
      const v = r?.code === 0 ? JSON.parse(r.stdout || '[]') : []
      return Array.isArray(v) ? v : []
    } catch {
      return []
    }
  }
  const [ps, images, df] = await Promise.all([json<PsRow>(['ps', '-a', '--size', '--format', 'json']), json<ImageRow>(['images', '--format', 'json']), runTool('podman', ['system', 'df', '-v'], { timeoutMs: 60_000 })])
  const got = new Map<string, number>()
  await Promise.all(images.map((i) => fs.stat(path.join(home, '.local/share/containers/storage/overlay-images', path.basename(i.Id))).then((st) => void got.set(i.Id, st.mtimeMs), () => {})))
  return [...stopped(ps), ...unusedImages(images, uniqueSizes(df?.code === 0 ? df.stdout : ''), got)]
}

// ---------- Folders ----------

const git = (dir: string, args: string[]) => runTool('git', ['-c', 'core.fsmonitor=false', '-C', dir, ...args], { timeoutMs: 20_000 })
/** Ignored by its git project, with nothing in it that git tracks. Not in a git project: false. */
export async function gitIgnores(dir: string): Promise<boolean> {
  const parent = path.dirname(dir)
  const name = path.basename(dir)
  // The slash: a rule such as "build/" matches folders only
  if ((await git(parent, ['check-ignore', '-q', '--', `${name}/`]))?.code !== 0) return false
  const tracked = await git(parent, ['ls-files', '--', name])
  return tracked?.code === 0 && tracked.stdout.trim() === ''
}
/** Is anything in it tracked by git? Outside a git project nothing is. */
async function gitTracks(dir: string): Promise<boolean> {
  const r = await git(path.dirname(dir), ['ls-files', '--', path.basename(dir)])
  return r?.code === 0 && r.stdout.trim() !== ''
}

/** taken: folders listed already (or not to be listed): nothing overlapping them is offered. yours: one of your own folders. */
async function folders(home: string, scan: ScanResult, atimes: boolean, taken: string[], yours: (rel: string) => boolean): Promise<Found[]> {
  const out: Found[] = []
  const free = (r: string) => !taken.some((t) => under(t, r) || under(r, t))
  const add = (rel: string, x: Pick<Found, 'group' | 'name' | 'found' | 'why' | 'performance' | 'functionality' | 'recovery' | 'removal'>, mayRecommend: boolean) => {
    const n = scan.dirs[rel]
    const used = usedOf(n, atimes)
    taken.push(rel)
    out.push({ id: `dev:${rel}`, class: 'unused', path: path.join(home, rel), bytes: n.alloc, used, recommended: mayRecommend && old(used), stamp: n.stamp ?? null, blockedBy: null, ...x })
  }
  for (const [rel, n] of Object.entries(scan.dirs)) {
    if (n.alloc < MIN || !free(rel)) continue
    const d = DOWNLOADS.find((k) => (typeof k.rel === 'string' ? k.rel === rel : k.rel.test(rel)))
    if (d) add(rel, { group: G.downloads, name: typeof d.rel === 'string' ? d.name : `${d.name} (${path.basename(rel).replace(/-updater$/, '')})`, found: d.what, why: 'The tool fetches it again when a project needs it.', performance: d.performance, functionality: d.functionality, recovery: 'Deleted for good (not to the Trash); the tool downloads it again.', removal: 'delete' }, true)
  }
  // Shortest first, so the outermost folder is the one offered
  const mine = Object.keys(scan.dirs).filter((r) => scan.dirs[r].alloc >= MIN && (path.basename(r) === 'node_modules' || BUILD.has(path.basename(r)))).filter((r) => yours(path.dirname(r))).sort((a, b) => a.length - b.length)
  const inside = (r: string) => mine.some((m) => m !== r && under(r, m))
  const ok = await Promise.all(
    mine.map(async (rel) => {
      if (inside(rel) || !free(rel) || (await inEnvironment(home, rel))) return false
      const dir = path.join(home, rel)
      if (path.basename(rel) !== 'node_modules') return gitIgnores(dir)
      // ponytail: only a lock file in the same folder counts; a workspace's inner node_modules aren't offered
      const project = path.dirname(dir)
      return (await exists(path.join(project, 'package.json'))) && (await Promise.all(LOCKS.map((l) => exists(path.join(project, l))))).some(Boolean) && !(await gitTracks(dir))
    })
  )
  mine.forEach((rel, i) => {
    if (!ok[i]) return
    if (path.basename(rel) === 'node_modules')
      return add(rel, { group: G.projects, name: rel, found: 'JavaScript packages this project uses, as its lock file lists them.', why: 'The project’s lock file says exactly which packages to download again.', performance: 'None.', functionality: 'The project doesn’t run or build until its packages are installed again.', recovery: 'Deleted for good (not to the Trash): run “npm install” (or yarn, pnpm, bun) in the project. Changes you made by hand inside it are lost.', removal: 'delete' }, true)
    const own = Object.keys(scan.dirs).find((r) => under(r, rel) && path.basename(r) === '.git' && !r.includes('/_deps/'))
    add(rel, { group: G.projects, name: rel, found: `A build folder: the project’s git ignores it and tracks nothing in it.${own ? ` It holds a git project of its own (${path.dirname(own)}): look there first.` : ''}`, why: 'Built from the project’s files, so it can usually be built again. Only you know whether it holds something finished you still need, such as a release or an image.', performance: 'The next build takes longer.', functionality: 'Programs built into this folder stop working until you build them again.', recovery: 'Moved to the Trash: restore it from Files until you empty the Trash.', removal: 'trash' }, false)
  })
  for (const name of scan.dirs['.cache']?.dirs ?? []) {
    const rel = `.cache/${name}`
    if (scan.dirs[rel].alloc < MIN_UNKNOWN || !free(rel) || (await inEnvironment(home, rel))) continue
    add(rel, { group: G.caches, name, found: 'A cache folder of a program Simple Manager doesn’t know.', why: 'Programs keep only what they can make or download again in ~/.cache, but how long that takes differs.', performance: 'Its program may be slow the next time, while it fills the folder again.', functionality: 'Usually none.', recovery: 'Moved to the Trash: restore it from Files until you empty the Trash.', removal: 'trash' }, false)
  }
  return out
}

export async function unused(home: string, scan: ScanResult, taken: string[], yours: (rel: string) => boolean): Promise<Found[]> {
  const atimes = recordsReads(await fs.readFile('/proc/mounts', 'utf8').catch(() => ''), home)
  const [a, b, c] = await Promise.all([rust(home, scan, atimes), podman(home), folders(home, scan, atimes, [...taken], yours)])
  const onDisk = [...a, ...c]
  const running = onDisk.length ? await processes() : []
  for (const i of onDisk) if (inUse(running, i.path)) i.blockedBy = 'A running program is using it: close it first.'
  return [...onDisk, ...b]
}

/** Has the program that manages it remove it; null when it's gone afterwards, else why not. */
export async function removeByTool(i: Found): Promise<string | null> {
  const t = i.run!
  const exe = t.tool === 'rustup' ? anyTool('rustup')?.path : systemTool(t.tool)
  if (!exe) return `${t.tool} isn’t installed any more.`
  const r = await run(exe, t.args, { timeoutMs: 10 * 60_000 })
  const gone = t.gone ? (await run(exe, t.gone, { timeoutMs: 60_000 })).code === 1 : !(await exists(i.path))
  return gone ? null : `${t.tool} didn’t remove it: ${(r.stderr || r.stdout).trim().split('\n').pop()?.slice(-300) || (r.timedOut ? 'it took too long' : 'no reason given')}`
}
