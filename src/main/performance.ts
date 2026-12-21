// Performance (spec §20): live figures, processes and power profiles. Measured from the kernel's own counters (/proc,
// /sys) on Linux, and from Node's os module elsewhere: rates are the difference between two readings, never estimates.
// Ending a process or lowering its priority is offered only for your own, unprotected processes (SIGTERM, never
// SIGKILL); power profiles are the ones the system's power-profiles service offers, switched through it.
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { PerfAdvice, PerfSample, PowerProfiles, ProcessDetail, ProcessInfo, SecurityOutcome } from '../shared/ipc-types'
import * as activity from './activity'
import { runTool } from './exec'
import { readBattery } from './platform/stats'
import { call, SidecarError } from './sidecar'

const linux = process.platform === 'linux'
const read = (f: string) => fs.readFile(f, 'utf8').catch(() => null)
const num = (s: string | null | undefined) => (s != null && s.trim() !== '' && Number.isFinite(Number(s)) ? Number(s) : null)
// USER_HZ: 100 on every architecture Linux supports today (sysconf(_SC_CLK_TCK); `getconf CLK_TCK`).
const HZ = 100

/** /proc/stat's cpu lines as [busy, total] jiffies: the whole machine first, then each core. */
export function cpuTimes(stat: string): [number, number][] {
  return stat
    .split('\n')
    .filter((l) => /^cpu\d* /.test(l))
    .map((l) => {
      const v = l.trim().split(/\s+/).slice(1, 9).map(Number) // user nice system idle iowait irq softirq steal (guest is inside user)
      const total = v.reduce((a, b) => a + b, 0)
      return [total - v[3] - v[4], total]
    })
}
const pct = (a: [number, number] | undefined, b: [number, number] | undefined) => (a && b && b[1] > a[1] ? Math.round(((b[0] - a[0]) / (b[1] - a[1])) * 1000) / 10 : null)

/** A pressure file's "some avg10": the share of the last 10 seconds in which something waited for that resource. */
export const pressure = (text: string | null) => num(text?.match(/^some avg10=([\d.]+)/m)?.[1])

/** /proc/diskstats for whole drives: [reads, sectors read, ms reading, writes, sectors written, ms writing, ms busy]. */
export function diskCounters(text: string, drives: string[]): Map<string, number[]> {
  const out = new Map<string, number[]>()
  for (const l of text.split('\n')) {
    const f = l.trim().split(/\s+/)
    if (f.length >= 14 && drives.includes(f[2])) out.set(f[2], [f[3], f[5], f[6], f[7], f[9], f[10], f[12]].map(Number))
  }
  return out
}

/** /proc/net/dev: received and sent bytes per interface. */
export function netCounters(text: string): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>()
  for (const l of text.split('\n').slice(2)) {
    const m = l.match(/^\s*([^:\s]+):\s*(.*)$/)
    if (!m) continue
    const f = m[2].split(/\s+/).map(Number)
    out.set(m[1], [f[0], f[8]])
  }
  return out
}

interface Prev {
  at: number
  cpu: [number, number][]
  disks: Map<string, number[]>
  net: Map<string, [number, number]>
}
let prev: Prev | null = null

/** Hardware sensors are found once: their hwmon numbers don't change while the system runs. */
let sensorsFound: Promise<{ cpuTemp: string | null; gpuTemp: string | null }> | null = null
function sensors() {
  sensorsFound ??= (async () => {
    let cpuTemp: string | null = null
    let gpuTemp: string | null = null
    for (const h of await fs.readdir('/sys/class/hwmon').catch(() => [] as string[])) {
      const dir = path.join('/sys/class/hwmon', h)
      const name = (await read(path.join(dir, 'name')))?.trim()
      if (!cpuTemp && name && ['k10temp', 'coretemp', 'zenpower', 'cpu_thermal'].includes(name)) cpuTemp = path.join(dir, 'temp1_input')
      if (!gpuTemp && name && ['amdgpu', 'radeon', 'nouveau'].includes(name)) gpuTemp = path.join(dir, 'temp1_input')
    }
    return { cpuTemp, gpuTemp }
  })()
  return sensorsFound
}
const milli = async (f: string | null) => {
  const v = num(f ? await read(f) : null)
  return v === null ? null : Math.round(v / 100) / 10
}

