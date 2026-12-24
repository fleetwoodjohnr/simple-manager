// Backup & Recovery (spec §25): which snapshot or backup tools are set up on this computer and how recent their last
// snapshot is, as far as an ordinary user can read it. Restore points: snapper snapshots of the system listed and made
// through the administrator helper; nothing here restores or deletes one. Linux: snapper
// (btrfs), Timeshift and Déjà Dup; macOS: Time Machine; Windows: System Restore. The last two are read the way their
// tools document and are marked experimental until they are run on those systems.
import { promises as fs } from 'node:fs'
import type { BackupStatus, BackupTool, Checked, RestorePoint } from '../shared/ipc-types'
import * as activity from './activity'
import { runTool, systemTool } from './exec'
import { runHelper } from './helper'
import { detect } from './platform/detect'

const read = (f: string) => fs.readFile(f, 'utf8').catch(() => null)
const DAY = 86_400_000

/** snapper's configuration names from /etc/sysconfig/snapper (Debian: /etc/default/snapper): SNAPPER_CONFIGS="root".
 * Read from the file, never by asking snapper: that starts snapperd, which Fedora's SELinux policy refuses a socket (an
 * alert in the SELinux troubleshooter every time), and an ordinary user can't read the configurations anyway. */
export function parseSnapperSysconfig(text: string): string[] {
  const m = /^\s*SNAPPER_CONFIGS\s*=\s*"?([^"\n]*?)"?\s*$/m.exec(text)
  return m ? m[1].split(/\s+/).filter((c) => /^[\w.-]+$/.test(c)) : []
}

const snapperConfigs = async () => parseSnapperSysconfig((await read('/etc/sysconfig/snapper')) ?? (await read('/etc/default/snapper')) ?? '')

/** /etc/timeshift/timeshift.json: which schedules are on, and whether a backup device is chosen. */
export function parseTimeshift(json: string): { schedules: string[]; device: boolean } | null {
  try {
    const c = JSON.parse(json) as Record<string, unknown>
    const schedules = ['monthly', 'weekly', 'daily', 'hourly', 'boot'].filter((k) => c[`schedule_${k}`] === 'true' || c[`schedule_${k}`] === true)
    return { schedules, device: typeof c.backup_device_uuid === 'string' && c.backup_device_uuid.length > 0 }
  } catch {
    return null
  }
}

/** `gsettings get org.gnome.DejaDup last-backup`: 'YYYY-MM-DDTHH:MM:SS...' or ''. */
export function parseDejaDup(lastBackup: string): number | null {
  const m = /^'?(\d{4}-\d{2}-\d{2}T[\d:.]+Z?)'?$/.exec(lastBackup.trim())
  const t = m ? Date.parse(m[1].endsWith('Z') ? m[1] : `${m[1]}Z`) : NaN
  return Number.isFinite(t) ? t : null
}

/** `tmutil latestbackup`: a path ending in the backup's date, YYYY-MM-DD-HHMMSS. */
export function parseTimeMachine(out: string): number | null {
  const m = /(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})\s*$/.exec(out.trim())
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : null
}

/** PowerShell `Get-ComputerRestorePoint | Select CreationTime | ConvertTo-Json`: WMI dates, "20251210101010.123456-000". */
export function parseRestorePoints(json: string): { count: number; last: number | null } | null {
  try {
    const parsed = JSON.parse(json || '[]') as unknown
    const rows = (Array.isArray(parsed) ? parsed : parsed ? [parsed] : []) as { CreationTime?: unknown }[]
    const times = rows.map((r) => (typeof r.CreationTime === 'string' ? /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(r.CreationTime) : null)).filter((m): m is RegExpExecArray => !!m).map((m) => new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime())
    return { count: rows.length, last: times.length ? Math.max(...times) : null }
  } catch {
    return null
  }
}

/** How old a last snapshot is, in words that don't pretend: a tool that is set up but not read says so. */
export function age(last: number | null, now = Date.now()): string {
  if (last === null) return 'when it last ran isn’t known'
  const days = Math.floor((now - last) / DAY)
  return days <= 0 ? 'the last one is from today' : days === 1 ? 'the last one is from yesterday' : `the last one is ${days} days old`
}

