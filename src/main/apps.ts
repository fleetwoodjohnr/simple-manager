// Applications: every installed app, from sm-native (native/, Simple Setup's discovery engine), and removing them.
// Linux system packages are removed by PackageKit through the sidecar, after its simulated plan was shown; everything
// else runs a fixed argv as the user. Nothing here runs as root (docs/PRIVILEGE_MODEL.md).
import { app, shell } from 'electron'
import { toTrash } from './trash'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { readdir, readFile, readlink } from 'node:fs/promises'
import type { Checked, FlatpakPermissions, InstalledApp, Leftovers, UnusedRuntime, Inventory, PlanPackage, RemovalHow, RemovalImpact, RemovalPlan, RemovalResult, RemovalSupport } from '../shared/ipc-types'
import * as activity from './activity'
import * as appimage from './appimage'
import { anyTool, packageDb, run, runTool } from './exec'
import { call, SidecarError } from './sidecar'

const exe = process.platform === 'win32' ? 'sm-native.exe' : 'sm-native'
export const nativePath = () => (app.isPackaged ? path.join(process.resourcesPath, 'native', exe) : path.join(app.getAppPath(), 'native', 'dist', process.arch, exe))

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** Something passed to a package manager after `--`: one plain value, never an option. */
export const safeArg = (v: string) => v.length > 0 && v.length <= 512 && !v.startsWith('-') && !/[\0-\x1f\x7f]/.test(v)

export function removalSupport(source: string, nativeId: string, appPath: string | null, platform: NodeJS.Platform = process.platform, name = ''): RemovalSupport {
  const none = (reason: string): RemovalSupport => ({ how: 'none', reason })
  if (!safeArg(nativeId)) return none('Its name can’t be passed safely to a package manager.')
  if (nativeId === 'simple-manager' || nativeId === 'app.simplemanager.desktop' || name === 'Simple Manager') return none('This is Simple Manager itself. Remove it with your system’s software tool.')
  const linux = platform === 'linux'
  switch (source) {
    case 'rpm':
    case 'dpkg':
    case 'pacman':
    case 'apk':
      return linux ? { how: 'packagekit' } : none('Not supported on this system.')
    case 'flatpak':
      return { how: 'flatpak' }
    case 'snap':
      return { how: 'snap', experimental: true }
    case 'cargo':
    case 'pipx':
    case 'npm':
      return { how: source }
    case 'arp':
      return platform === 'win32' ? { how: 'winget', experimental: true } : none('Not supported on this system.')
    case 'brew':
    case 'brew_cask':
      return platform === 'darwin' ? { how: 'brew', experimental: true } : none('Not supported on this system.')
    case 'app_bundle':
      return platform === 'darwin' && appPath && /\/Applications\/[^/]+\.app$/.test(appPath) ? { how: 'trash', experimental: true } : none('Only apps in an Applications folder can be moved to the Trash from here.')
    case 'app_image':
      return appPath && /\.appimage$/i.test(appPath) && appPath !== process.env.APPIMAGE ? { how: 'trash' } : none('Its file could not be found.')
    case 'choco':
      return none('Chocolatey removes apps only from an administrator command prompt, which Simple Manager doesn’t run.')
    case 'scoop':
      return none('Remove it with “scoop uninstall” in a terminal.')
    case 'custom':
      return none('It wasn’t installed by a package manager, so there is no safe way to remove it from here. Remove it the way it was installed.')
    default:
      return none('There is no supported way to remove this kind of app yet.')
  }
}

