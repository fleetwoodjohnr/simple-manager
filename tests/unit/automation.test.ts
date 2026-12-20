import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ app: { isPackaged: false }, Notification: { isSupported: () => false } }))
vi.mock('electron', () => electron)
const scan = vi.hoisted(() => ({ engine: vi.fn(), runQuick: vi.fn() }))
vi.mock('../../src/main/malware', () => scan)
vi.mock('../../src/main/checkup', () => ({}))
const sec = vi.hoisted(() => ({ report: vi.fn() }))
vi.mock('../../src/main/security', () => sec)
const disk = vi.hoisted(() => ({ scanHome: vi.fn(), items: vi.fn(), clean: vi.fn() }))
vi.mock('../../src/main/storage', () => disk)
const prefs = vi.hoisted(() => ({ autoCleanup: false }))
vi.mock('../../src/main/updates', () => ({}))
vi.mock('../../src/main/startup', () => ({ configHome: () => process.env.TEST_CONFIG ?? '/tmp/none' }))
vi.mock('../../src/main/store', () => ({ atomicWrite: async (f: string, d: string) => (await import('node:fs')).promises.writeFile(f, d), readJson: async (_f: string, d: unknown) => d, getSettings: async () => prefs, userFile: (n: string) => path.join(process.env.TEST_CONFIG!,n) }))
vi.mock('../../src/main/activity', () => ({ record: vi.fn() }))
vi.mock('../../src/main/exec', () => ({ runTool: vi.fn() }))
const temps: string[] = []
const tmp = (prefix: string) => (temps.push(mkdtempSync(path.join(os.tmpdir(), prefix))), temps.at(-1)!)
afterAll(async () => {
  for (const d of temps) (await import('node:fs')).rmSync(d, { recursive: true, force: true })
})
import { runTask, exeOf, isTask, profileSchedules, profileService, profileTimeOf, profileTimer, repoint, safeExe, scheduleOf, serviceUnit, setProfileSchedule, setSchedule, taskArg, timerUnit } from '../../src/main/automation'

