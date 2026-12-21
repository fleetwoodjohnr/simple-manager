import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

const sidecar = { profiles: { active: 'balanced', profiles: ['power-saver', 'balanced'], degraded: '' } as unknown, set: [] as unknown[] }
vi.mock('../../src/main/sidecar', () => ({
  SidecarError: class extends Error {
    constructor(public code: string, m: string) {
      super(m)
    }
  },
  call: async (method: string, params: unknown) => {
    if (method === 'power.profiles') return sidecar.profiles
    if (method === 'power.set') return void sidecar.set.push(params)
    throw new Error(method)
  }
}))
const recorded: string[][] = []
vi.mock('../../src/main/activity', () => ({ record: (...a: string[]) => void recorded.push(a) }))

const perf = await import('../../src/main/performance')

describe('counters', () => {
  it('/proc/stat: busy and total, iowait counted as idle', () => {
    const t = perf.cpuTimes('cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 60 0 20 400 20 0 0 0 0 0\ncpu1 40 0 30 400 30 0 0 0 0 0\nintr 1 2 3\n')
    expect(t).toEqual([[150, 1000], [80, 500], [70, 500]])
  })
  it('pressure: some avg10', () => {
    expect(perf.pressure('some avg10=12.34 avg60=2.25 avg300=2.60 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0')).toBe(12.34)
    expect(perf.pressure(null)).toBeNull()
  })
  it('diskstats: whole drives only, the fields that matter', () => {
    const text = ' 259       0 nvme0n1 2603887 117352 225771672 3462686 5444576 1273882 344152752 15475741 0 2133320 20332253 0 0 0 0\n 259       1 nvme0n1p1 39 0 1680 8 0 0 0 0 0 4 8 0 0 0 0\n 253 0 dm-0 1 2 3 4 5 6 7 8 9 10 11'
    expect([...perf.diskCounters(text, ['nvme0n1'])]).toEqual([['nvme0n1', [2603887, 225771672, 3462686, 5444576, 344152752, 15475741, 2133320]]])
  })
  it('net/dev: received and sent bytes', () => {
    const text = 'Inter-|   Receive\n face |bytes\n    lo: 2027 868 0 0 0 0 0 0 2027 868 0 0 0 0 0 0\nwlp3s0: 28795636096 21023538 0 19918 0 0 0 0 5113130121 7042825 0 34 0 0 0 0\n'
    expect(perf.netCounters(text).get('wlp3s0')).toEqual([28795636096, 5113130121])
  })
  it('a process name with spaces and parentheses', () => {
    const s = perf.parseStat('4242 (Web Content (x)) S 1000 4242 4242 0 -1 4194560 100 0 0 0 250 50 0 0 20 5 31 0 123456 1000000 2048 18446744073709551615')
    expect(s).toEqual({ name: 'Web Content (x)', state: 'S', ppid: 1000, ticks: 300, nice: 5, threads: 31, start: 123456, rssPages: 2048 })
    expect(perf.parseStat('garbage')).toBeNull()
  })
  it('crashes in the last week, counted by program', () => {
    expect(perf.crashes('[{"exe":"/usr/bin/a"},{"exe":"/usr/bin/a"},{"exe":"/opt/b"},{"pid":1}]', '/home/u')).toEqual([{ name: 'a', count: 2, inHome: false }, { name: 'b', count: 1, inHome: false }])
    // a copy in the home folder (a build of one's own, as on a real laptop: 128 sm-native crashes from tests) is counted apart
    const dev = JSON.stringify([...Array(3)].map(() => ({ exe: '/home/u/project/x/node_modules/electron/dist/electron' })).concat([{ exe: '/usr/lib/electron/electron' }, { exe: '/home/user2/electron' }]))
    expect(perf.crashes(dev, '/home/u')).toEqual([{ name: 'electron', count: 3, inHome: true }, { name: 'electron', count: 2, inHome: false }])
    expect(perf.crashes('not json')).toEqual([])
  })
})

describe.runIf(process.platform === 'linux')('processes (this machine, read-only except a sleep the test starts)', () => {
  it('lists processes, CPU from the second reading, Simple Manager itself protected', async () => {
    await perf.processes()
    const { list } = await perf.processes()
    const me = list.find((p) => p.pid === process.pid)!
    expect(me.protected).toBe('This is Simple Manager itself.')
    expect(me.cpu).not.toBeNull()
    expect(list.find((p) => p.pid === 1)?.protected).toMatch(/administrator rights|desktop/)
  })
  it('refuses bad requests, a reused pid, and protected processes; asks a stray sleep to close', async () => {
    expect(await perf.end('1', 0)).toMatchObject({ ok: false, message: 'No process given.' })
    expect(await perf.end(1, 0)).toMatchObject({ ok: false, message: 'No process given.' })
    // A sleep that isn't our child (its shell exits at once), so it counts as any program of yours.
    const pid = Number(execFileSync('/bin/sh', ['-c', 'sleep 60 >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).trim())
    const start = perf.parseStat(readFileSync(`/proc/${pid}/stat`, 'utf8'))!.start
    expect(await perf.end(pid, start + 1)).toMatchObject({ ok: false, message: 'That process has already ended.' })
    expect(await perf.lower(pid, start)).toEqual({ ok: true, value: null })
    expect(perf.parseStat(readFileSync(`/proc/${pid}/stat`, 'utf8'))!.nice).toBe(10)
    expect(await perf.end(pid, start)).toEqual({ ok: true, value: null })
    expect(recorded.map((r) => r[1])).toEqual(['Lower a process’s priority', 'End a process'])
    expect(await perf.end(process.pid, perf.parseStat(readFileSync('/proc/self/stat', 'utf8'))!.start)).toMatchObject({ ok: false, message: 'This is Simple Manager itself.' })
  })
})

describe('power profiles', () => {
  it('only profiles the system offers; nothing when already active', async () => {
    if (process.platform !== 'linux') return
    expect(await perf.setPowerProfile('turbo')).toMatchObject({ ok: false, message: 'No such power profile.' })
    expect(await perf.setPowerProfile('performance')).toMatchObject({ ok: false, message: 'This system doesn’t offer that profile.' })
    expect(await perf.setPowerProfile('balanced')).toEqual({ ok: true, value: null })
    expect(sidecar.set).toEqual([])
    expect(await perf.setPowerProfile('power-saver')).toEqual({ ok: true, value: null })
    expect(sidecar.set).toEqual([{ profile: 'power-saver' }])
    sidecar.profiles = null
    expect(await perf.powerProfiles()).toBeNull()
  })
})

describe('the widget service’s use', () => {
  it('reads systemd’s accounting, averaged since the service started', () => {
    const show = 'ActiveState=active\nMemoryCurrent=52428800\nCPUUsageNSec=30000000000\nActiveEnterTimestampMonotonic=1000000000'
    expect(perf.serviceUse(show, 1000 + 600)).toEqual({ memory: 52428800, cpu: 5 })
    expect(perf.serviceUse(show.replace('active', 'inactive'), 1600)).toBeNull()
    expect(perf.serviceUse(show.replace('MemoryCurrent=52428800', 'MemoryCurrent=[not set]'), 1600)).toBeNull()
    expect(perf.serviceUse(show, 900)).toBeNull()
  })
})
