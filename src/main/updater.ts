// Self-update from GitHub Releases (spec §33). Simple Cell's electron-updater flow, plus the offline-signed
// release-meta.json (src/main/release-meta.ts):
//   1. electron-updater finds the newest release for this channel (nothing is downloaded yet);
//   2. its release-meta.json must carry a valid signature from a key built into this app, name that exact version,
//      and be newer than this copy (no downgrades);
//   3. only then is the installer downloaded, and its SHA-256 and size must match the signed entry;
//   4. only a verified download is ever installed, and only when the user says so (now, or when they quit). rpm and
//      deb installs are installed at once by PackageKit, as any other app update (see installPackage).
import { spawn } from 'node:child_process'
import { app, dialog, net, shell, type BrowserWindow, type MessageBoxOptions } from 'electron'
import { autoUpdater } from 'electron-updater'
import { createReadStream, promises as fs, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import * as store from './store'
import * as activity from './activity'
import { packageDb } from './exec'
import { downloads } from './github'
import { call, SidecarError } from './sidecar'
import { checkDownload, checkOffer, verifyReleaseMeta, type ReleaseMeta } from './release-meta'
import { RELEASE_KEYS } from './update-keys'

const RELEASES = 'https://github.com/fleetwoodjohnr/simple-manager/releases'
const DAY = 24 * 60 * 60 * 1000
const isMac = process.platform === 'darwin'

let configured = false
let testFeed: string | null = null
let busy = false
let verifiedPending = false
let restartRequested = false

/** Until 1.0 every release is a beta, so every copy takes betas; after that, only if Settings says so. */
export const acceptsBeta = (channel: string, version = app.getVersion()) => channel === 'beta' || version.startsWith('0.') || version.includes('-')

function updater(acceptBeta: boolean) {
  if (!configured) {
    configured = true
    autoUpdater.autoDownload = false
    // Never install on quit by electron-updater's own decision: only installIfRequested() does, after verification.
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.allowDowngrade = false
    // Packaged E2E tests point the updater at a local feed (loopback only).
    const feed = process.env.SM_UPDATE_URL
    if (feed?.startsWith('http://127.0.0.1:')) {
      testFeed = feed.replace(/\/$/, '')
      autoUpdater.setFeedURL({ provider: 'generic', url: testFeed })
    }
  }
  autoUpdater.allowPrerelease = acceptBeta
  return autoUpdater
}

class VerifyError extends Error {}
/** Installing a verified rpm or deb failed; the message says why, for the user. */
class InstallError extends Error {}

/** 'rpm' or 'deb' when this copy came from that package (electron-builder's resources/package-type), else null. */
function packageType(): 'rpm' | 'deb' | null {
  if (process.platform !== 'linux') return null
  try {
    const t = readFileSync(path.join(process.resourcesPath, 'package-type'), 'utf8').trim()
    return t === 'rpm' || t === 'deb' ? t : null
  } catch {
    return null
  }
}

/** A verified rpm or deb, installed now by PackageKit with its plan checked as for any app update: only the installed
 * simple-manager package, updated, nothing removed (not electron-updater's `pkexec bash -c 'dnf install …'` when
 * quitting). It is copied into Simple Manager's folder first, where PackageKit reads downloads, and checked again. */
async function installPackage(file: string, sha256: string): Promise<void> {
  const name = 'simple-manager'
  await fs.mkdir(downloads(), { recursive: true, mode: 0o700 })
  const copy = path.join(downloads(), `self-update-${path.basename(file)}`)
  await fs.copyFile(file, copy)
  try {
    if ((await digestOf(copy)).sha256 !== sha256) throw new InstallError('The download changed after it was checked, so nothing was installed.')
    const plan = await call<{ plan: { id: string }[]; blocked: string[] }>('packages.plan_file', { path: copy, name }, 10 * 60_000)
    if (plan.blocked.length) throw new InstallError(`It wasn’t installed: ${plan.blocked.join(' ')}`)
    const r = await packageDb(() => call<{ updated: boolean; error: string | null }>('packages.install_file', { path: copy, name, expect: plan.plan.map((p) => p.id) }, 60 * 60_000))
    if (!r.updated) throw new InstallError(r.error ?? 'It wasn’t installed.')
  } catch (e) {
    if (e instanceof InstallError) throw e
    throw new InstallError(e instanceof SidecarError ? e.message : `It wasn’t installed: ${(e as Error).message}`)
  } finally {
    await fs.rm(copy, { force: true })
  }
}

async function fetchSmall(url: string): Promise<Uint8Array> {
  const r = await net.fetch(url, { cache: 'no-store' })
  if (r.status === 404) throw new VerifyError('The newest release has no signed release information, so it was not downloaded.')
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const bytes = new Uint8Array(await r.arrayBuffer())
  if (bytes.length > 1024 * 1024) throw new VerifyError('The release information is unexpectedly large.')
  return bytes
}

async function signedMeta(version: string, acceptBeta: boolean): Promise<ReleaseMeta> {
  const base = testFeed ?? `${RELEASES}/download/v${version}`
  const [bytes, sig] = await Promise.all([fetchSmall(`${base}/release-meta.json`), fetchSmall(`${base}/release-meta.json.sig`)])
  try {
    const meta = verifyReleaseMeta(bytes, Buffer.from(sig).toString('utf8'), RELEASE_KEYS)
    checkOffer(meta, version, app.getVersion(), acceptBeta)
    return meta
  } catch (e) {
    throw new VerifyError((e as Error).message)
  }
}

async function digestOf(file: string): Promise<{ sha256: string; size: number }> {
  const h = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(file)) {
    h.update(chunk as Buffer)
    size += (chunk as Buffer).length
  }
  return { sha256: h.digest('hex'), size }
}

