// The cleanup rules (docs/CLEANUP_SAFETY.md) against a throwaway home: what is offered, what never is, and the checks
// made again before anything is moved.
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { promises as fs, existsSync, mkdirSync, readdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { CACHEDIR_SIGNATURE } from '../../src/main/storage-scan'

const home = mkdtempSync(path.join(os.tmpdir(), 'sm-storage-'))
process.env.HOME = home
process.env.XDG_CONFIG_HOME = path.join(home, '.config')
process.env.XDG_DATA_HOME = path.join(home, '.local/share')
const trash = path.join(home, '.local/share/Trash')
const big = (rel: string, mb = 2, fill = 1) => {
  mkdirSync(path.dirname(path.join(home, rel)), { recursive: true })
  writeFileSync(path.join(home, rel), Buffer.alloc(mb * 1_000_000, fill))
}
const tag = (rel: string) => {
  mkdirSync(path.join(home, rel), { recursive: true })
  writeFileSync(path.join(home, rel, 'CACHEDIR.TAG'), `${CACHEDIR_SIGNATURE}\n`)
}
const age = (rel: string, days: number) => {
  const t = new Date(Date.now() - days * 86400_000)
  utimesSync(path.join(home, rel), t, t)
}
const userDirs = (download: string) => {
  mkdirSync(process.env.XDG_CONFIG_HOME!, { recursive: true })
  writeFileSync(path.join(process.env.XDG_CONFIG_HOME!, 'user-dirs.dirs'), `XDG_DOWNLOAD_DIR="${download}"\n`)
}

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd() },
  // Like gio's trash: a rename into the Trash in home
  shell: {
    trashItem: async (p: string) => {
      mkdirSync(path.join(trash, 'files'), { recursive: true })
      mkdirSync(path.join(trash, 'info'), { recursive: true })
      const name = `${path.basename(p)}.${Math.random().toString(36).slice(2, 6)}`
      renameSync(p, path.join(trash, 'files', name))
      writeFileSync(path.join(trash, 'info', `${name}.trashinfo`), `[Trash Info]\nPath=${p}\n`)
    }
  }
}))
vi.mock('../../src/main/github', () => ({ downloads: () => path.join(process.env.XDG_CONFIG_HOME!, 'simple-manager/downloads') }))
const files = new Map<string, string>()
const excluded: string[] = []
vi.mock('../../src/main/store', () => ({
  userFile: (n: string) => `/mem/${n}`,
  readJson: async (f: string, fallback: unknown) => (files.has(f) ? JSON.parse(files.get(f)!) : fallback),
  atomicWrite: async (f: string, d: string) => void files.set(f, d),
  getSettings: async () => ({ cleanupExclude: excluded })
}))
vi.mock('../../src/main/activity', () => ({ record: () => {} }))
// The worker, run in this thread
vi.mock('../../src/main/storage-worker?nodeWorker', async () => {
  const { scan, duplicates } = await import('../../src/main/storage-scan')
  return {
    default: ({ workerData }: { workerData: { job: string; root: string; files: never } }) => {
      const w = Object.assign(new EventEmitter(), { terminate: async () => 0, postMessage: () => {} })
      void (workerData.job === 'scan' ? scan(workerData.root) : duplicates(workerData.files)).then((result) => w.emit('message', { type: 'done', result }))
      return w
    }
  }
})
const storage = await import('../../src/main/storage')

// A program named like a browser, so its cache counts as in use
const bin = mkdtempSync(path.join(os.tmpdir(), 'sm-bin-'))
// A script: its process is named after its file (a copied /bin/sleep may be a multi-call coreutils that exits when
// called by another name)
writeFileSync(path.join(bin, 'firefox'), '#!/bin/sh\nwhile :; do sleep 1; done\n', { mode: 0o755 })
const firefox = spawn(path.join(bin, 'firefox'), [], { stdio: 'ignore' })
afterAll(() => {
  firefox.kill()
  rmSync(home, { recursive: true, force: true })
  rmSync(bin, { recursive: true, force: true })
})

