// Custom update sources (spec §9): an installed app and its publisher's update feed, declared and never scripted.
// - electron: electron-builder's latest-linux.yml. The file's SHA-512 comes from the same server as the file, so it is
//   as trustworthy as that server (as GitHub's digests are as trustworthy as GitHub).
// - signed: a JSON manifest {version, files: [{url, sha256, size?}], notes?, page?} with a detached signature next to
//   it (.minisig for a minisign key, .sig for a raw Ed25519 key) by the publisher's key, which the user enters. The
//   version is inside what is signed, so an old manifest replayed is only an old version.
// - page: no feed; the publisher's page, to check by hand.
// How it installs is never part of the source: it follows how the app is installed (github.ts target(): an AppImage is
// replaced by the same app, a package is updated as the same package), planned and installed by github.ts.
import { net } from 'electron'
import { load } from 'js-yaml'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { Checked, CustomSource, InstalledApp, UpdateItem } from '../shared/ipc-types'
import { inventory } from './apps'
import * as github from './github'
import { signed, type Signer } from './signatures'
import { atomicWrite, readJson, userFile } from './store'

const FILE = () => userFile('custom-sources.json')
const https = (u: string) => {
  try {
    return new URL(u).protocol === 'https:'
  } catch {
    return false
  }
}
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._+~-]{0,200}$/

/** A public key as entered: minisign (its .pub file, or the RW… line), or a raw Ed25519 key in base64. */
export function parseKey(text: string): { format: 'minisign' | 'ed25519'; key: string; sig: string } | null {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => /^RW[A-Za-z0-9+/]{54}$/.test(l))
  if (line && Buffer.from(line, 'base64').length === 42) return { format: 'minisign', key: line, sig: '.minisig' }
  const t = text.trim()
  if (/^[A-Za-z0-9+/]{43}=$/.test(t) && Buffer.from(t, 'base64').length === 32) return { format: 'ed25519', key: t, sig: '.sig' }
  return null
}

function valid(x: unknown): x is CustomSource {
  const s = x as CustomSource
  return (
    !!s &&
    typeof s.appId === 'string' &&
    typeof s.name === 'string' &&
    (s.kind === 'electron' || s.kind === 'signed' || s.kind === 'page') &&
    typeof s.url === 'string' &&
    https(s.url) &&
    (s.kind !== 'signed' || (typeof s.key === 'string' && !!parseKey(s.key))) &&
    (s.pattern === null || typeof s.pattern === 'string') &&
    (s.version === null || typeof s.version === 'string')
  )
}
export async function sources(): Promise<CustomSource[]> {
  const v = await readJson<unknown>(FILE(), [])
  return Array.isArray(v) ? v.filter(valid) : []
}
const store = (s: CustomSource[]) => atomicWrite(FILE(), JSON.stringify(s, null, 2))

/** GET over https only, with no cookies and no token. Each redirect is checked before it is followed: net.fetch's
 * Response keeps the first address as its url, and it refuses manual redirects outright. */
export function get(url: string): Promise<Response> {
  if (!https(url)) return Promise.reject(new Error(`${url} isn’t an https address.`))
  return new Promise((resolve, reject) => {
    const req = net.request({ url, redirect: 'manual', credentials: 'omit', cache: 'no-store' })
    req.setHeader('User-Agent', 'Simple-Manager')
    let hops = 0
    req.on('redirect', (_status, _method, to) => {
      if (https(to) && ++hops <= 5) return req.followRedirect()
      req.abort()
      reject(new Error(https(to) ? `${url} redirected too many times.` : `${url} sent Simple Manager away from https.`))
    })
    // Electron's IncomingMessage is a Node stream: as a web stream it keeps backpressure for large files
    req.on('response', (res) => resolve(new Response(Readable.toWeb(res as unknown as Readable) as ReadableStream<Uint8Array>, { status: res.statusCode })))
    req.on('error', reject)
    req.end()
  })
}