/** sm-native's JSON, checked field by field; settings-only entries (shell dotfiles) are not apps. */
export function toInventory(raw: unknown, platform: NodeJS.Platform = process.platform): Inventory {
  const r = (raw ?? {}) as Record<string, unknown>
  const apps: InstalledApp[] = []
  for (const a of Array.isArray(r.apps) ? (r.apps as Record<string, unknown>[]) : []) {
    const kind = a?.kind
    if (kind !== 'desktop' && kind !== 'command_line' && kind !== 'source_build') continue
    const id = str(a.id)
    const nativeId = str(a.native_id)
    const source = str(a.source)
    if (!id || !nativeId || !source) continue
    const appPath = str(a.path)
    const gh = (a.github ?? null) as Record<string, unknown> | null
    const conf = a.confidence
    apps.push({
      id,
      name: str(a.name) ?? nativeId,
      version: str(a.version),
      source,
      nativeId,
      kind,
      system: a.system === true,
      repository: str(a.repository),
      size: typeof a.install_size === 'number' ? a.install_size : null,
      path: appPath,
      publisher: str(a.publisher),
      category: str(a.category),
      github: gh ? str(gh.repo) : null,
      confidence: conf === 'confirmed' || conf === 'probable' ? conf : 'unknown',
      evidence: strs(a.evidence),
      dataFolders: Array.isArray(a.locations) ? (a.locations as Record<string, unknown>[]).map((l) => str(l?.path)).filter((p): p is string => !!p) : [],
      removal: removalSupport(source, nativeId, appPath, platform, str(a.name) ?? '')
    })
  }
  return {
    scannedAt: str(r.scanned_at) ?? new Date().toISOString(),
    apps,
    hiddenPackages: typeof r.hidden_packages === 'number' ? r.hidden_packages : 0,
    notes: strs(r.notes)
  }
}

let current: Inventory | null = null
let scanning: Promise<Checked<Inventory>> | null = null
let rescan: Promise<Checked<Inventory>> | null = null

async function scan(): Promise<Checked<Inventory>> {
  // The scan waits up to 90 s for a package manager that is busy (dnf during automatic updates)
  const r = await packageDb(() => run(nativePath(), ['inventory'], { timeoutMs: 180_000, maxBytes: 64 * 1024 * 1024 })).catch((e: Error) => ({ code: null, stdout: '', stderr: e.message, timedOut: false }))
  if (r.code !== 0) return { ok: false, message: r.timedOut ? 'The app scan took more than three minutes and was stopped.' : `The app scan failed: ${(r.stderr || 'no output').trim().slice(0, 300)}` }
  try {
    current = toInventory(JSON.parse(r.stdout))
    return { ok: true, value: current }
  } catch {
    return { ok: false, message: 'The app scan gave an answer Simple Manager could not read.' }
  }
}

/** Open an AppImage Simple Manager lists, give it an app menu entry, or show it in its folder: by id, never by path. */
export async function appImage(id: unknown, what: unknown): Promise<Checked<string>> {
  const inv = await inventory()
  if (!inv.ok) return inv
  const a = inv.value.apps.find((x) => x.id === id && x.source === 'app_image' && x.path)
  if (!a?.path) return { ok: false, message: 'That AppImage isn’t among your apps any more.' }
  if (what === 'open') return appimage.open(a.path, a.name)
  if (what === 'menu') return appimage.addToMenu(a.path, a.name)
  if (what === 'show') return (shell.showItemInFolder(a.path), { ok: true, value: '' })
  return { ok: false, message: 'Unknown action.' }
}

export function inventory(refresh = false): Promise<Checked<Inventory>> {
  if (current && !refresh) return Promise.resolve({ ok: true, value: current })
  if (!scanning) return (scanning = scan().finally(() => (scanning = null)))
  if (!refresh) return scanning
  // A scan already running may have started before the change the caller needs to see (a removal, an install):
  // one more scan after it, shared by everyone who asks meanwhile
  return (rescan ??= scanning.then(() => ((rescan = null), inventory(true))))
}

// ---- removal ----

interface Pending {
  plan: RemovalPlan
  /** null for Packages nothing needs: `names` instead. */
  app: InstalledApp | null
  names?: string[]
  argv?: { tool: string; args: string[] }
  expect?: string[]
  expires: number
}
const pending = new Map<string, Pending>()
const PLAN_LIFETIME = 15 * 60_000