beforeAll(async () => {
  big('Documents/thesis.pdf') // your own file: never offered
  age('Documents/thesis.pdf', 400)
  big('old-at-home.bin')
  age('old-at-home.bin', 400)
  big('.cache/thumbnails/large/a.png')
  big('.cache/mozilla/firefox/abc.default/cache2/entries/x')
  tag('project/app/target')
  big('project/app/target/debug/app')
  tag('project/app/target/debug/incremental') // inside a tagged folder: the outer one is offered
  big('project/app/target/debug/incremental/x')
  tag('project/app/.venv') // a Python environment: never
  big('project/app/.venv/lib/x.so')
  tag('.local/share/containers/storage/overlay/abc/diff/var/cache/fontconfig') // a container image layer: never
  big('.local/share/containers/storage/overlay/abc/diff/var/cache/fontconfig/x')
  tag('.local/share/Trash/files/target') // already in the Trash: never
  big('.local/share/Trash/files/target/x')
  mkdirSync(path.join(trash, 'info'), { recursive: true })
  writeFileSync(path.join(trash, 'info', 'target.trashinfo'), '[Trash Info]\n')
  big('Downloads/old.zip')
  age('Downloads/old.zip', 200)
  big('Downloads/new.zip')
  big('Downloads/setup.rpm')
  big('Downloads/old folder/recent.txt') // an old folder with something changed inside: not old
  age('Downloads/old folder', 300)
  symlinkSync(path.join(home, 'Documents'), path.join(home, 'Downloads', 'docs-link'))
  big('.config/simple-manager/downloads/left-behind.AppImage')
  age('.config/simple-manager/downloads/left-behind.AppImage', 3)
  userDirs('$HOME/Downloads')
  expect(await storage.scanHome()).toEqual({ ok: true })
})

const names = async () => (await storage.items()).map((i) => `${i.class} ${i.name}`).sort()

describe('the cleanup list', () => {
  it('offers only what the rules allow', async () => {
    expect(await names()).toEqual(
      [
        'regenerable Firefox cache (cache2)',
        'regenerable Thumbnails',
        'regenerable project/app/target',
        'review old.zip',
        'review setup.rpm',
        'safe left-behind.AppImage'
      ].sort()
    )
  })
  it('Downloads pointed at home (turned off) offers nothing from home', async () => {
    userDirs('$HOME/')
    expect((await names()).filter((n) => n.startsWith('review'))).toEqual([])
    userDirs('$HOME/Downloads')
  })
  it('skips process enumeration if no browser cache is present', async () => {
    const browser = path.join(home, '.cache/mozilla/firefox')
    const other = path.join(home, '.cache/other')
    renameSync(browser, other)
    try {
      expect(await storage.scanHome()).toEqual({ ok: true })
      const reads = vi.spyOn(fs, 'readdir')
      try {
        expect(await names()).toContain('regenerable Thumbnails')
        expect(reads.mock.calls.some(([dir]) => dir === '/proc')).toBe(false)
      } finally {
        reads.mockRestore()
      }
    } finally {
      renameSync(other, browser)
      expect(await storage.scanHome()).toEqual({ ok: true })
    }
  })
  it('an open browser blocks its cache', async () => {
    const ff = (await storage.items()).find((i) => i.name.startsWith('Firefox'))!
    expect(ff.blockedBy).toMatch(/Firefox is open/)
    const r = await storage.clean([{ id: ff.id, stamp: null }])
    expect(r.ok && r.run.items[0]).toMatchObject({ ok: false, message: ff.blockedBy })
    expect(existsSync(ff.path)).toBe(true)
  })
})

