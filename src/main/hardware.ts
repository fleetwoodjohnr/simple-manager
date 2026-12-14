// Hardware (spec §22): what this computer is made of, and the health its drives and battery report. Read-only and
// unprivileged: the kernel's /sys and /proc files, lsblk and lspci, and udisks2's SMART data through the sidecar
// (udisks keeps it for every user; refreshing it or running a self-test would ask for a password, so neither is done).
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DriveInfo, HardwareStatus, HealthLevel } from '../shared/ipc-types'
import { runTool } from './exec'
import { detect } from './platform/detect'
import { readBattery } from './platform/stats'
import { call } from './sidecar'

const read = (f: string) => fs.readFile(f, 'utf8').then((s) => s.trim(), () => null)
const list = (d: string) => fs.readdir(d).catch(() => [] as string[])
const exists = (f: string) => fs.access(f).then(() => true, () => false)

/** DMI strings makers leave unfilled. */
const PLACEHOLDER = /^(to be filled by o\.?e\.?m\.?|default string|system (product name|manufacturer|version)|not applicable|none|n\/a|0+|x+\.x+|123456789|)$/i
const dmi = async (k: string) => {
  const v = await read(`/sys/class/dmi/id/${k}`)
  return v && !PLACEHOLDER.test(v) ? v.slice(0, 120) : null
}
// SMBIOS chassis types (DMTF DSP0134, 7.4.1): the ones people would recognise.
const CHASSIS: Record<string, string> = { '3': 'Desktop', '4': 'Desktop', '6': 'Desktop', '7': 'Tower', '8': 'Portable', '9': 'Laptop', '10': 'Notebook', '13': 'All-in-one', '14': 'Notebook', '17': 'Server', '23': 'Server', '30': 'Tablet', '31': 'Convertible', '32': 'Detachable', '35': 'Mini PC', '36': 'Stick PC' }

export function parseCpuinfo(text: string): { model: string | null; logical: number; physical: number | null; virtualization: string | null } {
  const blocks = text.split(/\n\s*\n/).filter((b) => /^processor\s*:/m.test(b))
  const field = (b: string, k: string) => b.match(new RegExp(`^${k}\\s*:\\s*(.*)$`, 'm'))?.[1].trim() ?? null
  const cores = new Set(blocks.map((b) => `${field(b, 'physical id')}:${field(b, 'core id')}`).filter((k) => !k.includes('null')))
  const flags = ` ${field(blocks[0] ?? '', 'flags') ?? ''} `
  return {
    model: blocks[0] ? field(blocks[0], 'model name') : null,
    logical: blocks.length,
    physical: cores.size || null,
    virtualization: flags.includes(' svm ') ? 'AMD-V' : flags.includes(' vmx ') ? 'Intel VT-x' : null
  }
}

/** The monitor's own name from its EDID (a display descriptor tagged 0xFC), or null. */
export function edidName(edid: Uint8Array): string | null {
  if (edid.length < 128) return null
  for (let o = 54; o + 18 <= 126; o += 18) {
    if (edid[o] === 0 && edid[o + 1] === 0 && edid[o + 3] === 0xfc) {
      const name = String.fromCharCode(...edid.subarray(o + 5, o + 18)).split('\n')[0].trim()
      return /^[\x20-\x7e]+$/.test(name) ? name : null
    }
  }
  return null
}