async function physicalDrives(): Promise<string[]> {
  return (await fs.readdir('/sys/block').catch(() => [] as string[])).filter((d) => !/^(loop|ram|zram|dm-|sr|md)/.test(d))
}
async function physicalNics(): Promise<string[]> {
  const all = await fs.readdir('/sys/class/net').catch(() => [] as string[])
  const ok = await Promise.all(all.map((n) => fs.access(path.join('/sys/class/net', n, 'device')).then(() => true, () => false)))
  return all.filter((_, i) => ok[i])
}

export async function sample(): Promise<PerfSample> {
  const at = Date.now()
  if (!linux) {
    // Elsewhere: per-core times from Node (the same counters the OS's task manager reads), and memory.
    const cpu: [number, number][] = os.cpus().map((c) => {
      const t = c.times
      const total = t.user + t.nice + t.sys + t.idle + t.irq
      return [total - t.idle, total]
    })
    const all: [number, number] = cpu.reduce((a, b) => [a[0] + b[0], a[1] + b[1]], [0, 0])
    const p = prev
    prev = { at, cpu: [all, ...cpu], disks: new Map(), net: new Map() }
    return {
      at,
      uptimeSec: os.uptime(),
      cpu: { percent: pct(p?.cpu[0], all), cores: cpu.map((c, i) => pct(p?.cpu[i + 1], c)), mhz: os.cpus().map((c) => c.speed || null), tempC: null, throttled: null },
      memory: { total: os.totalmem(), available: os.freemem(), swapTotal: null, swapFree: null },
      pressure: null,
      load: process.platform === 'win32' ? null : os.loadavg(),
      gpu: null,
      disks: [],
      net: [],
      battery: null
    }
  }
  const [stat, meminfo, diskstats, netdev, psiCpu, psiMem, psiIo, drives, nics, s, battery] = await Promise.all([
    read('/proc/stat'),
    read('/proc/meminfo'),
    read('/proc/diskstats'),
    read('/proc/net/dev'),
    read('/proc/pressure/cpu'),
    read('/proc/pressure/memory'),
    read('/proc/pressure/io'),
    physicalDrives(),
    physicalNics(),
    sensors(),
    readBattery()
  ])
  const cpu = cpuTimes(stat ?? '')
  const disks = diskCounters(diskstats ?? '', drives)
  const net = netCounters(netdev ?? '')
  const mem = (k: string) => num(meminfo?.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm'))?.[1])
  const kb = (k: string) => {
    const v = mem(k)
    return v === null ? null : v * 1024
  }
  const cores = cpu.length - 1
  const [mhz, throttle, cpuTemp, gpuTemp, gpuBusy, vramUsed, vramTotal] = await Promise.all([
    Promise.all(Array.from({ length: cores }, (_, i) => read(`/sys/devices/system/cpu/cpu${i}/cpufreq/scaling_cur_freq`).then((v) => (num(v) === null ? null : Math.round(num(v)! / 1000))))),
    // Intel's counters of times the processor slowed itself to cool down; AMD's driver has none.
    Promise.all(Array.from({ length: cores }, (_, i) => read(`/sys/devices/system/cpu/cpu${i}/thermal_throttle/core_throttle_count`).then(num))),
    milli(s.cpuTemp),
    milli(s.gpuTemp),
    read('/sys/class/drm/card0/device/gpu_busy_percent').then(num),
    read('/sys/class/drm/card0/device/mem_info_vram_used').then(num),
    read('/sys/class/drm/card0/device/mem_info_vram_total').then(num)
  ])
  const p = prev
  prev = { at, cpu, disks, net }
  const secs = p ? (at - p.at) / 1000 : 0
  const rate = (a: number | undefined, b: number) => (p && a !== undefined && secs > 0 && b >= a ? (b - a) / secs : null)
  const counted = throttle.filter((t): t is number => t !== null)
  return {
    at,
    uptimeSec: os.uptime(),
    cpu: { percent: pct(p?.cpu[0], cpu[0]), cores: cpu.slice(1).map((c, i) => pct(p?.cpu[i + 1], c)), mhz, tempC: cpuTemp, throttled: counted.length ? counted.reduce((a, b) => a + b, 0) : null },
    memory: { total: kb('MemTotal') ?? os.totalmem(), available: kb('MemAvailable') ?? os.freemem(), swapTotal: kb('SwapTotal'), swapFree: kb('SwapFree') },
    pressure: { cpu: pressure(psiCpu), memory: pressure(psiMem), io: pressure(psiIo) },
    load: os.loadavg(),
    gpu: gpuBusy === null && gpuTemp === null ? null : { busy: gpuBusy, tempC: gpuTemp, vramUsed, vramTotal },
    disks: [...disks].map(([name, v]) => {
      const o = p?.disks.get(name)
      const ops = o ? v[0] - o[0] + (v[3] - o[3]) : 0
      return {
        name,
        readBps: rate(o?.[1], v[1]) === null ? null : rate(o?.[1], v[1])! * 512,
        writeBps: rate(o?.[4], v[4]) === null ? null : rate(o?.[4], v[4])! * 512,
        busyPercent: o && secs > 0 ? Math.min(100, Math.round(((v[6] - o[6]) / (secs * 1000)) * 1000) / 10) : null,
        latencyMs: o && ops > 0 ? Math.round(((v[2] - o[2] + (v[5] - o[5])) / ops) * 10) / 10 : null
      }
    }),
    net: nics.filter((n) => net.has(n)).map((name) => ({ name, rxBps: rate(p?.net.get(name)?.[0], net.get(name)![0]), txBps: rate(p?.net.get(name)?.[1], net.get(name)![1]) })),
    battery: battery ? { percent: battery.percent, status: battery.status, rateW: battery.rateW } : null
  }
}

// ---------- Processes ----------

/** Session and system programs that ending would break the desktop, sound, sign-in or Simple Manager itself. */
const PROTECTED = /^(systemd|\(sd-pam\)|gnome-shell|gnome-session.*|Xwayland|Xorg|mutter.*|kwin_.*|plasmashell|ksmserver|kded\d*|startplasma.*|dbus-(daemon|broker.*)|pipewire.*|wireplumber|pulseaudio|gdm.*|sddm.*|gsd-.*|at-spi.*|xdg-desktop-portal.*|xdg-document-portal|xdg-permission-store|gnome-keyring-d.*|polkit.*|ibus.*|gvfs.*|gcr-ssh-agent|ssh-agent|gpg-agent|evolution-.*|tracker-miner.*|localsearch.*|gnome-shell-cal.*|mutter-x11-fra.*)$/

/** One /proc/<pid>/stat line: the name in parentheses may hold spaces and parentheses itself. */
export function parseStat(text: string): { name: string; state: string; ppid: number; ticks: number; nice: number; threads: number; start: number; rssPages: number } | null {
  const open = text.indexOf('(')
  const close = text.lastIndexOf(')')
  if (open < 0 || close < open) return null
  const f = text.slice(close + 2).split(' ')
  if (f.length < 22) return null
  return { name: text.slice(open + 1, close), state: f[0], ppid: Number(f[1]), ticks: Number(f[11]) + Number(f[12]), nice: Number(f[16]), threads: Number(f[17]), start: Number(f[19]), rssPages: Number(f[21]) }
}

let users: Map<number, string> | null = null
async function userName(uid: number): Promise<string | null> {
  users ??= new Map(
    ((await read('/etc/passwd')) ?? '')
      .split('\n')
      .map((l) => l.split(':'))
      .filter((f) => f.length > 2)
      .map((f) => [Number(f[2]), f[0]] as [number, string])
  )
  return users.get(uid) ?? null
}

async function protection(ours: boolean, uid: number, name: string): Promise<string | null> {
  if (ours) return 'This is Simple Manager itself.'
  if (uid !== (process.getuid?.() ?? -1)) return `It belongs to ${(await userName(uid)) ?? `user ${uid}`}; ending it would need administrator rights, which Simple Manager doesn’t use for this.`
  return PROTECTED.test(name) ? 'Your desktop, sound or sign-in depends on it.' : null
}

let prevTicks: { at: number; ticks: Map<string, number> } | null = null
let bootMs: number | null = null

export async function processes(): Promise<{ list: ProcessInfo[]; unavailable: string | null }> {
  if (!linux) return { list: [], unavailable: 'The process list is read on Linux only so far.' }
  bootMs ??= (num((await read('/proc/stat'))?.match(/^btime (\d+)/m)?.[1]) ?? 0) * 1000
  const me = process.getuid?.() ?? -1
  const page = 4096
  const at = Date.now()
  const cores = os.cpus().length || 1
  const pids = (await fs.readdir('/proc').catch(() => [] as string[])).filter((p) => /^\d+$/.test(p))
  const raw = await Promise.all(
    pids.map(async (pid) => {
      const [text, st] = await Promise.all([read(`/proc/${pid}/stat`), fs.stat(`/proc/${pid}`).catch(() => null)])
      const s = text ? parseStat(text) : null
      return s && st ? { pid: Number(pid), uid: st.uid, ...s } : null
    })
  )
  const live = raw.filter((r): r is NonNullable<typeof r> => !!r && r.ppid !== 2 && r.pid !== 2) // kernel threads
  const ticks = new Map(live.map((r) => [`${r.pid}:${r.start}`, r.ticks]))
  const before = prevTicks
  prevTicks = { at, ticks }
  const secs = before ? (at - before.at) / 1000 : 0
  const parents = new Map(live.map((r) => [r.pid, r.ppid]))
  const ours = (pid: number) => {
    for (let p = pid, n = 0; p > 1 && n < 64; p = parents.get(p) ?? 0, n++) if (p === process.pid) return true
    return false
  }
  const list: ProcessInfo[] = await Promise.all(
    live.map(async (r) => {
      const was = before?.ticks.get(`${r.pid}:${r.start}`)
      const mine = r.uid === me
      return {
        pid: r.pid,
        ppid: r.ppid,
        name: r.name.slice(0, 64),
        user: await userName(r.uid),
        mine,
        cpu: was !== undefined && secs > 0 ? Math.round(((r.ticks - was) / HZ / secs / cores) * 1000) / 10 : null,
        cpuLifetime: Math.round(((r.ticks / HZ) / Math.max(1, (at - (bootMs! + (r.start / HZ) * 1000)) / 1000)) * 1000) / 10,
        memory: r.rssPages * page,
        threads: r.threads,
        nice: r.nice,
        start: r.start,
        startedAt: bootMs! + (r.start / HZ) * 1000,
        protected: await protection(ours(r.pid), r.uid, r.name)
      }
    })
  )
  return { list, unavailable: null }
}

/** The process the user picked, still the same one (pid and start time): a pid can be reused after a process ends. */
async function same(pid: unknown, start: unknown): Promise<{ ok: true; p: Pick<ProcessInfo, 'pid' | 'ppid' | 'name' | 'nice' | 'start' | 'protected'> } | { ok: false; message: string }> {
  if (!linux) return { ok: false, message: 'Not available on this system yet.' }
  if (!Number.isSafeInteger(pid) || (pid as number) < 2 || !Number.isSafeInteger(start)) return { ok: false, message: 'No process given.' }
  const [text, st] = await Promise.all([read(`/proc/${pid}/stat`), fs.stat(`/proc/${pid}`).catch(() => null)])
  const s = text ? parseStat(text) : null
  if (!s || !st || s.start !== start) return { ok: false, message: 'That process has already ended.' }
  // Is Simple Manager among its ancestors?
  let ours = pid === process.pid
  for (let q = s.ppid, n = 0; !ours && q > 1 && n < 64; n++) {
    ours = q === process.pid
    const t = await read(`/proc/${q}/stat`)
    q = t ? (parseStat(t)?.ppid ?? 0) : 0
  }
  return { ok: true, p: { pid: pid as number, ppid: s.ppid, name: s.name.slice(0, 64), nice: s.nice, start: s.start, protected: await protection(ours, st.uid, s.name) } }
}

/** Packages, connections and the full command line: read for one process when it's opened. */
export async function detail(pid: unknown, start: unknown): Promise<ProcessDetail | { error: string }> {
  const s = await same(pid, start)
  if (!s.ok) return { error: s.message }
  const p = s.p
  const exe = await fs.readlink(`/proc/${p.pid}/exe`).catch(() => null)
  const cmd = ((await read(`/proc/${p.pid}/cmdline`)) ?? '').split('\0').filter(Boolean).join(' ').slice(0, 2000)
  const parent = (await read(`/proc/${p.ppid}/stat`).then((t) => (t ? parseStat(t)?.name : null))) ?? null
  const file = exe && !exe.endsWith(' (deleted)') ? exe : null
  // The package that installed the program, from the package manager's own records.
  const owner = file ? ((await runTool('rpm', ['-qf', '--queryformat', '%{NAME} %{VERSION}-%{RELEASE}\\n', '--', file], { timeoutMs: 5000 })) ?? (await runTool('dpkg-query', ['-S', '--', file], { timeoutMs: 5000 }))) : null
  const pkg = owner?.code === 0 ? owner.stdout.split('\n')[0].replace(/:.*$/, '').trim().slice(0, 200) || null : null
  // ss names the process only for sockets you may see: your own.
  const ss = await runTool('ss', ['-tunapH'], { timeoutMs: 5000 })
  const connections = (ss?.stdout ?? '')
    .split('\n')
    .filter((l) => l.includes(`pid=${p.pid},`))
    .map((l) => l.trim().split(/\s+/))
    .map((f) => ({ protocol: f[0], state: f[1], local: f[4], remote: f[5] }))
    .slice(0, 50)
  return { pid: p.pid, exe: exe ?? null, command: cmd || null, parent: parent ? `${parent} (${p.ppid})` : null, package: pkg, connections, deleted: !!exe?.endsWith(' (deleted)') }
}

export async function end(pid: unknown, start: unknown): Promise<SecurityOutcome> {
  const s = await same(pid, start)
  if (!s.ok) return { ok: false, cancelled: false, message: s.message }
  if (s.p.protected) return { ok: false, cancelled: false, message: s.p.protected }
  const what = `${s.p.name} (${s.p.pid})`
  try {
    process.kill(s.p.pid, 'SIGTERM')
  } catch (e) {
    activity.record('performance', 'End a process', 'failed', `${what}: ${(e as Error).message}`)
    return { ok: false, cancelled: false, message: (e as Error).message }
  }
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 250))
    const t = await read(`/proc/${s.p.pid}/stat`)
    const now = t ? parseStat(t) : null
    if (!now || now.start !== s.p.start || now.state === 'Z') {
      activity.record('performance', 'End a process', 'ok', what)
      return { ok: true, value: null }
    }
  }
  activity.record('performance', 'End a process', 'failed', `${what} was asked to close but is still running.`)
  return { ok: false, cancelled: false, message: `${s.p.name} was asked to close but is still running. It may be waiting for you (an unsaved file, say); look at its window.` }
}

