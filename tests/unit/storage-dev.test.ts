// What development tools left behind: what is never offered (docs/CLEANUP_SAFETY.md), what "Select recommended" takes,
// and removal by the tool that manages it. A throwaway home; Podman is asked only by the last test, in storage of its own.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { CACHEDIR_SIGNATURE, scan } from '../../src/main/storage-scan'

const home = mkdtempSync(path.join(os.tmpdir(), 'sm-dev-'))
process.env.HOME = home
process.env.XDG_CONFIG_HOME = path.join(home, '.config')
process.env.XDG_DATA_HOME = path.join(home, '.local/share')
const at = (rel: string) => path.join(home, rel)
const text = (rel: string, s = '') => (mkdirSync(path.dirname(at(rel)), { recursive: true }), writeFileSync(at(rel), s))
const big = (rel: string, mb = 11, days = 40) => {
  mkdirSync(path.dirname(at(rel)), { recursive: true })
  writeFileSync(at(rel), Buffer.alloc(mb * 1_000_000, 1))
  const t = new Date(Date.now() - days * 86400_000)
  utimesSync(at(rel), t, t)
  made.push([rel, t])
}
const made: [string, Date][] = []
/** The folders' own dates too: adding a file to one changes it. */
const settle = () => made.forEach(([rel, t]) => { for (let d = path.dirname(rel); d !== '.'; d = path.dirname(d)) utimesSync(at(d), t, t) })
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-C', at(dir), ...a], { stdio: 'pipe' })

vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => process.cwd() }, shell: {} }))
vi.mock('../../src/main/github', () => ({ downloads: () => '/nonexistent' }))
const files = new Map<string, string>()
const excluded: string[] = []
vi.mock('../../src/main/store', () => ({
  userFile: (n: string) => `/mem/${n}`,
  readJson: async (f: string, fallback: unknown) => (files.has(f) ? JSON.parse(files.get(f)!) : fallback),
  atomicWrite: async (f: string, d: string) => void files.set(f, d),
  getSettings: async () => ({ cleanupExclude: excluded })
}))
vi.mock('../../src/main/activity', () => ({ record: () => {} }))
vi.mock('../../src/main/storage-worker?nodeWorker', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    default: ({ workerData }: { workerData: { root: string } }) => {
      const w = Object.assign(new EventEmitter(), { terminate: async () => 0, postMessage: () => {} })
      void scan(workerData.root).then((result) => w.emit('message', { type: 'done', result }))
      return w
    }
  }
})
const storage = await import('../../src/main/storage')
const dev = await import('../../src/main/storage-dev')

afterAll(() => rmSync(home, { recursive: true, force: true }))

const listed = async () => (await storage.items()).map((i) => i.id).sort()

