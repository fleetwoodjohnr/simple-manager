// Apps Simple Manager replaced (Settings): Fedora Firewall GUI and Desktop Studio. Nothing here runs by itself: each
// step is a button. System files go through the helper (Firewall GUI's take-over, in hardening.ts) or the package
// manager's own review (Applications); everything else goes to the Trash rather than being deleted, and source code
// folders are never touched.
import { constants, promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app } from 'electron'
import { toTrash } from './trash'
import type { Checked, ReplacedApps } from '../shared/ipc-types'
import * as activity from './activity'
import * as apps from './apps'
import { awaitingKeep } from './changes'
import { adopt, DESKTOP_STUDIO } from './desktop'
import * as services from './desktop-services'
import { runTool } from './exec'
import * as hardening from './hardening'
import { call, restart } from './sidecar'
import { desktopBase, EXTENSION, extensionInstalled, formatStrv, OWN_FOLDER, parseStrv, shellFlag, shellSetting, STUDIO_FOLDER } from './shell-extension'
import { atomicWrite } from './store'
import * as widgets from './widget-migration'

const STUDIO_UNITS = ['desktop-studiod', 'desktop-studio-clive', 'desktop-studio-ollama']
const STUDIO_BUS = 'org.jrf.DesktopStudio.Shell'
/** The first version of Simple Manager's extension that chooses the desktop folder each time its desktop parts start. */
const CHOOSES_FOLDER = 3
// What Simple Manager reads from Desktop Studio's folders; the rest (CLIVE, its Python and Ollama, Desktop Studio's own
// copy of its code, old backups) is left behind and goes to the Trash with them.
const KEEP = { config: ['config.json', 'desktop.json', 'desktop-icons.css', 'profiles'], data: ['state', 'reminders.json', 'todos.json', 'folder-colors.json', 'folder-icons'] }
const MAX_FILE = 8 * 1024 * 1024
const CSS_BEGIN = '/* Desktop Forge desktop-icon styles: begin */'
const CSS_END = '/* Desktop Forge desktop-icon styles: end */'

const home = () => os.homedir()
const userUnits = () => path.join(desktopBase('config'), 'systemd', 'user')
const exists = (p: string) => fs.lstat(p).then(() => true, () => false)

async function onlyLinksInto(p: string, folder: string): Promise<boolean> {
  const inside = async (link: string) => {
    const target = await fs.readlink(link).catch(() => null)
    const t = target === null ? null : path.resolve(path.dirname(link), target)
    return t !== null && (t === folder || t.startsWith(folder + path.sep))
  }
  const st = await fs.lstat(p).catch(() => null)
  if (!st || st.uid !== process.getuid?.()) return false
  if (st.isSymbolicLink()) return inside(p)
  if (!st.isDirectory()) return false
  const names = await fs.readdir(p).catch(() => null)
  if (!names?.length) return false
  for (const n of names) if (!(await fs.lstat(path.join(p, n))).isSymbolicLink() || !(await inside(path.join(p, n)))) return false
  return true
}

/** Desktop Studio's files in your home folder: its folders, its own copy of the extension, its menu and desktop
 * entries, and the links its installer put in ~/.local/bin (only links that point into its folder). */
export async function studioLeftovers(): Promise<string[]> {
  const data = path.join(desktopBase('data'), STUDIO_FOLDER)
  const found = [
    data,
    path.join(desktopBase('config'), STUDIO_FOLDER),
    path.join(desktopBase('data'), 'gnome-shell', 'extensions', DESKTOP_STUDIO),
    path.join(desktopBase('data'), 'applications', 'org.jrf.DesktopStudio.desktop'),
    path.join(app.getPath('desktop'), 'org.jrf.DesktopStudio.desktop'),
    ...STUDIO_UNITS.map((u) => path.join(userUnits(), `${u}.service`))
  ]
  const out: string[] = []
  for (const p of found) if (await exists(p)) out.push(p)
  // Its old name, desktop-forge: a link to its folder, or a folder of nothing but links into it
  for (const base of ['data', 'config'] as const) {
    const old = path.join(desktopBase(base), 'desktop-forge')
    if (await onlyLinksInto(old, path.join(desktopBase(base), STUDIO_FOLDER))) out.push(old)
  }
  const bin = path.join(home(), '.local', 'bin')
  for (const name of await fs.readdir(bin).catch(() => [] as string[])) {
    if (!name.startsWith('desktop-studio')) continue
    const target = await fs.readlink(path.join(bin, name)).catch(() => null)
    if (target && path.resolve(bin, target).startsWith(data + path.sep)) out.push(path.join(bin, name))
  }
  return out
}

