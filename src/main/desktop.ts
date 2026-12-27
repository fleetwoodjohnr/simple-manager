// Desktop & Customization (spec §23, Linux, GNOME): Desktop Studio's settings, presets and profiles through the
// sidecar, and handing its desktop parts (widgets, tiling, effects) to Simple Manager's own GNOME extension. Nothing
// here asks for a password: these are your own settings.
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { CastPlan, CastState, Checked, DesktopIcons, DesktopOutcome, IconLook, DesktopOwner, DesktopPage, DesktopRules, DesktopSettings, DesktopShortcuts, DesktopWidgets, PlaceResult, UpdatePlanPackage } from '../shared/ipc-types'
import { net } from 'electron'
import metadata from '../../packaging/gnome-extension/metadata.json'
import * as activity from './activity'
import { packageDb, runTool, systemTool } from './exec'
import { detect } from './platform/detect'
import { call } from './sidecar'
import { EXTENSION, extensionInstalled, formatStrv, parseStrv, shellFlag, shellSetting } from './shell-extension'

export const DESKTOP_STUDIO = 'desktop-studio@jrf.local'
/** The first version of our extension that has the desktop parts. */
const WITH_DESKTOP = 2
/** The version this build installs, read when it is built, so it can't fall behind. GNOME keeps running the one it loaded
 * at login, so an older one running means a login is due. */
const CURRENT = metadata.version

const dataDirs = () => [process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'), ...(process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')].filter(Boolean)
const studioInstalled = () => dataDirs().some((d) => existsSync(path.join(d, 'gnome-shell', 'extensions', DESKTOP_STUDIO, 'metadata.json')))

/** Who runs the desktop parts, from GNOME's settings and what the running shell has loaded. */
export function toOwner(s: { info: string | null; enabled: string[]; disabled: string[]; allOff: boolean; studio: boolean; asked: boolean }): DesktopOwner {
  const on = (uuid: string) => s.enabled.includes(uuid) && !s.disabled.includes(uuid)
  const studioOn = s.studio && on(DESKTOP_STUDIO)
  const version = Number(/Version:\s*(\d+)/.exec(s.info ?? '')?.[1] ?? 0)
  const state = /State:\s*(.+)/.exec(s.info ?? '')?.[1].trim() ?? ''
  const waiting =
    version < WITH_DESKTOP
      ? 'Log out and back in first: GNOME is still running the extension from before this update, or hasn’t found it yet.'
      : ['ERROR', 'OUT OF DATE'].includes(state)
        ? `GNOME Shell couldn’t start Simple Manager’s extension (${state.toLowerCase()}).`
        : s.allOff
          ? 'GNOME’s extensions are turned off (Extensions app → Use Extensions).'
          : null
  const running = studioOn ? 'studio' : s.asked && on(EXTENSION) && !waiting ? 'manager' : 'none'
  const outdated =
    version >= WITH_DESKTOP && version < CURRENT && on(EXTENSION)
      ? 'Log out and back in to finish the update. GNOME still runs the previous version of Simple Manager’s desktop parts, so new looks and settings are saved but don’t show until then.'
      : null
  return { running, adopted: s.asked, studioInstalled: s.studio, waiting, outdated }
}

async function owner(): Promise<DesktopOwner | null> {
  if (!extensionInstalled()) return null
  const [enabled, disabled, allOff, info] = await Promise.all([
    shellSetting('enabled-extensions'),
    shellSetting('disabled-extensions'),
    shellSetting('disable-user-extensions'),
    runTool('gnome-extensions', ['info', EXTENSION], { timeoutMs: 5000 })
  ])
  if (enabled === null) return null
  return toOwner({
    info: info?.code === 0 ? info.stdout : null,
    enabled: parseStrv(enabled),
    disabled: parseStrv(disabled ?? ''),
    allOff: allOff === 'true',
    studio: studioInstalled(),
    asked: existsSync(shellFlag('desktop'))
  })
}

/** Why a new login is due, in words, or null. */
export async function loginDue(): Promise<string | null> {
  if ((await supported()) !== null) return null
  return (await owner())?.outdated ?? null
}