describe('moving to the Trash', () => {
  it('a file changed since review is refused; unchanged, it moves', async () => {
    const zip = (await storage.items()).find((i) => i.name === 'old.zip')!
    expect(zip.stamp).toBeTruthy()
    age('Downloads/old.zip', 199)
    let r = await storage.clean([{ id: zip.id, stamp: zip.stamp }])
    expect(r.ok && r.run.items[0]).toMatchObject({ ok: false, message: expect.stringMatching(/changed/) })
    expect(existsSync(zip.path)).toBe(true)
    const again = (await storage.items()).find((i) => i.name === 'old.zip')!
    r = await storage.clean([{ id: again.id, stamp: again.stamp }])
    expect(r.ok && r.run.items[0]).toMatchObject({ ok: true, name: 'old.zip' })
    expect(existsSync(zip.path)).toBe(false)
  })
  it('refuses a rewritten cache marker even with the original directory identity', async () => {
    const target = (await storage.items()).find((i) => i.name === 'project/app/target')!
    expect(target.stamp).toBeTruthy()
    const marker = path.join(target.path, 'CACHEDIR.TAG')
    writeFileSync(marker, 'unmarked')
    try {
      const r = await storage.clean([{ id: target.id, stamp: target.stamp }])
      expect(r.ok && r.run.items[0]).toMatchObject({ ok: false, message: expect.stringMatching(/marker/) })
      expect(existsSync(target.path)).toBe(true)
    } finally {
      tag('project/app/target')
    }
  })
  it('a symbolic link put on the way since the scan is refused', async () => {
    const target = (await storage.items()).find((i) => i.name === 'project/app/target')!
    renameSync(path.join(home, 'project/app'), path.join(home, 'elsewhere'))
    symlinkSync(path.join(home, 'elsewhere'), path.join(home, 'project/app'))
    const r = await storage.clean([{ id: target.id, stamp: null }])
    expect(r.ok && r.run.items[0]).toMatchObject({ ok: false, message: expect.stringMatching(/symbolic link/) })
    expect(existsSync(path.join(home, 'elsewhere/target/debug/app'))).toBe(true)
  })
  it('a build folder is deleted for good, not moved to the Trash, and a link inside it takes nothing of yours', async () => {
    big('project/tool/target/release/tool', 2)
    tag('project/tool/target')
    symlinkSync(path.join(home, 'Documents'), path.join(home, 'project/tool/target/docs'))
    expect(await storage.scanHome()).toEqual({ ok: true })
    const build = (await storage.items()).find((i) => i.name === 'project/tool/target')!
    expect(build.class).toBe('regenerable')
    expect(build.recovery).toMatch(/^Deleted for good/)
    const inTrash = () => (existsSync(path.join(trash, 'files')) ? readdirSync(path.join(trash, 'files')) : [])
    const before = inTrash()
    const r = await storage.clean([{ id: build.id, stamp: build.stamp }])
    expect(r.ok && r.run.items[0]).toMatchObject({ ok: true, deleted: true, name: 'project/tool/target' })
    expect(existsSync(path.join(home, 'project/tool/target'))).toBe(false)
    expect(existsSync(path.join(home, 'project/tool'))).toBe(true)
    expect(inTrash()).toEqual(before)
    expect(existsSync(path.join(home, 'Documents/thesis.pdf'))).toBe(true)
    expect(r.ok && storage.cleanSummary(r.run)).toBe('1 deleted for good (made again when needed), of 1')
  })
  it('a reviewed file swapped for a link to one of yours is refused, and yours stays', async () => {
    big('Downloads/swap.zip')
    age('Downloads/swap.zip', 200)
    const swap = (await storage.items()).find((i) => i.name === 'swap.zip')!
    rmSync(swap.path)
    symlinkSync(path.join(home, 'Documents/thesis.pdf'), swap.path)
    const r = await storage.clean([{ id: swap.id, stamp: swap.stamp }])
    expect(r.ok && r.run.items[0].ok).toBe(false)
    expect(existsSync(path.join(home, 'Documents/thesis.pdf'))).toBe(true)
    rmSync(swap.path)
  })
  it('Stop: what was moved stays moved, the rest is left and named', async () => {
    for (const n of ['a', 'b', 'c']) big(`Downloads/stop-${n}.zip`), age(`Downloads/stop-${n}.zip`, 200)
    const chosen = (await storage.items()).filter((i) => /^stop-/.test(i.name)).sort((x, y) => x.name.localeCompare(y.name))
    expect(chosen).toHaveLength(3)
    const { promises } = await import('node:fs')
    const rename = promises.rename
    promises.rename = async (a, b) => (await rename(a, b), storage.stopClean()) // Stop pressed while the first moves
    try {
      const r = await storage.clean(chosen.map((i) => ({ id: i.id, stamp: i.stamp })))
      expect(r.ok && r.run.items.map((i) => [i.name, i.ok, i.message])).toEqual([['stop-a.zip', true, null], ['stop-b.zip', false, 'Stopped before it was moved.'], ['stop-c.zip', false, 'Stopped before it was moved.']])
    } finally {
      promises.rename = rename
    }
    expect([existsSync(chosen[0].path), existsSync(chosen[1].path), existsSync(chosen[2].path)]).toEqual([false, true, true])
    // the next cleanup isn't stopped by the last Stop
    const r = await storage.clean([{ id: chosen[1].id, stamp: chosen[1].stamp }])
    expect(r.ok && r.run.items[0].ok).toBe(true)
  })
  it('ids the page makes up are refused', async () => {
    const r = await storage.clean([{ id: 'download:../Documents/thesis.pdf', stamp: null }])
    expect(r.ok && r.run.items[0].ok).toBe(false)
    expect(existsSync(path.join(home, 'Documents/thesis.pdf'))).toBe(true)
  })
})

