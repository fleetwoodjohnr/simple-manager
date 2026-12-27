import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import metadata from '../../packaging/gnome-extension/metadata.json'
import { adopt, castTooOld, changeFromPage, DESKTOP_STUDIO, loginNotice, toCall, toOwner } from '../../src/main/desktop'
import { EXTENSION, formatStrv, parseStrv, shellFlag } from '../../src/main/shell-extension'

// GNOME's lists and the running shell, in memory
const gnome = vi.hoisted(() => ({ lists: {} as Record<string, string>, info: '' }))
vi.mock('../../src/main/exec', () => ({
  runTool: async (tool: string, args: string[]) => {
    if (tool === 'gnome-extensions') return { code: 0, stdout: gnome.info }
    const [op, , key, value] = args
    if (op === 'set') gnome.lists[key] = value
    return { code: 0, stdout: gnome.lists[key] ?? '@as []' }
  }
}))
vi.mock('../../src/main/platform/detect', () => ({ detect: async () => ({ os: { family: 'linux' }, desktop: { environment: 'GNOME' } }) }))
const asked = vi.hoisted(() => [] as [string, unknown][])
vi.mock('../../src/main/sidecar', () => ({ call: async (method: string, params: unknown) => (asked.push([method, params]), null) }))
vi.mock('../../src/main/activity', () => ({ record: () => {} }))

const base = { info: 'Name: Simple Manager\n  Version: 2\n  State: ACTIVE\n', enabled: [EXTENSION], disabled: [] as string[], allOff: false, studio: true, asked: true }

describe('who runs the desktop', () => {
  it('is us only when asked, on, loaded and Desktop Studio is off', () => {
    expect(toOwner(base)).toMatchObject({ running: 'manager', waiting: null })
    expect(toOwner({ ...base, enabled: [DESKTOP_STUDIO, EXTENSION] }).running).toBe('studio')
    expect(toOwner({ ...base, enabled: [DESKTOP_STUDIO, EXTENSION], disabled: [DESKTOP_STUDIO] }).running).toBe('manager')
    expect(toOwner({ ...base, studio: false, enabled: [DESKTOP_STUDIO, EXTENSION] }).running).toBe('manager')
    expect(toOwner({ ...base, asked: false }).running).toBe('none')
    expect(toOwner({ ...base, enabled: [] }).running).toBe('none')
  })

  it('waits for a new login while GNOME still runs the old extension, so Desktop Studio is not turned off for nothing', () => {
    expect(toOwner({ ...base, asked: false, info: 'Version: 1\nState: ACTIVE' }).waiting).toMatch(/Log out/)
    expect(toOwner({ ...base, asked: false, info: null }).waiting).toMatch(/Log out/)
    expect(toOwner({ ...base, asked: false, info: 'Version: 2\nState: ERROR' }).waiting).toMatch(/couldn’t start/)
    expect(toOwner({ ...base, allOff: true }).waiting).toMatch(/turned off/)
  })

  it('asks for a new login while GNOME runs the extension from before this update', () => {
    expect(toOwner(base)).toMatchObject({ running: 'manager', waiting: null, outdated: expect.stringMatching(/Log out and back in/) })
    for (let v = 2; v < metadata.version; v++) expect(toOwner({ ...base, info: `Version: ${v}\nState: ACTIVE` }).outdated).toMatch(/Log out/)
    expect(toOwner({ ...base, info: `Version: ${metadata.version}\nState: ACTIVE` }).outdated).toBeNull()
    expect(toOwner({ ...base, enabled: [] }).outdated).toBeNull() // switched off: nothing is waiting
    expect(toOwner({ ...base, info: 'Version: 1\nState: ACTIVE' }).outdated).toBeNull() // waiting says it
  })
})

