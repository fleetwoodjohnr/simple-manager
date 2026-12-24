import { describe, expect, it, vi } from 'vitest'

const security = vi.hoisted(() => ({ report: vi.fn(), fix: vi.fn(), verifyCheckupFix: vi.fn() }))
const storage = vi.hoisted(() => ({ items: vi.fn(), clean: vi.fn(), scanned: () => true, cleanSummary: (r: { items: { deleted?: boolean }[] }) => `${r.items.filter((i) => i.deleted).length} deleted for good (made again when needed), of ${r.items.length}` }))
vi.mock('../../src/main/security', () => security)
vi.mock('../../src/main/malware', () => ({ status: () => null }))
vi.mock('../../src/main/backup', () => ({}))
vi.mock('../../src/main/hardware', () => ({}))
vi.mock('../../src/main/performance', () => ({}))
vi.mock('../../src/main/startup', () => ({}))
vi.mock('../../src/main/storage', () => storage)
vi.mock('../../src/main/updates', () => ({}))
vi.mock('../../src/main/store', () => ({ getSettings: async () => ({ ignoredFindings: ['ssh-root'] }) }))
vi.mock('../../src/main/activity', () => ({ record: vi.fn() }))
import { confidence, fromMalware, fix, fromBackup, fromHardware, fromPerformance, fromSecurity, fromStartup, fromStorage, fromUpdates, order } from '../../src/main/checkup'
import type { Recommendation } from '../../src/shared/ipc-types'

const finding = (key: string, severity: string, fixSpec: unknown = null) => ({ key, severity, title: key, detail: 'seen', recommended: `do ${key}`, fix: fixSpec }) as never
const GB = 1024 ** 3

