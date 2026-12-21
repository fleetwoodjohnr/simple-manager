import { describe, expect, it, vi, beforeEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync, rmSync, promises } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const trashItem = vi.fn(async (_p: string) => undefined)
vi.mock('electron', () => ({ shell: { trashItem: (p: string) => trashItem(p) } }))
const { toTrash, trashInfoPath, deletionDate } = await import('../../src/main/trash')

let home: string
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'sm-trash-'))
  vi.stubEnv('XDG_DATA_HOME', path.join(home, '.local/share'))
  trashItem.mockClear()
  return () => rmSync(home, { recursive: true, force: true })
})

describe.skipIf(process.platform !== 'linux')('moving to the Trash without GVFS', () => {
  it('writes the info file the Trash spec asks for, then renames the item into the Trash', async () => {
    const f = path.join(home, 'my notes #1.txt')
    writeFileSync(f, 'x')
    await toTrash(f)
    const trash = path.join(home, '.local/share/Trash')
    expect(existsSync(f)).toBe(false)
    expect(readFileSync(path.join(trash, 'files', 'my notes #1.txt'), 'utf8')).toBe('x')
    const info = readFileSync(path.join(trash, 'info', 'my notes #1.txt.trashinfo'), 'utf8')
    expect(info).toMatch(new RegExp(`^\\[Trash Info\\]\\nPath=${trashInfoPath(f).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\nDeletionDate=\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\n$`))
    expect(info).toContain('my%20notes%20%231.txt')
    expect(trashItem).not.toHaveBeenCalled()
  })
  it('a folder moves whole; a name already in the Trash gets the next free one', async () => {
    for (const n of [1, 2, 3]) {
      mkdirSync(path.join(home, 'target', 'deep'), { recursive: true })
      writeFileSync(path.join(home, 'target', 'deep', 'f'), String(n))
      await toTrash(path.join(home, 'target'))
    }
    const trash = path.join(home, '.local/share/Trash')
    expect(readdirSync(path.join(trash, 'files')).sort()).toEqual(['target', 'target.2', 'target.3'])
    expect(readdirSync(path.join(trash, 'info')).sort()).toEqual(['target.2.trashinfo', 'target.3.trashinfo', 'target.trashinfo'])
    expect(readFileSync(path.join(trash, 'files', 'target.3', 'deep', 'f'), 'utf8')).toBe('3')
  })
  it('a Trash folder that is a link is never used: shell.trashItem instead', async () => {
    mkdirSync(path.join(home, '.local/share/Trash'), { recursive: true })
    mkdirSync(path.join(home, 'elsewhere'))
    symlinkSync(path.join(home, 'elsewhere'), path.join(home, '.local/share/Trash/files'))
    const f = path.join(home, 'a.txt')
    writeFileSync(f, 'x')
    await toTrash(f)
    expect(trashItem).toHaveBeenCalledWith(f)
    expect(readdirSync(path.join(home, 'elsewhere'))).toEqual([])
  })
  it('another filesystem: its info file is taken back and shell.trashItem moves it', async () => {
    const f = path.join(home, 'b.txt')
    writeFileSync(f, 'x')
    const rename = promises.rename
    promises.rename = async () => {
      throw Object.assign(new Error('cross-device'), { code: 'EXDEV' })
    }
    try {
      await toTrash(f)
    } finally {
      promises.rename = rename
    }
    expect(trashItem).toHaveBeenCalledWith(f)
    expect(readdirSync(path.join(home, '.local/share/Trash/info'))).toEqual([])
  })
  it('dates are local time without a zone', () => {
    expect(deletionDate(new Date(2026, 11, 20, 9, 5, 7))).toBe('2026-12-20T09:05:07')
  })
})