describe('requests from the page', () => {
  it('passes only known operations with plain values', () => {
    expect(toCall({ op: 'set', id: 'tiling.enabled', value: true })?.[0]).toBe('desktop.set')
    expect(toCall({ op: 'preview', profile: 'preset-minimal' })).toEqual(['desktop.preview', { profile: 'preset-minimal' }, null])
    for (const bad of [null, {}, { op: 'prepare' }, { op: 'set', id: 'x', value: { a: 1 } }, { op: 'set', id: 'x', value: NaN }, { op: 'save', name: 'x'.repeat(81) }]) expect(toCall(bad)).toBeNull()
  })

  it('passes a look with two real colors only', () => {
    const look = { op: 'look', color: '#2A2344', accent: '#2ce5ee', wallpaper: true, windows: false }
    expect(toCall(look)?.slice(0, 2)).toEqual(['desktop.look', { color: '#2A2344', accent: '#2ce5ee', wallpaper: true, windows: false }])
    for (const bad of [{ color: 'red' }, { accent: '#2ce5ee;' }, { wallpaper: 1 }, { windows: undefined }]) expect(toCall({ ...look, ...bad })).toBeNull()
  })

  it('passes an icon look of known fields and plain values only', () => {
    expect(toCall({ op: 'icon-style', changes: { material: 'liquid', tint: '#F9F06B', opacity: 0.4 } })).toEqual([
      'icons.style_set', { changes: { material: 'liquid', tint: '#F9F06B', opacity: 0.4 } }, 'Changed how desktop icons look'
    ])
    expect(toCall({ op: 'icon-style', changes: { size: 'large', theme: '' } })?.[0]).toBe('icons.style_set')
    expect(toCall({ op: 'icon-style', changes: { spacing: 'much-closer' } })?.[1]).toEqual({ changes: { spacing: 'much-closer' } })
    expect(toCall({ op: 'icon-style', changes: { spacing: 'none' } })).toBeNull()
    for (const changes of [{}, [], null, { material: 'glass' }, { tint: 'red' }, { opacity: 2 }, { opacity: '0.4' }, { command: 'x' }, { theme: 'x'.repeat(201) }])
      expect(toCall({ op: 'icon-style', changes })).toBeNull()
    // only its own fields go on, never inherited ones
    expect(toCall({ op: 'icon-style', changes: { material: 'solid', __proto__: { tint: '#000000' } } })?.[1]).toEqual({ changes: { material: 'solid' } })
  })
})