/** Nice 10: other programs get the processor first. Without administrator rights it can't be raised back. */
export async function lower(pid: unknown, start: unknown): Promise<SecurityOutcome> {
  const s = await same(pid, start)
  if (!s.ok) return { ok: false, cancelled: false, message: s.message }
  if (s.p.protected) return { ok: false, cancelled: false, message: s.p.protected }
  if (s.p.nice >= 10) return { ok: true, value: null }
  try {
    os.setPriority(s.p.pid, 10)
  } catch (e) {
    activity.record('performance', 'Lower a process’s priority', 'failed', `${s.p.name} (${s.p.pid}): ${(e as Error).message}`)
    return { ok: false, cancelled: false, message: (e as Error).message }
  }
  activity.record('performance', 'Lower a process’s priority', 'ok', `${s.p.name} (${s.p.pid}): nice ${s.p.nice} → 10`)
  return { ok: true, value: null }
}

// ---------- Power profiles ----------

export const PROFILES = ['power-saver', 'balanced', 'performance'] as const

export async function powerProfiles(): Promise<PowerProfiles | null> {
  if (!linux) return null
  const r = (await call('power.profiles', {}, 10_000).catch(() => null)) as { active: string; profiles: string[]; degraded: string } | null
  if (!r) return null
  return { active: r.active, available: r.profiles.filter((p): p is (typeof PROFILES)[number] => (PROFILES as readonly string[]).includes(p)), degraded: r.degraded || null }
}