describe('scheduled tasks', () => {
  it('writes a unit that starts the task, and reads back what it wrote', () => {
    const svc = serviceUnit('checkup', '/opt/Simple Manager/simple-manager')
    expect(svc).toContain('ExecStart="/opt/Simple Manager/simple-manager" --task checkup\n')
    expect(svc).toContain('Type=oneshot')
    expect(exeOf(svc)).toBe('/opt/Simple Manager/simple-manager')
    const t = timerUnit('updates', 'weekly')
    expect(t).toContain('OnCalendar=weekly\n')
    expect(t).toContain('Persistent=true')
    expect(scheduleOf(t)).toBe('weekly')
    expect(scheduleOf(timerUnit('updates', 'daily'))).toBe('daily')
    expect(scheduleOf('[Timer]\nOnCalendar=*-*-* 03:00\n')).toBeNull() // someone else's schedule is not ours to read as one of ours
    expect(exeOf('[Service]\nExecStart=/bin/sh -c evil\n')).toBeNull()
  })
  it('limits automatic scans to a fixed quick scan on AC power', () => {
    expect(taskArg(['x', '--task', 'malware'])).toEqual({id:'malware'})
    expect(serviceUnit('malware','/opt/sm')).toContain('ConditionACPower=true')
    expect(serviceUnit('malware','/opt/sm')).toContain('ExecStart="/opt/sm" --task malware\n')
    expect(serviceUnit('updates','/opt/sm')).not.toContain('ConditionACPower')
  })
  it.skipIf(process.platform !== 'linux')('refuses to schedule without definitions and stores only counts even on errors', async () => {
    scan.engine.mockResolvedValue({unavailable: 'Missing definitions'})
    await expect(setSchedule('malware','daily')).rejects.toThrow('Missing definitions')
    process.env.TEST_CONFIG = tmp('sm-scan-task-')
    try {
      scan.runQuick.mockResolvedValueOnce({phase:'incomplete', engine:{built:Date.now()}, files:2, reported:1, skipped:0, skippedTargets:['/private'], errors:1, alerts:[{file:'/private'}]})
      const result = await runTask('malware')
      expect(result.ok).toBe(false)
      expect(result.summary).toContain('1 alerts')
      expect(scan.runQuick).toHaveBeenCalledWith()
      const last = () => readFileSync(path.join(process.env.TEST_CONFIG!,'automation.json'),'utf8')
      expect(last()).not.toContain('/private')
      scan.runQuick.mockRejectedValueOnce(new Error('/private'))
      expect((await runTask('malware')).ok).toBe(false)
      expect(last()).not.toContain('/private')
    } finally {
      delete process.env.TEST_CONFIG
    }
  })
  it('keeps anything systemd would read as syntax out of the program path', () => {
    expect(safeExe('/usr/lib/simple-manager/simple-manager')).toBe(true)
    for (const bad of ['relative/path', '/opt/a"b', '/opt/a\\b', '/opt/100%/x', '/opt/$HOME/x', '/opt/a\nExecStart=/bin/evil']) expect(safeExe(bad)).toBe(false)
  })
  it('reads --task from the command line and ignores anything else', () => {
    expect(taskArg(['electron', '.'])).toBeNull()
    expect(taskArg(['x', '--task', 'checkup'])).toEqual({ id: 'checkup' })
    expect(taskArg(['x', '--task', 'rm'])).toBe('invalid')
    expect(taskArg(['x', '--task'])).toBe('invalid')
    expect(taskArg(['x', '--task', 'profile:work-2'])).toEqual({ profile: 'work-2' })
    for (const bad of ['profile:', 'profile:../x', 'profile:Work', 'profile:a b']) expect(taskArg(['x', '--task', bad])).toBe('invalid')
    expect(isTask('updates')).toBe(true)
    expect(isTask('../x')).toBe(false)
  })
  it.skipIf(process.platform !== 'linux')('points a timer at this copy when the AppImage it started was replaced by an updated one, and at nothing else', async () => {
    const home = tmp('sm-auto-')
    const dir = path.join(home, 'systemd', 'user')
    mkdirSync(dir, { recursive: true })
    const old = path.join(home, 'Simple-Manager-0.8.0.AppImage') // never made: it is gone
    const now = path.join(home, 'Simple Manager-0.8.1.AppImage')
    const other = path.join(home, 'Elsewhere.AppImage')
    writeFileSync(other, '')
    writeFileSync(path.join(dir, 'simple-manager-checkup.service'), serviceUnit('checkup', old))
    writeFileSync(path.join(dir, 'simple-manager-updates.service'), serviceUnit('updates', other)) // still there: left alone
    process.env.TEST_CONFIG = home
    process.env.APPIMAGE = now
    electron.app.isPackaged = true
    try {
      expect(await repoint()).toEqual(['checkup'])
      expect(exeOf(readFileSync(path.join(dir, 'simple-manager-checkup.service'), 'utf8'))).toBe(now)
      expect(exeOf(readFileSync(path.join(dir, 'simple-manager-updates.service'), 'utf8'))).toBe(other)
      expect(await repoint()).toEqual([]) // nothing more to do
    } finally {
      electron.app.isPackaged = false
      delete process.env.TEST_CONFIG
      delete process.env.APPIMAGE
    }
  })
  it('a desktop profile switched to every day at a time: units written and read back', async () => {
    const svc = profileService('work', '/opt/Simple Manager/simple-manager')
    expect(svc).toContain('ExecStart="/opt/Simple Manager/simple-manager" --task profile:work\n')
    expect(exeOf(svc)).toBe('/opt/Simple Manager/simple-manager')
    const t = profileTimer('07:30')
    expect(t).toContain('OnCalendar=*-*-* 07:30:00\n')
    expect(t).not.toContain('Persistent') // a missed switch isn't caught up at login
    expect(profileTimeOf(t)).toBe('07:30')
    expect(profileTimeOf('[Timer]\nOnCalendar=daily\n')).toBeNull()
    const home = tmp('sm-prof-')
    mkdirSync(path.join(home, 'systemd', 'user'), { recursive: true })
    writeFileSync(path.join(home, 'systemd', 'user', 'simple-manager-profile-work.timer'), t)
    writeFileSync(path.join(home, 'systemd', 'user', 'simple-manager-profile-Bad.timer'), t)
    writeFileSync(path.join(home, 'systemd', 'user', 'simple-manager-checkup.timer'), timerUnit('checkup', 'daily'))
    process.env.TEST_CONFIG = home
    try {
      expect(await profileSchedules()).toEqual({ work: '07:30' })
    } finally {
      delete process.env.TEST_CONFIG
    }
    for (const [p, time] of [['../x', '07:30'], ['work', '7:30'], ['work', '24:00'], ['work', '07:30\nExecStart=/bin/evil'], [3, '07:30']])
      await expect(setProfileSchedule(p, time)).rejects.toThrow('Invalid request')
    await expect(setProfileSchedule('work', '07:30')).rejects.toThrow(process.platform === 'linux' ? 'development build' : 'requires Linux')
  })
  it('refuses a bad request, and a development build', async () => {
    await expect(setSchedule('../../x', 'daily')).rejects.toThrow('Invalid request')
    await expect(setSchedule('checkup', 'hourly')).rejects.toThrow('Invalid request')
    await expect(setSchedule('checkup', 'daily')).rejects.toThrow(process.platform === 'linux' ? 'development build' : 'requires Linux')
  })
})