/** The fixed argv for removals that run as the user. `scope` is the Flatpak installation. */
export function removalArgv(how: RemovalHow, source: string, nativeId: string, scope: 'user' | 'system' = 'user'): string[] | null {
  if (!safeArg(nativeId)) return null
  switch (how) {
    case 'flatpak':
      return ['uninstall', '-y', `--${scope}`, '--', nativeId]
    case 'snap':
      return ['remove', '--', nativeId]
    case 'cargo':
    case 'pipx':
      return ['uninstall', '--', nativeId]
    case 'npm':
      return ['uninstall', '--global', '--', nativeId]
    case 'brew':
      return source === 'brew_cask' ? ['uninstall', '--cask', '--', nativeId] : ['uninstall', '--', nativeId]
    case 'winget':
      return ['uninstall', '--product-code', nativeId, '--exact', '--accept-source-agreements', '--disable-interactivity']
    default:
      return null
  }
}

const TOOL: Partial<Record<RemovalHow, string>> = { flatpak: 'flatpak', snap: 'snap', cargo: 'cargo', pipx: 'pipx', npm: 'npm', brew: 'brew', winget: 'winget' }

function toPlanPackages(raw: unknown): PlanPackage[] {
  return (Array.isArray(raw) ? (raw as Record<string, unknown>[]) : []).map((p) => {
    const role = p?.role
    return {
      name: String(p?.name ?? ''),
      version: String(p?.version ?? ''),
      arch: String(p?.arch ?? ''),
      repo: String(p?.repo ?? ''),
      summary: String(p?.summary ?? ''),
      role: role === 'selected' || role === 'dependent' || role === 'unused' ? role : 'other'
    }
  })
}

async function flatpakScope(id: string): Promise<'user' | 'system' | null> {
  const t = anyTool('flatpak')
  if (!t) return null
  const r = await run(t.path, ['list', '--app', '--columns=application,installation'])
  for (const line of r.stdout.split('\n')) {
    const [app, inst] = line.split('\t')
    if (app === id) return inst?.trim() === 'user' ? 'user' : 'system'
  }
  return null
}

/** Services, timers and sockets among a package's files, and the login items it installs. */
export function unitsAndLogin(files: string[]): { units: { name: string; user: boolean }[]; login: string[] } {
  const units = files.flatMap((f) => {
    const m = /^(?:\/usr)?\/lib\/systemd\/(system|user)\/([\w@.:-]+\.(?:service|timer|socket))$/.exec(f)
    return m && !m[2].includes('@.') ? [{ name: m[2], user: m[1] === 'user' }] : []
  })
  return { units, login: files.filter((f) => /^\/etc\/xdg\/autostart\/[^/]+\.desktop$/.test(f)).map((f) => path.basename(f, '.desktop')) }
}

/** Programs of yours running now whose executable is one of `files` (other users' processes can't be read). */
async function runningFrom(files: Set<string>): Promise<string[]> {
  if (process.platform !== 'linux' || !files.size) return []
  const names = new Set<string>()
  for (const pid of (await readdir('/proc').catch(() => [] as string[])).filter((p) => /^\d+$/.test(p))) {
    const exe = await readlink(`/proc/${pid}/exe`).catch(() => null)
    if (exe && files.has(exe.replace(/ \(deleted\)$/, ''))) names.add(path.basename(exe))
  }
  return [...names].sort()
}

async function folderSize(p: string): Promise<number | null> {
  const r = await runTool('du', ['-sk', '--', p], { timeoutMs: 30_000 }).catch(() => null)
  const kb = Number(/^(\d+)/.exec(r?.stdout ?? '')?.[1])
  return r?.code === 0 && Number.isFinite(kb) ? kb * 1024 : null
}

/** What removing it changes besides the packages listed (see RemovalImpact). `removed`: the package names that go;
 * `left`: the sidecar's "stays" and "left_unused" for a package. Every read here is best effort: what can't be read
 * is left out, never guessed. */
