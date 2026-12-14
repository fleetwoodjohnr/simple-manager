import { beforeEach, describe, expect, it, vi } from 'vitest'

// GNOME's settings and the portal's answers, in memory: nothing reaches the real desktop.
const files = new Map<string, string>()
const gs = new Map<string, string>()
const env = { desktop: 'GNOME' as string | null }
vi.mock('../../src/main/sidecar', () => ({
  SidecarError: Error,
  call: async (method: string) => {
    if (method === 'privacy.permissions') return { camera: { 'org.example.Video': ['yes'], 'org.example.Chat': ['no'] }, microphone: {}, location: { '': ['NONE', '0'], 'org.example.Maps': ['EXACT', '1700000000'] }, background: null }
    throw new Error(method)
  }
}))
vi.mock('../../src/main/store', () => ({
  userFile: (n: string) => `/mem/${n}`,
  readJson: async (f: string, fallback: unknown) => (files.has(f) ? JSON.parse(files.get(f)!) : fallback),
  atomicWrite: async (f: string, d: string) => void files.set(f, d)
}))
vi.mock('../../src/main/activity', () => ({ record: () => {} }))
vi.mock('../../src/main/exec', () => ({
  runTool: async (name: string, args: string[]) => {
    if (name === 'gsettings' && args[0] === 'get') return gs.has(`${args[1]} ${args[2]}`) ? { code: 0, stdout: `${gs.get(`${args[1]} ${args[2]}`)}\n`, stderr: '' } : { code: 1, stdout: '', stderr: 'No such schema' }
    if (name === 'gsettings' && args[0] === 'set') return (gs.set(`${args[1]} ${args[2]}`, args[3]), { code: 0, stdout: '', stderr: '' })
    if (name === 'abrt-auto-reporting') return { code: 0, stdout: 'disabled\n', stderr: '' }
    if (name === 'systemctl') return { code: 3, stdout: 'inactive\n', stderr: '' }
    return null
  }
}))
vi.mock('../../src/main/platform/detect', () => ({ detect: async () => ({ os: { family: 'linux' }, desktop: { environment: env.desktop }, install: { privileged: false, reason: 'AppImage' } }) }))

const privacy = await import('../../src/main/privacy')
const changes = await import('../../src/main/changes')

beforeEach(() => {
  files.clear()
  gs.clear()
  env.desktop = 'GNOME'
  for (const [k, v] of Object.entries({ 'disable-camera': 'false', 'disable-microphone': 'true', 'remember-recent-files': 'true', 'remember-app-usage': 'true', 'report-technical-problems': 'true' })) gs.set(`org.gnome.desktop.privacy ${k}`, v)
  gs.set('org.gnome.system.location enabled', 'false')
})

describe('privacy', () => {
  it('reads GNOME’s switches the right way round, and the portal’s answers', async () => {
    const s = await privacy.status()
    expect(s.switches).toEqual({ camera: true, microphone: false, location: false, 'recent-files': true, 'app-usage': true })
    expect(s.apps).toEqual({
      camera: [
        { app: 'org.example.Chat', allowed: false },
        { app: 'org.example.Video', allowed: true }
      ],
      microphone: [],
      location: [
        { app: '', allowed: false },
        { app: 'org.example.Maps', allowed: true }
      ],
      background: null
    })
    expect(s.reports).toEqual({ gnome: true, abrt: false })
    expect(s.discovery?.avahi).toBe(false)
    expect(s.unavailable).toBeNull()
  })

  it('turns a switch off, from any copy (your own setting), and restores it', async () => {
    for (const bad of [{ name: 'evil', on: false }, { name: 'camera' }, null]) expect(await privacy.set(bad)).toMatchObject({ ok: false })
    const r = await privacy.set({ name: 'camera', on: false })
    expect(r).toMatchObject({ ok: true, value: { label: 'Turn off the camera for apps', revertAt: null } })
    expect(gs.get('org.gnome.desktop.privacy disable-camera')).toBe('true')
    expect(await privacy.set({ name: 'camera', on: false })).toEqual({ ok: true, value: null })
    const id = (r as { value: { id: string } }).value.id
    expect(await changes.undo(id)).toMatchObject({ ok: true })
    expect(gs.get('org.gnome.desktop.privacy disable-camera')).toBe('false')
    // location is the other way round
    await privacy.set({ name: 'location', on: true })
    expect(gs.get('org.gnome.system.location enabled')).toBe('true')
  })

  it('leaves other desktops alone, and a setting it couldn’t read', async () => {
    gs.delete('org.gnome.desktop.privacy remember-app-usage')
    expect(await privacy.set({ name: 'app-usage', on: false })).toMatchObject({ ok: false, message: expect.stringContaining('couldn’t be read') })
    env.desktop = 'KDE'
    expect((await privacy.status()).switches).toBeNull()
    expect(await privacy.set({ name: 'camera', on: false })).toMatchObject({ ok: false })
    expect(gs.get('org.gnome.desktop.privacy disable-camera')).toBe('false')
  })
})
