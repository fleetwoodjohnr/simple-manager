// Updates from the sources that installed each app: PackageKit (Linux system packages, through the sidecar),
// Flatpak, and Homebrew (macOS, experimental). The same path as removals: list → plan (bound to a token, 15 minutes,
// used once) → run one source at a time → check again, which is what decides whether each update is installed.
import { randomUUID } from 'node:crypto'
import type { Checked, UpdateItem, UpdateList, UpdateOutcome, UpdatePlan, UpdatePlanGroup, UpdatePlanPackage, UpdateResult, UpdateRun, UpdateSource } from '../shared/ipc-types'
import * as activity from './activity'
import * as devtools from './devtools'
import { inventory, safeArg } from './apps'
import * as custom from './custom'
import * as github from './github'
import { anyTool, packageDb, run, systemTool } from './exec'
import { call, SidecarError } from './sidecar'
import { getSettings, setSettings } from './store'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

// --- PackageKit (Linux)

interface PkUpdate { id: string; name: string; version: string; arch: string; repo: string; summary: string; installed: string | null; security: string; cves: string[]; bugs: string[]; restart: string | null; notes: string; issued: string; other_project?: string | null }

export function fromPackageKit(raw: unknown): UpdateItem[] {
  return (Array.isArray(raw) ? (raw as PkUpdate[]) : []).map((u) => ({
    id: `packagekit:${str(u.id)}`,
    key: `packagekit:${str(u.name)};${str(u.arch)}`,
    source: 'packagekit',
    name: str(u.name),
    kind: 'system',
    installed: str(u.installed) || null,
    available: str(u.version) || null,
    origin: str(u.repo),
    security: u.security === 'yes' || u.security === 'no' ? u.security : 'unknown',
    restart: u.restart === 'app' || u.restart === 'session' || u.restart === 'system' ? u.restart : null,
    notes: str(u.notes) || str(u.summary),
    issued: str(u.issued) || null,
    size: null,
    links: [...strs(u.cves), ...strs(u.bugs)],
    blocked: u.other_project ? `This is another program that is also called ${str(u.name)} (${str(u.other_project)}). Installing it would replace the one you have.` : null,
    skipped: false,
    experimental: false,
    detailsLater: (u as { later?: unknown }).later === true
  }))
}

// --- Flatpak

type Scope = 'user' | 'system'
const SCOPES: Scope[] = ['user', 'system']

/** `flatpak remote-ls --updates --columns=application,version,branch,arch,origin,ref,commit,download-size` rows,
 * with `flatpak list --columns=ref,version` (its refs have no app/ or runtime/ prefix) and the remotes that don't
 * check signatures. */
