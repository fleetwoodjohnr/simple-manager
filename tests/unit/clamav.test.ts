import { describe, expect, it } from 'vitest'
import { ClamReport, clamSupport, parseEngine, scanArgs } from '../../src/main/clamav'

const engine = parseEngine('ClamAV 1.4.7/28189/Fri Nov 20 06:29:13 2026')
function report(lines: string[], count = 0) {
  const r = new ClamReport('file', engine, ['/fixture'], [])
  for (const s of [...lines, '----------- SCAN SUMMARY -----------', 'Scanned files: 1', 'Infected files: ' + count]) r.line(s)
  return r
}

describe('ClamAV scan integrity', () => {
  it('requires a dated definition database', () => {
    expect(parseEngine(null).unavailable).toBeTruthy()
    expect(parseEngine('ClamAV 1.4.7').unavailable).toBeTruthy()
    expect(engine.definitions).toBe('28189')
    expect(engine.unavailable).toBeNull()
  })
  it('allows only absolute path operands with fixed read-only flags', () => {
    for (const v of ['--remove', 'relative', '/a\nb', '/a\x00b']) expect(() => scanArgs([v])).toThrow()
    expect(scanArgs(['/a'], ['/home/u/VMs (old)/']).find((a) => a.startsWith('--exclude-dir'))).toBe('--exclude-dir=^/home/u/VMs \\(old\\)(/|$)')
    for (const bad of [['rel'], ['/a\nb']]) expect(() => scanArgs(['/a'], bad)).toThrow()
    const args = scanArgs(['/a b'])
    expect(args.slice(-2)).toEqual(['--', '/a b'])
    expect(args).toContain('--cross-fs=no')
    expect(args).toContain('--follow-file-symlinks=0')
    expect(args).toContain('--follow-dir-symlinks=0')
    expect(args.join(' ')).not.toMatch(/--(move|copy|remove|database)/)
    expect(args).toEqual(expect.arrayContaining(['--max-filesize=100M', '--max-scansize=400M', '--max-dir-recursion=64']))
    expect(scanArgs(['/a'], [], 2000)).toEqual(expect.arrayContaining(['--max-filesize=2000M', '--max-scansize=8000M']))
  })
  it('refuses mismatched status, forged lines, missing summary and partial scans', () => {
    for (const s of [
      report(['/fixture: fake FOUND']).finish(0, false),
      report(['/fixture: OK']).finish(1, false),
      report(['/fixture: OK']).finish(2, false),
      report(['---- SCAN SUMMARY ----']).finish(0, false),
      new ClamReport('quick', engine, [], []).finish(0, false)
    ]) {
      expect(s.phase).toBe('incomplete')
      expect(s.reported).toBeNull()
    }
    const repeated = report(['/fixture: OK'])
    repeated.line('Infected files: 0')
    expect(repeated.finish(0, false).reported).toBeNull()
    expect(report(['/fixture: OK']).finish(0, true).phase).toBe('cancelled')
    expect(report(['/fixture: OK']).finish(0, false, true).phase).toBe('incomplete')
  })
  it('distinguishes limits, heuristics and named signatures', () => {
    for (const [name, kind] of [
      ['Heuristics.Limits.Exceeded.MaxFileSize', 'limit'],
      ['Heuristics.Suspect', 'heuristic'],
      ['Demo.Local', 'signature']
    ]) {
      const r = report(['/fixture: ' + name + ' FOUND'], 1).finish(1, false)
      expect(r.alerts[0]).toMatchObject({ file: '/fixture', name, kind })
      expect(r.phase).toBe(kind === 'limit' ? 'incomplete' : 'completed')
    }
    expect(report(['/fixture: OK']).finish(0, false).phase).toBe('completed')
    expect(report(['ERROR: Permission denied']).finish(0, false).phase).toBe('incomplete')
  })
})

describe('ClamAV support, as its end-of-life policy states it', () => {
  it('1.4 is the long-term release; other lines get no claim', () => {
    expect(clamSupport('1.4.7')).toMatch(/long-term release: it gets fixes until August 2027/)
    for (const v of ['1.5.5', '1.0.9', '1.40.0', null]) expect(clamSupport(v)).toBeNull()
  })
})
