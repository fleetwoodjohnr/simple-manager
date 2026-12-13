// Live numbers for the Overview: read from the OS on each call, nothing cached or estimated.
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { LiveStats } from '../../shared/ipc-types'
import { memAvailable } from './parse'

async function disk(mount: string): Promise<LiveStats['disks'][number] | null> {
  try {
    const s = await fs.statfs(mount)
    // bavail, not bfree: blocks reserved for root are not available to the user.
    return { mount, total: s.blocks * s.bsize, free: s.bavail * s.bsize }
  } catch {
    return null
  }
}

async function linuxBattery(): Promise<LiveStats['battery']> {
  const dir = '/sys/class/power_supply'
  const bat = (await fs.readdir(dir).catch(() => [] as string[])).find((n) => n.startsWith('BAT'))
  if (!bat) return null
  const get = (f: string) => fs.readFile(path.join(dir, bat, f), 'utf8').then((s) => s.trim(), () => null)
  const [cap, status, full, design, chFull, chDesign] = await Promise.all([get('capacity'), get('status'), get('energy_full'), get('energy_full_design'), get('charge_full'), get('charge_full_design')])
  if (cap === null) return null
  const f = Number(full ?? chFull)
  const d = Number(design ?? chDesign)
  return { percent: Number(cap), status: status ?? 'Unknown', healthPercent: f > 0 && d > 0 ? Math.round((f / d) * 1000) / 10 : null }
}

export async function liveStats(): Promise<LiveStats> {
  const cpus = os.cpus()
  const meminfo = process.platform === 'linux' ? await fs.readFile('/proc/meminfo', 'utf8').catch(() => '') : ''
  const mounts = process.platform === 'win32' ? [path.parse(process.env.SystemRoot || 'C:\\').root] : [...new Set(['/', os.homedir()])]
  const disks = (await Promise.all(mounts.map(disk))).filter((d): d is NonNullable<typeof d> => !!d)
  // Two paths on one filesystem report the same numbers: keep the first.
  const unique = disks.filter((d, i) => disks.findIndex((e) => e.total === d.total && e.free === d.free) === i)
  return {
    uptimeSec: os.uptime(),
    cpu: { model: cpus[0]?.model.trim() ?? 'Unknown', cores: cpus.length, load: process.platform === 'win32' ? null : os.loadavg() },
    memory: { total: os.totalmem(), available: memAvailable(meminfo) ?? os.freemem() },
    disks: unique,
    battery: process.platform === 'linux' ? await linuxBattery() : null
  }
}