const OFFLINE = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENETUNREACH']

/**
 * What to tell the user about a failed update (from Simple Cell). electron-updater's messages carry the whole HTTP
 * response, so they are never shown. null: GitHub has no published release, so nothing is newer.
 */
export function updateErrorMessage(e: unknown): string | null {
  if (e instanceof VerifyError) return `${e.message} Nothing was installed.`
  if (e instanceof InstallError) return e.message
  const { code, statusCode, message = '' } = (e ?? {}) as { code?: string; statusCode?: number; message?: string }
  if (code === 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' || /production release exists: HttpError: 40[46]\b/.test(message)) return null
  if (OFFLINE.includes(code ?? '') || /net::ERR_|\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH)\b/.test(message)) {
    return 'Couldn’t reach GitHub. Check your internet connection, then try again.'
  }
  if (statusCode === 403 || statusCode === 429 || /HttpError: 4(03|29)\b/.test(message)) return 'GitHub is limiting update checks right now. Try again in an hour.'
  if (code === 'ERR_CHECKSUM_MISMATCH') return 'The download was incomplete or damaged, so nothing was installed. Try again.'
  if (code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') return 'The newest release has no update information for this system. Download it from the releases page instead.'
  return 'Something went wrong while updating. Try again later, or download the newest version from the releases page.'
}

/** A manual check always reports the outcome; the automatic one speaks only if there is an update. */
export async function checkForUpdates(win: BrowserWindow | null, manual: boolean): Promise<void> {
  const box = (o: MessageBoxOptions) => (win && !win.isDestroyed() ? dialog.showMessageBox(win, o) : dialog.showMessageBox(o))
  if (!app.isPackaged) {
    if (manual) await box({ type: 'info', message: 'Updates are checked in installed builds only', detail: 'This is a development build.' })
    return
  }
  if (busy || verifiedPending) {
    if (manual && verifiedPending) await box({ type: 'info', message: 'An update is ready', detail: 'It installs when you quit Simple Manager.' })
    return
  }
  busy = true
  let report = manual
  let offered = ''
  try {
    const beta = acceptsBeta((await store.getSettings()).updateChannel)
    const result = await updater(beta).checkForUpdates()
    const info = result?.isUpdateAvailable ? result.updateInfo : null
    if (!info) {
      if (manual) await box({ type: 'info', message: 'Simple Manager is up to date', detail: `Version ${app.getVersion()}` })
      return
    }
    offered = info.version
    const meta = await signedMeta(info.version, beta)
    // macOS only applies updates to apps with a Developer ID signature, and ours are signed ad hoc: download by hand.
    const { response } = await box({
      type: 'info',
      message: `Simple Manager ${info.version} is available`,
      detail: `You have version ${app.getVersion()}.${meta.channel === 'beta' ? ' This is a beta release.' : ''}${isMac ? ' The download page opens in your browser.' : ''}${packageType() ? ' Installing it asks for an administrator password.' : ''}`,
      buttons: [isMac ? 'Download' : 'Install', 'Later'],
      defaultId: 0,
      cancelId: 1
    })
    if (response !== 0) return
    report = true
    if (isMac) return void (await shell.openExternal(`${RELEASES}/tag/v${info.version}`))
    const files = await updater(beta).downloadUpdate()
    const file = files[0]
    if (!file) throw new Error('No file was downloaded')
    const d = await digestOf(file)
    try {
      checkDownload(meta, path.basename(file), d.sha256, d.size)
    } catch (e) {
      await fs.rm(file, { force: true })
      throw new VerifyError((e as Error).message)
    }
    activity.record('updates', `Downloaded and verified Simple Manager ${info.version}`, 'ok', `${path.basename(file)} SHA-256 ${d.sha256}`)
    if (packageType()) {
      await installPackage(file, d.sha256)
      activity.record('updates', `Installed Simple Manager ${info.version}`, 'ok')
      const done = await box({ type: 'info', message: `Simple Manager ${info.version} is installed`, detail: 'Restart Simple Manager to use it.', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1 })
      if (done.response === 0) {
        restart()
      }
      return
    }
    verifiedPending = true
    const ready = await box({
      type: 'info',
      message: `Simple Manager ${info.version} is ready to install`,
      detail: 'The download matches the signed release. Restart now, or it installs the next time you quit Simple Manager.',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1
    })
    if (ready.response === 0) {
      restartRequested = true
      win?.close()
    }
  } catch (e) {
    console.error('Update failed:', e)
    const detail = updateErrorMessage(e)
    if (e instanceof VerifyError) activity.record('updates', `Refused Simple Manager ${offered || 'update'}`, 'failed', (e as Error).message)
    if (e instanceof InstallError) activity.record('updates', `Couldn’t install Simple Manager ${offered}`, 'failed', (e as Error).message)
    if (!report) return
    if (detail === null) return void (await box({ type: 'info', message: 'Simple Manager is up to date', detail: `Version ${app.getVersion()}. No newer version has been published.` }))
    const { response } = await box({ type: 'error', message: 'Couldn’t update Simple Manager', detail, buttons: ['Open download page', 'OK'], defaultId: 1, cancelId: 1 })
    if (response === 0) await shell.openExternal(RELEASES)
  } finally {
    busy = false
  }
}

/** Starts a new copy and quits. Not app.relaunch(): the copy it starts has "no new privileges" set, so it could never
 * ask for administrator rights (helper.ts). */
function restart() {
  app.releaseSingleInstanceLock()
  // Switches only: a file this copy was opened with isn't opened again
  spawn(process.execPath, process.argv.slice(1).filter((a) => a.startsWith('-')), { detached: true, stdio: 'ignore' }).unref()
  app.exit(0)
}

/** Called once the window has closed: installs a verified download (relaunching if asked). False if there is none. */
export function installIfRequested(): boolean {
  if (!verifiedPending) return false
  verifiedPending = false
  // A failed install emits 'error' synchronously and does not quit: then the caller quits normally.
  let failure: Error | null = null
  const onError = (e: Error) => void (failure = e)
  autoUpdater.on('error', onError)
  autoUpdater.quitAndInstall(true, restartRequested)
  autoUpdater.off('error', onError)
  if (failure) activity.record('updates', 'Could not install the update', 'failed', (failure as Error).message)
  return !failure
}

/** The automatic check: shortly after startup, at most once a day, unless turned off in Settings. */
export function scheduleUpdateCheck(win: () => BrowserWindow | null) {
  if (!app.isPackaged) return
  setTimeout(async () => {
    const s = await store.getSettings()
    if (!s.updateCheck || Date.now() - s.lastUpdateCheck < DAY) return
    await store.setSettings({ lastUpdateCheck: Date.now() })
    await checkForUpdates(win(), false)
  }, 10_000)
}
