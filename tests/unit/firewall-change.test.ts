import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The Firewall page's changes, in memory: nothing reaches firewalld, logind or the disk.
const files = new Map<string, string>()
const calls: [string, unknown][] = []
const WIFI = '1733dc8a-d35e-4fd6-95e4-c5d9a8c36348'
const CAFE = '2733dc8a-d35e-4fd6-95e4-c5d9a8c36348'
const PVPN = '3733dc8a-d35e-4fd6-95e4-c5d9a8c36348'
const state = { privileged: true, backend: 'firewalld', remote: 'no' as string | null, gone: new Set<string>() }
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
    if (method === 'firewall.summary') return { default_zone: 'public', zones: {}, connections: [{ name: 'Home Wi-Fi', type: '802-11-wireless', uuid: WIFI, device: 'wlp3s0', zone: 'home' }, { name: 'Cafe', type: '802-11-wireless', uuid: CAFE, device: '', zone: 'home' }] }
    if (method === 'firewall.default_zone') return { changed: true, partial: false, previous: 'public' }
    if (method === 'network.zone') return { changed: true, partial: false, previous: 'home' }
    if (method === 'dns.status')
      return {
        connections: [{ name: 'Home Wi-Fi', uuid: WIFI, device: 'wlp3s0', type: '802-11-wireless', ipv4: [], ipv6: [], ignore_auto: false, dot: '' }],
        saved: [
          { name: 'Cafe', uuid: CAFE, type: '802-11-wireless' },
          { name: 'Home Wi-Fi', uuid: WIFI, type: '802-11-wireless' },
          { name: 'pvpn-killswitch-ipv6', uuid: PVPN, type: 'dummy' }
        ],
        providers: [
          { id: 'automatic', label: 'Automatic', detail: '', ipv4: [], ipv6: [], name: '' },
          { id: 'quad9', label: 'Quad9 — blocks known-malicious domains', detail: '', ipv4: ['9.9.9.9'], ipv6: ['2620:fe::fe'], name: 'dns.quad9.net' }
        ]
      }
    if (method === 'network.dns') {
      if (state.gone.has((params as { uuid: string }).uuid)) throw new SidecarError('bad-request', 'NetworkManager has no such connection')
      return { changed: true, partial: false, previous: { ipv4: { servers: [], ignore_auto: false }, ipv6: { servers: [], ignore_auto: false }, dot: 'default' } }
    }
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
const dns = await import('../../src/main/dns')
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

  it('a network moved to another zone goes back after 60 s unless kept', async () => {
    for (const bad of [{ uuid: 'x', zone: 'public' }, { uuid: WIFI, zone: 'a;b' }, { uuid: WIFI }])
      expect(await firewall.networkZone(bad)).toMatchObject({ ok: false })
    // only a saved network
    expect(await firewall.networkZone({ uuid: '00000000-0000-0000-0000-000000000000', zone: 'public' })).toMatchObject({ ok: false, message: 'That network isn’t saved on this computer any more.' })
    expect(calls.filter(([m]) => m === 'network.zone')).toEqual([])
    const r = await firewall.networkZone({ uuid: WIFI, zone: 'public' })
    expect(r).toMatchObject({ ok: true, value: { label: 'Put “Home Wi-Fi” in zone “public”', title: 'Home Wi-Fi (wlp3s0)', revertAt: Date.now() + 60_000 } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls.filter(([m]) => m === 'network.zone')).toEqual([
      ['network.zone', { uuid: WIFI, zone: 'public' }],
      ['network.zone', { uuid: WIFI, zone: 'home' }]
    ])
    expect(await changes.list()).toEqual([])
  })

  it('a network that isn’t connected keeps its new zone: there is no connection to cut', async () => {
    expect(await firewall.networkZone({ uuid: CAFE, zone: 'public' })).toMatchObject({ ok: true, value: { title: 'Cafe', revertAt: null } })
  })

  it('a new default zone goes back after 60 s unless kept', async () => {
    expect(await firewall.defaultZone('a;b')).toMatchObject({ ok: false })
    expect(await firewall.defaultZone('drop')).toMatchObject({ ok: true, value: { label: 'Make “drop” the default zone', revertAt: Date.now() + 60_000 } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent().filter(([m]) => m === 'firewall.default_zone')).toEqual([
      ['firewall.default_zone', { zone: 'drop' }],
      ['firewall.default_zone', { zone: 'public' }]
    ])
    expect(await changes.list()).toEqual([])
  })

  it('one DNS preset for every saved network (never a VPN’s), only at the computer, back after 60 s unless kept', async () => {
    const dnsCalls = () => calls.filter(([m]) => m === 'network.dns')
    for (const bad of [{ provider: 'quad9' }, { provider: 'evil', always: false }, { provider: 3, always: false }])
      expect(await dns.setProvider(bad)).toMatchObject({ ok: false })
    state.remote = 'yes'
    expect(await dns.setProvider({ provider: 'quad9', always: true })).toMatchObject({ ok: false, message: expect.stringContaining('remote session') })
    expect(dnsCalls()).toEqual([])
    state.remote = 'no'
    const r = await dns.setProvider({ provider: 'quad9', always: true })
    expect(r).toMatchObject({ ok: true, value: { label: 'Use Quad9 for DNS on every saved network (2), always encrypted', revertAt: Date.now() + 60_000 } })
    const quad9 = { ipv4: { servers: ['9.9.9.9#dns.quad9.net'], ignore_auto: true }, ipv6: { servers: ['2620:fe::fe#dns.quad9.net'], ignore_auto: true }, dot: 'yes' }
    const own = { ipv4: { servers: [], ignore_auto: false }, ipv6: { servers: [], ignore_auto: false }, dot: 'default' }
    // Cafe was forgotten meanwhile: its revert has nothing to put back and doesn't stop the rest.
    state.gone.add(CAFE)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(dnsCalls()).toEqual([
      ['network.dns', { uuid: CAFE, ...quad9 }],
      ['network.dns', { uuid: WIFI, ...quad9 }],
      ['network.dns', { uuid: CAFE, ...own }],
      ['network.dns', { uuid: WIFI, ...own }]
    ])
    expect(dnsCalls().some(([, p]) => (p as { uuid: string }).uuid === PVPN)).toBe(false)
    expect(await changes.list()).toEqual([])
    state.gone.clear()
    // the networks' own again: nothing pinned, encryption as resolved decides
    await dns.setProvider({ provider: 'automatic', always: true })
    expect(dnsCalls().slice(-2)).toEqual([
      ['network.dns', { uuid: CAFE, ...own }],
      ['network.dns', { uuid: WIFI, ...own }]
    ])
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
