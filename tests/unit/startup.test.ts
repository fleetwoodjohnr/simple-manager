import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

// A throwaway config home and system autostart folder; systemctl answers from memory and records what it was asked.
const root = mkdtempSync(path.join(os.tmpdir(), 'sm-startup-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
process.env.XDG_CONFIG_HOME = path.join(root, 'config')
process.env.XDG_CONFIG_DIRS = path.join(root, 'xdg')
process.env.XDG_DATA_HOME = path.join(root, 'data')
process.env.XDG_DATA_DIRS = path.join(root, 'share')
process.env.XDG_CURRENT_DESKTOP = 'GNOME'
const sys = path.join(root, 'xdg', 'autostart')
const mine = path.join(root, 'config', 'autostart')
mkdirSync(sys, { recursive: true })
mkdirSync(mine, { recursive: true })
mkdirSync(path.join(root, 'share', 'applications'), { recursive: true })
writeFileSync(path.join(sys, 'gnome-keyring-ssh.desktop'), '[Desktop Entry]\nType=Application\nName=SSH Key Agent\nExec=/usr/bin/gnome-keyring-daemon --start\nOnlyShowIn=GNOME;\nX-GNOME-Autostart-Phase=PreDisplayServer\n')
writeFileSync(path.join(sys, 'org.example.Chat.desktop'), '[Desktop Entry]\nType=Application\nName=Chat\nName[de]=Plaudern\nExec=chat --background\n')
writeFileSync(path.join(root, 'share', 'applications', 'org.example.Chat.desktop'), '[Desktop Entry]\nName=Chat\n')
writeFileSync(path.join(sys, 'mystery-agent.desktop'), '[Desktop Entry]\nType=Application\nName=Mystery\nExec=/opt/x/agent\n')
writeFileSync(path.join(sys, 'kde-only.desktop'), '[Desktop Entry]\nType=Application\nName=KDE thing\nOnlyShowIn=KDE;\n')
writeFileSync(path.join(sys, 'missing-tool.desktop'), '[Desktop Entry]\nType=Application\nName=Missing\nTryExec=sm-no-such-program\n')
writeFileSync(path.join(sys, 'reader.desktop'), '[Desktop Entry]\nType=Application\nName=Reader\nAutostartCondition=GSettings org.gnome.desktop.a11y.applications screen-reader-enabled\n')
const ownText = '[Desktop Entry]\nType=Application\nName=My notes\nExec=notes\nX-Custom=1\n\n[Desktop Action new]\nName=New\nHidden=false\n'
writeFileSync(path.join(mine, 'my-notes.desktop'), ownText)

const files = new Map<string, string>()
vi.mock('../../src/main/store', () => ({
  userFile: (n: string) => `/mem/${n}`,
  readJson: async (f: string, fallback: unknown) => (files.has(f) ? JSON.parse(files.get(f)!) : fallback),
  atomicWrite: async (f: string, d: string) => void files.set(f, d)
}))
vi.mock('../../src/main/activity', () => ({ record: () => {} }))
vi.mock('../../src/main/sidecar', () => ({ call: async () => null, SidecarError: Error }))
vi.mock('../../src/main/helper', () => ({ runHelper: async () => ({ ok: false }) }))
vi.mock('../../src/main/platform/detect', () => ({ detect: async () => ({ os: { family: 'linux' }, desktop: { environment: 'GNOME' }, install: { privileged: false, reason: 'test' } }) }))
const calls: string[][] = []
vi.mock('../../src/main/exec', () => ({
  runTool: async (name: string, args: string[]) => {
    calls.push([name, ...args])
    if (name === 'gsettings') return { code: 0, stdout: 'false\n', stderr: '' }
    if (name !== 'systemctl') return null
    if (args.includes('list-unit-files')) return { code: 0, stdout: args[0] === '--user' ? 'backup.timer enabled enabled\npipewire.socket enabled enabled\n' : 'NetworkManager.service enabled enabled\nweird.service enabled disabled\n', stderr: '' }
    if (args.includes('show')) {
      const user = args[0] === '--user'
      const home = path.join(root, 'config', 'systemd', 'user')
      return {
        code: 0,
        stdout: user
          ? `Id=backup.timer\nDescription=Nightly backup\nActiveState=active\nSubState=waiting\nFragmentPath=${home}/backup.timer\nWantedBy=timers.target\n\nId=pipewire.socket\nDescription=PipeWire\nActiveState=active\nSubState=listening\nFragmentPath=/usr/lib/systemd/user/pipewire.socket\n`
          : 'Id=NetworkManager.service\nDescription=Network Manager\nActiveState=active\nSubState=running\nFragmentPath=/usr/lib/systemd/system/NetworkManager.service\nMemoryCurrent=12345678\n\nId=weird.service\nDescription=Weird\nActiveState=inactive\nFragmentPath=/etc/systemd/system/weird.service\nMemoryCurrent=[not set]\n',
        stderr: ''
      }
    }
    if (args.includes('disable') || args.includes('enable')) return { code: 0, stdout: '', stderr: '' }
    return { code: 1, stdout: '', stderr: '' }
  }
}))

const startup = await import('../../src/main/startup')
const changes = await import('../../src/main/changes')

describe('parsing', () => {
  it('desktop entries: the main group, unlocalised keys only', () => {
    expect(startup.parseDesktop('[Desktop Entry]\nName=Chat\nName[de]=Plaudern\nExec = chat\n[Desktop Action x]\nName=Other\n')).toEqual({ Name: 'Chat', Exec: 'chat' })
  })
  it('whether it starts in this desktop', () => {
    expect(startup.startsIn({ OnlyShowIn: 'KDE;' }, ['GNOME'])).toBe(false)
    expect(startup.startsIn({ NotShowIn: 'GNOME;' }, ['GNOME'])).toBe(false)
    expect(startup.startsIn({ 'X-GNOME-Autostart-enabled': 'false' }, ['GNOME'])).toBe(false)
    expect(startup.startsIn({ Hidden: 'true' }, ['GNOME'])).toBe(false)
    expect(startup.startsIn({ OnlyShowIn: 'GNOME;Unity;' }, ['ubuntu', 'GNOME'])).toBe(true)
  })
  it('Hidden=true goes into the main group only, replacing one that was there', () => {
    expect(startup.hidden(ownText)).toBe('[Desktop Entry]\nHidden=true\nType=Application\nName=My notes\nExec=notes\nX-Custom=1\n\n[Desktop Action new]\nName=New\nHidden=false\n')
    expect(startup.hidden('[Desktop Entry]\nHidden=false\nName=A\n')).toBe('[Desktop Entry]\nHidden=true\nName=A\n')
  })
  it('systemctl show blocks and timers', () => {
    expect(startup.hidden('Name=no group\n')).toBe('[Desktop Entry]\nType=Application\nHidden=true\n')
    expect(startup.parseShow('Id=a.service\nDescription=A=B\n\nId=b.timer\n')).toEqual([{ Id: 'a.service', Description: 'A=B' }, { Id: 'b.timer' }])
    expect(startup.parseTimers('[{"unit":"x.timer","activates":"x.service","next":1797267600000000,"last":0}]')).toEqual([{ unit: 'x.timer', activates: 'x.service', next: 1797267600000, last: null }])
    expect(startup.parseTimers('nope')).toEqual([])
  })
})

// Login apps and services are read on Linux only (XDG paths, systemctl)
describe.runIf(process.platform === 'linux')('status and changes', () => {
  it('judges each item', async () => {
    const s = await startup.status()
    const by = Object.fromEntries(s.loginApps.map((a) => [a.id, a]))
    expect(by['gnome-keyring-ssh.desktop']).toMatchObject({ verdict: 'protected', on: true })
    expect(by['org.example.Chat.desktop']).toMatchObject({ verdict: 'can-turn-off', name: 'Chat' })
    expect(by['mystery-agent.desktop'].verdict).toBe('review')
    expect(by['my-notes.desktop']).toMatchObject({ verdict: 'can-turn-off', from: 'Your autostart folder' })
    expect(by['kde-only.desktop'].on).toBe(false)
    expect(by['missing-tool.desktop'].on).toBe(false)
    expect(by['reader.desktop'].on).toBe(false) // the screen reader is off (gsettings, below)

    expect(s.userServices?.map((u) => [u.unit, u.verdict])).toEqual([['backup.timer', 'can-turn-off'], ['pipewire.socket', 'review']])
    expect(s.systemServices?.map((u) => [u.unit, u.verdict, u.memory])).toEqual([['NetworkManager.service', 'protected', 12345678], ['weird.service', 'review', null]])
  })
  it('refuses what isn’t offered', async () => {
    expect(await startup.turnOff({ kind: 'login', id: 'gnome-keyring-ssh.desktop' })).toMatchObject({ ok: false, message: expect.stringMatching(/saved passwords/) })
    expect(await startup.turnOff({ kind: 'login', id: 'mystery-agent.desktop' })).toMatchObject({ ok: false })
    expect(await startup.turnOff({ kind: 'login', id: '../../etc/passwd' })).toMatchObject({ ok: false, message: 'Nothing to turn off was given.' })
    expect(await startup.turnOff({ kind: 'user-unit', id: 'pipewire.socket' })).toMatchObject({ ok: false })
    expect(await startup.turnOff({ kind: 'user-unit', id: 'x; rm -rf ~' })).toMatchObject({ ok: false, message: 'Nothing to turn off was given.' })
    expect(calls.filter((c) => c.includes('disable'))).toEqual([])
  })
  it('a system entry: a Hidden copy in your folder, removed on restore', async () => {
    expect(await startup.turnOff({ kind: 'login', id: 'org.example.Chat.desktop' })).toEqual({ ok: true, value: null })
    const f = path.join(mine, 'org.example.Chat.desktop')
    expect(readFileSync(f, 'utf8')).toBe('[Desktop Entry]\nType=Application\nName=Chat\nHidden=true\n')
    expect((await startup.status()).loginApps.find((a) => a.id === 'org.example.Chat.desktop')).toMatchObject({ on: false, changedHere: true })
    const c = (await changes.list()).find((x) => x.key === 'autostart:org.example.Chat.desktop')!
    expect(await changes.undo(c.id)).toEqual({ ok: true, value: null })
    expect(existsSync(f)).toBe(false)
  })
  it('your own entry: Hidden added, the original put back; a file edited since is left alone', async () => {
    const f = path.join(mine, 'my-notes.desktop')
    expect(await startup.turnOff({ kind: 'login', id: 'my-notes.desktop' })).toEqual({ ok: true, value: null })
    expect(readFileSync(f, 'utf8')).toContain('Hidden=true\nType=Application')
    let c = (await changes.list()).find((x) => x.key === 'autostart:my-notes.desktop')!
    expect(await changes.undo(c.id)).toEqual({ ok: true, value: null })
    expect(readFileSync(f, 'utf8')).toBe(ownText)
    await startup.turnOff({ kind: 'login', id: 'my-notes.desktop' })
    writeFileSync(f, ownText + 'Comment=edited\n')
    c = (await changes.list()).find((x) => x.key === 'autostart:my-notes.desktop')!
    expect(await changes.undo(c.id)).toMatchObject({ ok: false, message: expect.stringMatching(/changed since/) })
    expect(readFileSync(f, 'utf8')).toBe(ownText + 'Comment=edited\n')
  })
  it('a service of yours: systemctl --user disable, then enable on restore', async () => {
    expect(await startup.turnOff({ kind: 'user-unit', id: 'backup.timer' })).toEqual({ ok: true, value: null })
    const c = (await changes.list()).find((x) => x.key === 'user-unit:backup.timer')!
    expect(await changes.undo(c.id)).toEqual({ ok: true, value: null })
    expect(calls.filter((x) => x.includes('disable') || x.includes('enable'))).toEqual([
      ['systemctl', '--user', 'disable', '--', 'backup.timer'],
      ['systemctl', '--user', 'enable', '--', 'backup.timer']
    ])
  })
})