describe.skipIf(process.platform !== 'linux')('in a home folder', () => {
  beforeAll(async () => {
    // rustup: a stand-in that removes a toolchain's folder, as the real one does
    text('.cargo/bin/rustup', '#!/bin/sh\n[ "$1 $2" = "toolchain uninstall" ] && [ -n "$3" ] && rm -r "$HOME/.rustup/toolchains/$3"\n')
    execFileSync('chmod', ['755', at('.cargo/bin/rustup')])
    text('.rustup/settings.toml', 'version = "12"\ndefault_toolchain = "stable-x86_64"\nprofile = "minimal"\n\n[overrides]\n"/p" = "1.70.0-x86_64"\n')
    for (const t of ['stable-x86_64', '1.70.0-x86_64', '1.80.0-x86_64', 'beta-x86_64', 'nightly-x86_64']) big(`.rustup/toolchains/${t}/lib/std.rlib`)
    text('project/a/rust-toolchain.toml', '[toolchain]\nchannel = "1.80.0"\n')
    text('project/b/rust-toolchain', 'beta\n')
    // environments, whatever their names, marked as a cache or not
    for (const e of ['project/a/work/atlas-venv', 'project/a/.venv']) {
      text(`${e}/pyvenv.cfg`, 'home = /usr/bin\n')
      text(`${e}/CACHEDIR.TAG`, `${CACHEDIR_SIGNATURE}\n`)
      big(`${e}/lib/x.so`)
    }
    text('project/a/work/conda/conda-meta/history')
    text('project/a/work/conda/CACHEDIR.TAG', `${CACHEDIR_SIGNATURE}\n`)
    big('project/a/work/conda/lib/x.so')
    // projects
    mkdirSync(at('project/web'), { recursive: true })
    git('project/web', 'init', '-q')
    text('project/web/package.json', '{}')
    text('project/web/package-lock.json', '{}')
    text('project/web/.gitignore', 'node_modules/\nbuild/\nout\n')
    big('project/web/node_modules/dep/index.node')
    big('project/web/node_modules/dep/dist/inner.js') // inside an offered folder: not offered again
    big('project/web/build/app')
    big('project/web/dist/release.bin') // not ignored
    big('project/web/out/kept.bin') // ignored, but git tracks a file in it
    git('project/web', 'add', '-f', 'out/kept.bin', '.gitignore', 'package.json')
    git('project/web', 'commit', '-qm', 't')
    text('project/nolock/package.json', '{}')
    big('project/nolock/node_modules/dep/index.node')
    big('project/nogit/build/app')
    // downloads
    big('.platformio/packages/toolchain/gcc')
    big('.platformio/penv/lib/x.so')
    big('.cache/ms-playwright/chrome', 11, 3)
    big('.cache/viz-updater/pending/viz.rpm')
    big('.cache/some-program/data', 60)
    big('.cache/small-program/data', 11)
    big('.cache/mozilla/other/data', 60)
    big('.local/share/uv/tools/x/lib.so')
    settle()
    expect(await storage.scanHome()).toEqual({ ok: true })
  })

  it('offers what is unused, and never a default or named toolchain, an environment, or what git or a lock file doesn’t cover', async () => {
    expect(await listed()).toEqual(
      ['rust:nightly-x86_64', 'dev:project/web/node_modules', 'dev:project/web/build', 'dev:.platformio/packages', 'dev:.cache/ms-playwright', 'dev:.cache/viz-updater', 'dev:.cache/some-program'].sort()
    )
  })
  it('recommended: only what a tool fetches again and nothing used for 30 days', async () => {
    const all = await storage.items()
    expect(all.filter((i) => i.recommended).map((i) => i.id).sort()).toEqual(['rust:nightly-x86_64', 'dev:project/web/node_modules', 'dev:.platformio/packages', 'dev:.cache/viz-updater'].sort())
    expect(Object.fromEntries(all.map((i) => [i.id, i.removal]))).toMatchObject({ 'dev:project/web/build': 'trash', 'dev:.cache/some-program': 'trash', 'dev:project/web/node_modules': 'delete' })
    const { automatic } = await import('../../src/shared/ipc-types')
    expect(all.filter(automatic)).toEqual([]) // nothing here is for the nightly cleanup
  })
  it('a folder holding one you excluded isn’t offered either', async () => {
    excluded.push(at('.cache/some-program/data'))
    expect(await listed()).not.toContain('dev:.cache/some-program')
    excluded.length = 0
  })
  it('a running program’s files block it', () => {
    expect(dev.inUse(['/h/p/node_modules/electron/dist/electron'], '/h/p/node_modules')).toBe(true)
    expect(dev.inUse(['--dir=/h/p/node_modules/x'], '/h/p/node_modules')).toBe(true)
    expect(dev.inUse(['/h/p/node_modules-old/x', '/h/p'], '/h/p/node_modules')).toBe(false)
  })
  it('a folder that became an environment since the list was made is refused', async () => {
    const i = (await storage.items()).find((x) => x.id === 'dev:project/web/node_modules')!
    text('project/web/pyvenv.cfg')
    const r = await storage.clean([{ id: i.id, stamp: i.stamp }])
    expect(r.ok && r.run.items[0].ok).toBe(false)
    expect(existsSync(i.path)).toBe(true)
    rmSync(at('project/web/pyvenv.cfg'))
  })
  it('rustup removes its toolchain; node_modules and a read-only download go for good; a build folder goes to the Trash', async () => {
    execFileSync('chmod', ['-R', 'a-w', at('.platformio/packages/toolchain')])
    expect(await storage.scanHome()).toEqual({ ok: true })
    const want = ['rust:nightly-x86_64', 'dev:project/web/node_modules', 'dev:.platformio/packages', 'dev:project/web/build']
    const list = (await storage.items()).filter((i) => want.includes(i.id))
    expect(list).toHaveLength(4)
    const r = await storage.clean(list.map((i) => ({ id: i.id, stamp: i.stamp })))
    expect(r.ok && r.run.items.map((i) => [i.ok, i.message])).toEqual(Array(4).fill([true, null]))
    for (const i of list) expect(existsSync(i.path)).toBe(false)
    expect(existsSync(at('.rustup/toolchains/stable-x86_64/lib/std.rlib'))).toBe(true)
    expect(existsSync(at('.local/share/Trash/files/build/app'))).toBe(true)
    expect(existsSync(at('.platformio/penv/lib/x.so'))).toBe(true)
    expect(r.ok && storage.cleanSummary(r.run)).toBe('1 moved to the Trash (the space comes back when the Trash is emptied), 3 deleted for good, of 4')
  })
})

