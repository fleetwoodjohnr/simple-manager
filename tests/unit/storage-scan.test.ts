import { execFileSync, spawnSync } from 'node:child_process'
import { linkSync, mkdirSync, mkdtempSync, openSync, closeSync, ftruncateSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { CACHEDIR_SIGNATURE, duplicates, fileType, sameBytes, scan } from '../../src/main/storage-scan'

const root = mkdtempSync(path.join(os.tmpdir(), 'sm-scan-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const w = (rel: string, data: string | Buffer) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  writeFileSync(path.join(root, rel), data)
}
const MB = (n: number, fill = 1) => Buffer.alloc(n * 1_000_000, fill)

w('Documents/report.pdf', MB(2))
w('Pictures/a.jpg', MB(3, 7))
w('Pictures/copy of a.jpg', MB(3, 7)) // a real copy
w('Pictures/same size.jpg', MB(3, 8)) // same size, other bytes
linkSync(path.join(root, 'Pictures/a.jpg'), path.join(root, 'Pictures/hardlink.jpg')) // one file, two names
w('.cache/app/big.bin', MB(4))
w('.local/share/dup.jpg', MB(3, 7)) // a copy in app data: not offered as a duplicate
w('project/target/CACHEDIR.TAG', `${CACHEDIR_SIGNATURE}\n# cargo\n`)
w('project/target/debug/app', MB(1))
w('project/fake/CACHEDIR.TAG', 'not the signature\n')
symlinkSync(path.join(root, 'Documents'), path.join(root, 'link-to-docs'))
symlinkSync(root, path.join(root, 'Documents', 'loop')) // a loop, if links were followed
symlinkSync('/etc', path.join(root, 'outside'))
const sparse = openSync(path.join(root, 'sparse.img'), 'w')
ftruncateSync(sparse, 50_000_000) // 50 MB that uses no blocks
closeSync(sparse)

describe('scan', () => {
  it('sizes add up, hard links count once, links are never followed', async () => {
    const r = await scan(root, { minDir: 0 })
    const pics = r.dirs['Pictures']
    expect(pics.files).toBe(3) // a.jpg, its copy, same size; the hard link is the same file as a.jpg
    expect(pics.size).toBe(9_000_000)
    expect(r.totals.hardLinked).toBe(3_000_000)
    expect(r.skipped.symlinks).toBe(3)
    expect(r.dirs['Documents'].dirs).toEqual([]) // "loop" is a link, not a folder
    expect(r.dirs['']).toMatchObject({ files: r.totals.files, size: r.totals.size })
    expect(Object.keys(r.dirs).some((k) => k.startsWith('outside') || k.startsWith('link-to-docs'))).toBe(false)
    expect(r.totals.size).toBe(2e6 + 9e6 + 4e6 + 3e6 + 1e6 + 50e6 + r.dirs['project/target'].own + r.dirs['project/fake'].own)
  })
  it('logical against allocated size: a sparse file uses almost nothing', async () => {
    const r = await scan(root, { minDir: 0 })
    const img = r.largest.find((f) => f.path.endsWith('sparse.img'))!
    expect(img.size).toBe(50_000_000)
    expect(img.alloc).toBeLessThan(100_000)
    expect(r.totals.sparse).toBeGreaterThanOrEqual(49_900_000)
    expect(r.largest[0].path.endsWith('sparse.img')).toBe(false) // ordered by space actually used
  })
  it('small folders are left out, their space still counted in their parent', async () => {
    const all = await scan(root, { minDir: 0 })
    const kept = await scan(root)
    expect(kept.dirs['project/fake']).toBeUndefined()
    expect(kept.dirs['project'].dirs).toEqual(['target'])
    expect(kept.dirs[''].alloc).toBe(all.dirs[''].alloc)
    expect(kept.totals).toEqual(all.totals)
  })
  it('a cache tag counts only with the standard signature', async () => {
    const r = await scan(root, { minDir: 0 })
    expect(r.dirs['project/target'].cacheTag).toBe(true)
    expect(r.dirs['project/fake'].cacheTag).toBeUndefined()
  })
  it('types and duplicate candidates (no hidden folders)', async () => {
    const r = await scan(root, { minDir: 0 })
    expect(r.types['Pictures'].files).toBe(4) // the copy in app data is a picture too
    expect(fileType('x.AppImage')).toBe('Disk images and installers')
    expect(r.dupCandidates.some((f) => f.path.includes('.cache') || f.path.includes('.local'))).toBe(false)
    expect(r.dupCandidates.some((f) => f.path.includes(path.join('project', 'target')))).toBe(false) // build output
  })
  it.runIf(process.platform === 'linux' && spawnSync('unshare', ['-rm', 'true']).status === 0)('another filesystem inside is listed, not entered', () => {
    // A tmpfs mounted inside, in a private mount namespace (nothing on the real system is mounted)
    const inner = path.join(root, 'mnt')
    mkdirSync(inner, { recursive: true })
    const script = `import { scan } from ${JSON.stringify(path.resolve('src/main/storage-scan.ts'))}; const r = await scan(${JSON.stringify(root)}); console.log(JSON.stringify({ mounts: r.skipped.mounts, inside: Object.keys(r.dirs).filter((k) => k.startsWith('mnt')) }))`
    const out = execFileSync('unshare', ['-rm', 'sh', '-c', `mount -t tmpfs tmpfs "$1" && echo secret > "$1/inside.txt" && exec node --input-type=module -e "$2"`, 'sh', inner, script], { encoding: 'utf8' })
    expect(JSON.parse(out)).toEqual({ mounts: [inner], inside: [] })
  })
})

describe('duplicates', () => {
  it('real copies only: not same-size files, not hard links, not app data', async () => {
    const r = await scan(root, { minDir: 0 })
    const groups = await duplicates(r.dupCandidates)
    expect(groups).toHaveLength(1)
    expect(groups[0].files.map((f) => path.basename(f.path)).sort()).toEqual(['a.jpg', 'copy of a.jpg'].sort())
    expect(await sameBytes(path.join(root, 'Pictures/a.jpg'), path.join(root, 'Pictures/copy of a.jpg'))).toBe(true)
    expect(await sameBytes(path.join(root, 'Pictures/a.jpg'), path.join(root, 'Pictures/same size.jpg'))).toBe(false)
  })
  it('small files: the partial hash covers them whole', async () => {
    const d = mkdtempSync(path.join(root, 'small-'))
    writeFileSync(path.join(d, 'x'), 'same')
    writeFileSync(path.join(d, 'y'), 'same')
    writeFileSync(path.join(d, 'z'), 'diff')
    const files = ['x', 'y', 'z'].map((n, i) => ({ path: path.join(d, n), size: 4, dev: 1, ino: i, mtime: 0 }))
    expect((await duplicates(files)).map((g) => g.files.length)).toEqual([2])
  })
})
