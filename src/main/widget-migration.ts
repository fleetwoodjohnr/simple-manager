// Only the service owner changes. Widget state, reminders and desktop configuration stay in their existing locations.
import os from 'node:os'
import path from 'node:path'
import { constants, promises as fs } from 'node:fs'
import { atomicWrite, userFile } from './store'
import { runTool } from './exec'
import { desktopFolder } from './shell-extension'
import type { DesktopService } from '../shared/ipc-types'

export const manager = 'simple-manager-widgets'
export const legacy = 'desktop-studiod'
const journal = () => userFile('widget-service-migration.json')
type Prior = { version: 1; state: 'started' | 'active'; installed: boolean; running: boolean; enabled: boolean; backup: string }

/** Desktop Studio was removed: its widget service can't be restored any more, so the record of it goes. */
export async function forget(): Promise<void> {
  await fs.rm(journal(), { force: true })
}

export async function previous(): Promise<Prior | null> {
  const text = await fs.readFile(journal(), 'utf8').catch((e) => {
    if (e.code === 'ENOENT') return null
    throw e
  })
  if (text === null) return null
  let p
  try {
    p = JSON.parse(text)
  } catch {
    throw new Error('The service recovery record is damaged.')
  }
  if (
    p?.version !== 1 ||
    !['started', 'active'].includes(p.state) ||
    ![p.installed, p.running, p.enabled].every((x) => typeof x === 'boolean') ||
    typeof p.backup !== 'string'
  )
    throw new Error('The service recovery record is damaged.')
  return p
}

async function backup() {
  const home = os.homedir()
  const config = process.env.XDG_CONFIG_HOME || path.join(home, '.config')
  const data = process.env.XDG_DATA_HOME || path.join(home, '.local/share')
  if (data !== path.join(home, '.local/share') || config !== path.join(home, '.config'))
    throw new Error('The packaged service requires the standard user data and configuration locations.')
  const realHome = await fs.realpath(home)
  const folders = { config: desktopFolder('config'), data: desktopFolder('data') }
  for (const folder of [folders.config, folders.data]) {
    // the service may write only there (ProtectHome=read-only), so it has to exist first
    await fs.mkdir(folder, { mode: 0o700, recursive: true })
    if ((await fs.realpath(folder)) !== path.join(realHome, path.relative(home, folder))) throw new Error('Linked widget directories are unsupported.')
  }
  const dir = await fs.mkdtemp(userFile('widget-backup-'))
  for (const [file, max] of [
    ['config.json', 5],
    ['desktop.json', 1]
  ] as const) {
    const handle = await fs
      .open(path.join(folders.config, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      .catch((e) => {
        if (e.code === 'ENOENT') return null
        throw e
      })
    if (!handle) continue
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error('Unexpected desktop configuration file.')
      const raw = await handle.readFile('utf8')
      let json
      try {
        json = JSON.parse(raw)
      } catch {
        throw new Error('Invalid JSON in ' + file + '. Repair the file before switching.')
      }
      const version = json?.version ?? 1
      if (!json || typeof json !== 'object' || Array.isArray(json) || !Number.isInteger(version) || version < 1 || version > max)
        throw new Error('Unsupported desktop configuration version.')
      await atomicWrite(path.join(dir, file), raw)
    } finally {
      await handle.close()
    }
  }
  return path.basename(dir)
}

async function control(id: typeof manager | typeof legacy, action: 'stop' | 'start' | 'disable' | 'enable') {
  const r = await runTool('systemctl', ['--user', action, '--', id + '.service'], { timeoutMs: 45000 })
  if (r?.code !== 0) throw new Error('Could not ' + action + ' ' + id + '. Check Background services.')
}

type GetStatus = () => Promise<DesktopService[]>
async function restore(p: Prior, list: GetStatus) {
  await control(manager, 'stop')
  await control(manager, 'disable')
  if (p.installed && p.enabled) await control(legacy, 'enable')
  if (p.installed && p.running) await control(legacy, 'start')
  const services = await list()
  const ours = services.find((x) => x.id === manager)
  const old = services.find((x) => x.id === legacy)
  if (
    !ours ||
    ours.enabled ||
    !['stopped', 'failed'].includes(ours.state) ||
    !old ||
    old.state === 'unknown' ||
    old.enabled !== p.enabled ||
    (old.state === 'running') !== p.running
  )
    throw new Error('Restoration could not be verified. The recovery record was kept.')
  await fs.unlink(journal())
}

export async function switchWidgets(adopt: boolean, list: GetStatus) {
  const saved = await previous()
  if (!adopt) {
    if (saved) await restore(saved, list)
    return
  }
  const services = await list()
  const ours = services.find((x) => x.id === manager)
  const old = services.find((x) => x.id === legacy)
  if (!ours?.installed || ours.state === 'unknown' || !old || old.state === 'unknown')
    throw new Error('Verify both user services and install the Simple Manager package first.')
  if (saved?.state === 'active' && ours.enabled && ours.state === 'running' && !old.enabled && old.state !== 'running') return
  if (saved || ours.enabled || ours.state === 'running') throw new Error('Restore the previous service configuration before switching again.')
  const prior: Prior = {
    version: 1,
    state: 'started',
    installed: old.installed,
    running: old.state === 'running',
    enabled: old.enabled,
    backup: await backup()
  }
  await atomicWrite(journal(), JSON.stringify(prior))
  try {
    if (prior.enabled) await control(legacy, 'disable')
    if (prior.running) await control(legacy, 'stop')
    await control(manager, 'enable')
    await control(manager, 'start')
    const after = await list()
    const next = after.find((x) => x.id === manager)
    const previousService = after.find((x) => x.id === legacy)
    if (
      !next?.enabled ||
      next.state !== 'running' ||
      !previousService ||
      previousService.enabled ||
      !['stopped', 'not-installed', 'failed'].includes(previousService.state)
    )
      throw new Error('Could not verify exclusive ownership of widget data.')
    await atomicWrite(journal(), JSON.stringify({ ...prior, state: 'active' }))
  } catch (e) {
    try {
      await restore(prior, list)
    } catch {
      throw new Error('Switch interrupted. Choose Restore previous service to retry recovery.')
    }
    throw e
  }
}