/** What udisks2 reported, as one judgement and plain sentences. */
type RawSmart = Record<string, unknown>
const WARNINGS: Record<string, string> = {
  spare: 'its spare blocks are running out',
  temperature: 'its temperature is outside the safe range',
  degraded: 'its reliability is degraded by errors',
  readonly: 'it has switched itself to read-only',
  volatile_mem: 'its backup memory has failed',
  pmr_readonly: 'its persistent memory has become read-only'
}
export function driveHealth(kind: DriveInfo['kind'], s: RawSmart | null): { smart: DriveInfo['smart']; health: DriveInfo['health'] } {
  if (!s) return { smart: null, health: { level: 'unknown', notes: ['The drive doesn’t report health data here (USB drives and memory cards usually don’t).'] } }
  const num = (k: string) => (typeof s[k] === 'number' && Number.isFinite(s[k]) ? (s[k] as number) : undefined)
  const kelvin = (k: string) => {
    const v = num(k)
    return v ? Math.round(v - 273.15) : null
  }
  const smart: NonNullable<DriveInfo['smart']> = {
    updated: num('updated') ?? 0,
    temperatureC: kelvin('temperature_k'),
    powerOnHours: num('power_on_hours') ?? 0,
    selftest: typeof s.selftest === 'string' ? s.selftest : ''
  }
  const notes: string[] = []
  let level: HealthLevel = 'ok'
  const worse = (l: HealthLevel) => {
    if (l === 'bad' || (l === 'warn' && level === 'ok')) level = l
  }
  if (kind === 'nvme') {
    Object.assign(smart, {
      percentUsed: num('percent_used'),
      spare: num('avail_spare'),
      spareThreshold: num('spare_thresh'),
      mediaErrors: num('media_errors'),
      unsafeShutdowns: num('unsafe_shutdowns'),
      errorLogEntries: num('num_err_log_entries'),
      bytesWritten: num('total_data_written'),
      warningC: kelvin('wctemp'),
      criticalC: kelvin('cctemp'),
      criticalWarnings: Array.isArray(s.critical_warnings) ? (s.critical_warnings as unknown[]).filter((w): w is string => typeof w === 'string') : []
    })
    for (const w of smart.criticalWarnings ?? []) {
      worse('bad')
      notes.push(`The drive warns that ${WARNINGS[w] ?? `something is wrong (${w})`}. Back up what matters now.`)
    }
    if (smart.spare !== undefined && smart.spareThreshold !== undefined && smart.spare < smart.spareThreshold) {
      worse('bad')
      notes.push(`Its spare blocks (${smart.spare}%) are below the maker’s limit (${smart.spareThreshold}%). Back up and plan to replace it.`)
    }
    if (smart.percentUsed !== undefined && smart.percentUsed >= 100) {
      worse('warn')
      notes.push(`It has used all of its rated life (${smart.percentUsed}% by the maker’s estimate). Drives often go on working past this, but keep backups current and plan a replacement.`)
    } else if (smart.percentUsed !== undefined && smart.percentUsed >= 90) {
      worse('warn')
      notes.push(`It has used ${smart.percentUsed}% of its rated life, by the maker’s estimate.`)
    }
    if (smart.mediaErrors) {
      worse('warn')
      notes.push(`It has found ${smart.mediaErrors} errors it couldn’t correct while reading or writing. Some data may be damaged; back up and check your files.`)
    }
    if (smart.temperatureC !== null && smart.warningC && smart.temperatureC >= smart.warningC) {
      worse('warn')
      notes.push(`It is at ${smart.temperatureC} °C, at or above the maker’s warning temperature (${smart.warningC} °C).`)
    }
  } else {
    Object.assign(smart, { failing: s.failing === true, badSectors: num('bad_sectors'), attributesFailing: num('attributes_failing'), attributesFailedBefore: num('attributes_failed_before') })
    if (smart.failing) {
      worse('bad')
      notes.push('The drive predicts it will fail soon. Back up what matters now.')
    }
    if (smart.badSectors) {
      worse('warn')
      notes.push(`It has ${smart.badSectors} bad sectors. A few can be harmless, but a growing number means the drive is wearing out.`)
    }
    if (smart.attributesFailing) {
      worse('warn')
      notes.push(`${smart.attributesFailing} of its health values are past the maker’s limit now.`)
    }
    if (smart.attributesFailedBefore) notes.push(`${smart.attributesFailedBefore} of its health values were past the maker’s limit at some time in the past.`)
  }
  if (/^(fatal|error)/.test(smart.selftest)) {
    worse('warn')
    notes.push(`Its last self-test failed (${smart.selftest.replace(/_/g, ' ')}).`)
  }
  if (level === 'ok') notes.unshift('No problems reported.')
  return { smart, health: { level, notes } }
}

interface LsblkDev {
  path?: string
  type?: string
  'disc-max'?: number | string | null
  mountpoints?: (string | null)[]
  children?: LsblkDev[]
}
type Disk = { trim: boolean | null; mounts: string[]; nodes: string[] }
/** For each disk: whether it accepts TRIM, the mount points lsblk names on it, and every device on it (partitions, LUKS,
 * LVM). lsblk names only one mount of a filesystem mounted twice (Fedora's / and /home subvolumes), so main also matches
 * /proc/self/mounts against the devices. */
