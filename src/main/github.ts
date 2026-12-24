// GitHub apps (spec §8): apps whose updates come from a GitHub project's release files. The user adds them, and the
// Simple Suite's own apps are recognized from a fixed list when the package's own metadata names the same repository.
// Releases are read here through Electron's network stack, never with a token Simple Manager wasn't given (such as
// the GitHub CLI's); sm-native chooses the file and checks checksums with Simple Setup's rules. A download is used only
// after it matches GitHub's digest or the release's checksum list. Linux packages install through PackageKit (which
// asks for an administrator password and refuses any package but the installed one, py/packagekit.py); AppImages are
// replaced as the user.
import { app, net, safeStorage } from 'electron'
import { toTrash } from './trash'
import { createHash } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import type { Checked, GithubApp, GithubLookup, GithubStatus, GithubTokenStatus, InstalledApp, UpdateItem, UpdatePlanGroup, UpdatePlanPackage } from '../shared/ipc-types'
import * as activity from './activity'
import * as appimage from './appimage'
import { inventory, nativePath } from './apps'
import { packageDb, run } from './exec'
import { call, SidecarError } from './sidecar'
import { listed, SIGNERS, signed, tauriSigned, type Signer } from './signatures'
import { atomicWrite, readJson, userFile } from './store'

export const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/

/** `owner/name` from a GitHub address or `owner/name`; null for anything else. */
export function parseRepo(text: string): string | null {
  const t = text.trim().replace(/\/+$/, '').replace(/\.git$/, '')
  const m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s?#]+\/[^/\s?#]+)/i.exec(t) ?? /^([^/\s:]+\/[^/\s]+)$/.exec(t)
  const repo = m?.[1]
  return repo && REPO_RE.test(repo) && !/(^|\/)\.\.?$|\/\.\.?\//.test(repo) ? repo : null
}

/** A package version without the epoch and the packager's release ("2:1.4.0-3.fc45" → "1.4.0"). */
export const upstreamVersion = (v: string, source: string) => (source === 'rpm' || source === 'dpkg' ? v.replace(/^\d+:/, '').replace(/-[^-]*$/, '') : v)

/** Simple Suite apps: repository → package name. */
export const SUITE: Record<string, string> = {
  'fleetwoodjohnr/simple-cell': 'simple-cell',
  'fleetwoodjohnr/simple-docs': 'simple-docs',
  'fleetwoodjohnr/simple-viz': 'simple-viz',
  'fleetwoodjohnr/simplecad': 'simplecad',
  'fleetwoodjohnr/simple-setup': 'simple-setup',
  'fleetwoodjohnr/simple-budget': 'simple-budget',
  'fleetwoodjohnr/simple-vault': 'simple-vault',
  'fleetwoodjohnr/simple-pod': 'simple-pod',
  'fleetwoodjohnr/simple-connect': 'simple-connect',
  'fleetwoodjohnr/simple-share': 'simple-share',
  'fleetwoodjohnr/simple-files': 'simple-files',
  'fleetwoodjohnr/simple-id': 'simple-id',
  'fleetwoodjohnr/simple-mail': 'simple-mail',
  'fleetwoodjohnr/simple-game': 'simple-games'
}
/** The Suite project a package is from: its recorded repository, else its package name (the Suite's rpms and debs
 * name no project page, so the scan can't tell). */
export const suiteRepo = (a: InstalledApp): string | null =>
  a.github && SUITE[a.github] ? a.github : (Object.keys(SUITE).find((r) => (a.source === 'rpm' || a.source === 'dpkg') && SUITE[r] === a.nativeId) ?? null)

export interface Target {
  /** The file format to keep (an AppImage stays an AppImage); null: whatever the release offers this system. */
  format: 'rpm' | 'deb' | 'appimage' | null
  /** How it is installed; null: Simple Manager only tells you about it. */
  how: 'packagekit' | 'appimage' | null
  /** Why it can't be updated from GitHub at all. */
  refused: string | null
  note: string | null
}

export function target(a: InstalledApp, platform: NodeJS.Platform = process.platform): Target {
  const no = (refused: string): Target => ({ format: null, how: null, refused, note: null })
  if (a.nativeId === 'simple-manager' || a.name === 'Simple Manager') return no('Simple Manager updates itself (Settings → Simple Manager updates).')
  switch (a.source) {
    case 'rpm':
      // Only a package dnf says came from a file (@commandline), or was installed with rpm itself (<unknown>): an origin
      // Simple Manager couldn't read (dnf busy, rpm-ostree, zypper) is not taken as one.
      if (a.repository !== '@commandline' && a.repository !== '<unknown>') return no(a.repository ? `Its updates come from the ${a.repository} repository.` : 'Simple Manager couldn’t tell where it was installed from, so it won’t replace it with a release file.')
      return { format: 'rpm', how: platform === 'linux' ? 'packagekit' : null, refused: null, note: null }
    case 'dpkg': // apt doesn't record where a package came from: repoRefusal asks it which sources offer the package
      return { format: 'deb', how: platform === 'linux' ? 'packagekit' : null, refused: null, note: null }
    case 'app_image':
      if (!a.path || a.path === process.env.APPIMAGE) return no('Its file could not be found.')
      return { format: 'appimage', how: 'appimage', refused: null, note: null }
    case 'arp':
    case 'app_bundle':
      return { format: null, how: null, refused: null, note: null }
    case 'flatpak':
    case 'snap':
    case 'brew':
    case 'brew_cask':
      return no(`Its updates come from ${a.source === 'flatpak' ? 'Flatpak' : a.source === 'snap' ? 'the Snap Store' : 'Homebrew'}.`)
    default:
      return no('Simple Manager can’t tell how it was installed, so it can’t replace it with a release file.')
  }
}