describe('what the checkup suggests', () => {
  it('says which findings are read from the system and which are estimates', () => {
    const r = (id: string, severity: Recommendation['severity'] = 'medium') => confidence({ id, area: 'storage', severity, title: '', detail: '', goto: { section: '', label: '' }, fix: null }).confidence
    expect([r('storage:/'), r('updates:security'), r('security:ssh'), r('hardware:drive:sda', 'high'), r('backup:old')]).toEqual(Array(5).fill('measured'))
    expect([r('cleanup:recommended'), r('performance:swap'), r('hardware:battery'), r('backup:none'), r('hardware:drive:sda')]).toEqual(Array(5).fill('estimate'))
  })
  it('turns security findings into suggestions, leaving out the ones you ignored, with the fix they offer', () => {
    const items = fromSecurity([finding('a', 'serious'), finding('ssh-root', 'critical'), finding('b', 'low', { label: 'Fix b', does: 'Does b.', admin: false, unavailable: null, confirmSeconds: null })], ['ssh-root'])
    expect(items.map((i) => [i.id, i.severity])).toEqual([['security:a', 'high'], ['security:b', 'low']])
    expect(items[1].fix).toEqual({ key: 'b', label: 'Fix b', does: 'Does b.', admin: false, unavailable: null, timed: false })
  })
  it('counts updates, security ones first, and says nothing when there are none', () => {
    const list = { items: [{ name: 'openssl', security: 'yes' }, { name: 'a', security: 'no' }, { name: 'b', security: 'unknown' }, { name: 'c', security: 'no', skipped: true }], checked: ['x'] } as never
    expect(fromUpdates(list).map((i) => [i.id, i.severity, i.title])).toEqual([['updates:security', 'high', '1 security update is waiting'], ['updates:other', 'low', '2 updates are waiting']])
    expect(fromUpdates({ items: [], checked: ['x'] } as never)).toEqual([])
  })
  it('flags a nearly full disk, by share and by what is left, and not a roomy one', () => {
    const items = fromStorage([
      { mount: '/', type: 'btrfs', total: 500 * GB, free: 100 * GB },
      { mount: '/boot', type: 'ext4', total: GB, free: 0.3 * GB }, // small, but roomy for its size
      { mount: '/boot/efi', type: 'vfat', total: 0.6 * GB, free: 0.005 * GB },
      { mount: '/home', type: 'xfs', total: 100 * GB, free: 8 * GB },
      { mount: '/data', type: 'xfs', total: 100 * GB, free: 60 * GB },
      { mount: '/small', type: 'xfs', total: 20 * GB, free: 4 * GB },
      { mount: '/tight', type: 'xfs', total: 1000 * GB, free: 30 * GB }
    ])
    expect(items.map((i) => [i.title, i.severity])).toEqual([['/boot/efi is nearly full', 'high'], ['/small is nearly full', 'medium'], ['/tight is nearly full', 'medium']])
    expect(fromPerformance({ items: [{ key: 'space-/', level: 'warn', title: 't', evidence: 'e', recommendation: 'r' }, { key: 'memory-pressure', level: 'warn', title: 'm', evidence: 'e', recommendation: 'r' }], checked: [], notChecked: [] }).map((i) => i.id)).toEqual(['performance:memory-pressure'])
  })
  it('flags a failing drive, a worn battery and a processor at its limit, not a healthy one or a removable stick', () => {
    const h = {
      drives: [
        { device: 'nvme0n1', model: 'Good', removable: false, health: { level: 'ok', notes: [] } },
        { device: 'sda', model: 'Bad', removable: false, health: { level: 'bad', notes: ['Media errors: 4.'] } },
        { device: 'sdb', model: 'Stick', removable: true, health: { level: 'bad', notes: [] } }
      ],
      battery: { healthPercent: 52 },
      sensors: [{ chip: 'coretemp', label: 'CPU', celsius: 98, critical: 100 }, { chip: 'nvme', label: 'Composite', celsius: 40, critical: 85 }]
    } as never
    expect(fromHardware(h).map((i) => [i.id, i.severity])).toEqual([['hardware:drive:sda', 'high'], ['hardware:battery', 'low'], ['hardware:hot:coretemp:CPU', 'high']])
  })
  it('flags failed services, and a missing or old backup, in one line each', () => {
    expect(fromStartup({ systemServices: [{ unit: 'a.service', state: 'failed (Result: exit-code)' }, { unit: 'b.service', state: 'active (running)' }], userServices: null } as never)[0].title).toBe('1 service has failed')
    expect(fromBackup({ protection: 'none' } as never)[0].id).toBe('backup:none')
    expect(fromBackup({ protection: 'old' } as never)[0].id).toBe('backup:old')
    expect(fromBackup({ protection: 'recent' } as never)).toEqual([])
    expect(fromBackup({ protection: 'unknown' } as never)).toEqual([])
  })
  it('puts what matters most first', () => {
    const mk = (id: string, severity: string, area: string) => ({ id, severity, area, title: id }) as never
    expect(order([mk('c', 'low', 'updates'), mk('a', 'high', 'storage'), mk('b', 'medium', 'backup'), mk('z', 'high', 'security')]).map((i) => i.id)).toEqual(['z', 'a', 'b', 'c'])
  })
})

describe('Fix recommended', () => {
  it('runs only fixes found now, with no timer, one after another, and says what each did', async () => {
    const spec = (confirmSeconds: number | null, unavailable: string | null = null) => ({ label: 'L', does: 'D', admin: false, unavailable, confirmSeconds })
    security.report.mockResolvedValue({ findings: [{ key: 'screen-lock-off', fix: spec(null) }, { key: 'wide-open:public', fix: spec(60) }, { key: 'samba-client:public', fix: spec(null, 'Needs the rpm or deb.') }] })
    security.verifyCheckupFix.mockResolvedValue(true)
    security.fix.mockResolvedValue({ ok: true, value: null })
    const r = await fix(['screen-lock-off', 'wide-open:public', 'samba-client:public', 'gone'])
    expect(r.map((x) => [x.key, x.ok])).toEqual([['screen-lock-off', true], ['wide-open:public', false], ['samba-client:public', false], ['gone', false]])
    expect(security.fix).toHaveBeenCalledTimes(1)
    expect(security.fix).toHaveBeenCalledWith('screen-lock-off')
    expect(r[0].message).toContain('nothing needed changing')
    expect(r[1].message).toContain('Security Center')
    expect(r[2].message).toBe('Needs the rpm or deb.')
    await expect(fix('screen-lock-off')).rejects.toThrow('Invalid request')
    await expect(fix(Array(21).fill('x'))).rejects.toThrow('Invalid request')
  })
})

