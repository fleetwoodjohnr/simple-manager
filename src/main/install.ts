// The install wizard (spec §11): a Simple Suite app or a GitHub project's latest release, checked exactly as an update
// is (a signing Suite project's signed list, GitHub's digest, the release's checksum list), installed by PackageKit as
// a fresh install (never over an installed package, nor one a repository provides) or as an AppImage in
// ~/Applications, then tracked so its updates are checked.
import { BrowserWindow, dialog } from 'electron'
import { randomUUID } from 'node:crypto'
import { constants, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Checked, InstallCatalogEntry, InstallLookup, InstallPlan, UpdatePlanPackage } from '../shared/ipc-types'
import * as activity from './activity'
import * as custom from './custom'
import { inventory } from './apps'
import * as github from './github'
import { packageDb } from './exec'
import { call } from './sidecar'

const NAMES: Record<string, string> = {
  'fleetwoodjohnr/simple-cell': 'Simple Cell',
  'fleetwoodjohnr/simple-docs': 'Simple Docs',
  'fleetwoodjohnr/simple-viz': 'Simple Viz',
  'fleetwoodjohnr/simplecad': 'SimpleCAD',
  'fleetwoodjohnr/simple-setup': 'Simple Setup',
  'fleetwoodjohnr/simple-budget': 'Simple Budget',
  'fleetwoodjohnr/simple-vault': 'Simple Vault',
  'fleetwoodjohnr/simple-pod': 'Simple Pod',
  'fleetwoodjohnr/simple-connect': 'Simple Connect',
  'fleetwoodjohnr/simple-share': 'Simple Share',
  'fleetwoodjohnr/simple-files': 'Simple Files',
  'fleetwoodjohnr/simple-id': 'Simple ID',
  'fleetwoodjohnr/simple-mail': 'Simple Mail',
  'fleetwoodjohnr/simple-game': 'Simple Games'
}

export async function catalog(): Promise<Checked<InstallCatalogEntry[]>> {
  const inv = await inventory()
  if (!inv.ok) return inv
  return {
    ok: true,
    value: Object.keys(github.SUITE).map((repo) => ({
      repo,
      name: NAMES[repo] ?? repo,
      installed: inv.value.apps.some((a) => a.github === repo || a.nativeId === github.SUITE[repo])
    }))
  }
}

type How = 'packagekit' | 'appimage'
const howFor = (format: string): How | null =>
  process.platform !== 'linux' ? null : format === 'rpm' || format === 'deb' ? 'packagekit' : format === 'appimage' ? 'appimage' : null

function query(input: unknown): { repo: string; channel: 'stable' | 'beta'; pattern: string | null; sure: boolean; tag: unknown; file: unknown } | null {
  const q = (input ?? {}) as Record<string, unknown>
  const repo = typeof q.repo === 'string' ? github.parseRepo(q.repo) : null
  if (!repo) return null
  const pattern = typeof q.pattern === 'string' && q.pattern.trim() ? q.pattern.trim().slice(0, 200) : null
  return { repo, channel: q.channel === 'beta' ? 'beta' : 'stable', pattern, sure: q.sure === true, tag: q.tag, file: q.file }
}

export async function lookup(input: unknown): Promise<Checked<InstallLookup>> {
  const q = query(input)
  if (!q) return { ok: false, message: 'Enter a GitHub project, like github.com/owner/name.' }
  try {
    const c = await github.choose(q.repo, { channel: q.channel, pattern: q.pattern, format: null, installed: null })
    const how = howFor(c.asset.format)
    const signer = github.signerName(q.repo)
    return {
      ok: true,
      value: {
        repo: q.repo,
        release: c.tag,
        file: c.asset.name,
        detail: how ? c.asset.detail : `${c.asset.name} can’t be installed from here yet: get it from the release page.`,
        alike: c.alike ?? [],
        checksum: signer ? `${signer}’s signed checksum list` : c.asset.sha256 ? 'GitHub’s digest' + (c.asset.sums_url ? ' and the release’s checksum list' : '') : c.asset.sums_url ? 'the release’s checksum list' : null,
        how,
        releaseUrl: c.html_url
      }
    }
  } catch (e) {
    return { ok: true, value: { repo: q.repo, release: null, file: null, detail: (e as Error).message, alike: [], checksum: null, how: null, releaseUrl: null } }
  }
}