const tool = (t: Omit<BackupTool, 'experimental'> & { experimental?: boolean }): BackupTool => ({ experimental: false, ...t })

async function linux(): Promise<BackupTool[]> {
  const out: BackupTool[] = []
  if (systemTool('snapper')) {
    const configs = await snapperConfigs()
    const timer = await runTool('systemctl', ['is-enabled', 'snapper-timeline.timer'], { timeoutMs: 5000 })
    const timeline = timer?.stdout.trim() === 'enabled'
    if (configs.length)
      out.push(tool({ id: 'snapper', name: 'Snapper snapshots', state: 'configured', detail: `Set up for ${configs.join(', ')}. Automatic snapshots ${timeline ? 'are on' : 'are off'}. How many there are and how old only an administrator can read: Restore points → Show them… asks for your password.`, last: null, automatic: timeline }))
    else out.push(tool({ id: 'snapper', name: 'Snapper snapshots', state: 'installed', detail: 'Installed, but no configuration is set up, so nothing is snapshotted.', last: null, automatic: null }))
  }
  const timeshift = await runTool('timeshift', ['--version'], { timeoutMs: 5000 })
  const tsConfig = await read('/etc/timeshift/timeshift.json')
  if (timeshift?.code === 0 || tsConfig !== null) {
    const c = tsConfig === null ? null : parseTimeshift(tsConfig)
    out.push(tool({ id: 'timeshift', name: 'Timeshift', state: c?.device && c.schedules.length ? 'configured' : timeshift?.code === 0 ? 'installed' : 'unknown', detail: !c ? 'Installed. Its settings can’t be read.' : c.device ? `${c.schedules.length ? `Scheduled: ${c.schedules.join(', ')}.` : 'A device is chosen, but no schedule is on.'} Its snapshots can only be listed by an administrator.` : 'Installed, but no device is chosen, so it makes no snapshots.', last: null, automatic: c ? c.schedules.length > 0 : null }))
  }
  const dd = await runTool('gsettings', ['get', 'org.gnome.DejaDup', 'last-backup'], { timeoutMs: 5000 })
  if (dd?.code === 0) {
    const last = parseDejaDup(dd.stdout)
    const periodic = (await runTool('gsettings', ['get', 'org.gnome.DejaDup', 'periodic'], { timeoutMs: 5000 }))?.stdout.trim() === 'true'
    out.push(tool({ id: 'dejadup', name: 'Backups (Déjà Dup)', state: last !== null || periodic ? 'configured' : 'installed', detail: `${last !== null ? `A backup was made; ${age(last)}.` : 'No backup has been made yet.'} Automatic backups ${periodic ? 'are on' : 'are off'}.`, last, automatic: periodic }))
  }
  return out
}

async function macos(): Promise<BackupTool[]> {
  const dest = await runTool('tmutil', ['destinationinfo'], { timeoutMs: 8000 })
  if (!dest || dest.code !== 0) return [tool({ id: 'timemachine', name: 'Time Machine', state: 'unknown', detail: 'Time Machine couldn’t be read from here (macOS may need to allow Simple Manager under Full Disk Access).', last: null, automatic: null, experimental: true })]
  if (/No destinations configured/i.test(dest.stdout)) return [tool({ id: 'timemachine', name: 'Time Machine', state: 'installed', detail: 'No backup disk is set up.', last: null, automatic: false, experimental: true })]
  const latest = await runTool('tmutil', ['latestbackup'], { timeoutMs: 8000 })
  const last = latest?.code === 0 ? parseTimeMachine(latest.stdout) : null
  return [tool({ id: 'timemachine', name: 'Time Machine', state: 'configured', detail: last !== null ? `A backup disk is set up; ${age(last)}.` : 'A backup disk is set up, but the latest backup couldn’t be read (the disk may not be connected).', last, automatic: null, experimental: true })]
}