/** Why a package can't take release files: a repository also offers it (its package manager would update it too),
 * or that couldn't be checked. Null for anything that isn't a system package. */
export async function repoRefusal(a: InstalledApp, t: Target): Promise<string | null> {
  if (t.how !== 'packagekit') return null
  try {
    const r = await call<{ offered_by: string[] }>('packages.origin', { name: a.nativeId }, 2 * 60_000)
    return r.offered_by.length ? `A repository also offers it (${r.offered_by.slice(0, 3).join('; ')}), so its package manager keeps it up to date.` : null
  } catch (e) {
    return `Simple Manager couldn’t check whether a repository also offers it: ${(e as Error).message}`
  }
}

// --- Tracked apps (their own file, written only through the checks below; settings are writable by the page)

const FILE = () => userFile('github-apps.json')

function valid(x: unknown): x is GithubApp {
  const g = x as GithubApp
  return !!g && typeof g === 'object' && typeof g.repo === 'string' && REPO_RE.test(g.repo) && typeof g.appId === 'string' && g.appId.length < 4096 && typeof g.name === 'string' &&
    (g.channel === 'stable' || g.channel === 'beta') && (g.pattern === null || (typeof g.pattern === 'string' && g.pattern.length <= 200)) &&
    (g.version === null || (typeof g.version === 'string' && g.version.length <= 100))
}

export async function tracked(): Promise<GithubApp[]> {
  const all = await readJson<unknown>(FILE(), [])
  return Array.isArray(all) ? all.filter(valid) : []
}

async function save(apps: GithubApp[]): Promise<void> {
  await atomicWrite(FILE(), JSON.stringify(apps, null, 2))
}

// --- GitHub

const API = 'https://api.github.com/'
const cache = new Map<string, { etag: string | null; body: unknown[]; at: number; private?: boolean }>()

async function get(url: string, accept: string, limit: number): Promise<Response> {
  const r = await net.fetch(url, { headers: { Accept: accept, 'User-Agent': 'Simple-Manager', 'X-GitHub-Api-Version': '2022-11-28' }, credentials: 'omit', cache: 'no-store', redirect: 'follow' })
  const size = Number(r.headers.get('content-length') ?? 0)
  if (size > limit) throw new Error('GitHub sent more than expected.')
  return r
}

// --- Private projects: one GitHub token, kept with the system's secret storage, sent only to api.github.com and only
// for projects GitHub says don't exist without it

const TOKEN_FILE = () => userFile('github-token.bin')
const TOKEN_RE = /^(gh[pousr]_[A-Za-z0-9]{30,251}|github_pat_[A-Za-z0-9_]{20,251})$/

function storageProblem(): string | null {
  if (!safeStorage.isEncryptionAvailable()) return 'This system has no secret storage Simple Manager can use, so it won’t keep a token.'
  // Without a keyring Chromium "encrypts" with a fixed key: the token would be plain text on disk
  if (process.platform === 'linux' && ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()))
    return 'No keyring (such as GNOME Keyring or KWallet) is running, so the token would be kept as plain text. Simple Manager won’t keep it.'
  return null
}

async function token(): Promise<string | null> {
  const b = await fs.readFile(TOKEN_FILE()).catch(() => null)
  if (!b) return null
  try {
    const t = safeStorage.decryptString(b)
    return TOKEN_RE.test(t) ? t : null
  } catch {
    return null
  }
}

export async function tokenStatus(): Promise<GithubTokenStatus> {
  return { saved: (await token()) !== null, problem: storageProblem() }
}

/** Saves a token (or removes it, with null). Never logged, never returned. */
export async function setToken(t: unknown): Promise<Checked<GithubTokenStatus>> {
  if (t === null) await fs.rm(TOKEN_FILE(), { force: true })
  else {
    if (typeof t !== 'string' || !TOKEN_RE.test(t.trim())) return { ok: false, message: 'That isn’t a GitHub token: they start with github_pat_ or ghp_.' }
    const problem = storageProblem()
    if (problem) return { ok: false, message: problem }
    await atomicWrite(TOKEN_FILE(), safeStorage.encryptString(t.trim()))
  }
  activity.record('updates', t === null ? 'GitHub token removed' : 'GitHub token saved', 'ok')
  cache.clear()
  return { ok: true, value: await tokenStatus() }
}

/** A request with the token: to api.github.com only, and a redirect is handed back, never followed with it. */
function authed(url: string, tok: string, accept: string, limit: number): Promise<{ status: number; body: Buffer; location: string | null }> {
  if (new URL(url).origin !== 'https://api.github.com') throw new Error('The token is only sent to api.github.com.')
  return new Promise((resolve, reject) => {
    const req = net.request({ url, redirect: 'manual', credentials: 'omit', cache: 'no-store' })
    for (const [k, v] of Object.entries({ Authorization: `Bearer ${tok}`, Accept: accept, 'User-Agent': 'Simple-Manager', 'X-GitHub-Api-Version': '2022-11-28' })) req.setHeader(k, v)
    req.on('redirect', (_status, _method, location) => {
      req.abort()
      resolve({ status: 302, body: Buffer.alloc(0), location })
    })
    req.on('response', (res) => {
      const chunks: Buffer[] = []
      let n = 0
      res.on('data', (chunk) => {
        n += chunk.length
        if (n > limit) {
          req.abort()
          reject(new Error('GitHub sent more than expected.'))
        } else chunks.push(chunk)
      })
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks), location: null }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end()
  })
}

/** A release file: as is for public projects; for private ones through the API with the token (the asset id from the
 * release list, never a URL from it), then the short-lived link GitHub redirects to, without the token. */
