import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Throwaway folders only; ClamAV and the last scan are stood in for.
const env = vi.hoisted(() => ({ home: '', alerts: [] as { file: string; name: string; kind: string }[], flagged: true, dropped: [] as string[], busy: false }))
vi.mock('electron', () => ({ app: { getPath: () => env.home } }))
vi.mock('../../src/main/activity', () => ({ record: () => undefined }))
vi.mock('../../src/main/exec', () => ({ cleanEnv: () => ({}) }))
vi.mock('../../src/main/malware', () => ({
  status: () => ({ finished: 1, alerts: env.alerts }),
  busy: () => env.busy,
  dropAlert: (f: string) => env.dropped.push(f),
  scanner: () => '/usr/bin/clamscan',
  engine: async () => ({ version: '1.4.7', definitions: '28189', built: 1, unavailable: null, updates: null })
}))
vi.mock('../../src/main/clamav', () => ({
  ClamReport: class {
    constructor(public scope: string, public engine: unknown, public targets: string[]) {}
  },
  launchClam: (_exe: string, _env: unknown, report: { targets: string[] }) => ({
    finished: Promise.resolve({ phase: 'completed', reported: env.flagged ? 1 : 0, alerts: env.flagged ? [{ file: report.targets[0], name: 'Test.Harmless', kind: 'signature' }] : [] })
  })
}))

const q = await import('../../src/main/quarantine')

describe.skipIf(process.platform === 'win32')('quarantine', () => {
  let file: string
  beforeEach(() => {
    env.home = mkdtempSync(path.join(os.tmpdir(), 'sm-quarantine-'))
    delete process.env.XDG_DATA_HOME
    mkdirSync(path.join(env.home, 'Downloads'))
    file = path.join(env.home, 'Downloads', 'flagged.exe')
    writeFileSync(file, 'simple test')
    chmodSync(file, 0o755)
    env.alerts = [{ file, name: 'Test.Harmless', kind: 'signature' }]
    env.flagged = true
    env.dropped = []
    env.busy = false
  })
  afterEach(() => rmSync(env.home, { recursive: true, force: true }))

  it('only a file the last scan flagged, and only if ClamAV flags it again', async () => {
    expect(await q.add('/etc/passwd')).toMatchObject({ ok: false })
    expect(await q.add({ file })).toMatchObject({ ok: false })
    env.busy = true
    expect(await q.add(file)).toMatchObject({ ok: false, message: expect.stringContaining('scan in progress') })
    env.busy = false
    env.flagged = false
    expect(await q.add(file)).toMatchObject({ ok: false, message: expect.stringContaining('didn’t flag it this time') })
    expect(existsSync(file)).toBe(true)
  })

  it('never a link or a file with other names', async () => {
    const real = path.join(env.home, 'real')
    writeFileSync(real, 'simple test')
    const link = path.join(env.home, 'Downloads', 'link.exe')
    symlinkSync(real, link)
    env.alerts = [{ file: link, name: 'x', kind: 'signature' }]
    expect(await q.add(link)).toMatchObject({ ok: false, message: expect.stringContaining('regular file') })
    linkSync(file, path.join(env.home, 'second-name'))
    env.alerts = [{ file, name: 'x', kind: 'signature' }]
    expect(await q.add(file)).toMatchObject({ ok: false, message: expect.stringContaining('hard links') })
    expect(existsSync(real) && existsSync(file)).toBe(true)
  })

  it('moved where it cannot run, listed, restored as it was', async () => {
    const r = await q.add(file)
    expect(r).toMatchObject({ ok: true, value: { original: path.join(realpathSync(path.dirname(file)), 'flagged.exe'), detection: 'Test.Harmless', mode: 0o755, size: 11 } })
    if (!r.ok) return
    expect(existsSync(file)).toBe(false)
    const held = path.join(env.home, '.local/share/simple-manager/quarantine', r.value.id)
    expect(statSync(held).mode & 0o777).toBe(0o400)
    expect(statSync(path.dirname(held)).mode & 0o777).toBe(0o700)
    expect(env.dropped).toEqual([file])
    expect((await q.list()).map((i) => i.id)).toEqual([r.value.id])
    // Something took its place: not restored over it
    writeFileSync(file, 'new file')
    expect(await q.restore(r.value.id)).toMatchObject({ ok: false, message: expect.stringContaining('in its place') })
    expect(readFileSync(file, 'utf8')).toBe('new file')
    // The held copy changed: not restored
    rmSync(file)
    chmodSync(held, 0o600)
    writeFileSync(held, 'tampered')
    expect(await q.restore(r.value.id)).toMatchObject({ ok: false, message: expect.stringContaining('changed') })
    writeFileSync(held, 'simple test')
    expect(await q.restore(r.value.id)).toEqual({ ok: true, value: null })
    expect(readFileSync(file, 'utf8')).toBe('simple test')
    expect(statSync(file).mode & 0o777).toBe(0o755)
    expect(await q.list()).toEqual([])
  })

  it('deleted for good', async () => {
    const r = await q.add(file)
    if (!r.ok) throw new Error(r.message)
    expect(await q.remove('../../etc')).toMatchObject({ ok: false })
    expect(await q.remove(r.value.id)).toEqual({ ok: true, value: null })
    expect(existsSync(path.join(env.home, '.local/share/simple-manager/quarantine', r.value.id))).toBe(false)
    expect(await q.list()).toEqual([])
  })
})
