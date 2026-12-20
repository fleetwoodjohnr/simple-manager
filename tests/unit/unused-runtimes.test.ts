import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls: { tool: string; args: string[] }[] = []
let listed: unknown[] = []
vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent', getVersion: () => '0.0.0' }, shell: {} }))
vi.mock('../../src/main/activity', () => ({ record: vi.fn() }))
vi.mock('../../src/main/sidecar', () => ({ call: vi.fn(async () => ({ refs: listed })), SidecarError: Error }))
vi.mock('../../src/main/exec', async (orig) => ({
  ...(await orig<typeof import('../../src/main/exec')>()),
  anyTool: () => ({ path: '/usr/bin/flatpak', scope: 'system' }),
  run: vi.fn(async (tool: string, args: string[]) => (calls.push({ tool, args }), { code: 0, stdout: '', stderr: '' }))
}))
const { removeUnusedRuntimes, unusedRuntimes } = await import('../../src/main/apps')

const rt = (ref: string, scope: 'user' | 'system') => ({ ref, scope, name: ref.split('/')[1], branch: ref.split('/')[3], bytes: 1 })

describe('Flatpak runtimes no app uses', () => {
  beforeEach(() => (calls.length = 0))
  it('removes only what is still unused when asked, by installation, with an exact argv', async () => {
    if (process.platform !== 'linux') return
    listed = [rt('runtime/org.gnome.Platform/x86_64/48', 'system'), rt('runtime/org.kde.Platform/x86_64/6.7', 'user'), rt('app/evil/x86_64/stable', 'user'), rt('runtime/x/x86_64/1', 'elsewhere' as 'user')]
    expect((await unusedRuntimes()).ok && (await unusedRuntimes() as { value: unknown[] }).value).toHaveLength(2) // apps and odd scopes left out
    const r = await removeUnusedRuntimes([
      { ref: 'runtime/org.gnome.Platform/x86_64/48', scope: 'system' },
      { ref: 'runtime/org.kde.Platform/x86_64/6.7', scope: 'user' },
      { ref: 'runtime/org.freedesktop.Platform/x86_64/24.08', scope: 'user' }, // an app uses it again
      { ref: 'runtime/org.kde.Platform/x86_64/6.7', scope: 'system' } // not in that installation
    ])
    expect(r).toEqual({ ok: true, value: { removed: ['runtime/org.kde.Platform/x86_64/6.7', 'runtime/org.gnome.Platform/x86_64/48'], skipped: ['runtime/org.freedesktop.Platform/x86_64/24.08', 'runtime/org.kde.Platform/x86_64/6.7'] } })
    expect(calls).toEqual([
      { tool: '/usr/bin/flatpak', args: ['uninstall', '-y', '--user', '--', 'runtime/org.kde.Platform/x86_64/6.7'] },
      { tool: '/usr/bin/flatpak', args: ['uninstall', '-y', '--system', '--', 'runtime/org.gnome.Platform/x86_64/48'] }
    ])
    expect((await removeUnusedRuntimes('runtime/x')).ok).toBe(false)
    expect(calls).toHaveLength(2)
  })
})
