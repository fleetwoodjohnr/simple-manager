import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// A throwaway home only; nothing else of the app runs.
const env = vi.hoisted(() => ({ home: '' }))
vi.mock('electron', () => ({ app: { getPath: () => path.join(env.home, 'Desktop') }, shell: { trashItem: vi.fn() } }))
vi.mock('../../src/main/activity', () => ({ record: () => undefined }))
vi.mock('../../src/main/apps', () => ({ inventory: async () => ({ ok: true, value: { apps: [] } }) }))
vi.mock('../../src/main/changes', () => ({ awaitingKeep: () => false }))
vi.mock('../../src/main/desktop', () => ({ adopt: vi.fn(), DESKTOP_STUDIO: 'desktop-studio@jrf.local' }))
vi.mock('../../src/main/desktop-services', () => ({ status: async () => [], parseShow: () => new Map() }))
vi.mock('../../src/main/exec', () => ({ runTool: async () => null }))
vi.mock('../../src/main/hardening', () => ({ status: async () => ({ firewallGui: null, firewallGuiInstalled: false }) }))
vi.mock('../../src/main/sidecar', () => ({ call: vi.fn(), restart: vi.fn() }))
vi.mock('../../src/main/store', () => ({ atomicWrite: (f: string, t: string) => writeFileSync(f, t) }))
vi.mock('../../src/main/widget-migration', () => ({ manager: 'simple-manager-widgets', legacy: 'desktop-studiod', forget: vi.fn() }))

const r = await import('../../src/main/replaced')

describe.skipIf(process.platform === 'win32')('Desktop Studio’s leftovers', () => {
  let config: string, data: string
  beforeEach(() => {
    env.home = mkdtempSync(path.join(os.tmpdir(), 'sm-replaced-'))
    vi.spyOn(os, 'homedir').mockReturnValue(env.home)
    config = path.join(env.home, '.config')
    data = path.join(env.home, '.local/share')
    vi.stubEnv('XDG_CONFIG_HOME', config)
    vi.stubEnv('XDG_DATA_HOME', data)
    mkdirSync(path.join(config, 'desktop-studio/profiles'), { recursive: true })
    mkdirSync(path.join(data, 'desktop-studio/state'), { recursive: true })
    mkdirSync(path.join(data, 'desktop-studio/clive-venv/lib'), { recursive: true })
    writeFileSync(path.join(config, 'desktop-studio/config.json'), '{"version":5}')
    writeFileSync(path.join(config, 'desktop-studio/clive.json'), '{}')
    writeFileSync(path.join(config, 'desktop-studio/profiles/work.json'), '{}')
    writeFileSync(path.join(data, 'desktop-studio/state/system.json'), '{}')
    writeFileSync(path.join(data, 'desktop-studio/state/system.json.tmp-123'), '')
    writeFileSync(path.join(data, 'desktop-studio/todos.json'), '[]')
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    rmSync(env.home, { recursive: true, force: true })
  })

  it('copies only what Simple Manager reads, all at once, and leaves the original', async () => {
    const own = path.join(config, 'simple-manager-desktop')
    await r.copyFolder(path.join(config, 'desktop-studio'), own, ['config.json', 'desktop.json', 'profiles'])
    expect(readdirSync(own).sort()).toEqual(['config.json', 'profiles'])
    expect(readFileSync(path.join(own, 'profiles/work.json'), 'utf8')).toBe('{}')
    expect(statSync(own).mode & 0o077).toBe(0)
    expect(existsSync(path.join(config, 'desktop-studio/config.json'))).toBe(true)
    const ownData = path.join(data, 'simple-manager-desktop')
    await r.copyFolder(path.join(data, 'desktop-studio'), ownData, ['state', 'todos.json', 'reminders.json'])
    expect(readdirSync(path.join(ownData, 'state'))).toEqual(['system.json'])
    // a second run changes nothing
    writeFileSync(path.join(config, 'desktop-studio/config.json'), '{"version":5,"changed":true}')
    await r.copyFolder(path.join(config, 'desktop-studio'), own, ['config.json'])
    expect(readFileSync(path.join(own, 'config.json'), 'utf8')).toBe('{"version":5}')
  })

  it('copies nothing at all when it finds a link, and starts over cleanly after an interruption', async () => {
    symlinkSync('/etc/passwd', path.join(config, 'desktop-studio/profiles/evil.json'))
    const own = path.join(config, 'simple-manager-desktop')
    mkdirSync(path.join(config, '.simple-manager-desktop.moving-old'))
    await expect(r.copyFolder(path.join(config, 'desktop-studio'), own, ['config.json', 'profiles'])).rejects.toThrow('link')
    expect(existsSync(own)).toBe(false)
    expect(readdirSync(config).filter((n) => n.includes('moving'))).toEqual([])
  })

  it('points the desktop-icon style at the copy', async () => {
    mkdirSync(path.join(config, 'gtk-4.0'))
    const css = path.join(config, 'gtk-4.0/gtk.css')
    const old = `@import url("file://${config}/desktop-studio/desktop-icons.css");`
    writeFileSync(css, `/* mine */\n/* Desktop Forge desktop-icon styles: begin */\n${old}\n/* Desktop Forge desktop-icon styles: end */\n/* after */\n`)
    await r.moveIconStyle()
    expect(readFileSync(css, 'utf8')).toBe(`/* mine */\n/* Desktop Forge desktop-icon styles: begin */\n@import url("file://${config}/simple-manager-desktop/desktop-icons.css");\n/* Desktop Forge desktop-icon styles: end */\n/* after */\n`)
  })

  it('lists its folders and only the ~/.local/bin links that point into its folder', async () => {
    const bin = path.join(env.home, '.local/bin')
    mkdirSync(bin, { recursive: true })
    mkdirSync(path.join(data, 'desktop-studio/bin'))
    symlinkSync(path.join(data, 'desktop-studio/bin/desktop-studio'), path.join(bin, 'desktop-studio'))
    symlinkSync('/usr/bin/true', path.join(bin, 'desktop-studio-mine'))
    writeFileSync(path.join(bin, 'desktop-studiod-notes'), '')
    const found = await r.studioLeftovers()
    expect(found).toContain(path.join(data, 'desktop-studio'))
    expect(found).toContain(path.join(config, 'desktop-studio'))
    expect(found).toContain(path.join(bin, 'desktop-studio'))
    expect(found).not.toContain(path.join(bin, 'desktop-studio-mine'))
    expect(found).not.toContain(path.join(bin, 'desktop-studiod-notes'))
  })
})
