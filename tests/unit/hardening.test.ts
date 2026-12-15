import { beforeEach, describe, expect, it, vi } from 'vitest'

// /etc, pkexec and the helper in memory: nothing reaches the system
const etc = new Map<string, string>()
const files = new Map<string, string>()
const helper: string[][] = []
const state = { privileged: true, answer: { ok: true, value: { protocol: 3, applied_now: true } } as Record<string, unknown> }
vi.mock('node:fs', async (orig) => ({
  ...(await orig<typeof import('node:fs')>()),
  promises: {
    readFile: async (f: string) => (etc.has(f) ? etc.get(f)! : Promise.reject(new Error('ENOENT'))),
    access: async (f: string) => (etc.has(f) ? undefined : Promise.reject(new Error('ENOENT')))
  }
}))
vi.mock('../../src/main/helper', () => ({
  runHelper: async (verb: string, arg?: string) => {
    helper.push(arg ? [verb, arg] : [verb])
    return state.answer
  }
}))
vi.mock('../../src/main/store', () => ({
  userFile: (n: string) => `/mem/${n}`,
  readJson: async (f: string, fallback: unknown) => (files.has(f) ? JSON.parse(files.get(f)!) : fallback),
  atomicWrite: async (f: string, d: string) => void files.set(f, d)
}))
vi.mock('../../src/main/activity', () => ({ record: () => {} }))
vi.mock('../../src/main/sidecar', () => ({ SidecarError: class extends Error {}, call: async () => ({}) }))
vi.mock('../../src/main/exec', () => ({ runTool: async () => null }))
vi.mock('../../src/main/platform/detect', () => ({ detect: async () => ({ os: { family: 'linux' }, install: state.privileged ? { privileged: true, reason: 'rpm' } : { privileged: false, reason: 'AppImage builds can only view system settings.' } }) }))

const hardening = await import('../../src/main/hardening')
const changes = await import('../../src/main/changes')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  etc.clear()
  files.clear()
  helper.length = 0
  state.privileged = true
  state.answer = { ok: true, value: { protocol: 3, applied_now: true } }
  etc.set('/etc/crypto-policies/state/current', 'DEFAULT:NO-SHA1\n')
})

const FFGUI = JSON.stringify({ dns: { level: 'balanced', local_names: true }, crypto: { level: 'balanced', previous_policy: 'DEFAULT', ssh_applied: true, ssh_password_auth_disabled: false, ssh_skipped_reason: 'no key' } })

describe('system hardening', () => {
  it('reads Fedora Firewall GUI’s levels while its files are here, and nothing changes until they are taken over', async () => {
    etc.set('/etc/firewall-gui/hardening.json', FFGUI)
    const s = await hardening.status()
    expect(s).toMatchObject({ own: null, firewallGui: { dns: 'balanced', localNames: true, crypto: 'balanced', sshPasswordsOff: false, sshNote: 'no key', previousPolicy: 'DEFAULT' }, firewallGuiInstalled: false, policy: 'DEFAULT:NO-SHA1', unavailable: null })
    expect(await hardening.set({ what: 'dns', level: 'strict' })).toMatchObject({ ok: false, message: expect.stringContaining('take them over first') })
    expect(helper).toEqual([])
    expect(await hardening.adopt()).toEqual({ ok: true, value: null })
    expect(helper).toEqual([['adopt-firewall-gui']])
  })

  it('a level through the helper’s fixed verb, restored from the old one; strict DNS reverts by itself unless kept', async () => {
    etc.set('/etc/simple-manager/hardening.json', JSON.stringify({ dns: { level: 'balanced', local_names: true }, crypto: { level: 'off' }, adopted_from: 'firewall-gui' }))
    for (const bad of [{ what: 'dns', level: 'paranoid' }, { what: 'crypto' }, { what: 'local-names', on: 'yes' }, { what: 'rm' }, null]) expect(await hardening.set(bad)).toMatchObject({ ok: false })
    expect(await hardening.set({ what: 'dns', level: 'balanced' })).toEqual({ ok: true, value: null })
    expect(helper).toEqual([])
    const r = await hardening.set({ what: 'dns', level: 'strict' })
    expect(r).toMatchObject({ ok: true, value: { label: 'DNS protection: Strict', revertAt: Date.now() + 60_000 } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(helper).toEqual([['dns-level', 'strict'], ['dns-level', 'balanced']])
    const c = await hardening.set({ what: 'crypto', level: 'strict' })
    expect(c).toMatchObject({ ok: true, value: { revertAt: null, note: expect.stringContaining('restart') } })
    await changes.undo((c as { value: { id: string } }).value.id)
    await hardening.set({ what: 'local-names', on: false })
    expect(helper.slice(2)).toEqual([['crypto-level', 'strict'], ['crypto-level', 'off'], ['local-names', 'off']])
    // no crypto-policies (Debian, Ubuntu): the crypto level isn't offered, DNS still is
    etc.delete('/etc/crypto-policies/state/current')
    expect(await hardening.set({ what: 'crypto', level: 'basic' })).toMatchObject({ ok: false, message: hardening.NO_POLICIES })
    expect(helper).toHaveLength(5)
  })

  it('a copy that may only view system settings changes nothing; a closed password prompt is a cancel', async () => {
    state.privileged = false
    expect(await hardening.set({ what: 'dns', level: 'basic' })).toMatchObject({ ok: false, message: expect.stringContaining('AppImage') })
    expect(await hardening.adopt()).toMatchObject({ ok: false })
    state.privileged = true
    state.answer = { ok: false, cancelled: true, message: 'The password prompt was closed.' }
    expect(await hardening.set({ what: 'dns', level: 'basic' })).toMatchObject({ ok: false, cancelled: true })
    expect(await changes.list()).toEqual([])
  })
})