describe.skipIf(process.platform !== 'linux')('big folders git ignores, and old versions', () => {
  // The scan's sizes are raised instead of writing gigabytes
  const offered = async (raise: string[]) => {
    const s = await scan(home)
    for (const r of raise) s.dirs[r].alloc = 2e9
    return (await dev.unused(home, s, [], (r) => !r.split('/').some((p) => p.startsWith('.')))).filter((i) => i.class === 'review')
  }
  beforeAll(() => {
    mkdirSync(at('maps'), { recursive: true })
    git('maps', 'init', '-q')
    text('maps/.gitignore', 'work/\ndata\n')
    text('maps/work/notes.py', 'x')
    big('maps/work/osm/us.pbf')
    big('maps/work/tiles/a/1.tile')
    big('maps/work/small/x')
    text('maps/work/env/pyvenv.cfg')
    big('maps/work/env/lib/x.so')
    big('maps/data/a.bin')
    big('maps/source/a.bin') // not ignored
  })
  it('offers the big folders in an ignored one, for review and to the Trash, whatever their names', async () => {
    const l = await offered(['maps', 'maps/work', 'maps/work/osm', 'maps/work/tiles', 'maps/work/env', 'maps/source'])
    expect(l.map((i) => [i.path, i.removal, i.recommended, i.group])).toEqual([[at('maps/work/osm'), 'trash', false, null], [at('maps/work/tiles'), 'trash', false, null]])
    expect(l[0].found).toContain('Most of it: us.pbf.')
  })
  it('the folder itself when nothing big is in it; nothing under a gigabyte', async () => {
    expect((await offered(['maps/data'])).map((i) => i.path)).toEqual([at('maps/data')])
    expect(await offered([])).toEqual([])
  })
  it('nothing when the project is the home folder itself, which often ignores everything', async () => {
    big('Papers/thesis.pdf')
    git('.', 'init', '-q')
    text('.gitignore', '*\n')
    try {
      expect(await offered(['Papers'])).toEqual([])
    } finally {
      rmSync(at('.git'), { recursive: true })
      rmSync(at('.gitignore'))
    }
  })
  it('versions older than the one in use, a file or a folder; none when that isn’t known', async () => {
    const dir = '.local/share/claude/versions'
    for (const [v, days] of [['1.0.1', 9], ['1.0.2', 5], ['1.0.3', 1]] as const) big(`${dir}/${v}`, 11, days)
    const rel = '.codex/packages/standalone'
    for (const [v, days] of [['0.8.0-x86_64-unknown-linux-musl', 9], ['0.9.0-x86_64-unknown-linux-musl', 5]] as const) {
      big(`${rel}/releases/${v}/bin/codex`, 11, days)
      const t = new Date(Date.now() - days * 86400_000)
      utimesSync(at(`${rel}/releases/${v}`), t, t)
    }
    const names = async () => (await dev.oldVersions(home, await scan(home), true)).map((i) => i.name)
    expect(await names()).toEqual([])
    mkdirSync(at('.local/bin'), { recursive: true })
    symlinkSync(at(`${dir}/1.0.2`), at('.local/bin/claude'))
    symlinkSync(at(`${rel}/releases/0.9.0-x86_64-unknown-linux-musl`), at(`${rel}/current`))
    expect(await names()).toEqual(['Claude Code 1.0.1', 'Codex 0.8.0']) // 1.0.3 may be arriving right now
    // removed through the same checks as everything else
    expect(await storage.scanHome()).toEqual({ ok: true })
    const l = (await storage.items()).filter((i) => i.group === dev.G.versions)
    expect(l.map((i) => [i.recommended, i.removal])).toEqual([[true, 'delete'], [true, 'delete']])
    const r = await storage.clean(l.map((i) => ({ id: i.id, stamp: i.stamp })))
    expect(r.ok && r.run.items.map((i) => [i.ok, i.message])).toEqual([[true, null], [true, null]])
    expect(readdirSync(at(dir)).sort()).toEqual(['1.0.2', '1.0.3'])
    expect(readdirSync(at(`${rel}/releases`))).toEqual(['0.9.0-x86_64-unknown-linux-musl'])
  })
})

