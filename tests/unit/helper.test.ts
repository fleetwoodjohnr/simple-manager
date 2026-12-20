import { describe, expect, it } from 'vitest'
import { cantElevate, parseHelperOutput } from '../../src/main/helper'
import { toFirewallDetails, toNftState } from '../../src/main/firewall'

describe('administrator helper output', () => {
  it('accepts only a well-formed answer of the same protocol', () => {
    expect(parseHelperOutput(0, '{"protocol": 4, "installed": true, "tables": 0, "input_chains": []}\n')).toMatchObject({ ok: true })
    expect(parseHelperOutput(126, '')).toMatchObject({ ok: false, cancelled: true })
    expect(parseHelperOutput(127, '')).toMatchObject({ ok: false, cancelled: false, message: expect.stringContaining('not allowed') })
    expect(parseHelperOutput(0, '{"protocol": 1}')).toMatchObject({ ok: false, message: expect.stringContaining('another version') })
    expect(parseHelperOutput(2, '{"error": "unknown verb"}')).toMatchObject({ ok: false, message: expect.stringContaining('unknown verb') })
    expect(parseHelperOutput(0, 'Traceback (most recent call last):')).toMatchObject({ ok: false })
    expect(parseHelperOutput(0, '[1]')).toMatchObject({ ok: false })
    expect(parseHelperOutput(1, '{"protocol": 4}')).toMatchObject({ ok: false })
    expect(parseHelperOutput(127, '', 'pkexec must be setuid root\n')).toMatchObject({ ok: false, message: 'pkexec must be setuid root' })
  })
  it('knows a copy that can’t gain administrator rights', () => {
    expect(cantElevate('Name:\tx\nNoNewPrivs:\t1\n')).toBe(true)
    expect(cantElevate('Name:\tx\nNoNewPrivs:\t0\n')).toBe(false)
    expect(cantElevate('')).toBe(false)
  })
  it('normalizes the nftables summary', () => {
    expect(toNftState({ protocol: 1, installed: true, tables: 1, input_chains: [{ family: 'inet', table: 'filter', name: 'input', policy: 'drop' }] })).toEqual({
      installed: true,
      tables: 1,
      inputChains: [{ family: 'inet', table: 'filter', name: 'input', policy: 'drop' }],
      legacyIptables: false
    })
  })
})

describe('firewalld details from the sidecar', () => {
  it('keeps only well-typed fields', () => {
    const d = toFirewallDetails({
      default_zone: 'public',
      panic_mode: false,
      zones: { public: { interfaces: ['eth0', 3], sources: [], target: 'default', services: ['ssh'], ports: ['8080/tcp'], protocols: ['gre'], source_ports: [], forward_ports: ['80/tcp'], rich_rules: 1 }, odd: null }
    })
    const empty = { interfaces: [], sources: [], target: null, services: [], ports: [], protocols: [], sourcePorts: [], forwardPorts: [], richRules: 0, description: '', trust: '' }
    expect(d).toEqual({
      defaultZone: 'public',
      panicMode: false,
      zones: { public: { ...empty, interfaces: ['eth0'], target: 'default', services: ['ssh'], ports: ['8080/tcp'], protocols: ['gre'], forwardPorts: ['80/tcp'], richRules: 1 }, odd: empty },
      logDenied: null,
      services: {},
      connections: null,
      otherZones: {},
      portNames: {}
    })
  })
})