async function fetchFile(repo: string, url: string, limit: number): Promise<Response> {
  const c = cache.get(repo)
  if (!c?.private) return get(url, 'application/octet-stream', limit)
  const tok = await token()
  if (!tok) throw new Error('The GitHub token was removed. Add it again under GitHub apps.')
  const a = c.body.flatMap((r) => (r as { assets?: { id?: unknown; browser_download_url?: unknown }[] }).assets ?? []).find((x) => x.browser_download_url === url)
  if (!a || typeof a.id !== 'number' || !Number.isSafeInteger(a.id)) throw new Error('That file isn’t in the release list.')
  const r = await authed(`${API}repos/${repo}/releases/assets/${a.id}`, tok, 'application/octet-stream', 0).catch((e: Error) => {
    throw new Error(e.message === 'GitHub sent more than expected.' ? 'GitHub sent the file itself instead of a download link, which Simple Manager doesn’t take with your token.' : e.message)
  })
  if (!r.location?.startsWith('https://')) throw new Error(`GitHub didn’t give a download link (${r.status}).`)
  return get(r.location, 'application/octet-stream', limit)
}

async function releases(repo: string): Promise<unknown[]> {
  const c = cache.get(repo)
  if (c && Date.now() - c.at < 10 * 60_000) return c.body
  if (c?.private) return privateReleases(repo)
  const r = await net.fetch(`${API}repos/${repo}/releases?per_page=30`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Simple-Manager', 'X-GitHub-Api-Version': '2022-11-28', ...(c?.etag ? { 'If-None-Match': c.etag } : {}) },
    credentials: 'omit',
    cache: 'no-store'
  })
  if (r.status === 304 && c) {
    c.at = Date.now()
    return c.body
  }
  if (r.status === 404) return privateReleases(repo)
  if ((r.status === 403 || r.status === 429) && r.headers.get('x-ratelimit-remaining') === '0') {
    const reset = Number(r.headers.get('x-ratelimit-reset') ?? 0) * 1000
    throw new Error(`GitHub allows 60 requests an hour without signing in, and they are used up${reset ? ` until ${new Date(reset).toLocaleTimeString()}` : ''}.`)
  }
  if (!r.ok) throw new Error(`GitHub answered ${r.status} for github.com/${repo}.`)
  const text = await r.text()
  if (text.length > 20 * 1024 * 1024) throw new Error('GitHub sent more than expected.')
  const body = JSON.parse(text) as unknown
  if (!Array.isArray(body)) throw new Error('GitHub’s answer was not a list of releases.')
  cache.set(repo, { etag: r.headers.get('etag'), body, at: Date.now() })
  return body
}