async function impactOf(a: InstalledApp, removed: string[], left: { stays: string[]; unused: string[] }): Promise<RemovalImpact> {
  const impact: RemovalImpact = { freed: a.size, apps: [], stays: left.stays, unused: left.unused, running: [], services: [], login: [], data: [] }
  const home = os.homedir()
  let files: string[] = a.path ? [a.path] : []
  if (a.removal.how === 'packagekit' && (a.source === 'rpm' || a.source === 'dpkg')) {
    const inv = await inventory()
    impact.apps = inv.ok ? inv.value.apps.filter((x) => x.source === a.source && x.kind === 'desktop' && x.nativeId !== a.nativeId && removed.includes(x.nativeId)).map((x) => x.name).sort() : []
    const rpm = a.source === 'rpm'
    const sizes = rpm ? await runTool('rpm', ['-q', '--qf', '%{SIZE}\n', '--', ...removed]) : await runTool('dpkg-query', ['-W', '-f', '${Installed-Size}\n', '--', ...removed])
    const nums = (sizes?.stdout ?? '').split('\n').map(Number).filter((n) => Number.isFinite(n) && n > 0)
    impact.freed = nums.length ? nums.reduce((x, y) => x + y, 0) * (rpm ? 1 : 1024) : null
    files = ((rpm ? await runTool('rpm', ['-ql', '--', ...removed]) : await runTool('dpkg-query', ['-L', '--', ...removed]))?.stdout ?? '').split('\n').filter((f) => f.startsWith('/'))
    const { units, login } = unitsAndLogin(files)
    impact.login = login
    for (const u of units) {
      const args = u.user ? ['--user'] : []
      const [on, active] = await Promise.all([runTool('systemctl', [...args, 'is-enabled', '--', u.name]), runTool('systemctl', [...args, 'is-active', '--', u.name])])
      const state = [on?.stdout.trim() === 'enabled' ? 'on at startup' : '', active?.stdout.trim() === 'active' ? 'running now' : ''].filter(Boolean)
      if (state.length) impact.services.push(`${u.name}${u.user ? ' (yours)' : ''}: ${state.join(', ')}`)
    }
  }
  if (a.source === 'flatpak') {
    const ps = await runTool('flatpak', ['ps', '--columns=application'])
    if (ps?.stdout.split('\n').some((l) => l.trim() === a.nativeId)) impact.running.push(a.name)
    const list = await runTool('flatpak', ['list', '--app', '--columns=application,runtime'])
    const rows = (list?.stdout ?? '').split('\n').map((l) => l.split('\t').map((c) => c.trim()))
    const runtime = rows.find(([id]) => id === a.nativeId)?.[1]
    if (runtime) {
      const others = rows.filter(([id, rt]) => id !== a.nativeId && rt === runtime).length
      if (others) impact.stays.push(`${runtime} (Flatpak runtime, also used by ${others} other app${others === 1 ? '' : 's'})`)
      else impact.unused.push(`${runtime} (Flatpak runtime: no other app uses it)`)
    }
    const varApp = path.join(home, '.var', 'app', a.nativeId)
    if (!a.dataFolders.includes(varApp) && (await readdir(varApp).then(() => true, () => false))) impact.data.push({ path: varApp, size: null })
  } else impact.running.push(...(await runningFrom(new Set(files))))
  // Your own folders only (never home itself), each once, and not those inside another listed one
  const folders = [...new Set([...a.dataFolders, ...impact.data.map((d) => d.path)])].filter((p) => p !== home && p.startsWith(home + path.sep))
  impact.data = []
  for (const p of folders.filter((p) => !folders.some((q) => p.startsWith(q + path.sep))).sort()) impact.data.push({ path: p, size: await folderSize(p) })
  return impact
}