export function disksFromLsblk(json: string): Map<string, Disk> {
  const out = new Map<string, Disk>()
  let devs: LsblkDev[] = []
  try {
    devs = (JSON.parse(json) as { blockdevices?: LsblkDev[] }).blockdevices ?? []
  } catch {
    return out
  }
  const mounts = (d: LsblkDev): string[] => [...(d.mountpoints ?? []).filter((m): m is string => !!m && m !== '[SWAP]'), ...(d.children ?? []).flatMap(mounts)]
  const nodes = (d: LsblkDev): string[] => [...(d.path ? [d.path] : []), ...(d.children ?? []).flatMap(nodes)]
  for (const d of devs) {
    if (d.type !== 'disk' || !d.path) continue
    const max = d['disc-max'] == null ? null : Number(d['disc-max'])
    out.set(d.path, { trim: max === null || Number.isNaN(max) ? null : max > 0, mounts: [...new Set(mounts(d))], nodes: nodes(d) })
  }
  return out
}

async function drives(): Promise<{ drives: DriveInfo[] | null; error: string | null }> {
  const [raw, lsblk, timer, mountsText] = await Promise.all([
    call('hardware.drives', {}, 20_000).then(
      (r) => r as { drives: (Record<string, unknown> & { smart: RawSmart | null })[] | null; error: string | null },
      (e: Error) => ({ drives: null, error: e.message })
    ),
    // NAME keeps lsblk's tree (without it the output is a flat list).
    runTool('lsblk', ['-J', '-b', '-o', 'NAME,PATH,TYPE,DISC-MAX,MOUNTPOINTS'], { timeoutMs: 5000 }),
    runTool('systemctl', ['show', '-p', 'UnitFileState,ActiveState', 'fstrim.timer'], { timeoutMs: 5000 }),
    read('/proc/self/mounts')
  ])
  if (!raw.drives) return { drives: null, error: raw.error ?? 'udisks2 didn’t answer.' }
  const disks = lsblk?.code === 0 ? disksFromLsblk(lsblk.stdout) : new Map<string, Disk>()
  const scheduled = timer?.code === 0 ? /UnitFileState=enabled/.test(timer.stdout) && /ActiveState=active/.test(timer.stdout) : null
  const real = (p: string) => fs.realpath(p).catch(() => p)
  const mounted = await Promise.all(
    (mountsText ?? '')
      .split('\n')
      .map((l) => l.split(' '))
      .filter((f) => f[0]?.startsWith('/dev/') && f[1])
      .map(async (f) => ({ source: await real(f[0]), at: f[1].replace(/\\040/g, ' '), discard: /(^|,)discard(=|,|$)/.test(f[3] ?? '') }))
  )
  for (const disk of disks.values()) {
    const on = new Set(await Promise.all(disk.nodes.map(real)))
    disk.mounts = [...new Set([...disk.mounts, ...mounted.filter((m) => on.has(m.source)).map((m) => m.at)])]
  }
  const discardAt = new Set(mounted.filter((m) => m.discard).map((m) => m.at))
  const out: DriveInfo[] = []
  for (const d of raw.drives) {
    if (d.optical === true) continue
    const kind = d.kind === 'nvme' || d.kind === 'ata' ? d.kind : null
    const disk = disks.get(String(d.device))
    const filesystems = (
      await Promise.all(
        (disk?.mounts ?? []).map((m) =>
          fs.statfs(m).then(
            (s) => ({ mount: m, total: s.blocks * s.bsize, free: s.bavail * s.bsize, key: `${s.blocks}:${s.bfree}:${s.type}` }),
            () => null
          )
        )
      )
    ).filter((f): f is NonNullable<typeof f> => !!f)
    // Btrfs subvolumes (/ and /home on Fedora) are one filesystem: list it once, under its first mount point.
    const unique = filesystems.filter((f, i) => filesystems.findIndex((g) => g.key === f.key) === i).map(({ key: _k, ...f }) => f)
    out.push({
      device: String(d.device ?? ''),
      model: String(d.model ?? ''),
      vendor: String(d.vendor ?? ''),
      size: Number(d.size) || 0,
      kind,
      rotation: Number(d.rotation ?? -1),
      removable: d.removable === true,
      bus: String(d.bus ?? ''),
      ...driveHealth(kind, d.smart),
      trim: { supported: disk?.trim ?? null, scheduled, discard: (disk?.mounts ?? []).some((m) => discardAt.has(m)) },
      filesystems: unique
    })
  }
  return { drives: out, error: null }
}