/** The tag in the address github.com sends you to for a project's latest release, or null. */
export function latestTag(repo: string, location: string | null): string | null {
  const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/tag\/([^/?#]+)$/.exec(location ?? '')
  try {
    return m && m[1].toLowerCase() === repo.toLowerCase() ? decodeURIComponent(m[2]) : null
  } catch {
    return null
  }
}
/** Asks github.com where the latest release is, which doesn't count against the API's 60 requests an hour. Null when
 * it doesn't say (no release, private or renamed project, no network): the API is asked instead. */
function latest(repo: string): Promise<string | null> {
  return new Promise((resolve) => {
    const req = net.request({ method: 'HEAD', url: `https://github.com/${repo}/releases/latest`, redirect: 'manual', credentials: 'omit', cache: 'no-store' })
    const done = (tag: string | null) => (clearTimeout(slow), resolve(tag))
    const slow = setTimeout(() => (req.abort(), resolve(null)), 15_000)
    req.setHeader('User-Agent', 'Simple-Manager')
    req.on('redirect', (_status, _method, location) => (req.abort(), done(latestTag(repo, location))))
    req.on('response', (res) => (res.on('data', () => {}), done(null)))
    req.on('error', () => done(null))
    req.end()
  })
}
export const sameVersion = (tag: string, installed: string) => tag.replace(/^v/i, '') === installed.replace(/^v/i, '')

async function privateReleases(repo: string): Promise<unknown[]> {
  const tok = await token()
  if (!tok) throw new Error(`github.com/${repo} doesn’t exist, or is private. For a private project, add a GitHub token under GitHub apps.`)
  const r = await authed(`${API}repos/${repo}/releases?per_page=30`, tok, 'application/vnd.github+json', 20 * 1024 * 1024)
  if (r.status === 404) throw new Error(`github.com/${repo} doesn’t exist, or your GitHub token can’t read it.`)
  if (r.status === 401) throw new Error('GitHub didn’t accept your token: it may have expired. Add a new one under GitHub apps.')
  if (r.status !== 200) throw new Error(`GitHub answered ${r.status} for github.com/${repo}.`)
  const body = JSON.parse(r.body.toString('utf8')) as unknown
  if (!Array.isArray(body)) throw new Error('GitHub’s answer was not a list of releases.')
  cache.set(repo, { etag: null, body, at: Date.now(), private: true })
  return body
}

export interface Choice {
  tag: string
  prerelease: boolean
  published_at: string | null
  html_url: string | null
  body: string | null
  asset: { name: string; url: string; size: number | null; sha256: string; sums_url: string | null; detail: string; format: string }
  order: 'newer' | 'same' | 'older' | null
  alike: string[]
}

async function native<T>(cmd: 'github' | 'verify', input: unknown): Promise<T> {
  const r = await run(nativePath(), [cmd], { input: JSON.stringify(input), timeoutMs: 60_000 })
  if (r.code !== 0) throw new Error((r.stderr || 'sm-native failed').trim().slice(0, 500))
  return JSON.parse(r.stdout) as T
}

type PickOpts = { channel: 'stable' | 'beta'; pattern: string | null; format: string | null; installed: string | null }
/** Simple Setup's choice of file for this system from GitHub-shaped releases, and how its version compares. */
export const pick = (releases: unknown[], opts: PickOpts): Promise<Choice> =>
  native<Choice>('github', { releases, prerelease: opts.channel === 'beta', rules: opts.pattern ? [opts.pattern] : [], format: opts.format, installed: opts.installed })

export async function choose(repo: string, opts: PickOpts): Promise<Choice> {
  const c = await pick(await releases(repo), opts)
  if (!/^https:\/\/github\.com\//.test(c.asset.url) || (c.asset.sums_url && !/^https:\/\/github\.com\//.test(c.asset.sums_url))) throw new Error('The release file is not on github.com.')
  return c
}

const signerOf = (repo: string): Signer | undefined => SIGNERS[repo.toLowerCase()]
export const signerName = (repo: string): string | null => signerOf(repo)?.name ?? null

async function bytes(repo: string, url: string, limit: number): Promise<Buffer> {
  if (!/^https:\/\/github\.com\//.test(url)) throw new Error('The release file is not on github.com.')
  const r = await fetchFile(repo, url, limit)
  const b = r.ok ? Buffer.from(await r.arrayBuffer()) : null
  if (!b || b.length > limit) throw new Error(`Couldn’t download ${url.split('/').pop()} (${r.status}).`)
  return b
}

/** A pinned project's file: only through its signed checksum list, and only if the signed file name carries the
 * release's version (the tag isn't signed: an old signed release re-tagged as newer is refused). */
async function signedChecksum(repo: string, s: Signer, c: Choice): Promise<{ sha256: string; by: string }> {
  const version = c.tag.replace(/^v/i, '')
  const { sums: sumsName, sig: sigName } = s.files(version)
  const rel = (await releases(repo)).find((r) => (r as { tag_name?: unknown }).tag_name === c.tag) as { assets?: { name: string; browser_download_url: string }[] } | undefined
  const url = (n: string) => rel?.assets?.find((a) => a.name === n)?.browser_download_url
  const sumsUrl = url(sumsName), sigUrl = url(sigName)
  if (!sumsUrl || !sigUrl) throw new Error(`The ${c.tag} release has no signed checksum list (${sumsName} and ${sigName}), so it isn’t used.`)
  const [sums, sig] = await Promise.all([bytes(repo, sumsUrl, 1024 * 1024), bytes(repo, sigUrl, 64 * 1024)])
  if (!signed(s, sums, sig)) throw new Error(`The ${c.tag} checksum list isn’t signed with ${s.name}’s key, so the release isn’t used.`)
  const sha = listed(sums, c.asset.name)
  if (!sha) throw new Error(`${s.name}’s signed checksum list doesn’t name ${c.asset.name}, so it isn’t used.`)
  const digest = c.asset.sha256.replace(/^sha256:/, '').toLowerCase()
  if (digest && digest !== sha) throw new Error(`GitHub’s digest and ${s.name}’s signed checksum list disagree about ${c.asset.name}; it isn’t used.`)
  if (!versionIn(c.asset.name, version)) throw new Error(`${c.asset.name} isn’t a file of version ${version}, so it isn’t used.`)
  return { sha256: sha, by: `${s.name}’s signed checksum list` }
}

/** Where the version appears in the file name as a whole version (1.4 is not in 1.4.0 or 11.4), or -1. */
function versionAt(name: string, version: string): number {
  const v = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return name.search(new RegExp(`(?<![0-9.])${v}(?![0-9]|\\.[0-9])`))
}
export const versionIn = (name: string, version: string): boolean => versionAt(name, version) >= 0

/** An AppImage release file is the installed app's own: the same file name, or the same name before the version.
 * One release can hold several apps (Simple Vault and Simple Vault Reader), all validly signed. */
export function sameApp(asset: string, oldFile: string, appName: string, version: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const at = versionAt(asset, version)
  // app-v1.2.0; a Tauri app's release files start with the platform (linux-x86_64-Simple.Connect_0.1.1_amd64.AppImage)
  return asset === oldFile || (at > 0 && norm(asset.slice(0, at)).replace(/(^|-)v$/, '').replace(/^(linux|darwin|windows)-(x86-64|aarch64|armv7|i686)-/, '') === norm(appName))
}

/** The SHA-256 to trust: a pinned project's signed checksum list; otherwise GitHub's digest and/or the release's
 * checksum list (they must agree). */
export async function checksum(repo: string, c: Choice): Promise<{ sha256: string; by: string }> {
  const s = signerOf(repo)
  if (s?.format === 'tauri') return tauriChecked(repo, s, c)
  if (s) return signedChecksum(repo, s, c)
  let list: string | null = null
  if (c.asset.sums_url) {
    const r = await fetchFile(repo, c.asset.sums_url, 1024 * 1024)
    if (!r.ok) throw new Error(`Couldn’t download the release’s checksum list (${r.status}).`)
    list = await r.text()
  }
  return native('verify', { name: c.asset.name, digest: c.asset.sha256 || null, list })
}

export const downloads = () => path.join(app.getPath('userData'), 'downloads')
const downloadPath = (name: string, sha256: string) => path.join(downloads(), `${sha256.slice(0, 16)}-${name.replace(/[^A-Za-z0-9._+-]/g, '_').replace(/^\.+/, '_')}`)

/** A Tauri app's release file, downloaded and kept only if its own signature (`<file>.sig`) holds with the pinned key
 * and signs this file of this version (its trusted comment names both, so an old release re-tagged is refused). The
 * SHA-256 of the kept file is what is trusted from then on: download() finds it, and it is checked again before
 * installing, as for the other Suite apps. */
async function tauriChecked(repo: string, s: Signer, c: Choice): Promise<{ sha256: string; by: string }> {
  const version = c.tag.replace(/^v/i, '')
  const rel = (await releases(repo)).find((r) => (r as { tag_name?: unknown }).tag_name === c.tag) as { assets?: { name: string; browser_download_url: string }[] } | undefined
  const sigUrl = rel?.assets?.find((a) => a.name === `${c.asset.name}.sig`)?.browser_download_url
  if (!sigUrl) throw new Error(`The ${c.tag} release has no signature for ${c.asset.name}, so it isn’t used.`)
  const sig = await bytes(repo, sigUrl, 64 * 1024)
  if (!/^https:\/\/github\.com\//.test(c.asset.url)) throw new Error('The release file is not on github.com.')
  const part = path.join(downloads(), `${process.pid}-${Date.now()}.part`)
  const got = await saveDownload(await fetchFile(repo, c.asset.url, 4 * 1024 ** 3), c.asset.name, c.asset.size, part)
  try {
    const { blake2b } = await call<{ blake2b: string }>('files.blake2b', { path: part }, 10 * 60_000)
    const fields = tauriSigned(s, Buffer.from(blake2b, 'hex'), sig)
    if (!fields) throw new Error(`${c.asset.name} isn’t signed with ${s.name}’s update key, so it was deleted and not used.`)
    const dots = (n: string) => n.replace(/\s/g, '.')
    const file = fields.file ?? ''
    if (!versionIn(file, version) || (fields.version && fields.version !== version) || !dots(c.asset.name).endsWith(dots(file)))
      throw new Error(`${c.asset.name}’s signature is for ${file || 'another file'}${fields.version ? ` (version ${fields.version})` : ''}, not this file of version ${version}, so it isn’t used.`)
    const digest = c.asset.sha256.replace(/^sha256:/, '').toLowerCase()
    if (digest && digest !== got.sha256) throw new Error(`GitHub’s digest of ${c.asset.name} doesn’t match the file downloaded, so it isn’t used.`)
    await fs.rename(part, downloadPath(c.asset.name, got.sha256))
  } catch (e) {
    await fs.rm(part, { force: true })
    throw e
  }
  return { sha256: got.sha256, by: `${s.name}’s update signature` }
}

export async function sha256Of(file: string): Promise<string> {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer)
  return h.digest('hex')
}

/** Downloads a release file into Simple Manager's own folder and keeps it only if its SHA-256 matches. */
export async function download(repo: string, c: Choice, sha256: string): Promise<string> {
  await fs.mkdir(downloads(), { recursive: true, mode: 0o700 })
  const dest = downloadPath(c.asset.name, sha256)
  if (await sha256Of(dest).then((s) => s === sha256, () => false)) return dest
  const r = await fetchFile(repo, c.asset.url, 4 * 1024 ** 3)
  const part = `${dest}.part`
  const got = await saveDownload(r, c.asset.name, c.asset.size, part)
  if (got.sha256 !== sha256) {
    await fs.rm(part, { force: true })
    throw new Error(`${c.asset.name} doesn’t match its published checksum, so it was deleted and not used.`)
  }
  await fs.rename(part, dest)
  return dest
}

/** Streams a download into `part`, no bigger than its publisher said, and hashes it; the caller decides whether it is
 * the right file (and deletes it if not). */
export async function saveDownload(r: Response, name: string, size: number | null, part: string): Promise<{ sha256: string; sha512: string }> {
  if (!r.ok || !r.body) throw new Error(`Couldn’t download ${name} (${r.status}).`)
  await fs.mkdir(path.dirname(part), { recursive: true, mode: 0o700 })
  const h = createHash('sha256')
  const h512 = createHash('sha512')
  const out = await fs.open(part, 'w', 0o600)
  let n = 0
  try {
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
      n += chunk.length
      if (size && n > size) throw new Error(`${name} is bigger than its publisher says it is.`)
      h.update(chunk)
      h512.update(chunk)
      await out.write(chunk)
    }
  } catch (e) {
    await out.close()
    await fs.rm(part, { force: true })
    throw e
  }
  await out.close()
  return { sha256: h.digest('hex'), sha512: h512.digest('base64') }
}

// --- The update list

export interface Found {
  app: InstalledApp
  /** The GitHub project, or a custom source's feed address. */
  repo: string
  choice: Choice
  target: Target
  pattern: string | null
  /** Found from the package's own details (its project page), not a Suite app or one you added. */
  detected?: boolean
  /** A custom source (custom.ts): it downloads and checks the file itself, and keeps following the app. */
  custom?: { by: string; fetch: () => Promise<{ file: string; sha256: string }>; follow: (a: InstalledApp, dest: string, tag: string) => Promise<void> }
}
const found = new Map<string, Found>()
/** Custom sources' updates, planned and installed like GitHub ones. */
export function offer(id: string | null, f?: Found): void {
  if (id && f) found.set(id, f)
  else for (const [k, v] of found) if (v.custom) found.delete(k) // offer(null): forget them before checking again
}

const mb = (n: number | null) => (n === null ? null : `${(n / 1e6).toFixed(1)} MB`)

/** The apps to check on GitHub: the ones you added, Suite apps, and apps whose package names a GitHub project. */
export function candidates(apps: InstalledApp[], mine: GithubApp[]) {
  const wanted: { a: InstalledApp; g: Pick<GithubApp, 'repo' | 'channel' | 'pattern' | 'version'>; detected?: boolean }[] = []
  const problems: string[] = []
  for (const g of mine) {
    const a = apps.find((x) => x.id === g.appId)
    if (a) wanted.push({ a, g })
    else problems.push(`${g.name} (github.com/${g.repo}): it isn’t on this computer any more, or was moved. Remove it under GitHub apps and add it again.`)
  }
  for (const a of apps) {
    if (wanted.some((w) => w.a.id === a.id)) continue
    const repo = suiteRepo(a)
    if (repo && (a.source === 'app_image' || a.nativeId === SUITE[repo])) wanted.push({ a, g: { repo, channel: 'stable', pattern: null, version: null } })
    // Any other app installed from a release file whose package names its GitHub project: an rpm dnf says came from a
    // file (target() refuses the rest), or an AppImage. Not a deb: apt doesn't record that, and asking it for every
    // package with a GitHub homepage would be slow.
    else if (a.github && REPO_RE.test(a.github) && (a.source === 'rpm' || a.source === 'app_image')) wanted.push({ a, g: { repo: a.github, channel: 'stable', pattern: null, version: null }, detected: true })
  }
  return { wanted, problems }
}

/** Updates for apps on GitHub (candidates), and what was found for each app looked at, up to date or not. */
export async function items(apps: InstalledApp[], fresh = false): Promise<{ items: UpdateItem[]; problems: string[]; status: GithubStatus[] }> {
  if (fresh) for (const c of cache.values()) c.at = 0 // Check again asks GitHub again (each counts against the 60 an hour)
  const mine = await tracked()
  const { wanted, problems } = candidates(apps, mine)
  const out: UpdateItem[] = []
  const status: GithubStatus[] = mine.filter((g) => !wanted.some((w) => w.a.id === g.appId)).map((g) => ({ appId: g.appId, name: g.name, repo: g.repo, installed: null, latest: null, state: 'failed', why: 'It isn’t on this computer any more, or was moved.', added: true, signed: false }))
  // Stable releases without a file pattern, not known to be private: all asked at once
  const quick = new Map(await Promise.all(wanted.filter(({ a, g }) => g.channel === 'stable' && !g.pattern && !cache.get(g.repo)?.private && !target(a).refused).map(async ({ g }) => [g.repo, await latest(g.repo)] as const)))
  for (const [k, v] of found) if (!v.custom) found.delete(k)
  for (const { a, g, detected } of wanted) {
    const t = target(a)
    const installed = g.version ?? (a.version ? upstreamVersion(a.version, a.source) : null)
    const row: GithubStatus = { appId: a.id, name: a.name, repo: g.repo, installed, latest: null, state: 'failed', why: null, added: mine.some((m) => m.appId === a.id), signed: !!signerOf(g.repo) }
    if (t.refused) {
      // A repository's package that only names its GitHub page isn't a GitHub app: not worth a line
      if (!detected || a.nativeId === 'simple-manager') status.push({ ...row, state: 'elsewhere', why: t.refused })
      continue
    }
    status.push(row)
    const refusal = await repoRefusal(a, t)
    if (refusal) {
      problems.push(`${a.name}: ${refusal}`)
      row.why = refusal
      if (/also offers it/.test(refusal)) row.state = 'elsewhere'
      continue
    }
    const newest = quick.get(g.repo)
    if (installed && newest && sameVersion(newest, installed)) {
      row.latest = newest
      row.state = 'current'
      continue
    }
    if (!installed) {
      row.why = 'Its installed version isn’t known.'
      problems.push(`${a.name}: its installed version is unknown. Set it under GitHub apps to get updates.`)
      continue
    }
    try {
      const c = await choose(g.repo, { channel: g.channel, pattern: g.pattern, format: t.format, installed })
      row.latest = c.tag
      if (c.order !== 'newer') {
        row.state = c.order ? 'current' : 'failed'
        if (!c.order) row.why = 'Its version can’t be compared with the release’s.'
        continue
      }
      // A file pattern replaces the format rule: the file must still be what the app is installed as.
      if (t.format && c.asset.format !== t.format) throw new Error(`The release file ${c.asset.name} isn’t ${t.format === 'appimage' ? 'an AppImage' : `a .${t.format} package`}, which is how this app is installed. Change the file pattern.`)
      const id = `github:${g.repo}:${a.id}@${c.tag}`
      found.set(id, { app: a, repo: g.repo, choice: c, target: t, pattern: g.pattern, detected })
      row.state = 'update'
      out.push({
        id,
        key: `github:${g.repo}:${a.id}`,
        source: 'github',
        name: a.name,
        kind: 'app',
        installed,
        available: c.tag,
        origin: `github.com/${g.repo}`,
        security: 'unknown',
        restart: 'app',
        notes: c.body ?? '',
        issued: c.published_at,
        size: mb(c.asset.size),
        links: c.html_url ? [c.html_url] : [],
        trust: signerOf(g.repo) ? 'signed' : 'digest',
        blocked: !signerOf(g.repo) && !c.asset.sha256 && !c.asset.sums_url ? `The project publishes no checksum for ${c.asset.name}, so Simple Manager can’t check it.` : t.how ? null : 'Simple Manager can’t install release files on this system yet. Get it from the release page.',
        skipped: false,
        experimental: process.platform !== 'linux'
      })
    } catch (e) {
      problems.push(`${a.name} (github.com/${g.repo}): ${(e as Error).message}`)
      row.why = (e as Error).message
    }
  }
  return { items: out, problems, status: status.sort((x, y) => x.name.localeCompare(y.name)) }
}

// --- Plans and installing

export interface Step { item: UpdateItem; found: Found; file: string; sha256: string; expect?: string[]; dest?: string }

/** Downloads and checks each file, then asks PackageKit what installing it would do (or where an AppImage goes). */
export async function plan(chosen: UpdateItem[], group: UpdatePlanGroup): Promise<Step[]> {
  const steps: Step[] = []
  for (const item of chosen) {
    const f = found.get(item.id)
    if (!f) {
      group.blocked.push(`${item.name}: check again first.`)
      continue
    }
    try {
      const { sha256, by, file } = f.custom ? { ...(await f.custom.fetch()), by: f.custom.by } : await checksum(f.repo, f.choice).then(async (k) => ({ ...k, file: await download(f.repo, f.choice, k.sha256) }))
      group.notes.push(`${item.name}: ${f.choice.asset.name}, downloaded and checked against ${by}.`)
      if (f.detected) group.notes.push(`${item.name}: its project, github.com/${f.repo}, was found from the package’s own details. Only a file with the same package name is installed.`)
      if (f.target.note) group.notes.push(`${item.name}: ${f.target.note}`)
      if (f.target.how === 'packagekit') {
        group.needsPassword = true
        group.notes.push(`${item.name}: the package’s own install scripts run as administrator, as with any package.`)
        steps.push({ item, found: f, file, sha256, expect: [] })
      } else if (f.target.how === 'appimage') {
        const old = f.app.path!
        // A file pattern you set is your choice of file; without one the names must agree
        if (!f.pattern && !sameApp(f.choice.asset.name, path.basename(old), f.app.name, f.choice.tag.replace(/^v/i, ''))) throw new Error(`${f.choice.asset.name} doesn’t look like the same app as ${path.basename(old)}, so it won’t replace it. If it is, remove it and add it again with a file pattern that picks its files.`)
        const dest = path.join(path.dirname(old), f.choice.asset.name)
        if (path.basename(dest) !== f.choice.asset.name || /[/\\]/.test(f.choice.asset.name)) throw new Error('The release file’s name can’t be used as a file name.')
        await fs.access(path.dirname(old), fs.constants.W_OK).catch(() => {
          throw new Error(`You can’t write to ${path.dirname(old)}.`)
        })
        if (dest !== old && (await fs.lstat(dest).then(() => true, () => false))) throw new Error(`${dest} already exists; Simple Manager won’t overwrite it.`)
        if (dest !== old) group.notes.push(`${item.name}: ${path.basename(old)} is replaced by ${f.choice.asset.name} and moved to the Trash. Shortcuts that point to the old file need updating.`)
        steps.push({ item, found: f, file, sha256, dest })
      } else group.blocked.push(`${item.name}: ${item.blocked}`)
    } catch (e) {
      group.blocked.push(`${item.name}: ${(e as Error).message}`)
    }
  }
  // All package files go in one PackageKit transaction: an unsigned file asks for the administrator password every
  // time, so one transaction means one prompt for all of them.
  const pk = steps.filter((s) => s.expect)
  if (pk.length) {
    try {
      const r = await call<{ plan: Record<string, unknown>[]; blocked: unknown }>('packages.plan_files', { files: pk.map((s) => ({ path: s.file, name: s.found.app.nativeId })) }, 10 * 60_000)
      const str = (v: unknown) => (typeof v === 'string' ? v : '')
      group.packages.push(...(r.plan ?? []).filter((p) => !(p.role === 'selected')).map((p) => ({ name: str(p.name), version: str(p.version), arch: str(p.arch), repo: str(p.repo), action: (p.action === 'remove' || p.action === 'install' ? p.action : 'update') as UpdatePlanPackage['action'], role: 'other' as const })))
      for (const b of Array.isArray(r.blocked) ? r.blocked : []) group.blocked.push(String(b))
      const expect = (r.plan ?? []).map((p) => str(p.id))
      for (const s of pk) s.expect = expect
      if (pk.length > 1) group.notes.push('These packages are installed together, so your system asks for the administrator password once.')
    } catch (e) {
      group.blocked.push((e as Error).message)
    }
  }
  return steps
}

/** Installs each checked file; null only when every one is proven installed (PackageKit's installed version; the
 * AppImage's checksum in place). */
export async function install(steps: Step[]): Promise<string | null> {
  const problems: string[] = []
  const why = (e: unknown) => (e instanceof SidecarError && e.code === 'not-authorized' ? 'the administrator password was not given.' : (e as Error).message)
  // Package files: one transaction, one password prompt (see plan)
  const pk = steps.filter((s) => s.expect)
  const done = new Set<Step>()
  if (pk.length) {
    try {
      for (const s of pk) if ((await sha256Of(s.file)) !== s.sha256) throw new Error(`${s.item.name}: the downloaded file changed after it was checked.`)
      const r = await packageDb(() => call<{ updated: Record<string, boolean>; error: string | null }>('packages.install_files', { files: pk.map((s) => ({ path: s.file, name: s.found.app.nativeId })), expect: pk[0].expect }, 4 * 60 * 60_000))
      for (const s of pk) {
        if (r.updated?.[s.found.app.nativeId!] === true) done.add(s)
        else problems.push(`${s.item.name}: ${r.error ?? 'not installed.'}`)
      }
    } catch (e) {
      problems.push(pk.length === 1 ? `${pk[0].item.name}: ${why(e)}` : why(e))
    }
    for (const s of pk) {
      if (done.has(s)) cache.delete(s.found.repo) // the check that follows reads the releases again
      await fs.rm(s.file, { force: true })
    }
  }
  for (const s of steps) {
    if (s.expect) continue
    try {
      if ((await sha256Of(s.file)) !== s.sha256) throw new Error('The downloaded file changed after it was checked.')
      if (s.dest) {
        const old = s.found.app.path!
        const tmp = path.join(path.dirname(s.dest), `.${path.basename(s.dest)}.sm-new`)
        await fs.copyFile(s.file, tmp)
        await fs.chmod(tmp, 0o755)
        await fs.rename(tmp, s.dest)
        if ((await sha256Of(s.dest)) !== s.sha256) throw new Error(`${s.dest} isn’t the checked file.`)
        await (s.found.custom?.follow ?? follow)(s.found.app, s.dest, s.found.choice.tag)
        if (s.dest !== old) await toTrash(old)
        await appimage.moved(old, s.dest)
      }
      cache.delete(s.found.repo) // the check that follows reads the releases again
      await fs.rm(s.file, { force: true })
    } catch (e) {
      problems.push(`${s.item.name}: ${why(e)}`)
    }
  }
  return problems.length ? problems.join(' ') : null
}

/** Keeps tracking an AppImage after its update gave it a new file name (its id ends with its path); a version the
 * user typed becomes the new one. */
export function movedId(id: string, oldPath: string, newPath: string): string | null {
  return id.endsWith(oldPath) ? id.slice(0, id.length - oldPath.length) + newPath : null
}

async function follow(a: InstalledApp, dest: string, tag: string): Promise<void> {
  const apps = await tracked()
  const g = apps.find((x) => x.appId === a.id)
  const id = movedId(a.id, a.path ?? '', dest)
  if (!g || !id) return
  g.appId = id
  if (g.version) g.version = tag
  await save(apps)
}

// --- Adding and removing apps (the GitHub apps dialog)

const eligible = (a: InstalledApp) => !target(a).refused

export async function lookup(input: unknown): Promise<Checked<GithubLookup>> {
  const q = (input ?? {}) as Record<string, unknown>
  const repo = typeof q.repo === 'string' ? parseRepo(q.repo) : null
  if (!repo) return { ok: false, message: 'Enter a GitHub project, such as https://github.com/owner/name.' }
  const channel = q.channel === 'beta' ? 'beta' : 'stable'
  const pattern = typeof q.pattern === 'string' && q.pattern.trim() ? q.pattern.trim().slice(0, 200) : null
  const inv = await inventory()
  const apps = inv.ok ? inv.value.apps.filter(eligible) : []
  const candidates = apps
    .filter((a) => a.github === repo)
    .concat(apps.filter((a) => a.github !== repo))
    .map((a) => ({ id: a.id, name: a.name, source: a.source, version: a.version, matches: a.github === repo }))
  const chosen = apps.find((a) => a.id === q.appId) ?? apps.find((a) => a.github === repo) ?? null
  const t = chosen ? target(chosen) : null
  const refusal = chosen && t ? await repoRefusal(chosen, t) : null
  const version = typeof q.version === 'string' && q.version.trim() ? q.version.trim() : chosen?.version ? upstreamVersion(chosen.version, chosen.source) : null
  try {
    if (refusal) throw new Error(refusal)
    const c = await choose(repo, { channel, pattern, format: t?.format ?? null, installed: version })
    if (t?.format && c.asset.format !== t.format) throw new Error(`${c.asset.name} isn’t ${t.format === 'appimage' ? 'an AppImage' : `a .${t.format} package`}, which is how ${chosen!.name} is installed. Change the file pattern.`)
    const signer = signerOf(repo)
    const sums = signer ? `${signer.name}’s signed checksum list, when updating` : c.asset.sha256 ? 'GitHub’s digest' + (c.asset.sums_url ? ' (and the release’s checksum list, when updating)' : '') : c.asset.sums_url ? 'the release’s checksum list' : null
    return { ok: true, value: { repo, appId: chosen?.id ?? null, candidates, release: c.tag, prerelease: c.prerelease, file: c.asset.name, detail: c.asset.detail, alike: c.alike ?? [], checksum: sums, installed: version, order: c.order, how: t?.how ?? null } }
  } catch (e) {
    return { ok: true, value: { repo, appId: chosen?.id ?? null, candidates, release: null, prerelease: false, file: null, detail: (e as Error).message, alike: [], checksum: null, installed: version, order: null, how: t?.how ?? null } }
  }
}

export async function add(input: unknown): Promise<Checked<GithubApp[]>> {
  const q = (input ?? {}) as Record<string, unknown>
  const repo = typeof q.repo === 'string' ? parseRepo(q.repo) : null
  const inv = await inventory()
  const a = inv.ok ? inv.value.apps.find((x) => x.id === q.appId) : undefined
  if (!repo || !a || !eligible(a)) return { ok: false, message: 'Choose a GitHub project and an installed app it updates.' }
  const refusal = await repoRefusal(a, target(a))
  if (refusal) return { ok: false, message: `${a.name}: ${refusal}` }
  const g: GithubApp = {
    repo,
    appId: a.id,
    name: a.name,
    channel: q.channel === 'beta' ? 'beta' : 'stable',
    pattern: typeof q.pattern === 'string' && q.pattern.trim() ? q.pattern.trim() : null,
    version: typeof q.version === 'string' && q.version.trim() && !a.version ? q.version.trim() : null
  }
  if (!valid(g)) return { ok: false, message: 'Those settings can’t be saved.' }
  const apps = (await tracked()).filter((x) => x.appId !== a.id)
  await save([...apps, g])
  return { ok: true, value: [...apps, g] }
}

/** Tracks an app just installed from a GitHub project (the install wizard), so its updates are checked. */
export async function track(g: GithubApp): Promise<void> {
  if (!valid(g)) return
  await save([...(await tracked()).filter((x) => x.appId !== g.appId), g])
}

export async function remove(appId: unknown): Promise<Checked<GithubApp[]>> {
  const apps = (await tracked()).filter((x) => x.appId !== appId)
  await save(apps)
  return { ok: true, value: apps }
}
