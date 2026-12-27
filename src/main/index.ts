import './gio-local'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, session, shell, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron'
import path from 'node:path'
import { nativeImage } from 'electron'
import { lstat, readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { isSafeExternalUrl } from '../shared/urls'
import { toCsv } from '../shared/csv'
import type { Settings } from '../shared/ipc-types'
import * as store from './store'
import * as activity from './activity'
import { call } from './sidecar'
import { detect } from './platform/detect'
import { liveStats } from './platform/stats'
import { checkForUpdates, installIfRequested, scheduleUpdateCheck } from './updater'
import * as automation from './automation'
import * as backup from './backup'
import * as checkup from './checkup'
import * as troubleshoot from './troubleshoot'
import * as changes from './changes'
import * as desktop from './desktop'
import * as replaced from './replaced'
import * as services from './desktop-services'
import * as dns from './dns'
import * as vpn from './vpn'
import * as ssh from './ssh'
import * as privacy from './privacy'
import * as hardware from './hardware'
import * as performance from './performance'
import * as startup from './startup'
import * as storage from './storage'
import * as systemClean from './system-clean'
import * as kev from './kev'
import * as hardening from './hardening'
import * as firewall from './firewall'
import * as security from './security'
import * as malware from './malware'
import * as quarantine from './quarantine'
import * as apps from './apps'
import * as github from './github'
import * as install from './install'
import * as custom from './custom'
import * as autoupdate from './autoupdate'
import * as updates from './updates'
import icon from '../../resources/icon.png?asset'

const isMac = process.platform === 'darwin'
let mainWindow: BrowserWindow | null = null

function createWindow(settings: Settings) {
  nativeTheme.themeSource = settings.theme
  const dark = nativeTheme.shouldUseDarkColors
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 860,
    minHeight: 560,
    show: false,
    title: 'Simple Manager',
    // Linux window managers take the window's own icon (macOS and Windows use the app bundle's).
    ...(process.platform === 'linux' ? { icon } : {}),
    backgroundColor: dark ? '#111113' : '#f6f6f7',
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    trafficLightPosition: { x: 14, y: 14 },
    titleBarOverlay: isMac ? undefined : { color: '#00000000', symbolColor: dark ? '#d4d4d8' : '#3f3f46', height: 44 },
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false
    }
  })

  mainWindow.once('ready-to-show', () => mainWindow?.show())
  const crashes: number[] = []
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit') return
    crashes.push(Date.now())
    while (crashes.length && Date.now() - crashes[0] > 60_000) crashes.shift()
    if (crashes.length <= 3) mainWindow?.reload()
    else void dialog.showMessageBox({ type: 'error', message: 'Simple Manager keeps crashing.', detail: 'Restart the app. If it keeps happening, report it with the activity history attached.' })
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  if (process.env.ELECTRON_RENDERER_URL) void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  mainWindow.webContents.once('did-finish-load', () => mainWindow?.webContents.setZoomFactor(settings.uiScale || 1))
}