// scripts/test-automation-container.sh asks for the real unit text to try it on a real systemd
it.skipIf(!process.env.SM_UNITS_DIR)('writes its units for the container test', () => {
  for (const id of ['checkup', 'updates', 'malware', 'security', 'cleanup'] as const) {
    writeFileSync(`${process.env.SM_UNITS_DIR}/simple-manager-${id}.service`, serviceUnit(id, process.env.SM_UNITS_EXE ?? '/usr/bin/true'))
    writeFileSync(`${process.env.SM_UNITS_DIR}/simple-manager-${id}.timer`, timerUnit(id, id === 'checkup' ? 'daily' : 'weekly'))
  }
  writeFileSync(`${process.env.SM_UNITS_DIR}/simple-manager-profile-work.service`, profileService('work', process.env.SM_UNITS_EXE ?? '/usr/bin/true'))
  writeFileSync(`${process.env.SM_UNITS_DIR}/simple-manager-profile-work.timer`, profileTimer('07:30'))
})

describe('the security audit and cleanup tasks', () => {
  it('waits for the charger only for the heavy ones', () => {
    expect(serviceUnit('cleanup', '/usr/bin/sm')).toContain('ConditionACPower=true')
    expect(serviceUnit('malware', '/usr/bin/sm')).toContain('ConditionACPower=true')
    expect(serviceUnit('security', '/usr/bin/sm')).not.toContain('ConditionACPower')
    expect(taskArg(['--task', 'cleanup'])).toEqual({ id: 'cleanup' })
  })
  it('reports serious security findings only', async () => {
    process.env.TEST_CONFIG = tmp('sm-auto-')
    sec.report.mockResolvedValue({ findings: [{ key: 'fw', severity: 'serious', title: 'The firewall is off' }, { key: 'x', severity: 'info', title: 'Minor' }] })
    expect(await runTask('security', true)).toEqual({ ok: true, summary: '1 serious problem: The firewall is off' })
  })
  it('cleanup only reports, unless safe maintenance is on; then only caches and leftovers move', async () => {
    process.env.TEST_CONFIG = tmp('sm-auto-')
    const item = (id: string, cls: string, mb: number) => ({ id, class: cls, name: id, path: `/h/${id}`, bytes: mb * 1024 ** 2, blockedBy: null, stamp: 's' })
    disk.scanHome.mockResolvedValue({ ok: true })
    disk.items.mockResolvedValue([item('pip', 'regenerable', 600), item('old.iso', 'review', 4000)])
    expect((await runTask('cleanup', true)).summary).toBe('600 MB of caches and leftovers can go: review them in Storage & Cleanup')
    expect(disk.clean).not.toHaveBeenCalled()
    prefs.autoCleanup = true
    disk.clean.mockResolvedValue({ ok: true, run: { at: 1, items: [{ name: 'pip', path: '/h/pip', class: 'regenerable', bytes: 600 * 1024 ** 2, ok: true, message: null }] } })
    expect(await runTask('cleanup', true)).toMatchObject({ ok: true, summary: expect.stringContaining('Moved 1 cache and leftovers to the Trash') })
    expect(disk.clean).toHaveBeenCalledWith([{ id: 'pip', stamp: 's' }])
    prefs.autoCleanup = false
  })
})