async function sensors(): Promise<HardwareStatus['sensors']> {
  const out: HardwareStatus['sensors'] = []
  for (const h of await list('/sys/class/hwmon')) {
    const dir = path.join('/sys/class/hwmon', h)
    const chip = (await read(path.join(dir, 'name'))) ?? h
    for (const f of (await list(dir)).filter((f) => /^temp\d+_input$/.test(f)).sort()) {
      const base = path.join(dir, f.replace('_input', ''))
      const [v, label, max, crit] = await Promise.all([read(`${base}_input`), read(`${base}_label`), read(`${base}_max`), read(`${base}_crit`)])
      const c = (x: string | null) => (x && Number.isFinite(Number(x)) && Number(x) > 0 && Number(x) < 200_000 ? Math.round(Number(x) / 100) / 10 : null)
      const celsius = c(v)
      if (celsius !== null) out.push({ chip: chip.slice(0, 40), label: (label ?? f.replace('_input', '')).slice(0, 40), celsius, high: c(max), critical: c(crit) })
    }
  }
  return out
}

async function gpus(): Promise<HardwareStatus['gpus']> {
  const out: HardwareStatus['gpus'] = []
  for (const card of (await list('/sys/class/drm')).filter((c) => /^card\d+$/.test(c))) {
    const dev = path.join('/sys/class/drm', card, 'device')
    const uevent = (await read(path.join(dev, 'uevent'))) ?? ''
    const slot = uevent.match(/^PCI_SLOT_NAME=(\S+)$/m)?.[1]
    const lspci = slot && /^[0-9a-f:.]+$/i.test(slot) ? await runTool('lspci', ['-vmm', '-s', slot], { timeoutMs: 5000 }) : null
    const get = (k: string) => lspci?.stdout.match(new RegExp(`^${k}:\\s*(.+)$`, 'm'))?.[1].trim()
    const vendor = get('Vendor')
    const device = get('Device')
    const vram = Number(await read(path.join(dev, 'mem_info_vram_total')))
    out.push({
      name: (device ? `${vendor ? `${vendor} ` : ''}${device}` : (uevent.match(/^PCI_ID=(\S+)$/m)?.[1] ?? card)).slice(0, 160),
      driver: uevent.match(/^DRIVER=(\S+)$/m)?.[1] ?? null,
      vram: vram > 0 ? vram : null
    })
  }
  return out
}

async function displays(): Promise<HardwareStatus['displays']> {
  const out: HardwareStatus['displays'] = []
  for (const c of (await list('/sys/class/drm')).filter((c) => /^card\d+-/.test(c)).sort()) {
    const dir = path.join('/sys/class/drm', c)
    if ((await read(path.join(dir, 'status'))) !== 'connected') continue
    const edid = await fs.readFile(path.join(dir, 'edid')).catch(() => null)
    out.push({ connector: c.replace(/^card\d+-/, ''), name: edid ? edidName(edid) : null, mode: (await read(path.join(dir, 'modes')))?.split('\n')[0] || null })
  }
  return out
}

async function network(): Promise<HardwareStatus['network']> {
  const out: HardwareStatus['network'] = []
  for (const n of (await list('/sys/class/net')).sort()) {
    const dir = path.join('/sys/class/net', n)
    if (!(await exists(path.join(dir, 'device')))) continue // virtual: bridges, VPNs, containers
    const wireless = (await exists(path.join(dir, 'wireless'))) || (await exists(path.join(dir, 'phy80211')))
    const driver = await fs.realpath(path.join(dir, 'device', 'driver')).then((p) => path.basename(p), () => null)
    const state = (await read(path.join(dir, 'operstate'))) ?? 'unknown'
    const speed = Number(await read(path.join(dir, 'speed')))
    out.push({ name: n.slice(0, 32), kind: wireless ? 'wireless' : 'wired', driver, state, speedMbps: !wireless && state === 'up' && speed > 0 ? speed : null })
  }
  return out
}