/** GNOME's own dialog, which asks before it logs anyone out. */
export async function logOut(): Promise<Checked<null>> {
  const r = await runTool('gnome-session-quit', ['--logout'], { timeoutMs: 10_000 })
  return r?.code === 0 ? { ok: true, value: null } : { ok: false, message: 'GNOME didn’t open its log-out dialog. Log out from the menu at the edge of your screen.' }
}

// -- casting to a TV or projector: the extension does it with GNOME Network Displays; here is only what sets that up ------

const CAST = 'gnome-network-displays'

export async function castState(): Promise<CastState> {
  const devices = await runTool('nmcli', ['-t', '-f', 'TYPE', 'device'], { timeoutMs: 5000 })
  return {
    program: systemTool(`${CAST}-daemon`) ? 'ready' : systemTool(CAST) ? 'old' : 'missing',
    miracast: devices?.code === 0 ? devices.stdout.split('\n').includes('wifi-p2p') : null
  }
}

/** The desktop can only use a version with the service of 0.99: an older one isn't installed for nothing. */
export const castTooOld = (version: string) => {
  const [major, minor] = version.split(/[.~+-]/).map(Number)
  return !(major > 0 || minor >= 99)
}

/** The package-ids of the plan that was shown last: exactly that is installed, or nothing. */
let castReviewed: string[] | null = null