// Linux paths and GNOME's lists: not run where the paths aren't
describe.skipIf(process.platform === 'win32')('handing the desktop over and back', () => {
  let dir = ''
  const enabled = () => parseStrv(gnome.lists['enabled-extensions'] ?? '')
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'sm-desktop-'))
    for (const uuid of [EXTENSION, DESKTOP_STUDIO]) {
      mkdirSync(path.join(dir, 'data', 'gnome-shell', 'extensions', uuid), { recursive: true })
      writeFileSync(path.join(dir, 'data', 'gnome-shell', 'extensions', uuid, 'metadata.json'), '{}')
    }
    vi.stubEnv('XDG_CONFIG_HOME', path.join(dir, 'config'))
    vi.stubEnv('XDG_DATA_HOME', path.join(dir, 'home-data'))
    vi.stubEnv('XDG_DATA_DIRS', path.join(dir, 'data'))
    gnome.info = 'Version: 2\nState: ACTIVE'
    gnome.lists = { 'enabled-extensions': formatStrv(['other@x', DESKTOP_STUDIO, EXTENSION]) }
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  it('turns Desktop Studio’s extension off and ours on, and puts it back', async () => {
    expect(await adopt(true)).toEqual({ ok: true, problems: [] })
    expect(enabled()).toEqual(['other@x', EXTENSION])
    expect(existsSync(shellFlag('desktop'))).toBe(true)
    expect(existsSync(shellFlag('no-shield'))).toBe(false)
    expect(await adopt(false)).toEqual({ ok: true, problems: [] })
    expect(enabled()).toEqual(['other@x', EXTENSION, DESKTOP_STUDIO])
    expect(existsSync(shellFlag('desktop'))).toBe(false)
  })

  it('keeps the shield off if it was, and Desktop Studio off if it was', async () => {
    gnome.lists = { 'enabled-extensions': formatStrv(['other@x']) }
    await adopt(true)
    expect(existsSync(shellFlag('no-shield'))).toBe(true)
    await adopt(false)
    expect(enabled()).toEqual(['other@x'])
    expect(existsSync(shellFlag('no-shield'))).toBe(false)
  })

  it('keeps a look at once while a login is due, and tells once for each update', async () => {
    gnome.info = `Version: ${metadata.version}\nState: ACTIVE`
    asked.length = 0
    expect(await changeFromPage({ op: 'preview', profile: 'preset-island' })).toEqual({ ok: true, problems: [] })
    expect(asked.map(([m]) => m)).toEqual(['desktop.preview'])
    const told: string[] = []
    const file = path.join(dir, 'state', 'login-notice')
    await loginNotice(file, (t) => told.push(t))
    expect(told).toEqual([])

    gnome.info = `Version: ${metadata.version - 1}\nState: ACTIVE`
    asked.length = 0
    expect(await changeFromPage({ op: 'preview', profile: 'preset-island' })).toEqual({ ok: true, problems: [], nextLogin: true })
    expect(await changeFromPage({ op: 'draft', mode: 'try', changes: [{ id: 'a', before: 1, value: 2 }] })).toMatchObject({ nextLogin: true })
    expect(await changeFromPage({ op: 'set', id: 'windows.corner_radius', value: 3 })).toEqual({ ok: true, problems: [] })
    expect(asked.map(([m, p]) => `${m} ${(p as { mode?: string }).mode ?? ''}`.trim())).toEqual(['desktop.preview', 'desktop.keep', 'desktop.draft apply', 'desktop.set'])
    await loginNotice(file, (t) => told.push(t))
    await loginNotice(file, (t) => told.push(t))
    expect(told).toHaveLength(1)
  })

  it('changes nothing while GNOME still runs the old extension', async () => {
    gnome.info = 'Version: 1\nState: ACTIVE'
    expect(await adopt(true)).toMatchObject({ ok: false })
    expect(enabled()).toContain(DESKTOP_STUDIO)
    expect(existsSync(shellFlag('desktop'))).toBe(false)
  })
})

describe('keyboard shortcut requests', () => {
  it('names the schema and key, and never says a clash may be replaced unless told', () => {
    expect(toCall({ op: 'shortcut', schema: 'org.gnome.desktop.wm.keybindings', key: 'close', accelerator: '<Super>q' })).toEqual([
      'desktop.shortcut.set',
      { schema: 'org.gnome.desktop.wm.keybindings', key: 'close', accelerator: '<Super>q', replace: false },
      'Changed a keyboard shortcut'
    ])
    expect(toCall({ op: 'shortcut', schema: 's', key: 'k', accelerator: '', replace: true })?.[1]).toMatchObject({ replace: true })
    expect(toCall({ op: 'shortcut', schema: 's', key: 'k', accelerator: '', replace: 'yes' })?.[1]).toMatchObject({ replace: false })
    expect(toCall({ op: 'command', name: 'Files', command: 'nautilus', binding: '' })?.[1]).toEqual({ name: 'Files', command: 'nautilus', binding: '', path: null, replace: false })
  })
  it('refuses what is not text, or too long', () => {
    expect(toCall({ op: 'shortcut', schema: 's', key: 'k', accelerator: 5 })).toBeNull()
    expect(toCall({ op: 'command', name: 'x', command: 'y'.repeat(501), binding: '' })).toBeNull()
    expect(toCall({ op: 'command-remove', path: {} })).toBeNull()
    expect(toCall({ op: 'shortcut-reset', schema: 's' })).toBeNull()
  })
})

it('casting: a version without the service isn’t installed', () => {
  expect(['0.99.0', '0.99.0-3.fc45', '0.100.1', '1.0', '1.0~rc1'].map(castTooOld)).toEqual([false, false, false, false, false])
  expect(['0.96.0-1', '0.90.5', ''].map(castTooOld)).toEqual([true, true, true])
})