/** Reads at most `limit` bytes. */
async function fetchBytes(url: string, limit: number): Promise<Buffer> {
  const r = await get(url)
  if (!r.ok || !r.body) throw new Error(`${new URL(url).host} answered ${r.status} for ${url}.`)
  const parts: Buffer[] = []
  let n = 0
  for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
    n += chunk.length
    if (n > limit) throw new Error(`${url} is bigger than an update feed should be.`)
    parts.push(Buffer.from(chunk))
  }
  return Buffer.concat(parts)
}

export interface Feed {
  version: string
  files: { name: string; url: string; size: number | null; sha256: string | null; sha512: string | null }[]
  notes: string
  date: string | null
  page: string | null
}
function file(base: string, url: unknown, size: unknown, sha: { sha256?: unknown; sha512?: unknown }): Feed['files'][number] {
  if (typeof url !== 'string') throw new Error('A file in the feed has no address.')
  const u = new URL(url, base).toString()
  if (!https(u)) throw new Error(`${u} isn’t an https address.`)
  const name = decodeURIComponent(new URL(u).pathname.split('/').pop() ?? '')
  if (!SAFE_NAME.test(name)) throw new Error(`The feed names a file Simple Manager won’t save (${name.slice(0, 80)}).`)
  const sha256 = typeof sha.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(sha.sha256) ? sha.sha256.toLowerCase() : null
  const sha512 = typeof sha.sha512 === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(sha.sha512) ? sha.sha512 : null
  return { name, url: u, size: typeof size === 'number' && size > 0 ? size : null, sha256, sha512 }
}
const versionOf = (v: unknown) => {
  if (typeof v !== 'string' || !/^v?[0-9][0-9A-Za-z.+~-]{0,60}$/.test(v)) throw new Error('The feed has no version Simple Manager can read.')
  return v
}

/** electron-builder's latest-linux.yml (js-yaml's load: plain data only, no code). */
export function parseElectron(text: string, base: string): Feed {
  const d = load(text) as Record<string, unknown> | null
  if (!d || typeof d !== 'object') throw new Error('That isn’t an electron-builder update feed.')
  const list = Array.isArray(d.files) ? (d.files as Record<string, unknown>[]) : []
  const files = list.map((f) => file(base, f?.url, f?.size, { sha512: f?.sha512 })).filter((f) => f.sha512)
  if (!files.length) throw new Error('The feed lists no file with a SHA-512 checksum.')
  return { version: versionOf(d.version), files, notes: typeof d.releaseNotes === 'string' ? d.releaseNotes : '', date: typeof d.releaseDate === 'string' ? d.releaseDate : null, page: null }
}

/** A signed manifest, once its signature is verified. */
export function parseSigned(text: string, base: string): Feed {
  const d = JSON.parse(text) as Record<string, unknown>
  const list = Array.isArray(d.files) ? (d.files as Record<string, unknown>[]) : []
  const files = list.map((f) => file(base, f?.url, f?.size, { sha256: f?.sha256 })).filter((f) => f.sha256)
  if (!files.length) throw new Error('The manifest lists no file with a SHA-256 checksum.')
  const page = typeof d.page === 'string' && https(d.page) ? d.page : null
  return { version: versionOf(d.version), files, notes: typeof d.notes === 'string' ? d.notes : '', date: typeof d.date === 'string' ? d.date : null, page }
}

async function read(s: CustomSource): Promise<Feed> {
  const body = await fetchBytes(s.url, 1024 * 1024)
  if (s.kind === 'electron') return parseElectron(body.toString('utf8'), s.url)
  const k = parseKey(s.key ?? '')!
  const sig = await fetchBytes(s.url + k.sig, 64 * 1024)
  const signer: Signer = { name: s.name, format: k.format, keys: [k.key], files: () => ({ sums: '', sig: '' }) }
  if (!signed(signer, body, sig)) throw new Error(`The manifest’s signature (${s.url}${k.sig}) isn’t by the key you entered, so it isn’t used.`)
  return parseSigned(body.toString('utf8'), s.url)
}

