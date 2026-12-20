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
  it('reads each service from one systemctl call; the widget service only when installed', async () => {
    answer = {
      code: 0,
      stdout:
        'Id=simple-manager-widgets.service\nLoadState=not-found\nActiveState=inactive\nSubState=dead\nUnitFileState=\n\n' +
        'Id=desktop-studiod.service\nLoadState=loaded\nActiveState=failed\nSubState=failed\nUnitFileState=enabled\n',
      stderr: ''
    }
    const s = await status()
    expect(s.map((x) => [x.id, x.state, x.enabled])).toEqual([
      ['desktop-studiod', 'failed', true]
    ])
    expect(ran[0].slice(0, 2)).toEqual(['--user', 'show'])
    expect(ran.slice(1)).toEqual([['--user', '--no-pager', '-o', 'cat', '-n', '6', '-u', 'desktop-studiod.service']]) // failed: what it logged
  })
  it('Simple Manager’s widget service: Restart only after it stopped with an error, with what it logged', async () => {
    const show = (state: string) => `Id=simple-manager-widgets.service\nLoadState=loaded\nActiveState=${state}\nSubState=${state}\nUnitFileState=enabled\n`
    answer = { code: 0, stdout: show('failed'), stderr: '' }
    const s = (await status()).find((x) => x.id === 'simple-manager-widgets')!
    expect(s.state).toBe('failed')
    expect(s.log).toEqual(show('failed').trim().split('\n')) // the stand-in answers every call alike
    ran.length = 0
    expect(await act('simple-manager-widgets', 'restart')).toEqual({ ok: true })
    expect(ran.at(-1)).toEqual(['--user', 'restart', '--', 'simple-manager-widgets.service'])
    answer = { code: 0, stdout: show('active'), stderr: '' }
    await expect(act('simple-manager-widgets', 'restart')).rejects.toThrow('Invalid request')
    await expect(act('simple-manager-widgets', 'stop')).rejects.toThrow('Invalid request')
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