async function buildPlan(a: InstalledApp): Promise<Checked<Omit<Pending, 'expires'>>> {
  if (a.removal.how === 'none') return { ok: false, message: a.removal.reason }
  const how = a.removal.how
  const plan: RemovalPlan = {
    token: randomUUID(),
    appId: a.id,
    appName: a.name,
    how,
    packages: [{ name: a.nativeId, version: a.version ?? '', arch: '', repo: a.repository ?? '', summary: a.name, role: 'selected' }],
    impact: { freed: null, apps: [], stays: [], unused: [], running: [], services: [], login: [], data: [] },
    blocked: [],
    notes: [],
    needsPassword: false,
    experimental: a.removal.experimental === true
  }
  if (how === 'packagekit') {
    try {
      const r = await call<{ plan: unknown; blocked: unknown; selected: unknown; stays: unknown; left_unused: unknown }>('packages.plan_remove', { name: a.nativeId }, 6 * 60_000)
      plan.packages = toPlanPackages(r.plan)
      plan.blocked = strs(r.blocked)
      plan.needsPassword = true
      plan.impact = await impactOf(a, plan.packages.map((p) => p.name), { stays: strs(r.stays), unused: strs(r.left_unused) })
      plan.notes.push('Your settings and files in your home folder are kept.')
      return { ok: true, value: { plan, app: a, expect: (Array.isArray(r.plan) ? (r.plan as { id?: unknown }[]) : []).map((p) => String(p.id)) } }
    } catch (e) {
      return { ok: false, message: (e as Error).message }
    }
  }
  plan.impact = await impactOf(a, [a.nativeId], { stays: [], unused: [] })
  if (how === 'trash') {
    plan.notes.push(`Moves ${a.path} to the Trash. You can put it back from there.`)
    return { ok: true, value: { plan, app: a } }
  }
  const tool = anyTool(TOOL[how]!)
  if (!tool) return { ok: false, message: `${TOOL[how]} is not installed, so it can’t remove this.` }
  let scope: 'user' | 'system' = 'user'
  if (how === 'flatpak') {
    const s = await flatpakScope(a.nativeId)
    if (!s) return { ok: false, message: `${a.name} is no longer installed. Scan again.` }
    scope = s
    plan.needsPassword = s === 'system'
    plan.notes.push(`Its settings and data in ~/.var/app/${a.nativeId} are kept.`, 'The runtime it uses stays installed; when no app uses it, Flatpak runtimes nothing uses (below the app list) can remove it.')
  }
  if (how === 'npm') {
    const prefix = (await run(tool.path, ['config', 'get', 'prefix'])).stdout.trim()
    const home = os.homedir()
    if (!prefix || !(prefix === home || prefix.startsWith(home + path.sep))) plan.blocked.push(`It is installed for everyone (in ${prefix || 'an unknown folder'}). Simple Manager only removes npm tools installed in your home folder.`)
  }
  if (tool.scope === 'system' && (how === 'cargo' || how === 'pipx')) plan.notes.push(`Runs ${tool.path} as you.`)
  if (how === 'snap') plan.needsPassword = true
  const args = removalArgv(how, a.source, a.nativeId, scope)
  if (!args) return { ok: false, message: 'Its name can’t be passed safely to a package manager.' }
  return { ok: true, value: { plan, app: a, argv: { tool: tool.path, args } } }
}

export async function planRemoval(appId: string): Promise<Checked<RemovalPlan>> {
  const inv = await inventory()
  const a = inv.ok ? inv.value.apps.find((x) => x.id === appId) : undefined
  if (!a) return { ok: false, message: 'That app is not in the list any more. Scan again.' }
  const r = await buildPlan(a)
  if (!r.ok) return r
  for (const [k, p] of pending) if (p.expires < Date.now()) pending.delete(k)
  pending.set(r.value.plan.token, { ...r.value, expires: Date.now() + PLAN_LIFETIME })
  return { ok: true, value: r.value.plan }
}