describe('reading what the tools say', () => {
  it('rustup’s settings and rust-toolchain files', () => {
    expect(dev.namedBySettings('version = "12"\n')).toBeNull()
    expect(dev.namedByProject('nightly-2026-01-01\n')).toBe('nightly-2026-01-01')
    expect(dev.namedByProject('[toolchain]\ncomponents = ["rustfmt"]\n')).toBeNull()
    expect(dev.keepsToolchain('stable-x86_64-unknown-linux-gnu', ['stable'])).toBe(true)
    expect(dev.keepsToolchain('nightly-x86_64-unknown-linux-gnu', ['stable'])).toBe(false)
  })
  it('drives that don’t record when files are read', () => {
    const m = '/dev/a / ext4 rw,relatime 0 0\n/dev/b /home btrfs rw,noatime 0 0\n'
    expect([dev.recordsReads(m, '/home/u'), dev.recordsReads(m, '/srv/u'), dev.recordsReads('', '/home/u')]).toEqual([false, true, false])
  })
  const id = (c: string) => c.repeat(64)
  it('containers: only stopped ones that are nobody’s', () => {
    const c = (n: string, o: object = {}) => ({ Id: id(n), Names: [`c${n}`], State: 'exited', ExitedAt: 1, ...o })
    const rows = [c('1'), c('2', { State: 'running' }), c('3', { Pod: 'p' }), c('4', { Labels: { 'com.github.containers.toolbox': 'true' } }), c('5', { Labels: { manager: 'distrobox' } }), c('6', { Labels: { PODMAN_SYSTEMD_UNIT: 'x.service' } }), c('7', { State: 'paused' }), c('8', { Id: '--all' })]
    expect(dev.stopped(rows).map((x) => [x.name, x.recommended, x.run!.args])).toEqual([['c1', false, ['rm', id('1')]]])
  })
  it('containers left by builds: only external ones over a day old', () => {
    const now = Date.now() / 1000
    const rows = [{ Id: id('1'), Names: ['fedora-working-container'], State: 'storage', Created: now - 2 * 86400 }, { Id: id('2'), State: 'storage', Created: now - 60 }, { Id: id('3'), State: 'exited', Created: 1 }]
    expect(dev.leftByBuilds(rows, () => 7).map((x) => [x.name, x.bytes, x.recommended, x.run!.args])).toEqual([['fedora-working-container (left by a build)', 7, false, ['rm', id('1')]]])
    expect(dev.stopped(rows).map((x) => x.id)).toEqual([`container:${id('3')}`])
  })
  it('layers: only when unused ones are all that Podman’s check reports', () => {
    const layer = (n: string, why = 'layer not referenced by any images or containers') => `Damaged layer ${id(n)}:\n1 error occurred:\n\t* layer ${id(n)}: ${why}\n\n`
    expect(dev.unusedLayers(layer('a') + layer('b'))).toEqual([id('a'), id('b')])
    expect(dev.unusedLayers('')).toBeNull()
    expect(dev.unusedLayers(layer('a') + layer('b', 'checksum mismatch'))).toBeNull()
    expect(dev.unusedLayers(`${layer('a')}Damaged image ${id('c')}:\n1 error occurred:\n\t* image ${id('c')}: layer missing\n\n`)).toBeNull()
    expect(dev.layersItem([id('b'), id('a')], 5).run!.args).not.toContain('--force')
  })
  it('earlier versions of snaps: not those of a snap that is turned off', async () => {
    const { oldSnaps } = await import('../../src/main/system-clean')
    const list = 'Name  Version  Rev  Tracking  Publisher  Notes\ncore24  1  2124  latest/stable  canonical**  base,disabled\ncore24  2  2307  latest/stable  canonical**  base\noff  1  5  latest/stable  someone  disabled\n'
    expect(oldSnaps(list)).toEqual(['core24_2124.snap'])
    expect(oldSnaps('')).toEqual([])
  })
  it('volumes: only those nobody named, as one item that is never recommended', () => {
    const sizes = dev.volumeSizes(`VOLUME NAME  LINKS  SIZE\n${id('a')}  0           40.59MB\npgdata  0  2GB\n${id('b')}  0  0B\n`)
    const v = (Name: string, Anonymous: boolean) => ({ Name, Anonymous, CreatedAt: '2026-12-13T14:37:35.226726043-05:00' })
    const [i, ...more] = dev.unnamedVolumes([v(id('b'), true), v('pgdata', false), v(id('a'), true), v(id('c'), false), v('--all', true)], sizes)
    expect(more).toEqual([])
    expect([i.name, i.bytes, i.recommended, i.run!.args]).toEqual(['2 unnamed volumes', 40_590_000, false, ['volume', 'rm', id('a'), id('b')]])
    expect(new Date(i.used!).toISOString()).toBe('2026-12-13T19:37:35.226Z')
    expect(dev.unnamedVolumes([v('pgdata', false)], sizes)).toEqual([])
  })
  it('images: unused ones by what only they use; recommended only if they can be downloaded again', () => {
    const table = 'REPOSITORY  TAG  IMAGE ID  CREATED  SIZE  SHARED SIZE  UNIQUE SIZE  CONTAINERS\ndocker.io/a  latest  aaaaaaaaaaaa  2 months  16.88MB  16.87MB  3.728kB  0\n<none>  <none>  bbbbbbbbbbbb  2 months ago  1.5GB  0B  1.5GB  0\n'
    const sizes = dev.uniqueSizes(table)
    expect([...sizes]).toEqual([['aaaaaaaaaaaa', 3728], ['bbbbbbbbbbbb', 1.5e9]])
    const old = Date.now() - 60 * 86400_000
    const got = new Map(['a', 'b', 'c', 'd'].map((x) => [id(x), old]))
    const a = { Id: id('a'), Names: ['docker.io/a:latest', 'docker.io/a:2'], RepoDigests: ['docker.io/a@sha256:1'], Size: 16_880_000, Containers: 0 }
    const rows = [a, a, { Id: id('b'), Size: 1.5e9, Containers: 0, History: ['localhost/b:latest'] }, { Id: id('c'), Names: ['localhost/c:latest'], RepoDigests: ['localhost/c@sha256:1'], Size: 1, Containers: 0 }, { Id: id('d'), Names: ['docker.io/d:latest'], RepoDigests: ['docker.io/d@sha256:1'], Size: 1, Containers: 1 }]
    expect(dev.unusedImages(rows, sizes, got).map((x) => [x.name, x.bytes, x.recommended, x.run!.args])).toEqual([
      ['docker.io/a:2', 3728, true, ['rmi', 'docker.io/a:2', 'docker.io/a:latest']],
      ['Old localhost/b (bbbbbbbbbbbb)', 1.5e9, false, ['rmi', id('b')]],
      ['localhost/c:latest', 1, false, ['rmi', 'localhost/c:latest']]
    ])
  })
})