export async function setPowerProfile(profile: unknown): Promise<SecurityOutcome> {
  if (typeof profile !== 'string' || !(PROFILES as readonly string[]).includes(profile)) return { ok: false, cancelled: false, message: 'No such power profile.' }
  const before = await powerProfiles()
  if (!before?.available.includes(profile as (typeof PROFILES)[number])) return { ok: false, cancelled: false, message: 'This system doesn’t offer that profile.' }
  if (before.active === profile) return { ok: true, value: null }
  try {
    await call('power.set', { profile }, 120_000)
  } catch (e) {
    const cancelled = e instanceof SidecarError && e.code === 'cancelled'
    activity.record('performance', 'Change the power profile', cancelled ? 'cancelled' : 'failed', `${before.active} → ${profile}: ${(e as Error).message}`)
    return { ok: false, cancelled, message: (e as Error).message }
  }
  activity.record('performance', 'Change the power profile', 'ok', `${before.active} → ${profile}`)
  return { ok: true, value: null }
}

// ---------- Recommendations ----------

/** Programs that crashed in the last 7 days, from systemd-coredump's records you may read (your own). inHome: a copy
 * that runs from inside your home folder (one you built or unpacked), counted apart from an installed one. */
export function crashes(json: string, home = os.homedir()): { name: string; count: number; inHome: boolean }[] {
  let rows: { exe?: unknown }[] = []
  try {
    rows = JSON.parse(json) as { exe?: unknown }[]
  } catch {
    return []
  }
  const by = new Map<string, { name: string; count: number; inHome: boolean }>()
  for (const r of Array.isArray(rows) ? rows : []) {
    if (typeof r?.exe !== 'string') continue
    const inHome = r.exe.startsWith(home + '/') // systemd-coredump's paths: Linux only
    const name = path.posix.basename(r.exe).slice(0, 64)
    const c = by.get(`${inHome}:${name}`) ?? { name, count: 0, inHome }
    c.count++
    by.set(`${inHome}:${name}`, c)
  }
  return [...by.values()].sort((a, b) => b.count - a.count)
}