async function execute(p: Pending): Promise<RemovalResult | null> {
  const { plan } = p
  const a = p.app!
  if (plan.how === 'packagekit') {
    try {
      const what = p.names ? { names: p.names } : { name: a.nativeId }
      const r = await packageDb(() => call<{ success: boolean; error: string | null; still_installed: boolean }>('packages.remove', { ...what, expect: p.expect ?? [] }, 60 * 60_000))
      if (r.still_installed && (p.names || !r.success)) return { outcome: 'failed', message: r.error ?? `The package manager did not remove ${p.names ? 'all of them' : 'it'}.` }
      return null
    } catch (e) {
      const err = e as Error
      if (err instanceof SidecarError && err.code === 'not-authorized') return { outcome: 'cancelled', message: err.message }
      if (err instanceof SidecarError && (err.code === 'changed' || err.code === 'blocked')) return { outcome: 'not-removed', message: err.message }
      return { outcome: 'failed', message: err.message }
    }
  }
  if (plan.how === 'trash') {
    try {
      await toTrash(a.path!)
      await appimage.moved(a.path!, null)
      return null
    } catch (e) {
      return { outcome: 'failed', message: `Could not move it to the Trash: ${(e as Error).message}` }
    }
  }
  const r = await run(p.argv!.tool, p.argv!.args, { timeoutMs: 30 * 60_000 })
  if (r.code !== 0) {
    const why = (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ').slice(0, 400)
    return { outcome: 'failed', message: r.timedOut ? 'It took more than 30 minutes and was stopped.' : why || `It stopped with code ${r.code}.` }
  }
  return null
}

export async function remove(token: unknown): Promise<RemovalResult> {
  const p = typeof token === 'string' ? pending.get(token) : undefined
  if (typeof token === 'string') pending.delete(token)
  if (!p || p.expires < Date.now()) return { outcome: 'not-removed', message: 'That review has expired. Review the removal again.' }
  if (p.plan.blocked.length) return { outcome: 'not-removed', message: p.plan.blocked.join(' ') }
  const name = p.app?.name ?? p.plan.appName
  const failed = await execute(p)
  if (failed) {
    activity.record('applications', `Remove ${name}`, failed.outcome === 'cancelled' ? 'cancelled' : 'failed', failed.message)
    if (failed.outcome === 'not-removed') {
      const again = p.app ? await planRemoval(p.app.id) : await planLeftovers(p.names)
      if (again.ok) failed.plan = again.value
    }
    return failed
  }
  if (!p.app) {
    // the sidecar checked afterwards that none of them is installed
    activity.record('applications', `Removed ${p.plan.packages.length} packages nothing needed`, 'ok', p.plan.packages.map((x) => x.name).join(', ').slice(0, 900))
    return { outcome: 'removed', message: `${p.plan.packages.length} package${p.plan.packages.length === 1 ? ' was' : 's were'} removed.` }
  }
  // Removed only if a fresh scan agrees
  const inv = await inventory(true)
  if (!inv.ok) {
    activity.record('applications', `Remove ${name}`, 'info', `The package manager finished, but the check afterwards failed: ${inv.message}`)
    return { outcome: 'failed', message: `The removal finished, but Simple Manager could not check the result: ${inv.message}` }
  }
  if (inv.value.apps.some((x) => x.id === p.app!.id)) {
    activity.record('applications', `Remove ${name}`, 'failed', 'Finished, but it is still installed')
    return { outcome: 'failed', message: `The removal finished, but ${name} is still installed.` }
  }
  const extra = p.plan.packages.length - 1
  activity.record('applications', `Removed ${name}`, 'ok', `${p.plan.how}${extra > 0 ? `, with ${extra} other package${extra === 1 ? '' : 's'}` : ''}`)
  return { outcome: 'removed', message: `${name} was removed.` }
}

/** Reads a Flatpak's permissions, first applying a change to your own overrides. The sidecar checks the change
 * (it only takes permissions away, or gives back ones your override took away); this only picks the app. */
export async function flatpakPermissions(appId: string, change: unknown): Promise<Checked<FlatpakPermissions>> {
  const inv = await inventory()
  const a = inv.ok ? inv.value.apps.find((x) => x.id === appId && x.source === 'flatpak') : undefined
  if (!a) return { ok: false, message: 'That app is not in the list any more. Scan again.' }
  const c = change as { category?: unknown; item?: unknown; allow?: unknown } | undefined
  const [method, params, what] =
    change === undefined
      ? ['flatpak.permissions', {}, null]
      : change === 'reset'
        ? ['flatpak.reset', {}, `Reset ${a.name}’s permissions`]
        : c && typeof c === 'object'
          ? ['flatpak.change', { category: c.category, item: c.item, allow: c.allow === true }, `${c.allow === true ? 'Gave back' : 'Took away'} ${a.name}’s permission ${String(c.item)}`]
          : [null, {}, null]
  if (!method) return { ok: false, message: 'bad request' }
  try {
    const value = await call<FlatpakPermissions>(method, { app_id: a.nativeId, ...params })
    if (what) activity.record('applications', what, 'ok', 'Your Flatpak override; takes effect the next time the app starts')
    return { ok: true, value }
  } catch (e) {
    if (what) activity.record('applications', what, 'failed', (e as Error).message)
    return { ok: false, message: (e as Error).message }
  }
}

// Flatpak runtimes and extensions no installed app uses (libflatpak's own list, as `flatpak uninstall --unused`):
// removed only after review, only those still unused when removed, by `flatpak uninstall` as you. The system
// installation's go through Flatpak's own system helper, which asks for the password.
const REF = /^runtime\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_]+\/[A-Za-z0-9_.-]+$/