async function loadedUnits(): Promise<string[]> {
  const r = await runTool('systemctl', ['--user', 'show', '--no-pager', '-p', 'Id,LoadState', '--', ...STUDIO_UNITS.map((u) => `${u}.service`)], { timeoutMs: 8000 })
  if (r?.code !== 0) return []
  return [...services.parseShow(r.stdout).values()].filter((f) => f.LoadState === 'loaded').map((f) => f.Id.replace(/\.service$/, ''))
}

async function packageOf(names: string[]) {
  const inv = await apps.inventory()
  const a = inv.ok ? inv.value.apps.find((x) => ['rpm', 'dpkg', 'pacman'].includes(x.source) && names.includes(x.nativeId)) : undefined
  return a ? { id: a.id, name: a.name } : null
}

export async function status(): Promise<ReplacedApps> {
  if (process.platform !== 'linux') return { firewallGui: null, desktopStudio: null }
  const fwConfig = path.join(desktopBase('config'), 'firewall-gui')
  const [hard, fwFiles, fwPackage, leftovers, units, dsPackage] = await Promise.all([
    hardening.status(),
    exists(fwConfig),
    packageOf(['firewall-gui', 'fedora-firewall-gui']),
    studioLeftovers(),
    loadedUnits(),
    packageOf(['desktop-studio'])
  ])
  const firewallGui = hard.firewallGui || fwFiles || fwPackage || hard.firewallGuiInstalled
    ? { systemSettings: !!hard.firewallGui, files: fwFiles ? [fwConfig] : [], package: fwPackage, helperInstalled: hard.firewallGuiInstalled }
    : null
  const desktopStudio = leftovers.length || units.length || dsPackage
    ? { files: leftovers, services: units, package: dsPackage }
    : null
  return { firewallGui, desktopStudio }
}

/** Fedora Firewall GUI's own settings file in your home folder, once its system settings are Simple Manager's. */
export async function removeFirewallGuiFiles(): Promise<Checked<string>> {
  const hard = await hardening.status()
  if (hard.firewallGui) return { ok: false, message: 'Take over its settings first: until then they are still in use.' }
  const folder = path.join(desktopBase('config'), 'firewall-gui')
  const st = await fs.lstat(folder).catch(() => null)
  if (!st) return { ok: true, value: 'Nothing was left.' }
  if (!st.isDirectory() || st.uid !== process.getuid?.()) return { ok: false, message: `${folder} isn’t a folder of yours, so it was left alone.` }
  await toTrash(folder)
  activity.record('settings', 'Moved Fedora Firewall GUI’s settings file to the Trash', 'ok', folder)
  return { ok: true, value: 'Its settings file is in the Trash.' }
}

/** Copies what Simple Manager reads from one of Desktop Studio's folders into its own, through a temporary folder
 * renamed into place at the end: all or nothing, and run again after an interruption it starts over. Links, other
 * users' files and anything large or odd are refused rather than copied. */
export async function copyFolder(from: string, to: string, names: string[]): Promise<void> {
  if (await exists(to)) return
  const st = await fs.lstat(from).catch(() => null)
  if (!st) {
    await fs.mkdir(to, { recursive: true, mode: 0o700 })
    return
  }
  if (!st.isDirectory()) throw new Error(`${from} isn’t a folder, so nothing was moved.`)
  const parent = path.dirname(to)
  for (const old of await fs.readdir(parent)) if (old.startsWith(`.${OWN_FOLDER}.moving-`)) await fs.rm(path.join(parent, old), { recursive: true, force: true })
  const tmp = await fs.mkdtemp(path.join(parent, `.${OWN_FOLDER}.moving-`))
  const one = async (src: string, dest: string, depth: number) => {
    const s = await fs.lstat(src)
    if (s.isSymbolicLink() || s.uid !== process.getuid?.()) throw new Error(`${src} is a link or isn’t yours, so nothing was moved.`)
    if (s.isDirectory()) {
      if (depth > 2) throw new Error(`${src} is deeper than expected, so nothing was moved.`)
      await fs.mkdir(dest, { mode: 0o700 })
      for (const name of await fs.readdir(src)) if (!/\.tmp-\d+$/.test(name)) await one(path.join(src, name), path.join(dest, name), depth + 1)
    } else if (s.isFile()) {
      if (s.size > MAX_FILE) throw new Error(`${src} is larger than expected, so nothing was moved.`)
      await fs.copyFile(src, dest, constants.COPYFILE_EXCL)
      await fs.chmod(dest, s.mode & 0o700)
    }
  }
  try {
    for (const name of names) if (await exists(path.join(from, name))) await one(path.join(from, name), path.join(tmp, name), 0)
    await fs.rename(tmp, to)
  } catch (e) {
    await fs.rm(tmp, { recursive: true, force: true })
    throw e
  }
}

