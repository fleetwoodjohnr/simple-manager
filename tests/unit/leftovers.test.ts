import { describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, shell: {} }))
const apps = await import('../../src/main/apps')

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
})