export async function unusedRuntimes(): Promise<Checked<UnusedRuntime[]>> {
  if (process.platform !== 'linux' || !anyTool('flatpak')) return { ok: true, value: [] }
  try {
    const r = await call<{ refs: UnusedRuntime[] }>('flatpak.unused', {}, 60_000)
    return { ok: true, value: r.refs.filter((x) => REF.test(x.ref) && (x.scope === 'user' || x.scope === 'system')) }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

export async function removeUnusedRuntimes(chosen: unknown): Promise<Checked<{ removed: string[]; skipped: string[] }>> {
  const tool = anyTool('flatpak')
  if (!tool || !Array.isArray(chosen) || !chosen.length || chosen.length > 200) return { ok: false, message: 'Choose the runtimes to remove.' }
  const now = await unusedRuntimes()
  if (!now.ok) return now
  const want = new Set(chosen.map((c) => (c && typeof c === 'object' ? `${(c as UnusedRuntime).scope} ${(c as UnusedRuntime).ref}` : '')))
  const still = now.value.filter((x) => want.has(`${x.scope} ${x.ref}`))
  const skipped = [...want].filter((k) => !still.some((x) => `${x.scope} ${x.ref}` === k)).map((k) => k.split(' ')[1] ?? k)
  const removed: string[] = []
  for (const scope of ['user', 'system'] as const) {
    const refs = still.filter((x) => x.scope === scope).map((x) => x.ref)
    if (!refs.length) continue
    const r = await run(tool.path, ['uninstall', '-y', `--${scope}`, '--', ...refs], { timeoutMs: 30 * 60_000 })
    if (r.code !== 0) {
      const why = (r.stderr || r.stdout).trim().split('\n').slice(-2).join(' ').slice(0, 300)
      activity.record('apps', 'Remove runtimes no app uses', 'failed', why)
      return { ok: false, message: `${removed.length ? `Removed ${removed.length}; then ` : ''}flatpak stopped: ${why || `code ${r.code}`}` }
    }
    removed.push(...refs)
  }
  activity.record('apps', `Removed ${removed.length} Flatpak runtime${removed.length === 1 ? '' : 's'} no app used`, 'ok', removed.join(', ').slice(0, 900))
  return { ok: true, value: { removed, skipped } }
}

// Packages nothing needs any more and the kernels installed, read without a password. Shown only: removing them is the
// package manager's own autoremove, which asks once and lists them itself.
export function parseDnfUnneeded(out: string): Leftovers['packages'] {
  return out.split('\n').flatMap((l) => {
    const [name, version, size] = l.split('\t')
    return name && version && /^[A-Za-z0-9_.+-]+$/.test(name) ? [{ name, version, bytes: /^\d+$/.test(size ?? '') ? Number(size) : null }] : []
  })
}

export function parseAptAutoremove(out: string): Leftovers['packages'] {
  return [...out.matchAll(/^Remv ([a-z0-9][a-z0-9.+:-]*) \[([^\]]+)\]/gm)].map((m) => ({ name: m[1], version: m[2], bytes: null }))
}

/** Packages nothing needs, chosen on the page: one reviewed PackageKit removal (one password). Only names still on
 * the list now; refused if it would remove anything that isn't (the sidecar's own checks apply too: protected,
 * essential, the running kernel). */
export async function planLeftovers(chosen: unknown): Promise<Checked<RemovalPlan>> {
  const now = await leftovers()
  if (!now.ok) return now
  const listed = new Set(now.value?.packages.map((p) => p.name) ?? [])
  const names = Array.isArray(chosen) ? [...new Set(chosen.filter((n): n is string => typeof n === 'string' && listed.has(n)))] : []
  if (!names.length || names.length > 200) return { ok: false, message: 'None of those is on the list now. Look again.' }
  try {
    const r = await call<{ plan: unknown; blocked: unknown }>('packages.plan_remove', { names }, 6 * 60_000)
    const packages = toPlanPackages(r.plan)
    const plan: RemovalPlan = {
      token: randomUUID(),
      appId: '',
      appName: `${names.length} package${names.length === 1 ? '' : 's'} nothing needs`,
      how: 'packagekit',
      packages,
      impact: { freed: now.value!.packages.filter((p) => names.includes(p.name)).reduce<number | null>((n, p) => (n === null || p.bytes === null ? null : n + p.bytes), 0), apps: [], stays: [], unused: [], running: [], services: [], login: [], data: [] },
      blocked: strs(r.blocked),
      notes: ['Nothing installed needs them. A program you use yourself can be among them, if you never installed it by name: untick it to keep it.'],
      needsPassword: true,
      experimental: false
    }
    const more = [...new Set(packages.map((x) => x.name).filter((n) => !listed.has(n)))]
    if (more.length) plan.blocked.push(`It would also remove ${more.slice(0, 8).join(', ')}${more.length > 8 ? ` and ${more.length - 8} more` : ''}, which ${more.length === 1 ? 'isn’t' : 'aren’t'} on the list.`)
    for (const [k, p] of pending) if (p.expires < Date.now()) pending.delete(k)
    pending.set(plan.token, { plan, app: null, names, expect: (Array.isArray(r.plan) ? (r.plan as { id?: unknown }[]) : []).map((x) => String(x.id)), expires: Date.now() + PLAN_LIFETIME })
    return { ok: true, value: plan }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

export const installonlyLimit = (conf: string): number => Number(/^\s*installonly_limit\s*=\s*(\d+)\s*$/m.exec(conf)?.[1] ?? 3)

export async function leftovers(): Promise<Checked<Leftovers | null>> {
  if (process.platform !== 'linux') return { ok: true, value: null }
  const slow = { timeoutMs: 60_000 }
  const dnf5 = anyTool('dnf5')
  if (dnf5?.scope === 'system') {
    const r = await run(dnf5.path, ['-C', '-q', 'repoquery', '--unneeded', '--queryformat', '%{name}\t%{evr}\t%{installsize}\n'], slow)
    if (r.code !== 0) return { ok: false, message: `dnf couldn’t list them: ${(r.stderr || r.stdout).trim().split('\n').pop()?.slice(0, 200) ?? r.code}` }
    const rpm = anyTool('rpm')
    const k = rpm ? await run(rpm.path, ['-q', 'kernel-core', '--qf', '%{VERSION}-%{RELEASE}.%{ARCH}\n']) : null
    const running = os.release()
    const kernels = k?.code === 0 ? k.stdout.split('\n').filter((v) => /^[\w.+-]+$/.test(v)).map((version) => ({ version, running: version === running })) : []
    const conf = await readFile('/etc/dnf/dnf.conf', 'utf8').catch(() => '')
    return { ok: true, value: { command: 'sudo dnf autoremove', mark: 'sudo dnf mark user', packages: parseDnfUnneeded(r.stdout), kernels, keep: installonlyLimit(conf) } }
  }
  const apt = anyTool('apt-get')
  if (apt?.scope === 'system') {
    const r = await run(apt.path, ['-s', 'autoremove'], slow)
    if (r.code !== 0) return { ok: false, message: `apt couldn’t list them: ${(r.stderr || r.stdout).trim().split('\n').pop()?.slice(0, 200) ?? r.code}` }
    return { ok: true, value: { command: 'sudo apt autoremove', mark: 'sudo apt-mark manual', packages: parseAptAutoremove(r.stdout), kernels: [], keep: null } }
  }
  return { ok: true, value: null }
}