const by = (s: CustomSource) => (s.kind === 'signed' ? 'the manifest signed by the key you entered' : `the update feed’s SHA-512 checksum, from ${new URL(s.url).host} (as trustworthy as that server)`)

/** Downloads the chosen file and checks it against the feed; a file that doesn't match is deleted. */
async function fetchFile(f: Feed['files'][number]): Promise<{ file: string; sha256: string }> {
  const dir = github.downloads()
  const part = path.join(dir, `${randomUUID().slice(0, 8)}-${f.name}.part`)
  // No size in a signed manifest: no bigger than any download Simple Manager takes
  const got = await github.saveDownload(await get(f.url), f.name, f.size ?? 4 * 1024 ** 3, part)
  if ((f.sha512 && got.sha512 !== f.sha512) || (f.sha256 && got.sha256 !== f.sha256) || (!f.sha512 && !f.sha256)) {
    await fs.rm(part, { force: true })
    throw new Error(`${f.name} doesn’t match its published checksum, so it was deleted and not used.`)
  }
  const dest = path.join(dir, `${got.sha256.slice(0, 16)}-${f.name}`)
  await fs.rename(part, dest)
  return { file: dest, sha256: got.sha256 }
}

/** Keeps following an AppImage after its update gave it a new file name; a version the user typed becomes the new one. */
async function follow(a: InstalledApp, dest: string, tag: string): Promise<void> {
  const all = await sources()
  const s = all.find((x) => x.appId === a.id)
  const id = github.movedId(a.id, a.path ?? '', dest)
  if (!s || !id) return
  s.appId = id
  if (s.version) s.version = tag
  await store(all)
}

/** Each source's newest version, as an update when it is newer than the installed one. */
export async function items(apps: InstalledApp[]): Promise<{ items: UpdateItem[]; problems: string[]; byHand: { name: string; page: string; reason: string }[]; count: number }> {
  github.offer(null)
  const out: UpdateItem[] = []
  const problems: string[] = []
  const byHand: { name: string; page: string; reason: string }[] = []
  const all = await sources()
  for (const s of all) {
    const a = apps.find((x) => x.id === s.appId)
    if (!a) {
      problems.push(`${s.name} (${s.url}): it isn’t on this computer any more, or was moved. Remove it under Other sources and add it again.`)
      continue
    }
    if (s.kind === 'page') {
      byHand.push({ name: a.name, page: s.url, reason: 'Its publisher has no update feed that Simple Manager can read, so check its page yourself.' })
      continue
    }
    try {
      const { t, installed, feed, c } = await assess(s, a)
      if (c.order !== 'newer') continue
      const f = feed.files.find((x) => x.name === c.asset.name)!
      const id = `custom:${s.url}:${a.id}@${feed.version}`
      github.offer(id, { app: a, repo: s.url, choice: c, target: t, pattern: s.pattern, custom: { by: by(s), fetch: () => fetchFile(f), follow } })
      out.push({
        id,
        key: `custom:${a.id}`,
        source: 'custom',
        name: a.name,
        kind: 'app',
        installed,
        available: feed.version,
        origin: new URL(s.url).host,
        security: 'unknown',
        restart: 'app',
        notes: feed.notes,
        issued: feed.date,
        size: f.size === null ? null : `${(f.size / 1e6).toFixed(1)} MB`,
        links: feed.page ? [feed.page] : [],
        trust: s.kind === 'signed' ? 'signed' : 'digest',
        blocked: t.how ? null : 'Simple Manager can’t install files on this system yet. Get it from its publisher.',
        skipped: false,
        experimental: process.platform !== 'linux'
      })
    } catch (e) {
      problems.push(`${a.name} (${s.url}): ${(e as Error).message}`)
    }
  }
  return { items: out, problems, byHand, count: all.length }
}