it('preserves critical severity and evidence separately from action risk', () => {
  const [critical] = fromSecurity([finding('exploited', 'critical')], [])
  expect(critical.severity).toBe('critical')
  expect(critical.evidence?.detail).toBe('seen')
})

it('requires readback even when the action reports success, and deduplicates requests', async () => {
  security.report.mockResolvedValue({ findings: [{ key: 'screen-lock-off', fix: { label: 'Lock', confirmSeconds: null } }] })
  security.fix.mockResolvedValue({ ok: true, value: { id: 'test' } })
  security.verifyCheckupFix.mockResolvedValue(false)
  const result = await fix(['screen-lock-off','screen-lock-off'])
  expect(result).toHaveLength(1)
  expect(result[0].ok).toBe(false)
  expect(result[0].message).toContain('could not be verified')
})

it('keeps a missing scan visible and only summarizes validated alerts without filenames', () => {
  const coverage = {checked: [] as string[], couldNot: [] as string[]}
  expect(fromMalware(null,coverage)).toEqual([])
  expect(coverage.couldNot).toHaveLength(1)
  const state = { reported:1, finished:10, engine:{version:'test'}, alerts:[{kind:'limit',file:'/private'}], phase:'incomplete', files:2, scope:'folder' }
  const items = fromMalware(state as never,coverage)
  expect(items[0].severity).toBe('medium')
  expect(JSON.stringify(items)).not.toContain('/private')
  state.alerts[0].kind='signature'
  expect(fromMalware(state as never,coverage)[0].severity).toBe('high')
  expect(fromMalware({...state, reported:null} as never,coverage)).toEqual([])
})

describe('cleanup in the checkup', () => {
  const item = (id: string, cls: 'safe' | 'regenerable' | 'unused' | 'review', mb: number, blockedBy: string | null = null) =>
    ({ id, class: cls, name: id, path: `/home/u/${id}`, bytes: mb * 1024 ** 2, found: '', why: '', performance: '', functionality: '', recovery: '', blockedBy, removal: 'delete' as const, recommended: true, used: null, group: null, stamp: 's' })

  it('suggests caches and leftovers only, from 50 MB, with the estimate', async () => {
    const { fromCleanup } = await import('../../src/main/checkup')
    expect(fromCleanup([item('pip', 'regenerable', 40), item('old.iso', 'review', 4000)])).toEqual([])
    const [r] = fromCleanup([item('pip', 'regenerable', 40), item('own', 'safe', 20), item('old.iso', 'review', 4000), item('rust:nightly', 'unused', 500), item('firefox', 'regenerable', 900, 'Firefox is open')])
    expect(r).toMatchObject({ id: 'cleanup:recommended', severity: 'low', savings: 60 * 1024 ** 2, title: '60 MB of caches and leftovers can go', fix: { key: 'cleanup:recommended', admin: false, timed: false } })
    expect(r.detail).toContain('pip, own.')
  })

  it('Fix recommended cleans up only what is recommended now, and says what was deleted and what went to the Trash', async () => {
    const { fix } = await import('../../src/main/checkup')
    security.report.mockResolvedValue({ findings: [] })
    storage.items.mockResolvedValueOnce([item('pip', 'regenerable', 60), item('old.iso', 'review', 4000)]).mockResolvedValueOnce([item('old.iso', 'review', 4000)])
    storage.clean.mockResolvedValue({ ok: true, run: { at: 1, items: [{ name: 'pip', path: '/home/u/pip', class: 'regenerable', bytes: 60 * 1024 ** 2, ok: true, message: null, deleted: true }] } })
    const [r] = await fix(['cleanup:recommended'])
    expect(storage.clean).toHaveBeenCalledWith([{ id: 'pip', stamp: 's' }])
    expect(r).toMatchObject({ ok: true, message: '1 deleted for good (made again when needed), of 1 (60 MB by the scan\'s estimate).' })
  })
})

