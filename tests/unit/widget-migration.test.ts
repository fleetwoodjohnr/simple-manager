import os from 'node:os'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { previous, switchWidgets, legacy, manager } from '../../src/main/widget-migration'
import type { DesktopService } from '../../src/shared/ipc-types'

let home: string
vi.mock('electron', () => ({ app: { getPath: () => home } }))
const tool = vi.hoisted(() => vi.fn())
vi.mock('../../src/main/exec', () => ({ runTool: tool }))
let old: DesktopService, ours: DesktopService
const list = async () => [ours, old]
const config = () => path.join(home, '.config', 'desktop-studio', 'config.json')
beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'sm-widget-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  vi.stubEnv('XDG_DATA_HOME', '')
  vi.stubEnv('XDG_CONFIG_HOME', '')
  await fs.mkdir(path.dirname(config()), { recursive: true })
  await fs.writeFile(config(), '{"version":5}')
  old = { id: legacy, installed: true, enabled: true, state: 'running', name: 'old', about: '' }
  ours = { ...old, id: manager, state: 'stopped', enabled: false }
  tool.mockReset().mockImplementation(async (_name, args) => {
    const service = args[3] === manager + '.service' ? ours : old
    const action = args[1]
    if (action === 'enable' || action === 'disable') service.enabled = action === 'enable'
    else service.state = action === 'start' ? 'running' : 'stopped'
    return { code: 0 }
  })
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await fs.rm(home, { recursive: true, force: true })
})
it('backs up, switches once, and restores ownership while preserving subsequent edits', async () => {
  await switchWidgets(true, list)
  await switchWidgets(true, list)
  expect(tool.mock.calls.map((c) => c[1][1])).toEqual(['disable', 'stop', 'enable', 'start'])
  const p = await previous()
  expect(p?.state).toBe('active')
  expect(await fs.readFile(path.join(home, p!.backup, 'config.json'), 'utf8')).toBe('{"version":5}')
  await fs.writeFile(config(), '{"version":5,"widgets":[]}')
  await switchWidgets(false, list)
  await switchWidgets(false, list)
  expect(old.state).toBe('running')
  expect(old.enabled).toBe(true)
  expect(ours.state).toBe('stopped')
  expect(ours.enabled).toBe(false)
  expect(await previous()).toBeNull()
  expect(await fs.readFile(config(), 'utf8')).toContain('widgets')
})
it('recovers a failed start and retains a retry record if recovery is interrupted', async () => {
  const run = tool.getMockImplementation()!
  tool.mockImplementation(async (name, args) => (args[3] === manager + '.service' && ['start', 'stop'].includes(args[1]) ? { code: 1 } : run(name, args)))
  await expect(switchWidgets(true, list)).rejects.toThrow(/interrupted/)
  expect((await previous())?.state).toBe('started')
  tool.mockImplementation(run)
  await switchWidgets(false, list)
  expect(old.state).toBe('running')
  expect(old.enabled).toBe(true)
  expect(await previous()).toBeNull()
})
it('automatically rolls back on startup failure', async () => {
  const run = tool.getMockImplementation()!
  tool.mockImplementation(async (name, args) => (args[3] === manager + '.service' && args[1] === 'start' ? { code: 1 } : run(name, args)))
  await expect(switchWidgets(true, list)).rejects.toThrow(/start/)
  expect(old.state).toBe('running')
  expect(old.enabled).toBe(true)
  expect(ours.enabled).toBe(false)
  expect(await previous()).toBeNull()
})
it.each(['{"version":6}', '{"secret":invalid}'])('refuses invalid settings before any service change', async (raw) => {
  await fs.writeFile(config(), raw)
  await expect(switchWidgets(true, list)).rejects.toThrow(/Unsupported|Invalid JSON/)
  expect(tool).not.toHaveBeenCalled()
})
it('keeps the service off when replacing a previously absent provider is undone', async () => {
  Object.assign(old, { installed: false, enabled: false, state: 'not-installed' })
  await switchWidgets(true, list)
  await switchWidgets(false, list)
  expect(tool.mock.calls.every((c) => c[1][3] === manager + '.service')).toBe(true)
  expect(ours.state).toBe('stopped')
  expect(ours.enabled).toBe(false)
})
it('rejects configuration symlinks before any service changes', async () => {
  await fs.symlink(config(), path.join(path.dirname(config()), 'desktop.json'))
  await expect(switchWidgets(true, list)).rejects.toThrow()
  expect(tool).not.toHaveBeenCalled()
})