/** gtk.css imports Desktop Studio's desktop-icon style from its folder: point it at the copy, so icons keep their look. */
export async function moveIconStyle(): Promise<void> {
  const css = path.join(desktopBase('config'), 'gtk-4.0', 'gtk.css')
  const text = await fs.readFile(css, 'utf8').catch(() => null)
  const begin = text?.indexOf(CSS_BEGIN) ?? -1
  const end = text?.indexOf(CSS_END) ?? -1
  if (!text || begin < 0 || end < begin) return
  const old = path.join(desktopBase('config'), STUDIO_FOLDER, 'desktop-icons.css')
  const now = path.join(desktopBase('config'), OWN_FOLDER, 'desktop-icons.css')
  const block = text.slice(begin, end)
  if (!block.includes(`file://${old}`)) return
  const next = text.slice(0, begin) + block.replace(`file://${old}`, `file://${now}`) + text.slice(end)
  await atomicWrite(css, next)
}

async function extensionVersion(): Promise<number> {
  const r = await runTool('gnome-extensions', ['info', EXTENSION], { timeoutMs: 5000 })
  return Number(/Version:\s*(\d+)/.exec(r?.code === 0 ? r.stdout : '')?.[1] ?? 0)
}

async function busOwned(name: string): Promise<boolean | null> {
  const r = await runTool('gdbus', ['call', '--session', '--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus', '--method', 'org.freedesktop.DBus.NameHasOwner', name], { timeoutMs: 3000 })
  return r?.code === 0 ? r.stdout.includes('true') : null
}