function buildMenu() {
  if (!isMac) {
    // The window draws its own title bar on Windows/Linux.
    Menu.setApplicationMenu(null)
    return
  }
  const template: MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { label: 'Check for Updates…', click: () => void checkForUpdates(mainWindow, true) },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/** From Simple Cell: no permissions beyond clipboard, no navigation away from the app, external links to the browser. */
function hardenSessions() {
  const allowed = new Set(['clipboard-sanitized-write', 'fullscreen'])
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(allowed.has(permission)))
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed.has(permission))
  session.defaultSession.setSpellCheckerEnabled(false)

  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-navigate', (ev, url) => {
      if (process.env.ELECTRON_RENDERER_URL && url.startsWith(process.env.ELECTRON_RENDERER_URL)) return
      ev.preventDefault()
    })
    contents.on('will-attach-webview', (ev) => ev.preventDefault())
    contents.setWindowOpenHandler(({ url }) => {
      if (isSafeExternalUrl(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
  })
}

/** Every channel answers the app's own window only. */
function handle<A extends unknown[], R>(channel: string, fn: (e: IpcMainInvokeEvent, ...args: A) => Promise<R> | R) {
  ipcMain.handle(channel, (e, ...args) => {
    if (e.sender !== mainWindow?.webContents || e.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('Unknown sender')
    return fn(e, ...(args as A))
  })
}

function registerIpc() {
  handle('settings:get', () => store.getSettings())
  handle('settings:set', async (_e, patch: unknown) => {
    const before = await store.getSettings()
    const next = await store.setSettings(patch)
    if (next.theme !== before.theme) nativeTheme.themeSource = next.theme
    if (next.uiScale !== before.uiScale) mainWindow?.webContents.setZoomFactor(next.uiScale)
    const changed = (Object.keys(next) as (keyof Settings)[]).filter((k) => k !== 'lastUpdateCheck' && JSON.stringify(next[k]) !== JSON.stringify(before[k]))
    if (changed.length) activity.record('settings', `Changed ${changed.join(', ')}`, 'ok')
    return next
  })
  handle('system:info', (_e, refresh: unknown) => detect(refresh === true))
  handle('system:stats', () => liveStats())
  handle('firewall:details', () => firewall.details())
  handle('firewall:page', () => firewall.page())
  handle('firewall:change', (_e, c: unknown) => firewall.change(c))
  handle('firewall:panic', (_e, on: unknown) => firewall.panic(on))
  handle('firewall:shield', (_e, on: unknown) => firewall.setShield(on))
  handle('desktop:slideshow-folder', async () => {
    const choice = await dialog.showOpenDialog({ title: 'Choose a slideshow folder', properties: ['openDirectory'] })
    return choice.canceled ? null : choice.filePaths[0] ?? null
  })
  // Only return previews of local pictures selected in a native dialog.
  handle('desktop:pictures', async () => {
    const selection = await dialog.showOpenDialog(mainWindow!, {
      title: 'Choose wallpapers', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
    })
    const pictures = []
    for (const file of selection.filePaths.slice(0, 24)) {
      const stat = await lstat(file)
      if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error('Choose regular picture files under 32 MB.')
      const image = await nativeImage.createThumbnailFromPath(file, { width: 720, height: 480 })
      if (image.isEmpty()) throw new Error('Could not preview that picture.')
      pictures.push({ uri: pathToFileURL(file).href, label: path.basename(file), thumbnail: image.toDataURL() })
    }
    return pictures
  })
  // Simple Manager's own wallpaper, light and dark: copied to your pictures' usual place, so it stays when the app moves or goes.
  handle('desktop:own-wallpaper', async () => {
    const from = path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'py', 'vendor', 'desktop_studio', 'assets')
    const to = path.join(process.env.XDG_DATA_HOME || path.join(app.getPath('home'), '.local', 'share'), 'backgrounds')
    return Promise.all(['light', 'dark'].map(async (style) => {
      const svg = await readFile(path.join(from, `island-${style}.svg`))
      const file = path.join(to, `simple-manager-island-${style}.svg`)
      await store.atomicWrite(file, svg, 0o644)
      return { uri: pathToFileURL(file).href, label: `Island hills, ${style}`, thumbnail: `data:image/svg+xml;base64,${svg.toString('base64')}` }
    }))
  })
  handle('desktop:page', () => desktop.page())
  handle('desktop:login-due', () => desktop.loginDue())
  handle('desktop:log-out', () => desktop.logOut())
  handle('desktop:wallpaper-colors', () => desktop.wallpaperColors())
  handle('desktop:cast', () => desktop.castState())
  handle('desktop:cast-plan', () => desktop.castPlan())
  handle('desktop:cast-install', () => desktop.castInstall())
  handle('desktop:adopt', (_e, on: unknown) => desktop.adopt(on))
  handle('desktop:change', async (_e, c: unknown) => {
    const r = await desktop.changeFromPage(c)
    // a deleted profile's daily switch goes with it
    const p = (c as { op?: unknown; profile?: unknown } | null)?.profile
    if (r.ok && (c as { op?: unknown }).op === 'delete' && typeof p === 'string' && (await automation.profileSchedules())[p]) await automation.setProfileSchedule(p, null).catch(() => undefined)
    return r
  })
  handle('desktop:shortcuts', () => desktop.shortcuts())
  handle('desktop:rules', () => desktop.rules())
  handle('desktop:widgets', () => desktop.widgets())
  handle('desktop:services', () => services.status())
  handle('backup:status', () => backup.status())
  handle('backup:restore-points', () => backup.restorePoints())
  handle('backup:restore-points-unavailable', () => backup.restorePointsUnavailable())
  handle('backup:make-restore-point', () => backup.makeRestorePoint())
  handle('automation:status', () => automation.status())
  handle('automation:set', (_e, id: unknown, schedule: unknown) => automation.setSchedule(id, schedule))
  handle('automation:run', (_e, id: unknown) => automation.runTask(id, true))
  handle('app:shown-section', () => {
    const s = shownSection
    shownSection = null
    return s
  })
  handle('desktop:profile-schedules', () => automation.profileSchedules())
  handle('desktop:profile-schedule', (_e, profile: unknown, time: unknown) => automation.setProfileSchedule(profile, time))
  handle('troubleshoot:flows', () => troubleshoot.FLOWS)
  handle('troubleshoot:run', (_e, id: unknown) => troubleshoot.run(id))
  handle('troubleshoot:fix', (_e, id: unknown) => troubleshoot.fix(id))
  handle('checkup:run', () => checkup.run())
  handle('checkup:fix', (_e, keys: unknown) => checkup.fix(keys))
  handle('changes:list', () => changes.list())
  handle('desktop:service-act', (_e, id: unknown, action: unknown) => services.act(id, action))
  handle('desktop:places', (_e, q: unknown) => desktop.places(q))
  handle('desktop:icons', () => desktop.icons())
  handle('desktop:entries-for', (_e, appId: unknown) => desktop.entriesFor(appId))
  handle('replaced:status', () => replaced.status())
  handle('replaced:remove-studio', () => replaced.removeDesktopStudio())
  handle('replaced:remove-firewall-files', () => replaced.removeFirewallGuiFiles())
  handle('desktop:ding-on', () => desktop.dingOn())
  handle('desktop:pick', async (_e, kind: unknown) => {
    if (kind !== 'program' && kind !== 'picture' && kind !== 'folder') throw new Error('Invalid request')
    const choice = await dialog.showOpenDialog(mainWindow!, kind === 'program'
      ? { title: 'Choose the program, script or AppImage the icon opens', properties: ['openFile'] }
      : kind === 'folder'
        ? { title: 'Choose a folder to colour', properties: ['openDirectory'] }
        : { title: 'Choose a picture for the icon', properties: ['openFile'], filters: [{ name: 'Pictures', extensions: ['png', 'svg', 'jpg', 'jpeg', 'xpm'] }] })
    const file = choice.canceled ? null : choice.filePaths[0] ?? null
    if (file && kind === 'folder') desktop.pickedFolders.add(file)
    return file
  })
  handle('desktop:profile-export', async (_e, profile: unknown) => {
    if (typeof profile !== 'string' || !/^[a-z0-9-]{1,40}$/.test(profile)) throw new Error('Invalid request')
    const res = await dialog.showSaveDialog(mainWindow!, { title: 'Export the desktop profile', defaultPath: 'desktop-profile.json', filters: [{ name: 'Desktop profile', extensions: ['json'] }] })
    if (res.canceled || !res.filePath) return { ok: false, message: 'Not exported.' }
    const file = res.filePath.endsWith('.json') ? res.filePath : res.filePath + '.json'
    return desktop.profileFile('desktop.export', { profile, path: file }, 'Exported a desktop profile')
  })
  handle('apps:unused-runtimes', () => apps.unusedRuntimes())
  handle('apps:leftovers', () => apps.leftovers())
  handle('apps:plan-leftovers', (_e, names: unknown) => apps.planLeftovers(names))
  handle('apps:remove-unused-runtimes', (_e, refs: unknown) => apps.removeUnusedRuntimes(refs))
  handle('desktop:widgets-export', async () => {
    const res = await dialog.showSaveDialog(mainWindow!, { title: 'Export your widgets', defaultPath: 'widgets.json', filters: [{ name: 'Widgets', extensions: ['json'] }] })
    if (res.canceled || !res.filePath) return { ok: false, message: 'Not exported.' }
    try {
      const { text } = await call<{ text: string }>('widgets.export')
      await writeFile(res.filePath.endsWith('.json') ? res.filePath : res.filePath + '.json', text)
      return { ok: true, problems: [] }
    } catch (e) {
      return { ok: false, message: (e as Error).message }
    }
  })
  handle('desktop:widgets-import', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, { title: 'Import widgets', properties: ['openFile'], filters: [{ name: 'Widgets', extensions: ['json'] }] })
    const file = res.canceled ? null : res.filePaths[0]
    if (!file) return { ok: false, message: 'Nothing imported.' }
    const st = await lstat(file)
    if (!st.isFile() || st.size > 256 * 1024) return { ok: false, message: 'Choose a widget file (a small .json file).' }
    try {
      const r = await call<{ added: number; dropped: string[] }>('widgets.change', { op: 'import', params: { text: await readFile(file, 'utf8') } })
      activity.record('desktop', `Imported ${r.added} widgets`, 'ok', r.dropped.length ? `Left out: ${r.dropped.join('; ')}` : undefined)
      return { ok: true, problems: [], added: r.added, dropped: r.dropped }
    } catch (e) {
      return { ok: false, message: (e as Error).message }
    }
  })
  handle('desktop:profile-import', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, { title: 'Import a desktop profile', properties: ['openFile'], filters: [{ name: 'Desktop profile', extensions: ['json'] }] })
    const file = res.canceled ? null : res.filePaths[0]
    if (!file) return { ok: false, message: 'Nothing imported.' }
    const st = await lstat(file)
    if (!st.isFile() || st.size > 256 * 1024) return { ok: false, message: 'Choose a profile file (a small .json file).' }
    return desktop.profileFile('desktop.import', { text: await readFile(file, 'utf8') }, 'Imported a desktop profile')
  })
  handle('firewall:networkZone', (_e, c: unknown) => firewall.networkZone(c))
  handle('firewall:defaultZone', (_e, z: unknown) => firewall.defaultZone(z))
  handle('dns:status', () => dns.status())
  handle('dns:setProvider', (_e, c: unknown) => dns.setProvider(c))
  handle('ssh:status', () => ssh.status())
  handle('ssh:set', (_e, on: unknown) => ssh.set(on))
  handle('vpn:status', () => vpn.status())
  handle('vpn:lookup', () => vpn.lookup())
  handle('vpn:act', (_e, r: unknown) => vpn.act(r))
  handle('security:downloadKev', () => kev.download())
  handle('hardening:status', () => hardening.status())
  handle('hardening:set', (_e, c: unknown) => hardening.set(c))
  handle('hardening:adopt', () => hardening.adopt())
  handle('privacy:status', () => privacy.status())
  handle('privacy:set', (_e, c: unknown) => privacy.set(c))
  handle('hardware:status', () => hardware.status())
  handle('perf:sample', () => performance.sample())
  handle('perf:processes', () => performance.processes())
  handle('perf:detail', (_e, pid: unknown, start: unknown) => performance.detail(pid, start))
  handle('perf:end', (_e, pid: unknown, start: unknown) => performance.end(pid, start))
  handle('perf:lower', (_e, pid: unknown, start: unknown) => performance.lower(pid, start))
  handle('perf:advice', () => performance.advice())
  handle('power:profiles', () => performance.powerProfiles())
  handle('power:set', (_e, p: unknown) => performance.setPowerProfile(p))
  handle('startup:status', async () => ({ ...(await startup.status()), changes: (await changes.list()).filter((c) => /^(autostart|user-unit):/.test(c.key)) }))
  handle('startup:turn-off', (_e, item: unknown) => startup.turnOff(item))
  handle('storage:status', () => storage.status())
  handle('storage:scan', () => storage.scanHome())
  handle('storage:stop', () => storage.stop())
  handle('storage:dir', (_e, rel: unknown, which: unknown) => storage.dir(rel, which))
  handle('storage:scan-drive', (_e, mount: unknown) => storage.scanDrive(mount))
  handle('storage:items', () => storage.items())
  handle('storage:clean', (_e, req: unknown) => storage.clean(req))
  handle('storage:clean-stop', () => storage.stopClean())
  handle('storage:largest', (_e, req: unknown) => storage.largestAction(req))
  handle('storage:review-trash', () => storage.reviewTrash())
  handle('storage:empty-trash', (_e, n: unknown) => storage.emptyTrash(n))
  handle('storage:progress', () => ({ progress: storage.progress() }))
  handle('storage:duplicates', () => storage.findDuplicates())
  handle('storage:system-leftovers', () => systemClean.list())
  handle('storage:clean-system', (_e, which: unknown) => systemClean.clean(which))
  handle('storage:trash-copy', (_e, req: unknown) => storage.trashCopy(req))
  handle('malware:engine', () => malware.engine())
  handle('malware:start', (_e, scope: unknown) => malware.start(scope))
  handle('malware:status', () => malware.status())
  handle('malware:cancel', () => malware.cancel())
  handle('malware:exclude', () => malware.exclude())
  handle('quarantine:list', () => quarantine.list())
  handle('quarantine:add', (_e, file: unknown) => quarantine.add(file))
  handle('quarantine:restore', (_e, id: unknown) => quarantine.restore(id))
  handle('quarantine:remove', (_e, id: unknown) => quarantine.remove(id))
  handle('security:report', () => security.report())
  handle('security:vulnerabilities', async () => {
    const [l, c] = await Promise.all([updates.list(), kev.cached()])
    return l.ok ? { ok: true as const, value: { items: kev.vulnerable(l.value.items, c), catalog: !!c, checkedAt: l.value.checkedAt } } : l
  })
  handle('security:fix', (_e, key: unknown) => (typeof key === 'string' ? security.fix(key) : { ok: false as const, cancelled: false, message: 'No finding given.' }))
  handle('changes:keep', (_e, id: unknown) => (typeof id === 'string' ? changes.keep(id) : undefined))
  handle('changes:undo', (_e, id: unknown) => (typeof id === 'string' ? changes.undo(id) : { ok: false as const, cancelled: false, message: 'No change given.' }))
  handle('firewall:check-nft', () => firewall.checkNft())
  handle('apps:inventory', (_e, refresh: unknown) => apps.inventory(refresh === true))
  handle('apps:plan-removal', (_e, id: unknown) => (typeof id === 'string' ? apps.planRemoval(id) : { ok: false as const, message: 'bad request' }))
  handle('apps:remove', (_e, token: unknown) => apps.remove(token))
  handle('updates:list', (_e, refresh: unknown, force: unknown) => updates.list(refresh === true, force === true))
  handle('updates:plan', (_e, ids: unknown) => updates.plan(ids))
  handle('updates:apply', (_e, token: unknown) => updates.apply(token))
  handle('updates:run', (_e, seen: unknown) => updates.runNow(seen === true))
  handle('updates:skip', (_e, id: unknown, skip: unknown) => (typeof id === 'string' ? updates.skip(id, skip === true) : { ok: false as const, message: 'bad request' }))
  handle('updates:detail', (_e, id: unknown) => (typeof id === 'string' ? updates.detail(id) : { ok: false as const, message: 'bad request' }))
  handle('apps:flatpak-permissions', (_e, id: unknown, change: unknown) => (typeof id === 'string' ? apps.flatpakPermissions(id, change) : { ok: false as const, message: 'bad request' }))
  handle('github:tracked', () => github.tracked())
  handle('github:lookup', (_e, q: unknown) => github.lookup(q))
  handle('github:add', (_e, q: unknown) => github.add(q))
  handle('github:remove', (_e, id: unknown) => github.remove(id))
  handle('github:token', () => github.tokenStatus())
  handle('custom:sources', () => custom.sources())
  handle('custom:lookup', (_e, q: unknown) => custom.lookup(q))
  handle('custom:add', (_e, q: unknown) => custom.add(q))
  handle('custom:remove', (_e, id: unknown) => custom.remove(id))
  handle('install:catalog', () => install.catalog())
  handle('install:lookup', (_e, q: unknown) => install.lookup(q))
  handle('install:plan', (_e, q: unknown) => install.plan(q))
  handle('install:run', (_e, t: unknown) => install.run(t))
  handle('install:choose-file', (e) => install.chooseFile(BrowserWindow.fromWebContents(e.sender)))
  handle('install:drop-file', (_e, p: unknown) => install.dropFile(p))
  handle('install:opened', () => install.takeOpened())
  handle('apps:appimage', (_e, id: unknown, what: unknown) => apps.appImage(id, what))
  handle('install:from-url', (_e, u: unknown) => install.fromUrl(u))
  handle('github:set-token', (_e, t: unknown) => github.setToken(t))
  handle('activity:list', () => activity.list())
  handle('activity:export', async (_e, format: unknown) => {
    if (format !== 'json' && format !== 'csv') throw new Error('Invalid format')
    const res = await dialog.showSaveDialog(mainWindow!, { defaultPath: `simple-manager-activity.${format}`, filters: [{ name: format.toUpperCase(), extensions: [format] }] })
    if (res.canceled || !res.filePath) return null
    const entries = await activity.list()
    const text = format === 'json' ? JSON.stringify(entries, null, 2) : toCsv([['time', 'module', 'action', 'outcome', 'detail'], ...entries.map((e) => [new Date(e.time).toISOString(), e.module, e.action, e.outcome, e.detail ?? ''])])
    await store.atomicWrite(res.filePath, text, 0o644)
    activity.record('activity', `Exported the activity history as ${format.toUpperCase()}`, 'ok')
    return res.filePath
  })
  handle('shell:open-external', async (_e, url: unknown) => {
    if (!isSafeExternalUrl(url)) throw new Error('Blocked URL')
    await shell.openExternal(url)
  })
  handle('update:check', () => checkForUpdates(mainWindow, true))
  handle('app:version', () => app.getVersion())
  handle('window:titlebar-colors', (_e, c: { color: string; symbolColor: string }) => {
    if (isMac || !c || typeof c.color !== 'string' || typeof c.symbolColor !== 'string') return
    try {
      mainWindow?.setTitleBarOverlay({ color: c.color, symbolColor: c.symbolColor, height: 44 })
    } catch {
      /* platform without overlay support */
    }
  })
}