export function fromFlatpak(scope: Scope, updates: string, installed: string, unverified: Set<string>, names: Map<string, string>): UpdateItem[] {
  const have = new Map(installed.split('\n').map((l) => l.split('\t')).filter((c) => c.length >= 2).map(([ref, v]) => [ref.trim(), v.trim()]))
  const out: UpdateItem[] = []
  for (const line of updates.split('\n')) {
    const [app, version, branch, , origin, ref, commit, size] = line.split('\t').map((c) => c?.trim() ?? '')
    if (!ref || !/^(app|runtime)\/[^/\s]+\/[^/\s]+\/[^/\s]+$/.test(ref) || !safeArg(ref)) continue
    const isApp = ref.startsWith('app/')
    out.push({
      id: `flatpak:${scope}:${ref}@${commit || version}`,
      key: `flatpak:${scope}:${ref}`,
      source: 'flatpak',
      name: isApp ? (names.get(app) ?? app) : `${app} ${branch}`,
      kind: isApp ? 'app' : 'runtime',
      installed: have.get(ref.replace(/^(app|runtime)\//, '')) || null,
      available: version || null,
      origin,
      security: 'unknown',
      restart: isApp ? 'app' : null,
      notes: '',
      issued: null,
      size: size || null,
      links: [],
      blocked: unverified.has(origin) ? `Signature checking is turned off for the Flatpak remote ${origin}, so this update can’t be verified.` : null,
      skipped: false,
      experimental: false
    })
  }
  return out
}

/** A field of `flatpak info` or `flatpak remote-info` ("Date: 2026-12-02 15:38:25 +0000"). */
export const infoField = (text: string, field: string): string | null => new RegExp(`^\\s*${field}:\\s*(.+?)\\s*$`, 'm').exec(text)?.[1] ?? null

/** Remotes that are OCI registries (Fedora's own Flatpaks): Flatpak makes up its own commit id for an image when it
 * unpacks it, so the registry's id never matches the installed one. There, a build is told apart by its date. */
async function ociRemotes(flatpak: string, scope: Scope): Promise<Set<string>> {
  const r = await run(flatpak, ['remotes', `--${scope}`, '--columns=name,options'])
  return new Set(r.stdout.split('\n').map((l) => l.split('\t')).filter((c) => /(^|,)oci(,|$)/.test((c[1] ?? '').trim())).map((c) => c[0].trim()))
}

/** The build date Flatpak shows for a ref: installed (remote null) or offered by a remote. */
/** For a build installed from a registry: the registry's own id for it (`flatpak info`'s Alt-id), which is the
 * commit `remote-info` shows for that build. Its Date can differ while the build is the same. */
async function altId(flatpak: string, scope: Scope, ref: string): Promise<string | null> {
  const r = await run(flatpak, ['info', `--${scope}`, '--', ref], { timeoutMs: 60_000 })
  return r.code === 0 ? infoField(r.stdout, 'Alt-id') : null
}

/** remote-ls shows a commit cut to 12 characters: the installed build is that one when its id starts with it. */
export const sameBuild = (installed: string | null, offered: string) => !!installed && /^[0-9a-f]{12,64}$/.test(offered) && installed.startsWith(offered)

export interface FlatpakCommand {
  tool: string
  args: string[]
  /** commit: the reviewed one (a registry's: its Alt-id once installed). pinned: Flatpak was told to install exactly
   * it; otherwise the remote is asked again just before, and the run stops if it offers another one by then. */
  verify: { scope: Scope; ref: string; remote: string; commit: string; registry: boolean; pinned: boolean; name: string }
}

/** One reviewed Flatpak update. `--commit` only for your own installs: Flatpak's system helper refuses it from anyone
 * but root ("Can't update to a specific commit without root permissions"), and a registry can't be asked for one. */
export function flatpakCommand(tool: string, scope: Scope, ref: string, remote: string, commit: string, registry: boolean, name: string): FlatpakCommand {
  const pinned = scope === 'user' && !registry
  return { tool, args: ['update', '-y', '--noninteractive', `--${scope}`, ...(pinned ? [`--commit=${commit}`] : []), '--', ref], verify: { scope, ref, remote, commit, registry, pinned, name } }
}

async function flatpakItems(): Promise<{ items: UpdateItem[]; problems: string[]; checked: boolean }> {
  const flatpak = systemTool('flatpak')
  if (!flatpak) return { items: [], problems: [], checked: false }
  const inv = await inventory()
  const names = new Map(inv.ok ? inv.value.apps.filter((a) => a.source === 'flatpak').map((a) => [a.nativeId, a.name] as const) : [])
  const items: UpdateItem[] = []
  const problems: string[] = []
  let checked = false
  for (const scope of SCOPES) {
    const [ls, list, remotes] = await Promise.all([
      run(flatpak, ['remote-ls', '--updates', `--${scope}`, '--columns=application,version,branch,arch,origin,ref,commit,download-size'], { timeoutMs: 180_000 }),
      run(flatpak, ['list', `--${scope}`, '--columns=ref,version']),
      run(flatpak, ['remotes', `--${scope}`, '--columns=name,options'])
    ])
    if (ls.code !== 0) {
      const why = (ls.stderr || ls.stdout).trim().split('\n').pop()
      if (why && !/no remotes|not installed|doesn.t exist/i.test(why)) problems.push(`Flatpak (${scope === 'user' ? 'just for you' : 'for everyone'}): ${why}`)
      continue
    }
    checked = true
    const unverified = new Set(remotes.stdout.split('\n').map((l) => l.split('\t')).filter((c) => /no-gpg-verify/.test(c[1] ?? '')).map((c) => c[0].trim()))
    const oci = new Set(remotes.stdout.split('\n').map((l) => l.split('\t')).filter((c) => /(^|,)oci(,|$)/.test((c[1] ?? '').trim())).map((c) => c[0].trim()))
    for (const i of fromFlatpak(scope, ls.stdout, list.stdout, unverified, names)) {
      // `remote-ls --updates` compares commit ids, which never match for a registry: offered only when the build differs
      if (oci.has(i.origin ?? '')) {
        const ref = i.key.slice(`flatpak:${scope}:`.length)
        if (sameBuild(await altId(flatpak, scope, ref), i.id.slice(i.id.lastIndexOf('@') + 1))) continue
      }
      items.push(i)
    }
  }
  return { items, problems, checked }
}

// --- winget (Windows, experimental: run on CI runners only)

const WINGET_ID = /^[A-Za-z0-9][A-Za-z0-9.+_-]*$/
const WINGET_VERSION = /^[A-Za-z0-9][A-Za-z0-9.+_~-]*$/

/** `winget upgrade`'s first table (tests/fixtures holds a real one). Its headings are translated and names can hold
 * wide characters, so rows are read from the right: Source (when the heading line has five columns), Available,
 * Version and Id never hold spaces; the name is what comes before the id. Rows that don't fit are left out. */
export function fromWinget(text: string): UpdateItem[] {
  // Lines end in \r\n; progress spinners rewrite a line with \r: what is left after the last one is what was shown
  const lines = text.split('\n').map((l) => (l.replace(/\r$/, '').split('\r').pop() ?? '').trimEnd())
  const dash = lines.findIndex((l) => /^-{20,}$/.test(l))
  if (dash < 1) return []
  const withSource = lines[dash - 1].trim().split(/\s+/).length === 5
  const items: UpdateItem[] = []
  for (const line of lines.slice(dash + 1)) {
    const t = line.trim().split(/\s+/)
    if (!line.trim() || t.length < (withSource ? 5 : 4)) break // the table ends at its summary line or a blank one
    const source = withSource ? t.pop()! : 'winget'
    const [id, installed, available] = t.slice(-3)
    const name = line.slice(0, line.lastIndexOf(` ${id} `)).trim()
    if (source !== 'winget' || !name || !WINGET_ID.test(id) || !WINGET_VERSION.test(available) || !WINGET_VERSION.test(installed)) continue
    items.push({
      id: `winget:${id}@${available}`,
      key: `winget:${id}`,
      source: 'winget',
      name,
      kind: 'app',
      installed,
      available,
      origin: 'winget',
      security: 'unknown',
      restart: 'app',
      notes: '',
      issued: null,
      size: null,
      links: [],
      // Replacing winget while it runs would stop the update halfway
      blocked: id === 'Microsoft.AppInstaller' ? 'This is winget itself: update it through the Microsoft Store.' : null,
      skipped: false,
      experimental: true
    })
  }
  return items
}

// --- Homebrew (macOS, experimental)

export function fromBrew(json: string): UpdateItem[] {
  let data: { formulae?: unknown; casks?: unknown }
  try {
    data = JSON.parse(json)
  } catch {
    return []
  }
  const items: UpdateItem[] = []
  for (const [kind, list] of [['formula', data.formulae], ['cask', data.casks]] as const) {
    for (const f of Array.isArray(list) ? (list as Record<string, unknown>[]) : []) {
      const name = str(f.name)
      if (!safeArg(name)) continue
      const available = str(f.current_version) || null
      items.push({
        id: `brew:${kind}:${name}@${available}`,
        key: `brew:${kind}:${name}`,
        source: 'brew',
        name,
        kind: kind === 'cask' ? 'app' : 'tool',
        installed: strs(f.installed_versions).join(', ') || null,
        available,
        origin: 'Homebrew',
        security: 'unknown',
        restart: kind === 'cask' ? 'app' : null,
        notes: '',
        issued: null,
        size: null,
        links: [],
        blocked: f.pinned === true ? 'Pinned in Homebrew (brew unpin to allow updates).' : null,
        skipped: false,
        experimental: true
      })
    }
  }
  return items
}

// --- The list

let listing: Promise<Checked<UpdateList>> | null = null

/** `refresh` checks again; `force` (the user asked to) also downloads package lists whose cached copy hasn't expired.
 * Not while updates are being installed: that run checks again when it ends. */
export function list(refresh = false, force = refresh): Promise<Checked<UpdateList>> {
  if (!listing || (refresh && !applying)) listing = check(force, refresh)
  return listing
}

/** GitHub apps only, put into the list there is: quick, so new releases show up between full checks. Gives the updates
 * that weren't in it before; none when there is no list yet, or updates are being installed. */
export async function listGithub(): Promise<UpdateItem[]> {
  const was = listing
  const before = was && !applying ? await was : null
  if (!before?.ok) return []
  const now = await check(true, true, new Set(['github']))
  if (!now.ok || listing !== was || applying) return []
  const others = before.value.problems.filter((p) => !before.value.github.some((g) => p.startsWith(`${g.name} (github.com/`) || p.startsWith(`${g.name}: `)))
  const items = [...before.value.items.filter((i) => i.source !== 'github'), ...now.value.items]
  listing = Promise.resolve({ ok: true, value: { ...before.value, items, github: now.value.github, problems: [...others, ...now.value.problems] } })
  const had = new Set(before.value.items.map((i) => i.id))
  return now.value.items.filter((i) => !had.has(i.id) && !i.skipped)
}

/** Every source, or only those given (after an update: just the ones that ran, which is quicker). */
async function check(force: boolean, refresh: boolean, only?: ReadonlySet<UpdateSource>): Promise<Checked<UpdateList>> {
  const want = (s: UpdateSource) => !only || only.has(s)
  const items: UpdateItem[] = []
  const problems: string[] = []
  const checked: string[] = []
  const notChecked: string[] = []
  const byHand: UpdateList['byHand'] = []
  const onGithub: UpdateList['github'] = []
  if (process.platform === 'linux') {
    const [pk, fp] = await Promise.all([
      !want('packagekit') ? [] : call<{ updates: unknown; refresh_problem: string | null }>('packages.updates', { force }, 10 * 60_000).then(
        (r) => {
          if (r.refresh_problem) problems.push(`System packages: ${r.refresh_problem}`)
          checked.push('system packages')
          return fromPackageKit(r.updates)
        },
        (e: Error) => {
          problems.push(`System packages: ${e.message}`)
          return []
        }
      ),
      want('flatpak') ? flatpakItems() : { items: [], problems: [], checked: false }
    ])
    items.push(...pk, ...fp.items)
    problems.push(...fp.problems)
    if (fp.checked) checked.push('Flatpak')
    notChecked.push('Snaps', 'AppImages and apps installed by hand that aren’t GitHub apps')
  } else if (process.platform === 'darwin' && want('brew')) {
    const brew = systemTool('brew')
    if (brew) {
      const r = await run(brew, ['outdated', '--json=v2'], { timeoutMs: 180_000 })
      if (r.code === 0) {
        items.push(...fromBrew(r.stdout))
        checked.push('Homebrew')
      } else problems.push(`Homebrew: ${(r.stderr || r.stdout).trim().split('\n').pop()}`)
    }
    notChecked.push('App Store apps', 'apps installed by hand', 'macOS itself')
  } else if (process.platform === 'win32' && want('winget')) {
    const winget = anyTool('winget')
    if (winget) {
      const r = await run(winget.path, ['upgrade', '--source', 'winget', '--disable-interactivity'], { timeoutMs: 180_000 })
      const found = fromWinget(r.stdout)
      // a table with no row understood is not "no updates"
      if (!found.length && /^-{20,}\r?$/m.test(r.stdout)) problems.push('winget: its list of updates couldn’t be read.')
      else if (r.code === 0 || found.length) {
        items.push(...found)
        checked.push('winget')
      } else problems.push(`winget: ${(r.stderr || r.stdout).trim().split('\n').pop()}`)
    }
    notChecked.push('apps from installers winget doesn’t know', 'Microsoft Store apps', 'Windows itself')
  } else if (!only) notChecked.push('apps installed by hand')
  // GitHub apps need the installed versions: a fresh scan when checking again (after an update, too)
  const inv = want('github') || want('tools') || want('custom') ? await inventory(refresh) : null
  if (inv?.ok) {
    if (want('github')) {
      const gh = await github.items(inv.value.apps, force) // only when you ask: a recheck after updating uses the cache
      items.push(...gh.items)
      problems.push(...gh.problems)
      onGithub.push(...gh.status)
      checked.push('GitHub and Simple Suite apps')
    }
    if (want('tools')) {
      const dt = await devtools.check(inv.value.apps)
      items.push(...dt.items)
      problems.push(...dt.problems)
      checked.push('developer tools (cargo, pipx, npm)')
    }
    if (want('custom')) {
      const cs = await custom.items(inv.value.apps)
      items.push(...cs.items)
      problems.push(...cs.problems)
      byHand.push(...cs.byHand)
      if (cs.count) checked.push('apps with their own update sources')
    }
  } else if (inv) problems.push(`GitHub apps: ${inv.message}`)
  const skipped = new Set((await getSettings()).skippedUpdates)
  for (const i of items) i.skipped = skipped.has(`${i.key}@${i.available}`)
  return { ok: true, value: { items, problems, checked, notChecked, byHand, github: onGithub, checkedAt: Date.now() } }
}

export async function skip(id: string, on: boolean): Promise<Checked<UpdateList>> {
  const l = await list()
  const item = l.ok ? l.value.items.find((i) => i.id === id) : undefined
  if (!l.ok || !item) return { ok: false, message: 'That update is not in the list any more. Check again.' }
  const mark = `${item.key}@${item.available}`
  const current = (await getSettings()).skippedUpdates.filter((s) => s !== mark)
  await setSettings({ skippedUpdates: (on ? [...current, mark] : current).slice(-500) })
  item.skipped = on
  activity.record('updates', `${on ? 'Skipped' : 'Offered again:'} ${item.name} ${item.available ?? ''}`.trim(), 'ok')
  return l
}

/** Reads the release notes the list skipped for time (PackageKit's apt backend downloads each changelog). */
export async function detail(id: string): Promise<Checked<UpdateItem>> {
  const l = await list()
  const item = l.ok ? l.value.items.find((i) => i.id === id) : undefined
  if (!l.ok || !item) return { ok: false, message: 'That update is not in the list any more. Check again.' }
  if (!item.detailsLater) return { ok: true, value: item }
  try {
    const d = await call<{ cves: unknown; bugs: unknown; restart: unknown; notes: unknown; issued: unknown } | null>('packages.update_detail', { id: id.slice('packagekit:'.length) }, 3 * 60_000)
    if (d) {
      if (strs(d.cves).length) item.security = 'yes'
      item.links = [...strs(d.cves), ...strs(d.bugs)]
      item.restart = d.restart === 'app' || d.restart === 'session' || d.restart === 'system' ? d.restart : null
      item.notes = str(d.notes) || item.notes
      item.issued = str(d.issued) || null
    }
    item.detailsLater = false
    return { ok: true, value: item }
  } catch (e) {
    return { ok: false, message: `Couldn’t read the release notes: ${(e as Error).message}` }
  }
}

// --- Plans

interface Run {
  group: UpdatePlanGroup
  items: UpdateItem[]
  /** PackageKit: the reviewed plan's package-ids; others: fixed argv per command. */
  expect?: string[]
  /** `verify`: Flatpak's installed build must be the reviewed one afterwards. */
  commands?: { tool: string; args: string[]; verify?: FlatpakCommand['verify'] }[]
  /** GitHub: downloaded, checked files and how each is installed. */
  steps?: github.Step[]
}
const pending = new Map<string, { runs: Run[]; expires: number }>()
const PLAN_LIFETIME = 15 * 60_000
const TITLE: Record<UpdateSource, string> = { packagekit: 'System packages', flatpak: 'Flatpak', brew: 'Homebrew', winget: 'winget', github: 'GitHub', custom: 'Other sources', tools: 'Developer tools' }

const pkg = (i: UpdateItem, role: 'selected' | 'other' = 'selected'): UpdatePlanPackage => ({ name: i.name, version: i.available ?? '', arch: '', repo: i.origin, action: 'update', role })

async function planSource(source: UpdateSource, items: UpdateItem[]): Promise<Run> {
  const group: UpdatePlanGroup = { source, title: TITLE[source], packages: items.map((i) => pkg(i)), blocked: [], notes: [], access: [], needsPassword: false, experimental: source === 'brew' || source === 'winget' }
  if (source === 'github' || source === 'custom') {
    group.experimental = items.some((i) => i.experimental)
    return { group, items, steps: await github.plan(items, group) }
  }
  for (const i of items) if (i.blocked) group.blocked.push(`${i.name}: ${i.blocked}`)
  if (source === 'packagekit') {
    group.needsPassword = true
    try {
      const r = await call<{ plan: Record<string, unknown>[]; blocked: unknown }>('packages.plan_update', { ids: items.map((i) => i.id.slice('packagekit:'.length)) }, 10 * 60_000)
      group.packages = (r.plan ?? []).map((p) => ({ name: str(p.name), version: str(p.version), arch: str(p.arch), repo: str(p.repo), action: p.action === 'remove' || p.action === 'install' ? p.action : 'update', role: p.role === 'selected' ? 'selected' : 'other' }))
      group.blocked.push(...strs(r.blocked))
      group.notes.push('Your system may ask for your administrator password.')
      return { group, items, expect: (r.plan ?? []).map((p) => str(p.id)) }
    } catch (e) {
      group.blocked.push((e as Error).message)
      return { group, items }
    }
  }
  if (source === 'tools') {
    const commands: NonNullable<Run['commands']> = []
    for (const i of items) {
      const c = devtools.command(i)
      if (typeof c === 'string') group.blocked.push(`${i.name}: ${c}`)
      else commands.push(c)
    }
    group.notes.push('These run as you, one after another. Each tool’s own build and install steps run too, as when you install it yourself; the registry’s checksum is the only check.')
    if (items.some((i) => i.key.startsWith('tools:cargo:'))) group.notes.push('cargo builds from source: this can take several minutes.')
    if (items.some((i) => i.key.startsWith('tools:pipx:'))) group.notes.push('pipx installs the newest version, which may be newer than the one shown.')
    return { group, items, commands }
  }
  const tool = source === 'winget' ? (anyTool('winget')?.path ?? null) : systemTool(source === 'flatpak' ? 'flatpak' : 'brew')
  if (!tool) {
    group.blocked.push(`${TITLE[source]} is not installed.`)
    return { group, items }
  }
  const commands: NonNullable<Run['commands']> = []
  if (source === 'flatpak') {
    // Exactly the commit reviewed here, one ref at a time, with any access it adds shown first: `flatpak update`
    // alone would take whatever is newest when it runs and accept new permissions without asking.
    const oci = new Map<Scope, Set<string>>()
    for (const i of items) {
      const [, scope, ref] = i.key.split(':') as [string, Scope, string]
      try {
        if (!oci.has(scope)) oci.set(scope, await ociRemotes(tool, scope))
        const registry = oci.get(scope)!.has(i.origin ?? '')
        const r = await call<{ commit: string; added: Record<string, string[]> }>('flatpak.update_check', { scope, remote: i.origin, ref }, 5 * 60_000)
        for (const [category, list] of Object.entries(r.added)) for (const item of list) group.access.push({ app: i.name, category, item })
        commands.push(flatpakCommand(tool, scope, ref, i.origin!, r.commit, registry, i.name))
        if (scope === 'system') group.needsPassword = true
      } catch (e) {
        group.blocked.push(`${i.name}: ${(e as Error).message}`)
      }
    }
    group.notes.push('Flatpak may also update or install the runtimes these apps need. Apps that are open use the new version after they restart.')
  } else if (source === 'winget') {
    // Exactly the reviewed version, from the winget source only, one package at a time
    for (const i of items) commands.push({ tool, args: ['upgrade', '--id', i.key.slice('winget:'.length), '--exact', '--version', i.available!, '--source', 'winget', '--silent', '--disable-interactivity', '--accept-package-agreements', '--accept-source-agreements'] })
    group.notes.push('Each update runs its publisher’s installer through winget, which may ask for administrator approval. winget accepts each package’s license agreement for you, as `winget upgrade --accept-package-agreements` does.')
  } else {
    for (const kind of ['formula', 'cask'] as const) {
      const names = items.filter((i) => i.key.startsWith(`brew:${kind}:`)).map((i) => i.name)
      if (names.length) commands.push({ tool, args: ['upgrade', ...(kind === 'cask' ? ['--cask'] : []), '--', ...names] })
    }
  }
  return { group, items, commands }
}

export async function plan(ids: unknown): Promise<Checked<UpdatePlan>> {
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every((i) => typeof i === 'string')) return { ok: false, message: 'Choose at least one update.' }
  const l = await list()
  if (!l.ok) return l
  const chosen = l.value.items.filter((i) => ids.includes(i.id))
  if (chosen.length !== new Set(ids).size) return { ok: false, message: 'Some of these updates are not in the list any more. Check again.' }
  const runs: Run[] = []
  for (const source of ['packagekit', 'flatpak', 'brew', 'winget', 'github', 'custom', 'tools'] as const) {
    const items = chosen.filter((i) => i.source === source)
    if (items.length) runs.push(await planSource(source, items))
  }
  for (const [k, p] of pending) if (p.expires < Date.now()) pending.delete(k)
  const token = randomUUID()
  pending.set(token, { runs, expires: Date.now() + PLAN_LIFETIME })
  return { ok: true, value: { token, groups: runs.map((r) => r.group) } }
}

async function execute(r: Run): Promise<UpdateOutcome | null> {
  const { group } = r
  if (group.source === 'github' || group.source === 'custom') {
    const why = await github.install(r.steps ?? [])
    return why ? { source: group.source, title: group.title, outcome: 'failed', message: why } : null
  }
  if (group.source === 'packagekit') {
    try {
      const res = await packageDb(() => call<{ not_updated: string[]; error: string | null }>('packages.update', { ids: r.items.map((i) => i.id.slice('packagekit:'.length)), expect: r.expect ?? [] }, 4 * 60 * 60_000))
      if (res.error && res.not_updated.length) return { source: group.source, title: group.title, outcome: 'failed', message: res.error }
      return null
    } catch (e) {
      const err = e as Error
      if (err instanceof SidecarError && err.code === 'not-authorized') return { source: group.source, title: group.title, outcome: 'cancelled', message: err.message }
      if (err instanceof SidecarError && (err.code === 'changed' || err.code === 'blocked')) return { source: group.source, title: group.title, outcome: 'not-updated', message: err.message }
      return { source: group.source, title: group.title, outcome: 'failed', message: err.message }
    }
  }
  // Each command on its own: one that fails doesn't stop the others (checking again says which were installed)
  const failures: string[] = []
  for (const c of r.commands ?? []) {
    const v = c.verify
    if (v && !v.pinned) {
      const now = await run(c.tool, ['remote-info', `--${v.scope}`, '--show-commit', '--', v.remote, v.ref], { timeoutMs: 5 * 60_000 })
      if (now.stdout.trim() !== v.commit) {
        failures.push(now.code === 0 ? `${v.name}: a newer build came out since you reviewed it, so it wasn’t installed. Review the updates again.` : `${v.name}: ${v.remote} couldn’t be asked about it just now, so it wasn’t installed.`)
        continue
      }
    }
    const res = await run(c.tool, c.args, { timeoutMs: 2 * 60 * 60_000 })
    if (res.code !== 0) {
      const why = (res.stderr || res.stdout).trim().split('\n').slice(-3).join(' ').slice(0, 400)
      failures.push(res.timedOut ? 'It took more than two hours and was stopped.' : why || `It stopped with code ${res.code}.`)
    } else if (v) {
      const installed = v.registry ? await altId(c.tool, v.scope, v.ref) : (await run(c.tool, ['info', `--${v.scope}`, '--show-commit', '--', v.ref])).stdout.trim()
      if (installed !== v.commit) failures.push(`${v.name}: the installed version is not the one reviewed.`)
    }
  }
  return failures.length ? { source: group.source, title: group.title, outcome: 'failed', message: failures.join(' ') } : null
}

let applying = false
/** The run going now, or the last one until you've seen it: Updates reads it when you come back to it. */
let current: UpdateRun | null = null
export function runNow(seen: boolean): UpdateRun | null {
  if (seen && current?.done) current = null
  return current
}

/** One install run at a time, yours or an automatic one: they would compete for the same package manager locks. */
export async function apply(token: unknown): Promise<UpdateResult> {
  if (applying) return { outcomes: [], list: { ok: false, message: 'Other updates are being installed (perhaps automatic ones). Review again when they finish.' } }
  applying = true
  let outcomes: UpdateOutcome[] | string
  try {
    outcomes = await applyNow(token)
  } finally {
    applying = false
    if (current) current.done = true
  }
  if (typeof outcomes === 'string') return { outcomes: [], list: { ok: false, message: outcomes } }
  // The whole list again, after each source has been checked and recorded: you may be elsewhere by then
  listing = check(false, false)
  return { outcomes, list: await listing }
}

async function applyNow(token: unknown): Promise<UpdateOutcome[] | string> {
  const p = typeof token === 'string' ? pending.get(token) : undefined
  if (typeof token === 'string') pending.delete(token)
  if (!p || p.expires < Date.now()) return 'That review has expired. Review the updates again.'
  const run: UpdateRun = { started: Date.now(), done: false, sources: p.runs.map((r) => ({ source: r.group.source, title: r.group.title, names: r.items.map((i) => i.name), state: 'waiting', outcome: null })) }
  current = run
  const outcomes: UpdateOutcome[] = []
  for (const [n, r] of p.runs.entries()) {
    // One source at a time: they would otherwise compete for the same package manager locks.
    const step = run.sources[n]
    step.state = 'running'
    const f = r.group.blocked.length ? { source: r.group.source, title: r.group.title, outcome: 'blocked' as const, message: r.group.blocked.join(' ') } : await execute(r)
    // Checked at once, this source only, and recorded: a run cut short still says what it did
    const after = f?.outcome === 'blocked' ? null : await check(false, true, new Set([r.group.source]))
    const o = verdict(r, f, after)
    activity.record('updates', o.outcome === 'updated' ? `Updated ${r.group.title}: ${r.items.map((i) => i.name).join(', ')}` : `Update ${r.group.title}`, o.outcome === 'updated' ? 'ok' : o.outcome === 'cancelled' ? 'cancelled' : 'failed', o.message)
    outcomes.push(o)
    step.state = 'done'
    step.outcome = o
  }
  return outcomes
}

/** What became of one source: its own failure stands (an update missing from the new list isn't proof it was
 * installed); otherwise what is still offered says. */
function verdict(r: Run, f: UpdateOutcome | null, after: Checked<UpdateList> | null): UpdateOutcome {
  const base = { source: r.group.source, title: r.group.title }
  if (!after) return f ?? { ...base, outcome: 'failed', message: 'It didn’t run.' }
  if (!after.ok) return f ?? { ...base, outcome: 'failed', message: `It finished, but Simple Manager could not check the result: ${after.message}` }
  const still = new Set(after.value.items.map((i) => i.id))
  const left = r.items.filter((i) => still.has(i.id))
  if (f) return left.length > 0 && left.length < r.items.length ? { ...f, outcome: 'partly', message: `Still offered: ${left.map((i) => i.name).join(', ')}. ${f.message}` } : f
  if (left.length === 0) return { ...base, outcome: 'updated', message: `${r.items.length === 1 ? r.items[0].name : `${r.items.length} updates`}: installed.` }
  if (left.length < r.items.length) return { ...base, outcome: 'partly', message: `Still offered: ${left.map((i) => i.name).join(', ')}.` }
  return { ...base, outcome: 'failed', message: 'It finished, but these updates are still offered.' }
}
