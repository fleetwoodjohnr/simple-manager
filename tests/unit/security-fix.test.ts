import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Everything the Security Center's fixes go through, in memory: nothing reaches firewalld, GNOME or the disk.
const files = new Map<string, string>()
const calls: [string, unknown][] = []
const log: string[] = []
const state = { privileged: true }
class SidecarError extends Error {
  constructor(public code: string, message: string) {
    super(message)
  }
}
vi.mock('../../src/main/sidecar', () => ({
  SidecarError,
  call: async (method: string, params: unknown) => {
    calls.push([method, params])
    if (method === 'security.firewall') return { findings: [{ id: 'wide-open:public', severity: 'warning', title: 'Ports 1025–65535 are open in “public”', detail: 'd' }, { id: 'sshd-reachable', severity: 'warning', title: 'SSH', detail: 'd' }], unread: [] }
    // Only the TCP range was open: undo must open only that again
    if (method === 'security.fix') return { changed: true, partial: false, ports: ['1025-65535/tcp', '../etc'] }
    if (method === 'security.undo') return { changed: true, partial: false }
    throw new Error(method)
  }
}))
vi.mock('../../src/main/store', () => ({
  userFile: (n: string) => `/mem/${n}`,
  readJson: async (f: string, fallback: unknown) => (files.has(f) ? JSON.parse(files.get(f)!) : fallback),
  atomicWrite: async (f: string, d: string) => void files.set(f, d)
}))
vi.mock('../../src/main/activity', () => ({ record: (_m: string, action: string, outcome: string, detail?: string) => void log.push(`${action} | ${outcome} | ${detail ?? ''}`) }))
vi.mock('../../src/main/exec', () => ({ runTool: async () => null, run: async () => null, scanner: () => null }))
vi.mock('../../src/main/platform/detect', () => ({
  detect: async () => ({
    os: { family: 'linux', immutable: false },
    desktop: { environment: null },
    packageManagers: [],
    firewall: { backend: 'firewalld', running: true },
    security: { selinux: 'enforcing', apparmor: null, secureBoot: true },
    install: state.privileged ? { kind: 'rpm', privileged: true, reason: 'ok' } : { kind: 'appimage', privileged: false, reason: 'AppImage builds can only view system settings.' }
  })
}))

const security = await import('../../src/main/security')
const changes = await import('../../src/main/changes')

beforeEach(() => {
  files.clear()
  calls.length = 0
  log.length = 0
  state.privileged = true
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})
afterEach(() => vi.useRealTimers())

const fixes = () => calls.filter(([m]) => m === 'security.fix' || m === 'security.undo')

