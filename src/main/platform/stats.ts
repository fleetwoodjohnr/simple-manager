// Live numbers for the Overview: read from the OS on each call, nothing cached or estimated.
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Battery, LiveStats } from '../../shared/ipc-types'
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

const BATTERY_FILES = ['capacity', 'status', 'energy_now', 'energy_full', 'energy_full_design', 'charge_now', 'charge_full', 'charge_full_design', 'power_now', 'current_now', 'voltage_now', 'voltage_min_design', 'cycle_count', 'technology', 'manufacturer', 'model_name', 'charge_control_start_threshold', 'charge_control_end_threshold'] as const

/** A battery from its power_supply files (µWh, µAh, µW, µA, µV as the kernel gives them). */
export function batteryFrom(f: Partial<Record<(typeof BATTERY_FILES)[number], string | null>>): Battery | null {
  const n = (k: keyof typeof f) => (f[k] == null || f[k] === '' || !Number.isFinite(Number(f[k])) ? null : Number(f[k]))
  const t = (k: keyof typeof f) => (f[k] ? f[k]!.slice(0, 80) : null)
  const pct = n('capacity')
  if (pct === null) return null
  // Charge (µAh) becomes energy with the design voltage; without it, only the health ratio can be given.
  const v = n('voltage_min_design')
  const wh = (e: number | null, c: number | null) => (e !== null ? e / 1e6 : c !== null && v ? (c * v) / 1e12 : null)
  const nowWh = wh(n('energy_now'), n('charge_now'))
  const fullWh = wh(n('energy_full'), n('charge_full'))
  const designWh = wh(n('energy_full_design'), n('charge_full_design'))
  const full = n('energy_full') ?? n('charge_full')
  const design = n('energy_full_design') ?? n('charge_full_design')
  const p = n('power_now')
  const i = n('current_now')
  const vNow = n('voltage_now')
  const rateW = p !== null ? Math.abs(p) / 1e6 : i !== null && vNow !== null ? Math.abs(i * vNow) / 1e12 : null
  const status = t('status') ?? 'Unknown'
  const hoursLeft =
    rateW && rateW > 0.05 && nowWh !== null ? (status === 'Discharging' ? nowWh / rateW : status === 'Charging' && fullWh !== null ? Math.max(0, fullWh - nowWh) / rateW : null) : null
  const end = n('charge_control_end_threshold')
  const r = (x: number | null, d = 1) => (x === null ? null : Math.round(x * 10 ** d) / 10 ** d)
  return {
    percent: pct,
    status,
    healthPercent: full && design ? r((full / design) * 100) : null,
    maker: t('manufacturer'),
    model: t('model_name'),
    technology: t('technology'),
    cycles: n('cycle_count'),
    nowWh: r(nowWh),
    fullWh: r(fullWh),
    designWh: r(designWh),
    rateW: r(rateW),
    hoursLeft: r(hoursLeft),
    chargeLimit: end === null ? null : { start: n('charge_control_start_threshold'), end }
  }
}

export async function readBattery(): Promise<Battery | null> {
  if (process.platform !== 'linux') return null
  const dir = '/sys/class/power_supply'
  const bat = (await fs.readdir(dir).catch(() => [] as string[])).find((n) => n.startsWith('BAT'))
  if (!bat) return null
  const vals = await Promise.all(BATTERY_FILES.map((f) => fs.readFile(path.join(dir, bat, f), 'utf8').then((s) => s.trim(), () => null)))
  return batteryFrom(Object.fromEntries(BATTERY_FILES.map((f, i) => [f, vals[i]])))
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
    battery: await readBattery()
  }
}