export async function castPlan(): Promise<Checked<CastPlan>> {
  castReviewed = null
  const text = (v: unknown) => (typeof v === 'string' ? v : '')
  try {
    const r = await call<{ plan: Record<string, unknown>[]; blocked: unknown }>('packages.plan_add', { name: CAST }, 10 * 60_000)
    const blocked = Array.isArray(r.blocked) ? r.blocked.map(String) : []
    const version = text(r.plan.find((p) => p.role === 'selected')?.version)
    if (!blocked.length && castTooOld(version)) blocked.push(`Your system’s repositories have GNOME Network Displays ${version}. Casting from the island and quick settings needs 0.99 or newer, which comes with a newer version of your system.`)
    if (!blocked.length) castReviewed = r.plan.map((p) => text(p.id))
    return {
      ok: true,
      value: {
        packages: r.plan.map((p): UpdatePlanPackage => ({ name: text(p.name), version: text(p.version), arch: text(p.arch), repo: text(p.repo), action: p.action === 'remove' || p.action === 'update' ? p.action : 'install', role: p.role === 'selected' ? 'selected' : 'other' })),
        blocked
      }
    }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

export async function castInstall(): Promise<Checked<null>> {
  const expect = castReviewed
  castReviewed = null
  if (!expect) return { ok: false, message: 'Look at what will be installed first.' }
  const label = 'Installed GNOME Network Displays for casting'
  try {
    const r = await packageDb(() => call<{ installed: boolean; error: string | null }>('packages.add', { name: CAST, expect }, 4 * 60 * 60_000))
    if (!r.installed) throw new Error(r.error ?? 'The package manager didn’t install it and gave no reason.')
    activity.record('desktop', label, 'ok')
    return { ok: true, value: null }
  } catch (e) {
    activity.record('desktop', label, 'failed', (e as Error).message)
    return { ok: false, message: (e as Error).message }
  }
}

/** The version whose notice was shown is kept in `file`: one notification for each update, not one at each start. */
export async function loginNotice(file: string, show: (text: string) => void): Promise<void> {
  const due = await loginDue()
  if (!due || (await readFile(file, 'utf8').catch(() => '')) === String(CURRENT)) return
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, String(CURRENT))
  show(due)
}

async function supported(): Promise<string | null> {
  const info = await detect()
  if (info.os.family !== 'linux' || !/gnome/i.test(info.desktop.environment ?? '')) return 'Desktop customization works with GNOME on Linux.'
  return null
}

/** At each start: a modern look from before an update gets the settings that came with it, without pressing its button again. */
export async function topUpLook(): Promise<void> {
  if (await supported()) return
  const label = 'Brought the modern look up to date'
  try {
    const { changed } = await call<{ changed: string[] }>('desktop.look.top-up')
    if (changed.length) activity.record('desktop', label, 'ok')
  } catch (e) {
    activity.record('desktop', label, 'failed', (e as Error).message)
  }
}

const settings = async (): Promise<Checked<DesktopSettings>> => {
  try {
    return { ok: true, value: await call<DesktopSettings>('desktop.state') }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

export async function shortcuts(): Promise<Checked<DesktopShortcuts>> {
  const reason = await supported()
  if (reason) return { ok: false, message: reason }
  try {
    return { ok: true, value: await call<DesktopShortcuts>('desktop.shortcuts') }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

export async function rules(): Promise<Checked<DesktopRules>> {
  const reason = await supported()
  if (reason) return { ok: false, message: reason }
  try {
    return { ok: true, value: await call<DesktopRules>('desktop.rules') }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

export async function widgets(): Promise<Checked<DesktopWidgets>> {
  const reason = await supported()
  if (reason) return { ok: false, message: reason }
  try {
    return { ok: true, value: await call<DesktopWidgets>('widgets.state') }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

/** Places by name, for a weather widget: Open-Meteo's geocoding, asked only when the person searches. */
export async function places(query: unknown): Promise<Checked<PlaceResult[]>> {
  if (!str(query, 100) || !query.trim()) return { ok: false, message: 'Type the name of a town or city.' }
  try {
    const r = await net.fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query.trim())}&count=5&language=en&format=json`, {
      headers: { Accept: 'application/json', 'User-Agent': 'Simple-Manager' },
      credentials: 'omit',
      cache: 'no-store'
    })
    if (!r.ok) return { ok: false, message: `The place search answered ${r.status}.` }
    const body = (await r.json()) as { results?: Record<string, unknown>[] }
    const found: PlaceResult[] = []
    for (const x of body.results ?? []) {
      const { latitude, longitude } = x
      if (typeof latitude !== 'number' || typeof longitude !== 'number') continue
      const name = [x.name, x.admin1, x.country].filter((p): p is string => typeof p === 'string' && p.length > 0).join(', ')
      if (name) found.push({ name: name.slice(0, 200), latitude, longitude })
    }
    return { ok: true, value: found.slice(0, 5) }
  } catch {
    return { ok: false, message: 'The place search couldn’t be reached. Check your connection.' }
  }
}

export async function page(): Promise<DesktopPage> {
  const reason = await supported()
  if (reason) return { supported: false, reason }
  const [who, state] = await Promise.all([owner(), settings()])
  return { supported: true, owner: who, settings: state }
}

const str = (v: unknown, max = 100): v is string => typeof v === 'string' && v.length <= max
/** A widget option: a switch, a number, text, a list of text, or a place {place, latitude, longitude}. */
const widgetValue = (v: unknown): boolean =>
  typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || str(v, 600) ||
  (Array.isArray(v) && v.length <= 40 && v.every((x) => str(x, 500))) ||
  (!!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length <= 3 && Object.values(v).every((x) => typeof x === 'string' ? x.length <= 200 : typeof x === 'number' && Number.isFinite(x)))
const value = (v: unknown) => typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || str(v, 4096) || (Array.isArray(v) && v.length <= 200 && v.every((x) => str(x, 255)))

/** The sidecar's desktop.* method for a request from the page, or null if it isn't one. The sidecar checks them again. */
export function toCall(c: unknown): [method: string, params: Record<string, unknown>, label: string | null] | null {
  const r = (c ?? {}) as Record<string, unknown>
  if (r.op === 'draft' && (r.mode === 'apply' || r.mode === 'try' || r.mode === 'save') &&
      (r.name === undefined || str(r.name, 60)) && Array.isArray(r.changes) && r.changes.length > 0 && r.changes.length <= 160 &&
      r.changes.every(e => e && str(e.id) && value(e.before) && value(e.value)) && JSON.stringify(r.changes).length <= 512_000) {
    const labels = { apply: 'Applied desktop changes', try: 'Tried desktop changes', save: 'Saved a desktop draft as a profile' }
    return ['desktop.draft', { mode: r.mode, name: r.name ?? '', changes: r.changes }, labels[r.mode]]
  }
  if (r.op === 'set' && str(r.id) && value(r.value)) return ['desktop.set', { id: r.id, value: r.value }, 'Changed a desktop setting']
  if (r.op === 'reset' && str(r.section)) return ['desktop.reset', { section: r.section }, 'Reset desktop settings']
  const hex = (v: unknown) => str(v, 7) && /^#[0-9a-fA-F]{6}$/.test(v)
  if (r.op === 'look' && hex(r.color) && hex(r.accent) && typeof r.wallpaper === 'boolean' && typeof r.windows === 'boolean')
    return ['desktop.look', { color: r.color, accent: r.accent, wallpaper: r.wallpaper, windows: r.windows }, 'Changed the desktop to the modern look']
  if (r.op === 'look-undo') return ['desktop.look.undo', {}, 'Put the old desktop back']
  if (r.op === 'preview' && str(r.profile)) return ['desktop.preview', { profile: r.profile }, null]
  if (r.op === 'keep') return ['desktop.keep', {}, 'Kept a desktop preset']
  if (r.op === 'revert') return ['desktop.revert', {}, null]
  if (r.op === 'save' && str(r.name, 80)) return ['desktop.save', { name: r.name }, 'Saved the desktop as a profile']
  if (r.op === 'delete' && str(r.profile)) return ['desktop.delete', { profile: r.profile }, 'Deleted a desktop profile']
  if (r.op === 'duplicate' && str(r.profile) && str(r.name, 80)) return ['desktop.duplicate', { profile: r.profile, name: r.name }, 'Copied a desktop profile']
  if (r.op === 'rename' && str(r.profile) && str(r.name, 80)) return ['desktop.rename', { profile: r.profile, name: r.name }, 'Renamed a desktop profile']
  // desktop icons: the sidecar checks each path and name again (launchers.py)
  if (r.op === 'icon-add-app' && str(r.app, 255)) return ['icons.add_app', { app: r.app }, 'Put an app on the desktop']
  if (r.op === 'icon-add-own' && str(r.name, 80) && str(r.program, 1024) && str(r.icon, 1024) && typeof r.terminal === 'boolean')
    return ['icons.add_launcher', { name: r.name, program: r.program, icon: r.icon, terminal: r.terminal }, 'Made a desktop icon for a program']
  if (r.op === 'icon-remove' && str(r.file, 255)) return ['icons.remove', { file: r.file }, 'Took an icon off the desktop']
  if (r.op === 'icon-style' && r.changes && typeof r.changes === 'object' && !Array.isArray(r.changes)) {
    const changes = r.changes as Record<string, unknown>
    const colour = (v: unknown) => str(v, 7) && /^#[0-9a-fA-F]{6}$/.test(v)
    const fields: Record<string, (v: unknown) => boolean> = {
      material: (v) => ['system', 'solid', 'frosted', 'liquid'].includes(v as string),
      artwork: (v) => v === 'original' || v === 'monochrome',
      foreground_mode: (v) => v === 'auto' || v === 'custom',
      tint: colour,
      foreground: colour,
      opacity: (v) => typeof v === 'number' && v >= 0.05 && v <= 1,
      size: (v) => str(v, 20),
      spacing: (v) => ['normal', 'closer', 'much-closer'].includes(v as string),
      theme: (v) => str(v, 200) // the sidecar takes only an installed theme
    }
    const keys = Object.keys(changes)
    if (keys.length > 0 && keys.every((k) => Object.hasOwn(fields, k) && fields[k](changes[k])))
      return ['icons.style_set', { changes: Object.fromEntries(keys.map((k) => [k, changes[k]])) }, 'Changed how desktop icons look']
  }
  // folder colours: a new folder only as chosen in the folder picker (folders.py checks the rest)
  const uri = (v: unknown): v is string => str(v, 4096) && v.startsWith('file:///')
  if (r.op === 'folder-color' && str(r.path, 4096) && (pickedFolders.has(r.path) || listedFolders.has(r.path)) && str(r.color, 7) && /^#[0-9a-fA-F]{6}$/.test(r.color))
    return ['folders.apply', { path: r.path, color: r.color }, 'Coloured a folder']
  if (r.op === 'folder-reset' && uri(r.uri)) return ['folders.reset', { uri: r.uri }, 'Reset a folder’s colour']
  if (r.op === 'folder-forget' && uri(r.uri)) return ['folders.forget', { uri: r.uri }, 'Forgot a moved folder’s colour']
  if (r.op === 'folder-locate' && uri(r.uri) && str(r.path, 4096) && pickedFolders.has(r.path)) return ['folders.relocate', { uri: r.uri, path: r.path }, 'Found a moved folder again']
  if (r.op === 'folder-shortcut' && uri(r.uri) && typeof r.on === 'boolean')
    return ['folders.shortcut', { uri: r.uri, on: r.on }, r.on ? 'Put a folder on the desktop' : 'Took a folder off the desktop']
  const replace = r.replace === true
  if (r.op === 'shortcut' && str(r.schema, 120) && str(r.key, 80) && str(r.accelerator, 80))
    return ['desktop.shortcut.set', { schema: r.schema, key: r.key, accelerator: r.accelerator, replace }, r.accelerator ? 'Changed a keyboard shortcut' : 'Cleared a keyboard shortcut']
  if (r.op === 'shortcut-reset' && str(r.schema, 120) && str(r.key, 80)) return ['desktop.shortcut.reset', { schema: r.schema, key: r.key }, 'Reset a keyboard shortcut']
  if (r.op === 'command' && str(r.name, 80) && str(r.command, 500) && str(r.binding, 80) && (r.path == null || str(r.path, 200)))
    return ['desktop.command.save', { name: r.name, command: r.command, binding: r.binding, path: r.path ?? null, replace }, 'Saved a keyboard shortcut that runs a command']
  if (r.op === 'command-remove' && str(r.path, 200)) return ['desktop.command.remove', { path: r.path }, 'Removed a keyboard shortcut that runs a command']
  const id = (v: unknown): v is string => str(v, 64)
  if (r.op === 'widget-add' && str(r.type, 30)) return ['widgets.change', { op: 'add', params: { type: r.type } }, 'Added a widget']
  if (r.op === 'widget-remove' && id(r.id)) return ['widgets.change', { op: 'remove', params: { id: r.id } }, 'Removed a widget']
  if (r.op === 'widget-enable' && id(r.id) && typeof r.on === 'boolean') return ['widgets.change', { op: 'enable', params: { id: r.id, on: r.on } }, r.on ? 'Showed a widget' : 'Hid a widget']
  if (r.op === 'widget-monitor' && id(r.id) && (typeof r.value === 'number' || str(r.value, 64)))
    return ['widgets.change', { op: 'monitor', params: { id: r.id, value: r.value } }, 'Moved a widget to another display']
  if (r.op === 'widget-field' && id(r.id) && (r.scope === 'widget' || r.scope === 'provider') && str(r.key, 40) && widgetValue(r.value))
    return ['widgets.change', { op: 'field', params: { id: r.id, scope: r.scope, key: r.key, value: r.value } }, 'Changed a widget option']
  if (r.op === 'widget-style' && str(r.key, 40) && (typeof r.value === 'boolean' || (typeof r.value === 'number' && Number.isFinite(r.value)) || str(r.value, 20)))
    return ['widgets.change', { op: 'style', params: { key: r.key, value: r.value } }, 'Changed how widgets look']
  if (r.op === 'widget-layout' && (r.action === 'save' || r.action === 'use' || r.action === 'delete') && str(r.name, 40))
    return ['widgets.change', { op: `layout-${r.action}`, params: { name: r.name } }, `${r.action === 'save' ? 'Saved' : r.action === 'use' ? 'Used' : 'Deleted'} a widget layout`]
  if (r.op === 'widget-geometry' && Array.isArray(r.changes) && r.changes.length > 0 && r.changes.length <= 100) {
    const rect = (v: unknown) => {
      const p = v as Record<string, unknown>
      return p && Object.keys(p).length === 5 && ['x', 'y', 'width', 'height'].every(k => Number.isSafeInteger(p[k])) &&
        (Number.isSafeInteger(p.monitor) || str(p.monitor, 64))
    }
    if (r.changes.every(c => c && id(c.id) && rect(c.before) && rect(c.after))) {
      const changes = r.changes.map(({ id, before, after }) => ({ id, before, after }))
      return ['widgets.change', { op: 'geometry', params: { changes } }, 'Changed widget layout']
    }
  }
  if (r.op === 'widget-edit') return ['widgets.edit', {}, 'Started editing the widget layout']
  if (r.op === 'widget-duplicate' && id(r.id)) return ['widgets.change', { op: 'duplicate', params: { id: r.id } }, 'Copied a widget']
  if (r.op === 'widget-lock' && id(r.id) && typeof r.on === 'boolean') return ['widgets.change', { op: 'lock', params: { id: r.id, on: r.on } }, r.on ? 'Locked a widget in place' : 'Unlocked a widget']
  if (r.op === 'widget-order' && id(r.id) && (r.where === 'front' || r.where === 'back')) return ['widgets.change', { op: 'order', params: { id: r.id, where: r.where } }, r.where === 'front' ? 'Brought a widget to the front' : 'Sent a widget to the back']
  // each rule is checked field by field in the sidecar; here only that it is a bounded list of objects
  if (r.op === 'rules' && Array.isArray(r.rules) && r.rules.length <= 100 && r.rules.every((x) => x && typeof x === 'object' && !Array.isArray(x)) && JSON.stringify(r.rules).length <= 200_000)
    return ['desktop.rules.save', { rules: r.rules }, 'Changed the window rules']
  return null
}

/** Colors that go with the wallpaper in use, for the pickers. */
export async function wallpaperColors(): Promise<Checked<{ color: string; accent: string }>> {
  const reason = await supported()
  if (reason) return { ok: false, message: reason }
  try {
    return { ok: true, value: await call<{ color: string; accent: string }>('desktop.look.colors') }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

/**
 * A change asked for on the page. While a new login is due most of a look can't be seen, so nothing is tried for 20
 * seconds and undone: it is kept, and shows after logging in.
 */
export async function changeFromPage(c: unknown): Promise<DesktopOutcome> {
  const r = (c ?? {}) as Record<string, unknown>
  const shows = r.op === 'look' || r.op === 'preview' || (r.op === 'draft' && r.mode !== 'save')
  if (!shows || !(await loginDue())) return change(c)
  const done = await change(r.op === 'draft' ? { ...r, mode: 'apply' } : c)
  const kept = done.ok && r.op === 'preview' ? await change({ op: 'keep' }) : done
  return kept.ok && done.ok ? { ...done, nextLogin: true } : kept
}

export async function change(c: unknown): Promise<DesktopOutcome> {
  const request = toCall(c)
  if (!request) throw new Error('Invalid request')
  const reason = await supported()
  if (reason) return { ok: false, message: reason }
  const [method, params, label] = request
  // edit mode is a flag in a file: with nothing running the widgets it would stay set until something starts
  const running = method === 'widgets.edit' ? (await owner())?.running : null
  if (method === 'widgets.edit' && running !== 'manager' && running !== 'studio')
    return { ok: false, message: 'Nothing is running your widgets yet. Use Simple Manager instead… above, or turn on Desktop Studio’s extension, then try again.' }
  try {
    // set and reset name what they changed, in words; reset and preview list what couldn't be changed
    const r = await call<{ label?: string; problems?: string[]; applied?: boolean; clashes?: string[] } | null>(method, params)
    const problems = r?.problems ?? []
    // a shortcut that is already used by something else waits for the person to say it may be taken over
    if (r?.applied === false) return { ok: true, problems, clashes: r.clashes ?? [] }
    if (label) activity.record('desktop', r?.label ? `${label}: ${r.label}` : label, 'ok')
    return { ok: true, problems }
  } catch (e) {
    const message = (e as Error).message
    if (label) activity.record('desktop', label, 'failed', message)
    return { ok: false, message }
  }
}

const DING = 'ding@rastersoft.com'
/** Folders chosen in the folder picker this session, and those already coloured: the only ones the page may colour. */
export const pickedFolders = new Set<string>()
const listedFolders = new Set<string>()
const pictures = new Map<string, string | null>()
/** A small PNG or SVG the sidecar found for an app (launchers.py icon_file) as a data: URL, read once. */
async function picture(file: string | null): Promise<string | null> {
  if (!file) return null
  if (!pictures.has(file)) {
    const data = await readFile(file).catch(() => null)
    const type = file.endsWith('.svg') ? 'image/svg+xml' : 'image/png'
    pictures.set(file, data && data.length <= 256 * 1024 ? `data:${type};base64,${data.toString('base64')}` : null)
  }
  return pictures.get(file) ?? null
}

/** What Applications needs to put an app on the desktop: the desktop entries it brings that GNOME shows (a Flatpak's is
 * its ID; a package lists its own), or, for an AppImage, the file. Nothing when the desktop isn't GNOME on Linux. */
export async function entriesFor(appId: unknown): Promise<{ apps: string[]; program: string | null }> {
  const none = { apps: [], program: null }
  if (typeof appId !== 'string' || (await supported())) return none
  const { inventory } = await import('./apps')
  const inv = await inventory()
  const a = inv.ok ? inv.value.apps.find((x) => x.id === appId) : undefined
  if (!a) return none
  if (a.source === 'app_image') return { apps: [], program: a.path }
  const listed =
    a.source === 'flatpak' ? [`${a.nativeId}.desktop`]
    : a.source === 'rpm' ? (await runTool('rpm', ['-ql', '--', a.nativeId]))?.stdout.split('\n') ?? []
    : a.source === 'dpkg' ? (await runTool('dpkg-query', ['-L', '--', a.nativeId]))?.stdout.split('\n') ?? []
    : []
  const ids = listed.map((f) => (/^\/usr\/share\/applications\/([^/]+\.desktop)$/.exec(f)?.[1] ?? (f.endsWith('.desktop') && !f.includes('/') ? f : null))).filter((x): x is string => !!x)
  if (!ids.length) return none
  try {
    const shown = new Set((await call<{ apps: { id: string }[] }>('icons.state', {}, 30_000)).apps.map((x) => x.id))
    return { apps: ids.filter((id) => shown.has(id)), program: null }
  } catch {
    return none
  }
}

export async function icons(): Promise<Checked<DesktopIcons>> {
  const reason = await supported()
  if (reason) return { ok: false, message: reason }
  try {
    type Raw = { desktop: string; apps: { id: string; name: string; about: string; icon: string | null }[]; icons: { file: string; name: string; icon: string | null; trusted: boolean }[] }
    type Folders = { folders: Extract<DesktopIcons['folders'], { ok: true }>['value']; presets: DesktopIcons['presets'] }
    const [raw, info, folders, look] = await Promise.all([
      call<Raw>('icons.state', {}, 30_000),
      runTool('gnome-extensions', ['info', DING], { timeoutMs: 5000 }),
      call<Folders>('folders.state', {}, 30_000).catch((e: Error) => e),
      call<IconLook>('icons.style_state', {}, 30_000).catch((e: Error) => e)
    ])
    const state = info?.code === 0 ? /State:\s*(\S+)/.exec(info.stdout)?.[1] : null
    if (!(folders instanceof Error)) folders.folders.forEach((f) => listedFolders.add(f.path))
    return {
      ok: true,
      value: {
        desktop: raw.desktop,
        apps: await Promise.all(raw.apps.map(async ({ icon, ...a }) => ({ ...a, picture: await picture(icon) }))),
        icons: await Promise.all(raw.icons.map(async ({ icon, ...a }) => ({ ...a, picture: await picture(icon) }))),
        ding: state === 'ACTIVE' ? 'on' : state ? 'off' : 'missing',
        folders: folders instanceof Error ? { ok: false, message: folders.message } : { ok: true, value: folders.folders },
        presets: folders instanceof Error ? [] : folders.presets,
        look: look instanceof Error ? { ok: false, message: look.message } : { ok: true, value: look }
      }
    }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

/** Turns Desktop Icons NG on, the way the Extensions app does (your own list of enabled extensions). */
export async function dingOn(): Promise<DesktopOutcome> {
  const [enabledText, disabledText] = await Promise.all([shellSetting('enabled-extensions'), shellSetting('disabled-extensions')])
  if (enabledText === null) return { ok: false, message: 'GNOME’s settings couldn’t be read.' }
  const enabled = parseStrv(enabledText)
  const disabled = parseStrv(disabledText ?? '')
  const ok = (enabled.includes(DING) || (await setShell('enabled-extensions', [...enabled, DING]))) &&
    (!disabled.includes(DING) || (await setShell('disabled-extensions', disabled.filter((u) => u !== DING))))
  activity.record('desktop', 'Turned on Desktop Icons NG', ok ? 'ok' : 'failed')
  return ok ? { ok: true, problems: [] } : { ok: false, message: 'GNOME’s settings couldn’t be changed.' }
}

/** Export or import a profile: main chose the file in the system's dialog, the sidecar checks the rest. */
export async function profileFile(method: 'desktop.export' | 'desktop.import', params: Record<string, unknown>, label: string) {
  try {
    const r = await call<{ label: string; name?: string; dropped?: string[]; clamped?: string[] }>(method, params)
    activity.record('desktop', `${label}: ${r.label}`, 'ok')
    return { ok: true as const, problems: [], name: r.name, dropped: r.dropped, clamped: r.clamped }
  } catch (e) {
    activity.record('desktop', label, 'failed', (e as Error).message)
    return { ok: false as const, message: (e as Error).message }
  }
}

const setShell = async (key: string, list: string[]) => (await runTool('gsettings', ['set', 'org.gnome.shell', key, formatStrv(list)], { timeoutMs: 5000 }))?.code === 0

/** Hands Desktop Studio's desktop parts to Simple Manager's extension, or gives them back. Its settings, widgets and
 * background services stay as they are: only which of the two extensions is on changes, and the extension's flag. */
export async function adopt(on: unknown): Promise<DesktopOutcome> {
  if (typeof on !== 'boolean') throw new Error('Invalid request')
  const label = on ? 'Let Simple Manager run the desktop parts' : 'Stop Simple Manager running the desktop parts'
  const fail = (message: string): DesktopOutcome => {
    activity.record('desktop', label, 'failed', message)
    return { ok: false, message }
  }
  const reason = await supported()
  const who = reason ? null : await owner()
  if (!who) return { ok: false, message: reason ?? 'This needs the rpm or deb, which install Simple Manager’s GNOME extension.' }
  if (on && who.waiting) return { ok: false, message: who.waiting }
  const [enabledText, disabledText] = await Promise.all([shellSetting('enabled-extensions'), shellSetting('disabled-extensions')])
  if (enabledText === null) return fail('GNOME’s settings couldn’t be read.')
  const enabled = parseStrv(enabledText)
  const disabled = parseStrv(disabledText ?? '')
  const flag = shellFlag('desktop')
  await mkdir(path.dirname(flag), { recursive: true })

  if (on) {
    try {
      await call('desktop.prepare')
    } catch (e) {
      return fail((e as Error).message)
    }
    const hadStudio = enabled.includes(DESKTOP_STUDIO) && !disabled.includes(DESKTOP_STUDIO)
    // The shield was off (our extension with it): it stays off.
    if (!enabled.includes(EXTENSION) || disabled.includes(EXTENSION)) await writeFile(shellFlag('no-shield'), '')
    // Adopted before (Desktop Studio since switched back on): what was remembered then stays.
    const before = await readFile(flag, 'utf8').then((t) => JSON.parse(t).studioWasOn === true).catch(() => false)
    await writeFile(flag, JSON.stringify({ studioWasOn: hadStudio || before }))
    const ok =
      (await setShell('enabled-extensions', [...enabled.filter((u) => u !== DESKTOP_STUDIO && u !== EXTENSION), EXTENSION])) &&
      (!disabled.includes(EXTENSION) || (await setShell('disabled-extensions', disabled.filter((u) => u !== EXTENSION))))
    if (!ok) {
      await rm(flag, { force: true })
      return fail('GNOME’s settings couldn’t be changed.')
    }
  } else {
    let studioWasOn = false
    try {
      studioWasOn = JSON.parse(await readFile(flag, 'utf8')).studioWasOn === true
    } catch {
      // never adopted, or the file was changed: Desktop Studio is left as it is
    }
    await rm(flag, { force: true })
    const shieldOff = existsSync(shellFlag('no-shield'))
    let next = shieldOff ? enabled.filter((u) => u !== EXTENSION) : enabled
    if (studioWasOn && studioInstalled() && !next.includes(DESKTOP_STUDIO)) next = [...next, DESKTOP_STUDIO]
    if (!(await setShell('enabled-extensions', next))) return fail('GNOME’s settings couldn’t be changed.')
    if (shieldOff) await rm(shellFlag('no-shield'), { force: true })
  }
  activity.record('desktop', label, 'ok')
  return { ok: true, problems: [] }
}
