import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/sidecar', () => ({ call: async () => ({ drives: [], error: null }) }))
vi.mock('../../src/main/platform/detect', () => ({ detect: async () => ({ os: { family: 'linux' }, security: { secureBoot: null } }) }))

const { driveHealth, disksFromLsblk, edidName, parseCpuinfo } = await import('../../src/main/hardware')
const { batteryFrom } = await import('../../src/main/platform/stats')

// Shaped like udisks2's answers on a real laptop (an NVMe and a SATA SSD), serial numbers left out.
const NVME = { updated: 1797266015, temperature_k: 301, power_on_hours: 2075, critical_warnings: [], selftest: '', percent_used: 1, avail_spare: 100, spare_thresh: 10, media_errors: 0, unsafe_shutdowns: 296, num_err_log_entries: 0, total_data_written: 7354171904000, wctemp: 356, cctemp: 358 }
const ATA = { updated: 1797266015, temperature_k: 306, power_on_hours: 2380, failing: false, bad_sectors: 0, attributes_failing: 0, attributes_failed_before: 0, selftest: 'success' }

describe('drive health', () => {
  it('a healthy NVMe drive, in °C and with the maker’s limits', () => {
    const { smart, health } = driveHealth('nvme', NVME)
    expect(health).toEqual({ level: 'ok', notes: ['No problems reported.'] })
    expect(smart).toMatchObject({ temperatureC: 28, warningC: 83, criticalC: 85, percentUsed: 1, spare: 100, bytesWritten: 7354171904000, powerOnHours: 2075 })
  })
  it('NVMe trouble, worst first', () => {
    expect(driveHealth('nvme', { ...NVME, critical_warnings: ['spare', 'readonly'] }).health).toMatchObject({ level: 'bad' })
    expect(driveHealth('nvme', { ...NVME, avail_spare: 5 }).health.level).toBe('bad')
    expect(driveHealth('nvme', { ...NVME, percent_used: 100 }).health.level).toBe('warn')
    expect(driveHealth('nvme', { ...NVME, percent_used: 89 }).health.level).toBe('ok')
    expect(driveHealth('nvme', { ...NVME, media_errors: 3 }).health.notes[0]).toMatch(/3 errors/)
    expect(driveHealth('nvme', { ...NVME, temperature_k: 357 }).health).toMatchObject({ level: 'warn', notes: ['It is at or above the maker’s warning temperature.'] })
    // A warning never hides a failure that came before it.
    expect(driveHealth('nvme', { ...NVME, critical_warnings: ['degraded'], media_errors: 1 }).health.level).toBe('bad')
  })
  it('a SATA drive: prediction, bad sectors, self-test', () => {
    expect(driveHealth('ata', ATA).health.level).toBe('ok')
    expect(driveHealth('ata', ATA).smart).toMatchObject({ temperatureC: 33, powerOnHours: 2380, failing: false })
    expect(driveHealth('ata', { ...ATA, failing: true }).health.level).toBe('bad')
    expect(driveHealth('ata', { ...ATA, bad_sectors: 8 }).health.level).toBe('warn')
    expect(driveHealth('ata', { ...ATA, selftest: 'error_read' }).health.notes).toContain('Its last self-test failed (error read).')
    // Past trouble is mentioned, not counted as a problem now.
    expect(driveHealth('ata', { ...ATA, attributes_failed_before: 1 }).health.level).toBe('ok')
  })
  it('no SMART data is unknown, never healthy', () => {
    expect(driveHealth(null, null).health.level).toBe('unknown')
    expect(driveHealth('nvme', { ...NVME, temperature_k: 0 }).smart?.temperatureC).toBeNull()
  })
})

describe('battery', () => {
  // This laptop's battery reports charge (µAh) with a design voltage, not energy.
  const files = { capacity: '87', status: 'Discharging', charge_now: '3500000', charge_full: '4000000', charge_full_design: '5000000', current_now: '1000000', voltage_now: '12000000', voltage_min_design: '11400000', cycle_count: '0', technology: 'Li-ion' }
  it('charge becomes energy with the design voltage; health and time left', () => {
    expect(batteryFrom(files)).toMatchObject({ percent: 87, healthPercent: 80, nowWh: 39.9, fullWh: 45.6, designWh: 57, rateW: 12, hoursLeft: 3.3, cycles: 0, chargeLimit: null })
  })
  it('energy and power as given; charging counts up to full; a charge limit is read', () => {
    expect(
      batteryFrom({ capacity: '50', status: 'Charging', energy_now: '25000000', energy_full: '50000000', energy_full_design: '50000000', power_now: '25000000', charge_control_end_threshold: '80', charge_control_start_threshold: '75' })
    ).toMatchObject({ healthPercent: 100, rateW: 25, hoursLeft: 1, chargeLimit: { start: 75, end: 80 } })
  })
  it('missing pieces stay unknown', () => {
    expect(batteryFrom({ status: 'Full' })).toBeNull()
    expect(batteryFrom({ capacity: '100', status: 'Full', charge_full: '1', charge_full_design: '2' })).toMatchObject({ healthPercent: 50, fullWh: null, rateW: null, hoursLeft: null })
  })
})

describe('parsers', () => {
  it('cpuinfo: cores, threads, virtualization', () => {
    const block = (p: number, core: number) => `processor\t: ${p}\nmodel name\t: AMD Ryzen 5 3500U\nphysical id\t: 0\ncore id\t\t: ${core}\nflags\t\t: fpu sse svm lm\n`
    expect(parseCpuinfo([0, 1, 2, 3].map((p) => block(p, p >> 1)).join('\n'))).toEqual({ model: 'AMD Ryzen 5 3500U', logical: 4, physical: 2, virtualization: 'AMD-V' })
    expect(parseCpuinfo('processor : 0\nCPU part : 0xd0b\n').physical).toBeNull()
  })
  it('a monitor’s name from its EDID', () => {
    const edid = new Uint8Array(128)
    edid.set([0, 0, 0, 0xfc, 0, ...Array.from('DELL U2720Q\n  ', (c) => c.charCodeAt(0))], 72)
    expect(edidName(edid)).toBe('DELL U2720Q')
    expect(edidName(new Uint8Array(128))).toBeNull()
  })
  it('lsblk: TRIM and every mount point on a disk, through LUKS', () => {
    const json = JSON.stringify({
      blockdevices: [
        { path: '/dev/nvme0n1', type: 'disk', 'disc-max': 2199023255040, mountpoints: [null], children: [{ path: '/dev/nvme0n1p2', type: 'part', mountpoints: ['/boot'] }, { path: '/dev/nvme0n1p3', type: 'part', mountpoints: [null], children: [{ path: '/dev/mapper/luks', type: 'crypt', mountpoints: ['/', '/home'] }] }] },
        { path: '/dev/sdb', type: 'disk', 'disc-max': 0, mountpoints: ['[SWAP]'] },
        { path: '/dev/zram0', type: 'disk', 'disc-max': null, mountpoints: ['[SWAP]'] }
      ]
    })
    const m = disksFromLsblk(json)
    expect(m.get('/dev/nvme0n1')).toEqual({ trim: true, mounts: ['/boot', '/', '/home'], nodes: ['/dev/nvme0n1', '/dev/nvme0n1p2', '/dev/nvme0n1p3', '/dev/mapper/luks'] })
    expect(m.get('/dev/sdb')).toMatchObject({ trim: false, mounts: [] })
    expect(m.get('/dev/zram0')?.trim).toBeNull()
    expect(disksFromLsblk('not json').size).toBe(0)
  })
})