export async function recentCrashes(): Promise<ReturnType<typeof crashes> | null> {
  if (!linux) return null
  const r = await runTool('coredumpctl', ['--json=short', '--no-pager', 'list', '--since=-7d'], { timeoutMs: 10_000 })
  if (!r) return null
  // "No coredumps found." exits 1 with nothing on stdout
  return r.code === 0 ? crashes(r.stdout) : r.stdout.trim() === '' ? [] : null
}

/** What the measurements show is worth acting on (spec §20): each with the evidence, never a guess. */
/** systemd's accounting for a user service: memory now and processor time since it started, per its whole cgroup. */
export function serviceUse(show: string, uptimeS: number): { memory: number; cpu: number } | null {
  const v = Object.fromEntries(show.split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
  const memory = Number(v.MemoryCurrent)
  const cpuNs = Number(v.CPUUsageNSec)
  const since = Number(v.ActiveEnterTimestampMonotonic) / 1e6
  if (v.ActiveState !== 'active' || !Number.isFinite(memory) || !Number.isFinite(cpuNs) || !since || uptimeS <= since) return null
  // ponytail: averaged since it started, by /proc/uptime, which counts suspend; a figure over the last minutes needs two samples
  return { memory, cpu: Math.round((cpuNs / 1e9 / (uptimeS - since)) * 1000) / 10 }
}

const WIDGETS = [['simple-manager-widgets', 'Simple Manager’s widget service'], ['desktop-studiod', 'Desktop Studio’s widget service']] as const

export async function advice(): Promise<PerfAdvice> {
  const items: PerfAdvice['items'] = []
  const checked: string[] = []
  if (!linux) return { items, checked, notChecked: ['memory pressure', 'storage space', 'crashes', 'power profile', 'background processor use'] }
  const [psi, root, home, prof, bat, crashed, procs, throttle] = await Promise.all([
    read('/proc/pressure/memory'),
    fs.statfs('/').catch(() => null),
    fs.statfs(os.homedir()).catch(() => null),
    powerProfiles(),
    readBattery(),
    recentCrashes(),
    processes(),
    read('/sys/devices/system/cpu/cpu0/thermal_throttle/package_throttle_count').then(num)
  ])
  const memAvg60 = num(psi?.match(/^some avg10=[\d.]+ avg60=([\d.]+)/m)?.[1])
  if (memAvg60 !== null) {
    checked.push('memory pressure')
    if (memAvg60 >= 10)
      items.push({ key: 'memory-pressure', level: 'warn', title: 'Programs are waiting for memory', evidence: `In the last minute, something waited for memory ${memAvg60}% of the time (the kernel's pressure figure).`, recommendation: 'Close programs or browser tabs you aren’t using; if this happens often, this computer may need more memory for what you do.' })
  }
  const seen = new Set<string>()
  for (const [where, s] of [['/', root], ['your home folder', home]] as const) {
    if (!s || seen.has(`${s.blocks}:${s.bfree}`)) continue
    seen.add(`${s.blocks}:${s.bfree}`)
    checked.push(`free space (${where})`)
    const free = s.bavail * s.bsize
    const total = s.blocks * s.bsize
    if (free < 5e9 || free / total < 0.05)
      items.push({ key: `space-${where}`, level: 'warn', title: `Little free space on ${where === '/' ? 'the system drive' : 'the drive with your files'}`, evidence: `${(free / 1e9).toFixed(1)} GB free of ${(total / 1e9).toFixed(0)} GB.`, recommendation: 'Updates and programs need room to work. See Storage & Cleanup for what uses the space.' })
  }
  if (prof) {
    checked.push('power profile')
    if (bat?.status === 'Discharging' && prof.active === 'performance')
      items.push({ key: 'profile-on-battery', level: 'info', title: 'Performance power profile on battery', evidence: `The battery is discharging${bat.rateW ? ` at ${bat.rateW} W` : ''} with the performance profile on.`, recommendation: 'Balanced or Power saver makes the battery last longer; switch back when you need the speed.' })
    if (prof.degraded)
      items.push({ key: 'profile-degraded', level: 'info', title: 'The system is holding performance back', evidence: `The power-profiles service says performance is reduced: ${prof.degraded === 'lap-detected' ? 'the computer thinks it is on a lap' : prof.degraded === 'high-operating-temperature' ? 'it is running hot' : prof.degraded}.`, recommendation: prof.degraded === 'high-operating-temperature' ? 'Give it room to breathe (a hard surface, clear vents).' : 'This is the system protecting you or the hardware; it ends by itself.' })
  }
  if (throttle !== null) {
    checked.push('thermal throttling')
    if (throttle > 0) items.push({ key: 'throttling', level: 'info', title: 'The processor has slowed itself to cool down', evidence: `${throttle} times since this computer started (the processor's own count).`, recommendation: 'Occasional throttling under heavy work is normal. If it happens often, clear the vents and keep the computer on a hard surface.' })
  }
  if (crashed) {
    checked.push('crashes in the last 7 days (your programs)')
    for (const c of crashed.filter((c) => c.count >= 3).slice(0, 5))
      items.push(c.inHome
        ? { key: `crash-home-${c.name}`, level: 'info', title: `A copy of ${c.name} in your home folder keeps crashing`, evidence: `A ${c.name} that runs from inside your home folder crashed ${c.count} times in the last 7 days (systemd-coredump's records). It isn't one installed for the whole system.`, recommendation: 'Such copies are usually programs you build or unpacked yourself, which crash while they are being worked on (or closed in a hurry). If you don’t use it, remove that copy; Troubleshooting → An app keeps crashing shows where it is.' }
        : { key: `crash-${c.name}`, level: 'warn', title: `${c.name} keeps crashing`, evidence: `It crashed ${c.count} times in the last 7 days (systemd-coredump's records).`, recommendation: `Update it under Updates: crashes are often fixed in newer versions. If it goes on, Troubleshooting → An app keeps crashing lists each crash, and \`coredumpctl info ${c.name}\` shows the details to send its makers.` })
  }
  if (!procs.unavailable) {
    checked.push('programs using a lot of processor time in the background')
    const now = Date.now()
    for (const p of procs.list.filter((p) => p.mine && !p.protected && p.cpuLifetime >= 50 && now - p.startedAt > 10 * 60_000).sort((a, b) => b.cpuLifetime - a.cpuLifetime).slice(0, 3))
      items.push({ key: `busy-${p.pid}`, level: 'info', title: `${p.name} has kept the processor busy`, evidence: `It has used ${p.cpuLifetime}% of one processor core on average since it started ${Math.round((now - p.startedAt) / 60_000)} minutes ago.`, recommendation: 'If you aren’t using it, close it. It’s listed below under Processes.' })
  }
  const uptime = num((await read('/proc/uptime'))?.split(' ')[0])
  for (const [unit, label] of WIDGETS) {
    const r = await runTool('systemctl', ['--user', 'show', '--no-pager', '-p', 'ActiveState,MemoryCurrent,CPUUsageNSec,ActiveEnterTimestampMonotonic', '--', `${unit}.service`], { timeoutMs: 5000 })
    const use = r?.code === 0 && uptime ? serviceUse(r.stdout, uptime) : null
    if (!use) continue
    checked.push(`${label} (${Math.round(use.memory / 1e6)} MB, ${use.cpu}% of one core on average)`)
    if (use.cpu >= 5 || use.memory >= 300e6)
      items.push({ key: `widgets-${unit}`, level: 'info', title: `${label} uses ${use.cpu >= 5 ? 'a lot of processor time' : 'a lot of memory'}`, evidence: `${Math.round(use.memory / 1e6)} MB of memory, and ${use.cpu}% of one processor core on average since it started (systemd’s count for the service).`, recommendation: 'Update widgets less often (weather, stocks and news each have an update time), or remove the ones you don’t look at: Desktop & Customization → Widgets.' })
  }
  return { items, checked, notChecked: ['the desktop extension (it runs inside GNOME Shell and can’t be measured apart from it)', 'drive health (see Hardware)', 'battery drain (what counts as high depends on the laptop)', 'startup programs (see Startup & Services)', 'GPU use beyond AMD’s driver'] }
}