interface Pending { plan: InstallPlan; path: string; sha256: string; expect?: string[]; dest?: string; channel: 'stable' | 'beta'; pattern: string | null; expires: number }
type Origin = { repo: string; channel: 'stable' | 'beta'; pattern: string | null } | null
const pending = new Map<string, Pending>()
const appsDir = () => path.join(os.homedir(), 'Applications')
/** Forgets a plan and deletes its download: after installing, on failure, when blocked, and when left unused. */
function drop(token: string): Pending | undefined {
  const p = pending.get(token)
  pending.delete(token)
  if (p) void fs.rm(p.path, { force: true })
  return p
}

/** Downloads and checks the file, then plans: PackageKit's simulation, or where the AppImage goes. */
export async function plan(input: unknown): Promise<Checked<InstallPlan>> {
  const q = query(input)
  if (!q) return { ok: false, message: 'Enter a GitHub project, like github.com/owner/name.' }
  try {
    const c = await github.choose(q.repo, { channel: q.channel, pattern: q.pattern, format: null, installed: null })
    // The file the user looked up and confirmed, not whatever a release published since then holds
    if (c.tag !== q.tag || c.asset.name !== q.file) return { ok: false, message: `The latest release is now ${c.tag} (${c.asset.name}): look it up again.` }
    const how = howFor(c.asset.format)
    if (!how) return { ok: false, message: `${c.asset.name} can’t be installed from here yet: get it from the release page.` }
    if (c.alike?.length && !q.pattern && !q.sure) return { ok: false, message: `${c.alike.join(', ')} fit just as well: confirm ${c.asset.name} is the right file, or set a file pattern.` }
    const { sha256, by } = await github.checksum(q.repo, c)
    const file = await github.download(q.repo, c, sha256)
    return { ok: true, value: await prepare(file, c.asset.name, sha256, by, how, q, `${c.asset.name} (${c.tag}), downloaded and checked against ${by}.`) }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

/** A package file or AppImage the user chose. Copied into Simple Manager's folder first, so what is installed is what
 * was reviewed; there is nothing to check where it came from, and the review says so. */
export async function chooseFile(win: BrowserWindow | null): Promise<Checked<InstallPlan | null>> {
  if (process.platform !== 'linux') return { ok: false, message: 'Installing a file is only available on Linux so far.' }
  const opts: Electron.OpenDialogOptions = { title: 'Choose an app to install', properties: ['openFile'], filters: [{ name: 'Apps (RPM, deb, AppImage)', extensions: ['rpm', 'deb', 'AppImage', 'appimage'] }] }
  const pick = await (win ? dialog.showOpenDialog(win, opts) : dialog.showOpenDialog(opts))
  const src = pick.filePaths[0]
  if (pick.canceled || !src) return { ok: true, value: null }
  return fromPath(src)
}

/** A file dropped on the dialog. Like a chosen one, it is copied into Simple Manager's folder before anything reads it. */
export async function dropFile(src: unknown): Promise<Checked<InstallPlan>> {
  if (process.platform !== 'linux') return { ok: false, message: 'Installing a file is only available on Linux so far.' }
  if (typeof src !== 'string' || !path.isAbsolute(src)) return { ok: false, message: 'Only a file from this computer can be dropped here.' }
  return fromPath(src)
}

let opened: string | null = null
/** A package file or AppImage that Simple Manager was started with, as Files' "Open With" does (the desktop entry's
 * %U gives file:// addresses): remembered until the page asks for it. Chromium's own switches are skipped. */
export function openWith(argv: string[]): boolean {
  for (const a of argv.slice(1)) {
    let p = a
    try {
      if (a.startsWith('file://')) p = fileURLToPath(a)
    } catch {
      continue
    }
    if (!a.startsWith('-') && path.isAbsolute(p) && /\.(rpm|deb|appimage)$/i.test(p)) return ((opened = p), true)
  }
  return false
}
/** The file Simple Manager was opened with, read like a dropped one (copied first, then reviewed); null if none. */
export async function takeOpened(): Promise<Checked<InstallPlan> | null> {
  const f = opened
  opened = null
  return f ? dropFile(f) : null
}

const kind = (name: string): { how: How; ext: string } | null => {
  const ext = path.extname(name).toLowerCase()
  return ext === '.rpm' || ext === '.deb' ? { how: 'packagekit', ext } : ext === '.appimage' ? { how: 'appimage', ext } : null
}
/** Where a file is kept until it is installed: the extension in lower case (the sidecar takes only .rpm and .deb). */
const keep = (name: string, ext: string) => path.join(github.downloads(), `${randomUUID().slice(0, 8)}-${name.slice(0, -ext.length).replace(/[^A-Za-z0-9._+-]/g, '_')}${ext}`)
const unchecked = (sha256: string) => `Simple Manager can’t check where it came from: if its publisher gives a SHA-256 checksum, compare it with ${sha256}.`

async function fromPath(src: string): Promise<Checked<InstallPlan>> {
  const name = path.basename(src)
  const k = kind(name)
  if (!k) return { ok: false, message: `${name} isn’t an RPM or deb package or an AppImage.` }
  const copy = keep(name, k.ext)
  try {
    if (!(await fs.stat(src)).isFile()) return { ok: false, message: `${name} isn’t a file.` }
    await fs.mkdir(github.downloads(), { recursive: true, mode: 0o700 })
    await fs.copyFile(src, copy)
    await fs.chmod(copy, 0o600)
    const sha256 = await github.sha256Of(copy)
    return { ok: true, value: await prepare(copy, name, sha256, `a file you chose (${src})`, k.how, null, `You chose ${src}. ${unchecked(sha256)}`) }
  } catch (e) {
    await fs.rm(copy, { force: true })
    return { ok: false, message: (e as Error).message }
  }
}

/** A file at an https address the user gave: downloaded over https only (every redirect too), at most 4 GiB. */
export async function fromUrl(input: unknown): Promise<Checked<InstallPlan>> {
  if (process.platform !== 'linux') return { ok: false, message: 'Installing a file is only available on Linux so far.' }
  let url: URL
  let name: string
  try {
    url = new URL(String(input ?? '').trim())
    name = decodeURIComponent(url.pathname.split('/').pop() ?? '')
  } catch {
    return { ok: false, message: 'That isn’t a web address.' }
  }
  if (url.protocol !== 'https:') return { ok: false, message: 'Only https addresses are used, so nothing can change the file on its way.' }
  const k = kind(name)
  // ponytail: the name comes from the address only; a Content-Disposition name isn't read
  if (!k) return { ok: false, message: `The address doesn’t end in an RPM or deb package or an AppImage file name (${name || 'none'}).` }
  const copy = keep(name, k.ext)
  try {
    const got = await github.saveDownload(await custom.get(url.href), name, 4 * 1024 ** 3, copy)
    return { ok: true, value: await prepare(copy, name, got.sha256, `downloaded from ${url.href}`, k.how, null, `Downloaded from ${url.href}. ${unchecked(got.sha256)}`) }
  } catch (e) {
    await fs.rm(copy, { force: true })
    return { ok: false, message: (e as Error).message }
  }
}

/** Plans installing a file already in Simple Manager's folder; any failure, a blocked plan, or a plan left unused for
 * 15 minutes deletes it. */
async function prepare(file: string, name: string, sha256: string, by: string, how: How, origin: Origin, first: string): Promise<InstallPlan> {
  const p: InstallPlan = { token: randomUUID(), repo: origin?.repo ?? null, file: name, by, how, packages: [], blocked: [], notes: [first], needsPassword: false }
  const entry: Pending = { plan: p, path: file, sha256, channel: origin?.channel ?? 'stable', pattern: origin?.pattern ?? null, expires: Date.now() + 15 * 60_000 }
  // Reviewing the same download again (Back, then Review) retires the earlier plan, whose timer would delete the file
  for (const [k, v] of pending) if (v.path === file) pending.delete(k)
  pending.set(p.token, entry)
  setTimeout(() => drop(p.token), 15 * 60_000).unref()
  try {
    if (how === 'packagekit') {
      const r = await call<{ plan: Record<string, unknown>[]; blocked: unknown; name: unknown }>('packages.plan_new_file', { path: file }, 10 * 60_000)
      const str = (v: unknown) => (typeof v === 'string' ? v : '')
      p.packages = (r.plan ?? []).map((x): UpdatePlanPackage => ({ name: str(x.name), version: str(x.version), arch: str(x.arch), repo: str(x.repo), action: x.action === 'remove' || x.action === 'update' ? x.action : 'install', role: x.role === 'selected' ? 'selected' : 'other' }))
      p.blocked = Array.isArray(r.blocked) ? r.blocked.map(String) : []
      p.needsPassword = true
      p.notes.push('The package’s own install scripts run as administrator, as with any package. Your system asks for your administrator password.')
      entry.expect = (r.plan ?? []).map((x) => str(x.id))
    } else {
      const dest = path.join(appsDir(), name)
      if (path.basename(dest) !== name || /[/\\]/.test(name) || name.startsWith('.')) throw new Error(`${name} can’t be used as a file name.`)
      if (await fs.lstat(dest).then(() => true, () => false)) p.blocked.push(`${dest} already exists.`)
      p.notes.push(`Saved as ${dest}, and made executable.`)
      entry.dest = dest
    }
    p.notes.push(origin ? `Afterwards its updates are checked under Updates${how === 'packagekit' ? ', if it installs an app or a command (Simple Manager doesn’t list libraries)' : ''}.` : 'Its updates aren’t checked: Simple Manager doesn’t know where it comes from. If it comes from a GitHub project, add it under Updates → GitHub apps.')
    if (p.blocked.length) drop(p.token)
    return p
  } catch (e) {
    drop(p.token)
    throw e
  }
}

export async function run(token: unknown): Promise<Checked<{ name: string; message: string; appImage: string | null }>> {
  const p = typeof token === 'string' ? pending.get(token) : undefined
  if (!p) return { ok: false, message: 'Review it again: that plan has expired.' }
  pending.delete(p.plan.token)
  const { repo, file } = p.plan
  try {
    if (p.expires < Date.now()) return { ok: false, message: 'Review it again: that plan has expired.' }
    if (p.plan.blocked.length) return { ok: false, message: p.plan.blocked.join(' ') }
    if ((await github.sha256Of(p.path)) !== p.sha256) throw new Error('The downloaded file changed after it was checked.')
    let appId: string | null = null
    let appImage: string | null = null // its id, for opening it and an app menu entry
    let name = file
    if (p.expect) {
      const r = await packageDb(() => call<{ updated: boolean; name: string; error: string | null }>('packages.install_file', { path: p.path, new: true, expect: p.expect }, 4 * 60 * 60_000))
      if (!r.updated) throw new Error(r.error ?? 'It wasn’t installed.')
      const inv = await inventory(true)
      const a = inv.ok ? inv.value.apps.find((x) => x.nativeId === r.name && (x.source === 'rpm' || x.source === 'dpkg')) : undefined
      name = a?.name ?? r.name
      appId = a?.id ?? null
    } else if (p.dest) {
      await fs.mkdir(appsDir(), { recursive: true })
      await fs.copyFile(p.path, p.dest, constants.COPYFILE_EXCL) // never over a file that appeared meanwhile
      await fs.chmod(p.dest, 0o755)
      if ((await github.sha256Of(p.dest)) !== p.sha256) {
        await fs.rm(p.dest, { force: true })
        throw new Error(`${p.dest} isn’t the checked file.`)
      }
      const inv = await inventory(true)
      const a = inv.ok ? inv.value.apps.find((x) => x.path === p.dest) : undefined
      name = a?.name ?? file
      appId = a?.id ?? `appimage:${p.dest}`
      appImage = a?.source === 'app_image' ? a.id : null
    }
    const tracked = !!(repo && appId)
    if (repo && appId) await github.track({ repo, appId, name, channel: p.channel, pattern: p.pattern, version: null })
    activity.record('applications', `Installed ${name}`, 'ok', repo ? `${file} from github.com/${repo}, checked against ${p.plan.by}` : `${file}, ${p.plan.by} (SHA-256 ${p.sha256})`)
    const why = repo && !tracked ? ' Its updates aren’t checked: it installs no app or command that Simple Manager lists.' : ''
    return { ok: true, value: { name, appImage, message: `${name} is installed${tracked ? ', and its updates are checked under Updates' : ''}.${why}` } }
  } catch (e) {
    activity.record('applications', `Install ${file}`, 'failed', (e as Error).message)
    return { ok: false, message: (e as Error).message }
  } finally {
    await fs.rm(p.path, { force: true }) // the download is deleted however this ends
  }
}
