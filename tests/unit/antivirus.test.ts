import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/sidecar', () => ({ SidecarError: Error, call: async () => ({}) }))
const { defenderPart, macPart, clamPart } = await import('../../src/main/security')

const NOW = Date.parse('2026-12-14T12:00:00Z')
const keys = (p: { findings: { key: string; severity: string }[] }) => p.findings.map((f) => `${f.key} ${f.severity}`)

describe('antivirus status', () => {
  it('Microsoft Defender as GitHub’s Windows Server runner reports it, and as other computers can', () => {
    // The runner (CI probe, 2026-12-14): on, real-time protection off, no Security Center namespace
    const runner = defenderPart({ mp: { service: true, on: true, realtime: false, tamper: false, mode: 'Normal', updated: '2026-12-14T04:23:37.0000000Z' }, av: null }, NOW)
    expect(runner.checked).toEqual(['Microsoft Defender Antivirus (on, real-time protection off, tamper protection off, definitions of Dec 14, 2026)'])
    expect(keys(runner)).toEqual(['av-realtime-off serious', 'av-tamper-off low'])
    for (const f of runner.findings) expect(f.why).not.toBe('Not described by Simple Manager yet.')
    const fine = defenderPart({ mp: { service: true, on: true, realtime: true, tamper: true, mode: 'Normal', updated: '2026-12-01T00:00:00Z' }, av: ['Windows Defender'] }, NOW)
    expect(keys(fine)).toEqual(['defender-outdated warning'])
    expect(fine.findings[0].title).toBe('Antivirus definitions are 13 days old')
    // another antivirus took over: Defender passive is right, not a finding
    const other = defenderPart({ mp: { service: true, on: false, realtime: false, tamper: true, mode: 'Passive Mode', updated: null }, av: ['Windows Defender', 'Bitdefender Antivirus'] }, NOW)
    expect(other.findings).toEqual([])
    expect(other.checked[0]).toBe('antivirus: Bitdefender Antivirus (registered with Windows; whether it is on and up to date isn’t read); Microsoft Defender: Passive Mode')
    // nothing at all
    expect(keys(defenderPart({ mp: { service: true, on: false, mode: 'Not running' }, av: ['Windows Defender'] }, NOW))).toEqual(['av-off critical'])
    expect(keys(defenderPart({ mp: { service: false, on: false, mode: '' }, av: null }, NOW))).toEqual(['av-off serious']) // Server: another one can't be ruled out
    expect(keys(defenderPart({ mp: null, av: ['A', 'B'] }, NOW))).toEqual(['av-several low'])
    expect(defenderPart(null, NOW)).toMatchObject({ findings: [], notChecked: ['Microsoft Defender (its status couldn’t be read)'] })
  })

  it('macOS’s own protections, as GitHub’s macOS runner reports them', () => {
    const xprotect = { version: '5287', modified: Date.parse('2026-11-06T05:12:15Z') }
    const runner = macPart({ spctl: 'assessments enabled', csrutil: 'System Integrity Protection status: disabled.', xprotect }, NOW)
    expect(runner.checked).toEqual(['Gatekeeper (on)', 'System Integrity Protection (off)', 'XProtect (Apple’s malware definitions: version 5287 of Nov 6, 2026)'])
    expect(keys(runner)).toEqual(['sip-off serious'])
    const odd = macPart({ spctl: 'assessments disabled', csrutil: 'System Integrity Protection status: enabled (Custom Configuration).\n\nConfiguration:\n  Kext Signing: disabled', xprotect: { ...xprotect, modified: NOW - 90 * 86_400_000 } }, NOW)
    expect(keys(odd)).toEqual(['gatekeeper-off serious', 'sip-off warning', 'xprotect-outdated warning'])
    expect(macPart({ spctl: null, csrutil: 'csrutil: command not found', xprotect: null }, NOW).notChecked).toHaveLength(3)
  })

  it('ClamAV, when it is installed', () => {
    expect(clamPart('ClamAV 1.4.3/27848/Sat Dec 13 08:24:56 2026\n', NOW).checked[0]).toMatch(/^ClamAV 1\.4\.3 \(definitions of Dec 1[34], 2026; ClamAV’s long-term release: it gets fixes until August 2027, and definitions until August 2028\); it scans only when asked$/)
    expect(keys(clamPart('ClamAV 1.4.3/27800/Mon Nov 23 08:24:56 2026', NOW))).toEqual(['clamav-outdated warning'])
    expect(clamPart('ClamAV 1.4.3', NOW).findings[0].title).toBe('ClamAV has no definitions')
    expect(clamPart(null, NOW)).toMatchObject({ findings: [], notChecked: ['files for malware: no scanner is installed (ClamAV is optional on Linux)'] })
  })
})