describe('emptying the Trash', () => {
  it('only after a review of the current Trash; an item added since stays; nothing outside the Trash goes', async () => {
    const s = await storage.status()
    expect(s.trash!.items).toBeGreaterThan(0)
    expect(await storage.emptyTrash('0'.repeat(64))).toMatchObject({ ok: false, message: 'Review the current Trash before emptying it.' })
    const r = await storage.reviewTrash()
    expect(r.ok && r.value.items).toBe(s.trash!.items)
    big('.local/share/Trash/files/added-later/x', 2, 9)
    writeFileSync(path.join(trash, 'info/added-later.trashinfo'), '[Trash Info]\nPath=/x\n')
    const done = await storage.emptyTrash(r.ok ? r.value.review : '')
    expect(done).toMatchObject({ ok: true, message: expect.stringMatching(/^All \d+ items deleted, /) })
    expect(await storage.emptyTrash(r.ok ? r.value.review : '')).toMatchObject({ ok: false }) // a review is used once
    expect(readdirSync(path.join(trash, 'files'))).toEqual(['added-later'])
    expect((await storage.status()).trash).toEqual({ items: 1, result: done.message })
    const again = await storage.reviewTrash()
    expect(await storage.emptyTrash(again.ok ? again.value.review : '')).toMatchObject({ ok: true, message: expect.stringMatching(/^All 1 items deleted/) })
    expect((await storage.status()).trash).toMatchObject({ items: 0 })
    // what the review can't check is named in the result too: "All items deleted" was said over 3 GB still there
    big('.local/share/Trash/files/no-info/x', 2, 9)
    big('.local/share/Trash/files/fine/x', 2, 9)
    writeFileSync(path.join(trash, 'info/fine.trashinfo'), '[Trash Info]\nPath=/x\n')
    const third = await storage.reviewTrash()
    expect(await storage.emptyTrash(third.ok ? third.value.review : '')).toMatchObject({ ok: true, message: expect.stringMatching(/^1 of 2 items deleted, .* Left in the Trash: no-info \(it has no Trash information file\)\.$/) })
    rmSync(path.join(trash, 'files/no-info'), { recursive: true })
    expect(existsSync(path.join(home, 'Documents/thesis.pdf'))).toBe(true)
  })
})

