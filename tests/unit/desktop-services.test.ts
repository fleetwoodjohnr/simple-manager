import { beforeEach, describe, expect, it, vi } from 'vitest'

const ran: string[][] = []
let answer: { code: number; stdout: string; stderr: string } | null = { code: 0, stdout: '', stderr: '' }
vi.mock('../../src/main/exec', () => ({ runTool: async (_n: string, args: string[]) => (ran.push(args), answer) }))
vi.mock('../../src/main/activity', () => ({ record: vi.fn() }))
import { act, parseShow, status } from '../../src/main/desktop-services'

beforeEach(() => {
  ran.length = 0
  answer = { code: 0, stdout: '', stderr: '' }
})

describe('Desktop Studio’s services', () => {
  it('reads each service from one systemctl call, in a fixed order', async () => {
    answer = {
      code: 0,
      stdout:
        'Id=desktop-studiod.service\nLoadState=loaded\nActiveState=active\nSubState=running\nUnitFileState=enabled\n\n' +
        'Id=desktop-studio-clive.service\nLoadState=loaded\nActiveState=failed\nSubState=failed\nUnitFileState=enabled\n\n' +
        'Id=desktop-studio-ollama.service\nLoadState=not-found\nActiveState=inactive\nSubState=dead\nUnitFileState=\n',
      stderr: ''
    }
    const s = await status()
    expect(s.map((x) => [x.id, x.state, x.enabled])).toEqual([
      ['desktop-studiod', 'running', true],
      ['desktop-studio-clive', 'failed', true],
      ['desktop-studio-ollama', 'not-installed', false]
    ])
    expect(ran).toHaveLength(1)
    expect(ran[0].slice(0, 2)).toEqual(['--user', 'show'])
  })
  it('says unknown, not stopped, when systemd can’t be asked', async () => {
    answer = { code: 1, stdout: '', stderr: 'Failed to connect to bus' }
    expect((await status()).every((x) => x.state === 'unknown')).toBe(true)
    answer = null
    expect((await status()).every((x) => x.state === 'unknown')).toBe(true)
  })
  it('starts, stops and restarts only these units, after `--`', async () => {
    expect(await act('desktop-studiod', 'restart')).toEqual({ ok: true })
    expect(ran[0].slice(0,2)).toEqual(['--user','show'])
    expect(ran[1]).toEqual(['--user', 'restart', '--', 'desktop-studiod.service'])
    await expect(act('sshd', 'stop')).rejects.toThrow('Invalid request')
    await expect(act('desktop-studiod', 'disable')).rejects.toThrow('Invalid request')
    await expect(act('desktop-studiod.service --now', 'start')).rejects.toThrow('Invalid request')
    expect(ran).toHaveLength(2)
  })
  it('passes on what systemctl said when it fails', async () => {
    answer = { code: 1, stdout: '', stderr: 'Unit desktop-studiod.service not found.\nmore' }
    expect(await act('desktop-studiod', 'start')).toEqual({ ok: false, message: 'Unit desktop-studiod.service not found.' })
  })
  it('parses blocks', () => {
    expect(parseShow('Id=a.service\nX=1\n\nId=b.service\nX=2\n').get('b.service')).toEqual({ Id: 'b.service', X: '2' })
  })
})
