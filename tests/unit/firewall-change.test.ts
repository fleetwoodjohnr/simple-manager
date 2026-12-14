import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The Firewall page's changes, in memory: nothing reaches firewalld, logind or the disk.
const files = new Map<string, string>()
const calls: [string, unknown][] = []
const state = { privileged: true, backend: 'firewalld', remote: 'no' as string | null }
class SidecarError extends Error {
  constructor(public code: string, message: string) {
    super(message)
  }
}
vi.mock('../../src/main/sidecar', () => ({
  SidecarError,
  call: async (method: string, params: unknown) => {
    calls.push([method, params])
    if (method === 'firewall.change' || method === 'firewall.panic') return { changed: true, partial: false }
    throw new Error(method)
  }
}))
vi.mock('../../src/main/store', () => ({
  userFile: (n: string) => `/mem/${n}`,
  readJson: async (f: string, fallback: unknown) => (files.has(f) ? JSON.parse(files.get(f)!) : fallback),
  atomicWrite: async (f: string, d: string) => void files.set(f, d)
}))
vi.mock('../../src/main/activity', () => ({ record: () => undefined }))
vi.mock('../../src/main/helper', () => ({ runHelper: async () => null }))
vi.mock('../../src/main/exec', () => ({
  runTool: async (cmd: string, args: string[]) => (cmd === 'loginctl' && args.includes('Remote') && state.remote !== null ? { code: 0, stdout: `${state.remote}\n`, stderr: '' } : null)
}))
vi.mock('../../src/main/platform/detect', () => ({
  detect: async () => ({
    os: { family: 'linux' },
    firewall: { backend: state.backend, running: true },
    install: state.privileged ? { kind: 'rpm', privileged: true, reason: 'ok' } : { kind: 'appimage', privileged: false, reason: 'AppImage builds can only view system settings.' }
  })
}))

const firewall = await import('../../src/main/firewall')
const changes = await import('../../src/main/changes')
const sent = () => calls.filter(([m]) => m.startsWith('firewall.'))

beforeEach(() => {
  files.clear()
  calls.length = 0
  Object.assign(state, { privileged: true, backend: 'firewalld', remote: 'no' })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})
afterEach(() => vi.useRealTimers())

describe('firewall changes', () => {
  it('refuses anything but one service or port in one zone, before reaching firewalld', async () => {
    for (const bad of [null, { zone: 'public', op: 'add' }, { zone: 'public', op: 'add', service: 'ssh', port: '22/tcp' }, { zone: 'public;x', op: 'add', service: 'ssh' }, { zone: 'public', op: 'flush', service: 'ssh' }, { zone: 'public', op: 'add', service: '--all' }, { zone: 'public', op: 'add', port: '22' }, { zone: 'public', op: 'add', port: '22/icmp' }])
      expect(await firewall.change(bad)).toMatchObject({ ok: false, cancelled: false })
    state.privileged = false
    expect(await firewall.change({ zone: 'public', op: 'add', service: 'ssh' })).toEqual({ ok: false, cancelled: false, message: 'AppImage builds can only view system settings.' })
    state.privileged = true
    state.backend = 'ufw'
    expect(await firewall.change({ zone: 'public', op: 'add', service: 'ssh' })).toMatchObject({ ok: false })
    expect(sent()).toEqual([])
  })

  it('stopping a service reverts by itself unless kept; allowing one waits for Restore', async () => {
    const r = await firewall.change({ zone: 'public', op: 'remove', service: 'ssh' })
    expect(r).toMatchObject({ ok: true, value: { label: 'Stop allowing service “ssh” in “public”', revertAt: Date.now() + 60_000 } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent()).toEqual([
      ['firewall.change', { zone: 'public', op: 'remove', service: 'ssh' }],
      ['firewall.change', { zone: 'public', op: 'add', service: 'ssh' }]
    ])
    expect(await changes.list()).toEqual([])

    const a = await firewall.change({ zone: 'public', op: 'add', port: '8443/tcp' })
    const id = a.ok ? a.value!.id : ''
    expect(a).toMatchObject({ ok: true, value: { revertAt: null } })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sent()).toHaveLength(3)
    expect(await changes.undo(id)).toEqual({ ok: true, value: null })
    expect(sent().at(-1)).toEqual(['firewall.change', { zone: 'public', op: 'remove', port: '8443/tcp' }])
  })

  it('panic mode turns on only from a session at the computer, and off forgets it', async () => {
    for (const remote of ['yes', null]) {
      state.remote = remote
      expect(await firewall.panic(true)).toMatchObject({ ok: false, cancelled: false })
    }
    expect(sent()).toEqual([])
    state.remote = 'no'
    expect(await firewall.panic('yes')).toMatchObject({ ok: false })
    expect(await firewall.panic(true)).toMatchObject({ ok: true, value: { label: 'Turn on panic mode', revertAt: Date.now() + 60_000 } })
    expect(await changes.list()).toHaveLength(1)
    // Off is never refused for being remote: it only gives connections back
    state.remote = 'yes'
    expect(await firewall.panic(false)).toEqual({ ok: true, value: null })
    expect(await changes.list()).toEqual([])
    expect(sent()).toEqual([
      ['firewall.panic', { on: true }],
      ['firewall.panic', { on: false }]
    ])
  })
})
