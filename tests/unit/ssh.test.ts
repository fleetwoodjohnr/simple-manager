import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: {} }))

import { parseSsh } from '../../src/main/ssh'

const unit = (Id: string, LoadState: string, ActiveState: string, UnitFileState: string) => `Id=${Id}\nLoadState=${LoadState}\nActiveState=${ActiveState}\nUnitFileState=${UnitFileState}\n`
const none = (Id: string) => unit(Id, 'not-found', 'inactive', '')

describe('SSH server state', () => {
  it('reads Fedora’s sshd', () => {
    const show = [unit('sshd.service', 'loaded', 'active', 'enabled'), none('ssh.service'), unit('sshd.socket', 'loaded', 'inactive', 'disabled'), none('ssh.socket')].join('\n')
    expect(parseSsh(show)).toEqual({ on: true, running: true, atBoot: true })
  })

  it('counts Ubuntu’s socket, which answers while the service is off', () => {
    const show = [unit('ssh.service', 'loaded', 'inactive', 'disabled'), unit('ssh.service', 'loaded', 'inactive', 'disabled'), none('sshd.socket'), unit('ssh.socket', 'loaded', 'active', 'enabled')].join('\n')
    expect(parseSsh(show)).toEqual({ on: true, running: true, atBoot: true })
  })

  it('says off, or nothing when no server is installed', () => {
    expect(parseSsh(unit('sshd.service', 'loaded', 'inactive', 'disabled'))).toEqual({ on: false, running: false, atBoot: false })
    expect(parseSsh([none('sshd.service'), none('ssh.service')].join('\n'))).toBeNull()
  })
})