async function waitFor(check: () => Promise<boolean>, seconds: number): Promise<boolean> {
  for (let i = 0; i < seconds * 4; i++) {
    if (await check()) return true
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

const unitActive = async (u: string) => (await runTool('systemctl', ['--user', 'is-active', '--quiet', '--', `${u}.service`], { timeoutMs: 5000 }))?.code === 0

/** Moves your desktop data into Simple Manager's own folders while its desktop parts are paused, then stops and
 * disables Desktop Studio's services, takes its extension off GNOME's list, and moves its files to the Trash.
 * Removing its package is a separate step, through the package manager's review. */
export async function removeDesktopStudio(): Promise<Checked<string>> {
  if (process.platform !== 'linux') return { ok: false, message: 'Linux only.' }
  if (awaitingKeep()) return { ok: false, message: 'A change is waiting to be kept or undone. Finish that first.' }
  const label = 'Remove Desktop Studio'
  const fail = (message: string): Checked<string> => {
    activity.record('settings', label, 'failed', message)
    return { ok: false, message }
  }
  try {
    const pending = await call<{ pending: unknown } | null>('desktop.state').then((s) => !!s?.pending, () => false)
    if (pending) return { ok: false, message: 'Keep or undo the preset you are trying first (Desktop & Customization).' }
    // both copies: an interruption between them is finished next time
    const moved = (await exists(path.join(desktopBase('config'), OWN_FOLDER))) && (await exists(path.join(desktopBase('data'), OWN_FOLDER)))
    const enabled = parseStrv((await shellSetting('enabled-extensions')) ?? '')
    const studioOn = enabled.includes(DESKTOP_STUDIO)
    let adopted = await exists(shellFlag('desktop'))
    if (!moved && studioOn && !extensionInstalled())
      return { ok: false, message: 'Desktop Studio runs your widgets, and Simple Manager’s GNOME extension (in its rpm and deb) isn’t installed to take them over. Install the rpm or deb first, or your widgets would go with Desktop Studio.' }
    if (!moved && (adopted || studioOn) && (await extensionVersion()) < CHOOSES_FOLDER)
      return { ok: false, message: 'Log out and back in first, so GNOME runs the extension that came with this version of Simple Manager. Then try again.' }
    // Desktop Studio runs your widgets now: Simple Manager takes them over first, so they stay on the desktop
    if (studioOn && !adopted) {
      const r = await adopt(true)
      if (!r.ok) return fail(`Simple Manager couldn’t take over your widgets first: ${r.message}`)
      adopted = true
    }
    // The widget data: Simple Manager's own service, where the rpm or deb installed it
    const list = await services.status()
    const ours = list.find((s) => s.id === widgets.manager)
    const theirs = list.find((s) => s.id === widgets.legacy)
    if (ours?.installed && (theirs?.state === 'running' || theirs?.enabled) && ours.migration === 'available') await widgets.switchWidgets(true, services.status)

    if (!moved) {
      // Pause: the desktop parts and the widget service let go of the files; the extension answers on D-Bus while up
      const flag = shellFlag('desktop')
      const flagText = adopted ? await fs.readFile(flag, 'utf8').catch(() => '') : null
      const serviceWasUp = await unitActive(widgets.manager)
      if (adopted) {
        await fs.rm(flag, { force: true })
        if (!(await waitFor(async () => (await busOwned(STUDIO_BUS)) === false, 8))) {
          await atomicWrite(flag, flagText ?? '')
          return fail('The desktop parts didn’t pause, so nothing was moved. Try again in a moment.')
        }
      }
      if (serviceWasUp) await runTool('systemctl', ['--user', 'stop', '--', `${widgets.manager}.service`], { timeoutMs: 30000 })
      try {
        await copyFolder(path.join(desktopBase('config'), STUDIO_FOLDER), path.join(desktopBase('config'), OWN_FOLDER), KEEP.config)
        await copyFolder(path.join(desktopBase('data'), STUDIO_FOLDER), path.join(desktopBase('data'), OWN_FOLDER), KEEP.data)
        await moveIconStyle()
      } finally {
        await restart() // the sidecar chooses the folder when it starts
        if (flagText !== null) await atomicWrite(flag, flagText)
        if (serviceWasUp) await runTool('systemctl', ['--user', 'start', '--', `${widgets.manager}.service`], { timeoutMs: 30000 })
      }
      if (!(await exists(path.join(desktopBase('data'), OWN_FOLDER)))) return fail('Your desktop data couldn’t be copied, so nothing of Desktop Studio was removed.')
    }
    // Coloured folders show Desktop Studio's icon files, which go to the Trash below: each is pointed at the copy first
    const studioData = path.join(desktopBase('data'), STUDIO_FOLDER)
    if (await exists(studioData)) {
      const r = await call('folders.repoint', { old: studioData, new: path.join(desktopBase('data'), OWN_FOLDER) }, 60_000).then(() => null, (e: Error) => e.message)
      if (r) return fail(`Your folder colours couldn’t be carried over (${r}), so nothing of Desktop Studio was removed.`)
    }

    // Its services: stopped and disabled; the unit files its own installer put in your home go to the Trash
    for (const u of await loadedUnits()) await runTool('systemctl', ['--user', 'disable', '--now', '--', `${u}.service`], { timeoutMs: 45000 })
    const still = []
    for (const u of STUDIO_UNITS) if (await unitActive(u)) still.push(u)
    if (still.length) return fail(`${still.join(', ')} didn’t stop, so its files were left in place.`)
    // Its extension: off GNOME's lists (removing the folder alone leaves it named there)
    const [en, dis] = await Promise.all([shellSetting('enabled-extensions'), shellSetting('disabled-extensions')])
    for (const [key, text] of [['enabled-extensions', en], ['disabled-extensions', dis]] as const) {
      const list = parseStrv(text ?? '')
      if (list.includes(DESKTOP_STUDIO)) await runTool('gsettings', ['set', 'org.gnome.shell', key, formatStrv(list.filter((u) => u !== DESKTOP_STUDIO))], { timeoutMs: 5000 })
    }
    // Restoring Desktop Studio's widget service isn't possible any more
    await widgets.forget()
    const files = await studioLeftovers()
    for (const f of files) {
      const st = await fs.lstat(f)
      if (st.uid !== process.getuid?.()) continue
      await toTrash(f)
    }
    await runTool('systemctl', ['--user', 'daemon-reload'], { timeoutMs: 15000 })
    activity.record('settings', label, 'ok', `Your desktop data is in Simple Manager’s folders. In the Trash: ${files.join(', ')}`.slice(0, 900))
    return { ok: true, value: `Desktop Studio’s services are stopped and its files are in the Trash (empty the Trash to free the space).` }
  } catch (e) {
    return fail((e as Error).message)
  }
}
