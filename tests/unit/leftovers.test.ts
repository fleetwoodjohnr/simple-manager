import { describe, expect, it, vi } from 'vitest'

// Packages nothing needs, removed from the page: only names dnf lists now, and never a plan that reaches past them.
const calls: [string, unknown][] = []
const sim = { plan: [] as { id: string; name: string; role: string }[] }
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() }, shell: {} }))
vi.mock('../../src/main/activity', () => ({ record: () => {} }))
vi.mock('../../src/main/exec', () => ({
  anyTool: (n: string) => (n === 'dnf5' || n === 'rpm' ? { path: `/usr/bin/${n}`, scope: 'system' } : null),
  packageDb: (f: () => unknown) => f(),
  runTool: async () => null,
  run: async (tool: string) => ({ code: 0, stdout: tool.endsWith('dnf5') ? 'sm-left-a\t1-1\t100\nsm-left-b\t1-1\t200\n' : '', stderr: '' })
}))
vi.mock('../../src/main/sidecar', () => ({
  SidecarError: class extends Error {},
  call: async (method: string, params: unknown) => {
    calls.push([method, params])
    if (method === 'packages.plan_remove') return { plan: sim.plan.map((p) => ({ ...p, version: '1-1', arch: 'noarch', repo: 'x', summary: '' })), blocked: [] }
    if (method === 'packages.remove') return { success: true, error: null, still_installed: false }
    throw new Error(method)
  }
}))
const apps = await import('../../src/main/apps')
const pkg = (name: string, role = 'selected') => ({ id: `${name};1-1;noarch;installed`, name, role })

describe('packages nothing needs', () => {
  it('reads dnf5 repoquery --unneeded lines, refusing odd names', () => {
    expect(apps.parseDnfUnneeded('dbus-x11\t1:1.16.6-1.fc45\t36604\nevince-djvu\t48.1-11.fc45\t\n$(x)\t1\t2\n\n')).toEqual([
      { name: 'dbus-x11', version: '1:1.16.6-1.fc45', bytes: 36604 },
      { name: 'evince-djvu', version: '48.1-11.fc45', bytes: null }
    ])
  })
  it('reads apt-get -s autoremove, only the Remv lines', () => {
    const out = 'NOTE: This is only a simulation!\nThe following packages will be REMOVED:\n  linux-image-6.1.0-10-amd64\nRemv linux-image-6.1.0-10-amd64 [6.1.38-1]\nRemv libfoo1:amd64 [2.0-1]\n'
    expect(apps.parseAptAutoremove(out)).toEqual([
      { name: 'linux-image-6.1.0-10-amd64', version: '6.1.38-1', bytes: null },
      { name: 'libfoo1:amd64', version: '2.0-1', bytes: null }
    ])
  })
  it('takes installonly_limit from dnf.conf, 3 when unset', () => {
    expect(apps.installonlyLimit('[main]\ngpgcheck=True\ninstallonly_limit=2\n')).toBe(2)
    expect(apps.installonlyLimit('[main]\n')).toBe(3)
  })
  it.skipIf(process.platform !== 'linux')('only names on the list now; one transaction, with the reviewed plan', async () => {
    sim.plan = [pkg('sm-left-a')]
    const r = await apps.planLeftovers(['sm-left-a', 'bash', '../x', 3])
    expect(calls.at(-1)).toEqual(['packages.plan_remove', { names: ['sm-left-a'] }])
    expect(r.ok && r.value).toMatchObject({ appName: '1 package nothing needs', blocked: [], needsPassword: true, impact: { freed: 100 } })
    expect(await apps.remove(r.ok ? r.value.token : '')).toMatchObject({ outcome: 'removed' })
    expect(calls.at(-1)).toEqual(['packages.remove', { names: ['sm-left-a'], expect: ['sm-left-a;1-1;noarch;installed'] }])
    expect((await apps.planLeftovers(['bash'])).ok).toBe(false)
  })

  it.skipIf(process.platform !== 'linux')('a plan that would also remove a package not on the list is blocked', async () => {
    sim.plan = [pkg('sm-left-a'), pkg('sm-left-b'), pkg('firefox', 'dependent')]
    const r = await apps.planLeftovers(['sm-left-a', 'sm-left-b'])
    expect(r.ok && r.value.blocked).toEqual(['It would also remove firefox, which isn’t on the list.'])
    const n = calls.length
    expect(await apps.remove(r.ok ? r.value.token : '')).toMatchObject({ outcome: 'not-removed' })
    expect(calls.length).toBe(n)
  })
})