describe('security center fixes', () => {
  it('a fix that could cut a connection reverts by itself unless kept', async () => {
    const r = await security.fix('wide-open:public')
    expect(r.ok && r.value).toMatchObject({ key: 'wide-open:public', label: 'Close ports 1025–65535', revertAt: Date.now() + 60_000 })
    expect(fixes()).toEqual([['security.fix', { key: 'wide-open:public' }]])
    expect((await security.report()).changes.map((c) => c.revertAt)).toEqual([Date.now() + 60_000])
    await vi.advanceTimersByTimeAsync(59_000)
    expect(fixes()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(fixes()).toEqual([['security.fix', { key: 'wide-open:public' }], ['security.undo', { key: 'wide-open:public', ports: ['1025-65535/tcp'] }]])
    expect((await security.report()).changes).toEqual([])
    expect(log.at(-1)).toMatch(/^Undo: Close ports 1025–65535 \| ok \| .*not kept in time, so it was reverted\.$/)
  })

  it('not kept when Simple Manager quits: reverted before it quits', async () => {
    await security.fix('wide-open:public')
    expect(changes.awaitingKeep()).toBe(true)
    await changes.revertWaiting()
    expect(fixes().map(([m]) => m)).toEqual(['security.fix', 'security.undo'])
    expect(log.at(-1)).toMatch(/not kept before Simple Manager quit, so it was reverted\.$/)
    expect(changes.awaitingKeep()).toBe(false)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fixes()).toHaveLength(2) // the timer was cleared too
  })

  it('not kept when it crashed: the next start reverts it, once; a kept change and older records stay', async () => {
    const kept = await security.fix('wide-open:public')
    await changes.keep(kept.ok ? kept.value!.id : '')
    await security.fix('wide-open:public')
    // a record from before 0.10, with its revert time but no pending mark (kept ones looked like this): left alone
    const old = { id: 'old', key: 'k', title: 't', label: 'l', at: 1, revertAt: 60_001, undo: { kind: 'panic' } }
    files.set('/mem/security-changes.json', JSON.stringify([...JSON.parse(files.get('/mem/security-changes.json')!), old]))
    vi.resetModules() // a new process: no timers
    const next = await import('../../src/main/changes')
    await next.revertLeftOver()
    expect(fixes().map(([m]) => m)).toEqual(['security.fix', 'security.fix', 'security.undo'])
    expect(calls.some(([m]) => m === 'firewall.panic')).toBe(false)
    expect(log.at(-1)).toMatch(/not kept before Simple Manager last closed, so it was reverted\.$/)
    expect((await next.list()).map((c) => c.id)).toEqual([kept.ok ? kept.value!.id : '', 'old'])
    await next.revertLeftOver()
    expect(fixes()).toHaveLength(3)
  })

  it('kept: no revert, and it stays listed for Restore', async () => {
    const r = await security.fix('wide-open:public')
    const id = r.ok ? r.value!.id : ''
    await changes.keep(id)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fixes()).toHaveLength(1)
    expect((await security.report()).changes).toMatchObject([{ id, revertAt: null }])
    expect(await changes.undo(id)).toEqual({ ok: true, value: null })
    expect(fixes().at(-1)).toEqual(['security.undo', { key: 'wide-open:public', ports: ['1025-65535/tcp'] }])
    expect((await security.report()).changes).toEqual([])
  })

  it('refuses what this copy may not change, and findings without a fix', async () => {
    expect(await security.fix('sshd-reachable')).toMatchObject({ ok: false, message: 'This finding is no longer found, or has no fix here.' })
    expect(await security.fix('wide-open:elsewhere')).toMatchObject({ ok: false })
    const r = await security.fix('wide-open:public')
    state.privileged = false
    const f = (await security.report()).findings.find((x) => x.key === 'wide-open:public')!
    expect(f.fix).toMatchObject({ label: 'Close ports 1025–65535', unavailable: 'AppImage builds can only view system settings.' })
    expect(await security.fix('wide-open:public')).toEqual({ ok: false, cancelled: false, message: 'AppImage builds can only view system settings.' })
    // an automatic revert that can't run leaves the change (the more closed state) listed for later
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fixes()).toEqual([['security.fix', { key: 'wide-open:public' }]])
    expect((await security.report()).changes).toMatchObject([{ id: r.ok ? r.value!.id : '', revertAt: null }])
    expect(log.at(-1)).toMatch(/^Undo: Close ports 1025–65535 \| failed \| Not kept in time, but reverting it failed: AppImage/)
  })

  it('ignores a tampered record of changes', async () => {
    files.set('/mem/security-changes.json', JSON.stringify([{ id: 'x', key: 'k', title: 't', label: 'l', at: 1, revertAt: null, undo: { kind: 'gsettings', name: 'idle-delay', value: "0; rm -rf /" } }, { id: 'y', key: 'k', title: 't', label: 'l', at: 1, revertAt: null, undo: { kind: 'shell', cmd: 'x' } }, { id: 'z', key: 'k', title: 't', label: 'l', at: 1, revertAt: null, undo: { kind: 'firewall', key: 'wide-open:public', ports: ['22/tcp'] } }]))
    expect((await security.report()).changes).toEqual([])
  })

  it('has a fix only where there is advice for the finding', () => {
    for (const k of Object.keys(security.FIXES)) expect(security.ADVICE[k], k).toBeDefined()
  })
})