describe('duplicates', () => {
  it('app data whose folder isn’t hidden is left out', () => {
    expect(['Pictures/a.jpg', 'project/x/out.bin'].every(storage.ownFile)).toBe(true)
    expect(['VirtualBox VMs/w.vdi', 'go/pkg/mod/x.zip', 'snap/firefox/common/x', 'project/node_modules/x/big.wasm', '.local/share/Steam/x'].some(storage.ownFile)).toBe(false)
  })
  it('a copy moves only while still byte-for-byte the same as the one kept', async () => {
    for (const n of ['a', 'b', 'c']) big(`Pictures/${n}.jpg`, 2, 7)
    await storage.scanHome()
    const d = await storage.findDuplicates()
    const pics = d.ok ? d.groups.find((g) => g.files.some((f) => f.path.endsWith('a.jpg')))! : null
    expect(pics?.files.map((f) => path.basename(f.path)).sort()).toEqual(['a.jpg', 'b.jpg', 'c.jpg'])
    const [a, b, c] = ['a', 'b', 'c'].map((n) => path.join(home, 'Pictures', `${n}.jpg`))
    expect(await storage.trashCopy({ path: a, keep: path.join(home, 'Documents/thesis.pdf') })).toMatchObject({ ok: false })
    expect(await storage.trashCopy({ path: c, keep: a })).toEqual({ ok: true })
    expect(existsSync(c)).toBe(false)
    big('Pictures/b.jpg', 2, 8) // the one to keep changed since the search
    expect(await storage.trashCopy({ path: a, keep: b })).toMatchObject({ ok: false, message: expect.stringMatching(/changed/) })
    expect(existsSync(a)).toBe(true)
  })
})

describe('unsafe home Trash layouts', () => {
  it('refuses linked files and info directories even when a previous review exists', async () => {
    big('.local/share/Trash/files/report')
    writeFileSync(path.join(trash, 'info/report.trashinfo'), '[Trash Info]\n')
    const r = await storage.reviewTrash()
    expect(r.ok).toBe(true)
    for (const sub of ['files', 'info']) {
      const dir = path.join(trash, sub)
      renameSync(dir, dir + '.real')
      symlinkSync(path.join(home, 'Documents'), dir)
      try {
        expect((await storage.status()).trash).toMatchObject({ items: null, result: expect.stringMatching(/couldn’t be checked/) })
        expect(await storage.reviewTrash()).toMatchObject({ ok: false })
        expect(await storage.emptyTrash(r.ok ? r.value.review : '')).toMatchObject({ ok: false })
        expect(existsSync(path.join(home, 'Documents/thesis.pdf'))).toBe(true)
      } finally {
        rmSync(dir)
        renameSync(dir + '.real', dir)
      }
    }
  })
})

describe('the largest files', () => {
  it('only a file of the last scan, unchanged; a program is not opened; to the Trash after the checks', async () => {
    big('Videos/huge.mkv', 30)
    writeFileSync(path.join(home, 'run-me.sh'), Buffer.alloc(25_000_000, 1), { mode: 0o755 })
    expect(await storage.scanHome()).toEqual({ ok: true })
    const huge = path.join(home, 'Videos/huge.mkv')
    expect(await storage.largestAction({ op: 'trash', path: path.join(home, 'Documents/thesis.pdf/../../.bashrc') })).toMatchObject({ ok: false })
    expect(await storage.largestAction({ op: 'delete', path: huge })).toMatchObject({ ok: false })
    expect(await storage.largestAction({ op: 'open', path: path.join(home, 'run-me.sh') })).toEqual({ ok: false, message: 'It’s a program, so it isn’t opened from here. Use Show in folder.' })
    utimesSync(huge, new Date(), new Date())
    expect(await storage.largestAction({ op: 'trash', path: huge })).toEqual({ ok: false, message: 'huge.mkv changed since the scan. Scan again.' })
    expect(existsSync(huge)).toBe(true)
    expect(await storage.scanHome()).toEqual({ ok: true })
    expect(await storage.largestAction({ op: 'trash', path: huge })).toEqual({ ok: true })
    expect(existsSync(huge)).toBe(false)
    expect(await storage.largestAction({ op: 'trash', path: huge })).toMatchObject({ ok: false }) // gone from the list
  })
})