async function windows(): Promise<BackupTool[]> {
  const r = await runTool('powershell', ['-NoProfile', '-NonInteractive', '-Command', 'Get-ComputerRestorePoint | Select-Object CreationTime | ConvertTo-Json -Compress'], { timeoutMs: 20_000 })
  const parsed = r && r.code === 0 ? parseRestorePoints(r.stdout.trim()) : null
  return [tool({ id: 'restore', name: 'System Restore', state: parsed ? (parsed.count ? 'configured' : 'installed') : 'unknown', detail: parsed ? (parsed.count ? `${parsed.count} restore point${parsed.count === 1 ? '' : 's'}; ${age(parsed.last)}.` : 'System Restore has no restore points, so it may be turned off.') : 'Restore points couldn’t be read (listing them needs an administrator).', last: parsed?.last ?? null, automatic: null, experimental: true })]
}

/** What makes restore points here, as the helper chooses (protocol 5 on): snapper with a configuration for the system
 * (root, of /), else Timeshift with a backup device chosen. null: neither is set up. */
export async function restoreTool(): Promise<'snapper' | 'timeshift' | null> {
  if (process.platform !== 'linux') return null
  if (systemTool('snapper') && (await snapperConfigs()).includes('root')) return 'snapper'
  const ts = systemTool('timeshift') ? ((await read('/etc/timeshift/timeshift.json')) ?? (await read('/etc/timeshift.json'))) : null
  return ts !== null && parseTimeshift(ts)?.device ? 'timeshift' : null
}

/** Why restore points can't be listed or made here, or null when they can: restoreTool, and the administrator helper
 * of an installed rpm or deb. */
export async function restorePointsUnavailable(): Promise<string | null> {
  if (process.platform !== 'linux') return 'Restore points are snapper or Timeshift snapshots, on Linux.'
  if (!(await restoreTool())) {
    if (systemTool('snapper')) return 'snapper has no configuration for the system (root), so restore points can’t be made from here.'
    if (systemTool('timeshift')) return 'Timeshift has no backup device chosen yet: open Timeshift and finish its setup, then restore points can be made from here.'
    return 'Neither snapper nor Timeshift is set up, so restore points can’t be made from here.'
  }
  const info = await detect()
  return info.install.privileged ? null : info.install.reason
}

export async function restorePoints(): Promise<Checked<{ count: number; points: RestorePoint[] }>> {
  const r = await runHelper('restore-points')
  if (!r.ok) return { ok: false, message: r.message }
  const points = Array.isArray(r.value.points) ? (r.value.points as RestorePoint[]) : []
  return { ok: true, value: { count: Number(r.value.count) || points.length, points } }
}

export async function makeRestorePoint(): Promise<Checked<number>> {
  const r = await runHelper('restore-point')
  if (!r.ok) {
    if (!r.cancelled) activity.record('backup', 'Make a restore point', 'failed', r.message)
    return { ok: false, message: r.message }
  }
  const n = Number(r.value.number)
  activity.record('backup', 'Made a restore point', 'ok', r.value.tool === 'timeshift' ? `Timeshift snapshot of the system, ${String(r.value.date)}` : `snapper snapshot ${n} of the system`)
  return { ok: true, value: n }
}

export async function status(): Promise<BackupStatus> {
  const info = await detect()
  const tools = info.os.family === 'linux' ? await linux() : info.os.family === 'macos' ? await macos() : await windows()
  const root = info.filesystems.find((f) => f.mount === '/')?.type ?? null
  const set = tools.filter((t) => t.state === 'configured')
  const recent = (t: BackupTool) => t.last !== null && Date.now() - t.last < 14 * DAY
  return {
    tools,
    restorePointsUnavailable: await restorePointsUnavailable(),
    restoreTool: await restoreTool(),
    rootFilesystem: info.os.family === 'linux' ? root : null,
    protection: set.length === 0 ? (tools.some((t) => t.state === 'unknown') ? 'unknown' : 'none') : set.some(recent) ? 'recent' : set.every((t) => t.last === null) ? 'unknown' : 'old',
    notChecked: [
      'Backup tools other than the ones named here (restic, borg, rsync scripts, cloud sync) aren’t looked for',
      ...(info.os.family === 'linux' ? ['Snapshots that only an administrator can list'] : []),
      'Whether a backup can actually be restored: only a restore test shows that'
    ]
  }
}