/** What a source offers this app: the same rules as GitHub releases (how it is installed, whether a repository has it). */
async function assess(s: CustomSource, a: InstalledApp) {
  const t = github.target(a)
  if (t.refused) throw new Error(t.refused)
  const refusal = await github.repoRefusal(a, t)
  if (refusal) throw new Error(refusal)
  const installed = s.version ?? (a.version ? github.upstreamVersion(a.version, a.source) : null)
  if (!installed) throw new Error('its installed version is unknown. Enter it under Other sources.')
  const feed = await read(s)
  const release = { tag_name: feed.version, draft: false, prerelease: false, body: feed.notes, published_at: feed.date, html_url: feed.page, assets: feed.files.map((f) => ({ name: f.name, size: f.size ?? 0, digest: f.sha256 ? `sha256:${f.sha256}` : null, browser_download_url: f.url })) }
  const c = await github.pick([release], { channel: 'stable', pattern: s.pattern, format: t.format, installed })
  if (t.format && c.asset.format !== t.format) throw new Error(`${c.asset.name} isn’t ${t.format === 'appimage' ? 'an AppImage' : `a .${t.format} package`}, which is how this app is installed. Set a file pattern.`)
  return { t, installed, feed, c }
}

function source(input: unknown, a: InstalledApp | undefined): CustomSource | string {
  const q = (input ?? {}) as Record<string, unknown>
  if (!a) return 'Choose an installed app.'
  const kind = q.kind === 'electron' || q.kind === 'signed' || q.kind === 'page' ? q.kind : null
  const url = typeof q.url === 'string' ? q.url.trim() : ''
  if (!kind) return 'Choose what the publisher offers.'
  if (!https(url)) return 'Enter the https address its publisher gives.'
  const key = typeof q.key === 'string' && q.key.trim() ? q.key.trim() : null
  const k = key ? parseKey(key) : null
  if (kind === 'signed' && !k) return 'Enter the publisher’s public key: a minisign key (RW…) or an Ed25519 key in base64.'
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null)
  return { appId: a.id, name: a.name, kind, url, key: kind === 'signed' ? k!.key : null, pattern: text(q.pattern), version: a.version ? null : text(q.version) }
}

/** What a source would offer, before it is saved. */
export async function lookup(input: unknown): Promise<Checked<{ version: string | null; file: string | null; by: string | null; detail: string }>> {
  const inv = await inventory()
  if (!inv.ok) return inv
  const q = (input ?? {}) as Record<string, unknown>
  const s = source(input, inv.value.apps.find((x) => x.id === q.appId))
  if (typeof s === 'string') return { ok: false, message: s }
  if (s.kind === 'page') return { ok: true, value: { version: null, file: null, by: null, detail: 'Updates shows it with a link to this page; Simple Manager doesn’t check it.' } }
  try {
    const { c, feed } = await assess(s, inv.value.apps.find((x) => x.id === s.appId)!)
    const status = c.order === 'newer' ? 'newer than yours' : c.order === 'same' ? 'the version you have' : c.order === 'older' ? 'older than yours, so it isn’t offered' : 'not comparable with yours'
    return { ok: true, value: { version: feed.version, file: c.asset.name, by: by(s), detail: `Version ${feed.version} is ${status}.` } }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

export async function add(input: unknown): Promise<Checked<CustomSource[]>> {
  const inv = await inventory()
  if (!inv.ok) return inv
  const q = (input ?? {}) as Record<string, unknown>
  const s = source(input, inv.value.apps.find((x) => x.id === q.appId))
  if (typeof s === 'string') return { ok: false, message: s }
  const all = (await sources()).filter((x) => x.appId !== s.appId)
  await store([...all, s])
  return { ok: true, value: [...all, s] }
}

export async function remove(appId: unknown): Promise<Checked<CustomSource[]>> {
  const all = (await sources()).filter((x) => x.appId !== appId)
  await store(all)
  return { ok: true, value: all }
}