/** The window stops responding when this process is blocked: one line in the journal (stderr) when it was for more
 * than two seconds, with what was running, to find the cause next time. */
function watchLag() {
  let last = Date.now()
  setInterval(() => {
    const blocked = Date.now() - last - 1000
    last = Date.now()
    if (blocked < 2000) return
    const job = storage.progress()
    const run = updates.runNow(false)
    const doing = [job && `storage: ${job.kind}`, run && !run.done && 'an update run'].filter(Boolean)
    console.warn(`Simple Manager was blocked for ${(blocked / 1000).toFixed(1)} s${doing.length ? ` during ${doing.join(', ')}` : ''}`)
  }, 1000).unref()
}

// ---------- lifecycle ----------
if (process.env.SIMPLE_MANAGER_USER_DATA) app.setPath('userData', process.env.SIMPLE_MANAGER_USER_DATA)

const task = automation.taskArg(process.argv)
/** The page to open, from `--show` (a scheduled run's notification), until the window has asked for it. */
let shownSection: string | null = null
if (task) {
  // A scheduled task (--task <id>): no window and no single-instance lock, so it runs while the app is open too
  void app.whenReady().then(async () => {
    app.setName('Simple Manager')
    let code = 2
    if (task !== 'invalid') {
      hardenSessions()
      const r = await ('profile' in task ? automation.runProfile(task.profile) : automation.runTask(task.id)).catch(() => ({ ok: false }))
      code = r.ok ? 0 : 1
      await new Promise((done) => setTimeout(done, 1500)) // the notification is handed to the desktop
      if (!('profile' in task)) await automation.waitForClick() // a profile's notice has nothing to open
    }
    app.exit(code)
  })
  app.on('window-all-closed', () => {})
} else if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('before-quit', malware.cancel)
  // A change waiting to be kept is reverted before quitting (up to 3 minutes: the system may ask for a password)
  let reverted = false
  app.on('before-quit', (e) => {
    if (reverted || !changes.awaitingKeep()) return
    e.preventDefault()
    reverted = true
    void Promise.race([changes.revertWaiting(), new Promise((done) => setTimeout(done, 180_000))]).finally(() => app.quit())
  })
  install.openWith(process.argv)
  shownSection = automation.showArg(process.argv)
  app.on('second-instance', (_e, argv) => {
    if (!mainWindow) return
    if (install.openWith(argv)) mainWindow.webContents.send('install:opened')
    if ((shownSection = automation.showArg(argv))) mainWindow.webContents.send('app:show-section')
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show() // focus() alone doesn't raise a window on every desktop
    mainWindow.focus()
  })

  void app.whenReady().then(async () => {
    app.setName('Simple Manager')
    hardenSessions()
    registerIpc()
    buildMenu()
    createWindow(await store.getSettings())
    autoupdate.start(() => mainWindow)
    void desktop.loginNotice(path.join(app.getPath('userData'), 'login-notice'), (text) => autoupdate.notify(() => mainWindow, 'Log out to finish updating Simple Manager', text)).catch(() => undefined)
    void desktop.topUpLook()
    void automation.repoint().catch(() => undefined)
    void changes.revertLeftOver().catch(() => undefined)
    scheduleUpdateCheck(() => mainWindow)
    watchLag()
    app.on('activate', async () => {
      if (!mainWindow) createWindow(await store.getSettings())
    })
  })

  app.on('window-all-closed', () => {
    if (installIfRequested()) return
    if (!isMac) app.quit()
  })
}