// Real Podman, with its storage and runtime folders in the throwaway home: SM_PODMAN=1
describe.skipIf(!process.env.SM_PODMAN)('real podman', () => {
  it('removes a stopped container and unused images, keeps a running one and its image', async () => {
    const run = path.join(home, 'run')
    mkdirSync(run, { mode: 0o700 })
    process.env.XDG_RUNTIME_DIR = run
    delete process.env.DBUS_SESSION_BUS_ADDRESS
    const podEnv = { PATH: '/usr/bin:/usr/sbin', HOME: home, XDG_RUNTIME_DIR: run, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, XDG_DATA_HOME: process.env.XDG_DATA_HOME }
    const pod = (...a: string[]) => execFileSync('/usr/bin/podman', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: podEnv }).trim()
    const build = (tag: string, file: string) => (text('ctx/Containerfile', file), pod('build', '-q', '-t', tag, at('ctx')))
    try {
      execFileSync('sh', ['-c', `mkdir -p ${at('ctx')} && printf 'int main(void){for(;;)__asm__("pause");}' > ${at('ctx/w.c')} && gcc -static -nostdlib -Wl,-e,main -o ${at('ctx/w')} ${at('ctx/w.c')}`])
      build('localhost/base:1', 'FROM scratch\nCOPY w /w\nCMD ["/w"]\n')
      build('localhost/child:1', 'FROM localhost/base:1\nCOPY w.c /w.c\n')
      pod('tag', 'localhost/child:1', 'localhost/child:2')
      build('localhost/run:1', 'FROM scratch\nCOPY w /r\nCMD ["/r"]\n')
      pod('run', '-d', '--network', 'none', '--name', 'up', 'localhost/run:1')
      pod('create', '--network', 'none', '--name', 'down', 'localhost/base:1')
      await storage.scanHome()
      let list = (await storage.items()).filter((i) => /^(container|image):/.test(i.id))
      expect(list.map((i) => i.name).sort()).toEqual(['down', 'localhost/child:1'])
      let r = await storage.clean(list.map((i) => ({ id: i.id, stamp: i.stamp })))
      expect(r.ok && r.run.items.map((i) => [i.ok, i.message])).toEqual([[true, null], [true, null]])
      list = (await storage.items()).filter((i) => /^(container|image):/.test(i.id))
      expect(list.map((i) => i.name)).toEqual(['localhost/base:1'])
      r = await storage.clean([{ id: list[0].id, stamp: 'other' }])
      expect(r.ok && r.run.items[0].message).toMatch(/changed since/)
      r = await storage.clean(list.map((i) => ({ id: i.id, stamp: i.stamp })))
      expect(r.ok && r.run.items[0].ok).toBe(true)
      expect(pod('ps', '--format', '{{.Names}} {{.Image}}')).toBe('up localhost/run:1')
      // what a build and removed containers leave: a working container, unnamed volumes; a named volume stays
      text('ctx/s.c', 'void _start(void){long t[2]={8,0};long r;__asm__ volatile("syscall":"=a"(r):"a"(35L),"D"(t),"S"(0L):"rcx","r11","memory");__asm__ volatile("syscall"::"a"(60L),"D"(0L));__builtin_unreachable();}')
      execFileSync('gcc', ['-static', '-nostdlib', '-o', at('ctx/sleep8'), at('ctx/s.c')])
      text('ctx/Containerfile', 'FROM localhost/run:1\nCOPY sleep8 /s\nRUN ["/s"]\n')
      const external = () => pod('ps', '-a', '--external', '--format', '{{.State}} {{.ID}}').split('\n').flatMap((l) => l.match(/^storage (\w+)/i)?.[1] ?? [])
      const interrupted = spawn('/usr/bin/podman', ['build', '--isolation', 'chroot', '--layers=false', '-t', 'localhost/never:1', at('ctx')], { stdio: 'pipe', env: podEnv })
      const ran = await new Promise<string>((resolve) => {
        let said = ''
        interrupted.stdout.on('data', (d) => /RUN/.test((said += d)) && setTimeout(() => resolve(said), 1500))
        interrupted.stderr.on('data', (d) => (said += d))
        interrupted.on('exit', (code) => resolve(`it ended by itself (${code}): ${said}`))
      })
      expect(ran).not.toMatch(/ended by itself/)
      interrupted.kill('SIGKILL')
      await new Promise((r) => setTimeout(r, 500))
      expect(external()).toHaveLength(1)
      pod('volume', 'create', 'pgdata')
      pod('create', '--network', 'none', '--name', 'db', '-v', '/data', '-v', 'pgdata:/named', 'localhost/run:1')
      pod('rm', 'db')
      const left = async () => (await storage.items()).filter((i) => i.group === dev.G.podman)
      expect((await left()).map((i) => i.name)).toEqual(['1 unnamed volume']) // the build may still be running
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 86400_000 })
      try {
        list = await left()
        expect(list.map((i) => i.name).sort()).toEqual(['1 unnamed volume', expect.stringMatching(/working-container \(left by a build\)$/)])
        // still mounted: refused, never forced. A restart unmounts it
        const build = list.find((i) => i.id.startsWith('container:'))!
        r = await storage.clean([{ id: build.id, stamp: build.stamp }])
        expect(r.ok && r.run.items[0].message).toMatch(/Restart the computer/)
        pod('unmount', '--force', external()[0])
        r = await storage.clean(list.map((i) => ({ id: i.id, stamp: i.stamp })))
        expect(r.ok && r.run.items.map((i) => [i.ok, i.message])).toEqual([[true, null], [true, null]])
        expect(await left()).toEqual([])
      } finally {
        vi.useRealTimers()
      }
      expect(pod('volume', 'ls', '-q')).toBe('pgdata')
    } finally {
      try {
        pod('rm', '-f', '-t', '0', '--all')
      } catch {}
      execFileSync('/usr/bin/podman', ['unshare', 'sh', '-c', `umount -l ${at('.local/share/containers/storage/overlay')}; rm -rf ${at('.local/share/containers')}`], { env: { PATH: '/usr/bin:/usr/sbin', HOME: home, XDG_RUNTIME_DIR: run } })
    }
  }, 120_000)
})
