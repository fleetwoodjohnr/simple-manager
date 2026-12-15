import { describe, expect, it } from 'vitest'
import { age, parseDejaDup, parseRestorePoints, parseSnapperConfigs, parseSnapperList, parseTimeMachine, parseTimeshift } from '../../src/main/backup'

describe('snapshot and backup tools', () => {
  it('reads snapper’s configurations and snapshots, leaving out the live system', () => {
    expect(parseSnapperConfigs('{"configs":[{"config":"root","subvolume":"/"},{"config":"home","subvolume":"/home"}]}')).toEqual([{ config: 'root', subvolume: '/' }, { config: 'home', subvolume: '/home' }])
    expect(parseSnapperConfigs('not json')).toBeNull()
    const list = '{"root":[{"number":0,"date":""},{"number":1,"date":"2026-12-01 10:00:00"},{"number":2,"date":"2026-12-10 08:30:00"}]}'
    const r = parseSnapperList(list, 'root')!
    expect(r.count).toBe(2)
    expect(r.last).toBe(new Date('2026-12-10T08:30:00').getTime())
    expect(parseSnapperList(list, 'home')).toBeNull()
  })
  it('reads Timeshift’s schedules and whether a device is chosen', () => {
    expect(parseTimeshift('{"backup_device_uuid":"abc","schedule_weekly":"true","schedule_daily":"false","schedule_boot":true}')).toEqual({ schedules: ['weekly', 'boot'], device: true })
    expect(parseTimeshift('{"backup_device_uuid":"","schedule_daily":"true"}')).toEqual({ schedules: ['daily'], device: false })
    expect(parseTimeshift('[')).toBeNull()
  })
  it('reads Déjà Dup, Time Machine and System Restore', () => {
    expect(parseDejaDup("'2026-12-10T08:30:00.123Z'")).toBe(Date.parse('2026-12-10T08:30:00.123Z'))
    expect(parseDejaDup("''")).toBeNull()
    expect(parseTimeMachine('/Volumes/Backup/Backups.backupdb/Mac/2026-12-10-083000\n')).toBe(new Date(2026, 11, 10, 8, 30, 0).getTime())
    expect(parseTimeMachine('No backups')).toBeNull()
    const one = parseRestorePoints('{"CreationTime":"20261210083000.000000-000"}')!
    expect(one).toEqual({ count: 1, last: new Date(2026, 11, 10, 8, 30, 0).getTime() })
    expect(parseRestorePoints('[]')).toEqual({ count: 0, last: null })
    expect(parseRestorePoints('')).toEqual({ count: 0, last: null })
    expect(parseRestorePoints('{')).toBeNull()
  })
  it('says how old a snapshot is without pretending when it isn’t known', () => {
    const now = new Date(2026, 11, 15, 12).getTime()
    expect(age(null, now)).toContain('isn’t known')
    expect(age(now - 3600_000, now)).toBe('the last one is from today')
    expect(age(now - 30 * 3600_000, now)).toBe('the last one is from yesterday')
    expect(age(now - 20 * 86_400_000, now)).toBe('the last one is 20 days old')
  })
})
