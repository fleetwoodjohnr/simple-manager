// The install wizard (spec §11): a Simple Suite app or a GitHub project's latest release, checked exactly as an update
// is (a signing Suite project's signed list, GitHub's digest, the release's checksum list), installed by PackageKit as
// a fresh install (never over an installed package, nor one a repository provides) or as an AppImage in
// ~/Applications, then tracked so its updates are checked.
import { randomUUID } from 'node:crypto'
import { constants, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Checked, InstallCatalogEntry, InstallLookup, InstallPlan, UpdatePlanPackage } from '../shared/ipc-types'
import * as activity from './activity'
import { inventory } from './apps'
import * as github from './github'
import { call } from './sidecar'

const NAMES: Record<string, string> = {
  'fleetwoodjohnr/simple-cell': 'Simple Cell',
  'fleetwoodjohnr/simple-docs': 'Simple Docs',
  'fleetwoodjohnr/simple-viz': 'Simple Viz',
  'fleetwoodjohnr/simplecad': 'SimpleCAD',
  'fleetwoodjohnr/simple-setup': 'Simple Setup',
  'fleetwoodjohnr/simple-budget': 'Simple Budget',
  'fleetwoodjohnr/simple-vault': 'Simple Vault',
  'fleetwoodjohnr/simple-pod': 'Simple Pod'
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

const howFor = (format: string): 'packagekit' | 'appimage' | null =>
  process.platform !== 'linux' ? null : format === 'rpm' || format === 'deb' ? 'packagekit' : format === 'appimage' ? 'appimage' : null

function query(input: unknown): { repo: string; channel: 'stable' | 'beta'; pattern: string | null; sure: boolean } | null {
  const q = (input ?? {}) as Record<string, unknown>
  const repo = typeof q.repo === 'string' ? github.parseRepo(q.repo) : null
  if (!repo) return null
  const pattern = typeof q.pattern === 'string' && q.pattern.trim() ? q.pattern.trim().slice(0, 200) : null
  return { repo, channel: q.channel === 'beta' ? 'beta' : 'stable', pattern, sure: q.sure === true }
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
const pending = new Map<string, Pending>()
const appsDir = () => path.join(os.homedir(), 'Applications')

/** Downloads and checks the file, then plans: PackageKit's simulation, or where the AppImage goes. */
export async function plan(input: unknown): Promise<Checked<InstallPlan>> {
  const q = query(input)
  if (!q) return { ok: false, message: 'Enter a GitHub project, like github.com/owner/name.' }
  try {
    const c = await github.choose(q.repo, { channel: q.channel, pattern: q.pattern, format: null, installed: null })
    const how = howFor(c.asset.format)
    if (!how) return { ok: false, message: `${c.asset.name} can’t be installed from here yet: get it from the release page.` }
    if (c.alike?.length && !q.pattern && !q.sure) return { ok: false, message: `${c.alike.join(', ')} fit just as well: confirm ${c.asset.name} is the right file, or set a file pattern.` }
    const { sha256, by } = await github.checksum(q.repo, c)
    const file = await github.download(q.repo, c, sha256)
    const p: InstallPlan = { token: randomUUID(), repo: q.repo, file: c.asset.name, by, how, packages: [], blocked: [], notes: [`${c.asset.name} (${c.tag}), downloaded and checked against ${by}.`], needsPassword: false }
    const entry: Pending = { plan: p, path: file, sha256, channel: q.channel, pattern: q.pattern, expires: Date.now() + 15 * 60_000 }
    if (how === 'packagekit') {
      const r = await call<{ plan: Record<string, unknown>[]; blocked: unknown; name: unknown }>('packages.plan_new_file', { path: file }, 10 * 60_000)
      const str = (v: unknown) => (typeof v === 'string' ? v : '')
      p.packages = (r.plan ?? []).map((x): UpdatePlanPackage => ({ name: str(x.name), version: str(x.version), arch: str(x.arch), repo: str(x.repo), action: x.action === 'remove' || x.action === 'update' ? x.action : 'install', role: x.role === 'selected' ? 'selected' : 'other' }))
      p.blocked = Array.isArray(r.blocked) ? r.blocked.map(String) : []
      p.needsPassword = true
      p.notes.push('The package’s own install scripts run as administrator, as with any package. Your system asks for your administrator password.')
      entry.expect = (r.plan ?? []).map((x) => str(x.id))
    } else {
      const dest = path.join(appsDir(), c.asset.name)
      if (path.basename(dest) !== c.asset.name || /[/\\]/.test(c.asset.name)) throw new Error('The release file’s name can’t be used as a file name.')
      if (await fs.lstat(dest).then(() => true, () => false)) p.blocked.push(`${dest} already exists.`)
      p.notes.push(`Saved as ${dest}, and made executable.`)
      entry.dest = dest
    }
    p.notes.push('Afterwards its updates are checked under Updates.')
    for (const [k, v] of pending) if (v.expires < Date.now()) pending.delete(k)
    pending.set(p.token, entry)
    return { ok: true, value: p }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

export async function run(token: unknown): Promise<Checked<{ name: string; message: string }>> {
  const p = typeof token === 'string' ? pending.get(token) : undefined
  if (typeof token === 'string') pending.delete(token)
  if (!p || p.expires < Date.now()) return { ok: false, message: 'Review it again: that plan has expired.' }
  if (p.plan.blocked.length) return { ok: false, message: p.plan.blocked.join(' ') }
  const { repo, file } = p.plan
  try {
    if ((await github.sha256Of(p.path)) !== p.sha256) throw new Error('The downloaded file changed after it was checked.')
    let appId: string | null = null
    let name = file
    if (p.expect) {
      const r = await call<{ updated: boolean; name: string; error: string | null }>('packages.install_file', { path: p.path, new: true, expect: p.expect }, 4 * 60 * 60_000)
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
    }
    if (appId) await github.track({ repo, appId, name, channel: p.channel, pattern: p.pattern, version: null })
    await fs.rm(p.path, { force: true })
    activity.record('applications', `Installed ${name}`, 'ok', `${file} from github.com/${repo}, checked against ${p.plan.by}`)
    return { ok: true, value: { name, message: `${name} is installed${appId ? ', and its updates are checked under Updates' : ''}.` } }
  } catch (e) {
    activity.record('applications', `Install ${file}`, 'failed', (e as Error).message)
    return { ok: false, message: (e as Error).message }
  }
}