async function usb(): Promise<string[]> {
  const out: string[] = []
  for (const d of (await list('/sys/bus/usb/devices')).filter((d) => !d.includes(':') && !d.startsWith('usb'))) {
    const dir = path.join('/sys/bus/usb/devices', d)
    if ((await read(path.join(dir, 'bDeviceClass'))) === '09') continue // hubs
    const [product, maker] = await Promise.all([read(path.join(dir, 'product')), read(path.join(dir, 'manufacturer'))])
    if (product) out.push(`${product}${maker && !product.includes(maker) ? ` (${maker})` : ''}`.slice(0, 120))
  }
  return out.sort().slice(0, 50)
}

export async function status(): Promise<HardwareStatus> {
  const info = await detect()
  const cpus = os.cpus()
  const base = {
    cpu: { model: cpus[0]?.model.trim() || 'Unknown', logical: cpus.length, physical: null, maxMHz: null, virtualization: null, kvm: null },
    memory: { total: os.totalmem(), swap: null },
    system: null,
    gpus: [],
    drives: null,
    drivesError: null,
    battery: null,
    sensors: [],
    displays: [],
    network: [],
    usb: [],
    bluetooth: 0,
    audio: [],
    tpm: null
  }
  if (info.os.family !== 'linux')
    return { ...base, unavailable: 'Hardware details and drive health are read on Linux only so far; the processor and memory come from the system’s own figures.', notChecked: ['drive health', 'battery health', 'temperatures', 'graphics', 'displays', 'devices'] }

  const [cpuinfo, maxKHz, meminfo, kvm, d, battery, sens, gpu, disp, net, usbs, bt, asound, tpm, tpmVersion, efi] = await Promise.all([
    read('/proc/cpuinfo'),
    read('/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq'),
    read('/proc/meminfo'),
    exists('/dev/kvm'),
    drives(),
    readBattery(),
    sensors(),
    gpus(),
    displays(),
    network(),
    usb(),
    list('/sys/class/bluetooth'),
    read('/proc/asound/cards'),
    exists('/sys/class/tpm/tpm0'),
    read('/sys/class/tpm/tpm0/tpm_version_major'),
    exists('/sys/firmware/efi')
  ])
  const c = parseCpuinfo(cpuinfo ?? '')
  const [vendor, product, version, chassis, boardVendor, board, biosVendor, biosVersion, biosDate] = await Promise.all(
    ['sys_vendor', 'product_name', 'product_version', 'chassis_type', 'board_vendor', 'board_name', 'bios_vendor', 'bios_version', 'bios_date'].map(dmi)
  )
  const swapKb = Number(meminfo?.match(/^SwapTotal:\s+(\d+)/m)?.[1])
  return {
    ...base,
    unavailable: null,
    system: {
      vendor,
      product,
      version,
      chassis: chassis ? (CHASSIS[chassis] ?? null) : null,
      board: board ? `${boardVendor && boardVendor !== vendor ? `${boardVendor} ` : ''}${board}` : null,
      bios: biosVersion ? `${biosVendor ? `${biosVendor} ` : ''}${biosVersion}` : null,
      biosDate,
      firmware: efi ? 'UEFI' : 'BIOS',
      secureBoot: info.security.secureBoot
    },
    cpu: { model: c.model ?? base.cpu.model, logical: c.logical || base.cpu.logical, physical: c.physical, maxMHz: Number(maxKHz) > 0 ? Math.round(Number(maxKHz) / 1000) : null, virtualization: c.virtualization, kvm },
    memory: { total: os.totalmem(), swap: Number.isFinite(swapKb) ? swapKb * 1024 : null },
    gpus: gpu,
    drives: d.drives,
    drivesError: d.error,
    battery,
    sensors: sens,
    displays: disp,
    network: net,
    usb: usbs,
    bluetooth: bt.filter((b) => /^hci\d+$/.test(b)).length,
    audio: (asound ?? '').split('\n').map((l) => l.match(/^\s*\d+ \[.*\]: .+ - (.+)$/)?.[1].trim()).filter((x): x is string => !!x).slice(0, 10),
    tpm: { present: tpm, version: tpm ? (tpmVersion === '2' ? '2.0' : tpmVersion === '1' ? '1.2' : null) : null },
    notChecked: [
      'memory modules (their size, speed and slots need administrator rights)',
      'which apps use the most battery (no source that works without administrator rights)',
      'serial numbers (left out on purpose)',
      'running a drive self-test or memory test',
      'audio, Bluetooth and display tests'
    ]
  }
}
