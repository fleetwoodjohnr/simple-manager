import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JavaScript of the GNOME extension
import * as logic from '../../packaging/gnome-extension/studio/islandLogic.js'

const { TABS, addTime, appGroup, clipKind, closedKind, conversion, conversions, fileGroup, freeName, isSecret, monthDays, parseCpu, parseDisks, parseMemory, parseNetwork, parseReminder, remember, screenTime, shownTabs, sizeText, spring, week } = logic
const now = new Date(2026, 11, 24, 14, 30) // a Thursday
const at = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${`${d.getMinutes()}`.padStart(2, '0')}`
const said = (text: string, day: Date | null = null) => { const r = parseReminder(text, now, day); return r && [r.text, at(r.due), r.repeat] }

describe('the dynamic island', () => {
  it('has a setting for each of its tabs', () => {
    const registry = readFileSync(join(__dirname, '../../py/vendor/desktop_studio/customize/registry.py'), 'utf8')
    const block = /ISLAND_TABS = \(([\s\S]*?)\n\)/.exec(registry)![1]
    expect([...block.matchAll(/^ {4}\("(\w+)"/gm)].map(m => m[1])).toEqual(TABS.map(([id]: string[]) => id))
    expect(shownTabs({ tab_ai: false }).map(([id]: string[]) => id)).not.toContain('ai')
    expect(shownTabs(undefined)).toHaveLength(TABS.length)
  })

  it('shows nothing over a full-screen app, a line over a window, then the timer, the song and the time', () => {
    expect(closedKind({ full: true, covered: true, timer: 5, song: {}, idle: 'clock' })).toBe('hidden')
    expect(closedKind({ covered: true, timer: 5, song: {}, idle: 'clock' })).toBe('line')
    expect(closedKind({ timer: 5, song: {}, idle: 'clock' })).toBe('timer')
    expect(closedKind({ song: {}, idle: 'hidden' })).toBe('song')
    expect(closedKind({ idle: 'hidden' })).toBe('hidden')
    expect(closedKind({ idle: 'anything' })).toBe('clock')
    expect([spring(0), spring(1)]).toEqual([0, 1])
  })

  it('understands reminders in words', () => {
    expect(said('call mum 6pm')).toEqual(['call mum', '2026-12-24 18:00', 'none'])
    expect(said('call mum 9am')).toEqual(['call mum', '2026-12-25 9:00', 'none']) // passed today: tomorrow
    expect(said('dentist tomorrow 9:30')).toEqual(['dentist', '2026-12-25 9:30', 'none'])
    expect(said('report friday at 10')).toEqual(['report', '2026-12-25 10:00', 'none'])
    expect(said('tea in 5 min')).toEqual(['tea', '2026-12-24 14:35', 'none'])
    expect(said('rent 1 jan')).toEqual(['rent', '2027-1-1 9:00', 'none'])
    expect(said('water plants every day 7pm')).toEqual(['water plants', '2026-12-24 19:00', 'daily'])
    expect(said('bins every monday 8am')).toEqual(['bins', '2026-12-28 8:00', 'weekly'])
    expect(said('remind me to stretch at 3.15pm')).toEqual(['stretch', '2026-12-24 15:15', 'none'])
    expect(said('cake', new Date(2027, 0, 3))).toEqual(['cake', '2027-1-3 9:00', 'none'])
    expect(said('party 8pm', new Date(2026, 11, 31))).toEqual(['party', '2026-12-31 20:00', 'none'])
  })

  it('says so when it does not understand', () => {
    for (const text of ['', '6pm', 'buy milk', 'party 31 february', 'call 25:00', 'read chapter 12', 'x 13pm']) expect(said(text), text).toBeNull()
    expect(said('call the marching band 5pm')?.[0]).toBe('call the marching band') // no month, no day
  })

  it('knows weeks and months', () => {
    expect([week(new Date(2026, 11, 24)), week(new Date(2027, 0, 1)), week(new Date(2027, 0, 4))]).toEqual([52, 53, 1])
    const days = monthDays(2026, 11, 1)
    expect([days.length, days[0].getDay(), days[0].getDate(), days[1].getDate(), days[41].getMonth()]).toEqual([42, 1, 30, 1, 0])
    expect(monthDays(2026, 10, 0)[0].getDate()).toBe(1) // 1 November 2026 is a Sunday
  })

  it('keeps no passwords, and pinned copies', () => {
    expect(isSecret(['text/plain', 'x-kde-passwordManagerHint'])).toBe(true)
    expect(isSecret(['text/plain', 'text/html'])).toBe(false)
    expect([clipKind(' https://example.org/a '), clipKind('see https://example.org'), clipKind('copy\nfile:///a')]).toEqual(['link', 'text', 'files'])
    let items: { key: string, pinned?: boolean }[] = []
    for (const key of ['a', 'b', 'c', 'a']) items = remember(items, { key }, 3)
    expect(items.map(i => i.key)).toEqual(['a', 'c', 'b'])
    items.find(i => i.key === 'b')!.pinned = true
    for (const key of ['d', 'e', 'f', 'b']) items = remember(items, { key }, 2)
    expect(items.map(i => [i.key, i.pinned])).toEqual([['b', true], ['f', false], ['e', false]])
  })

  it('converts files without a shell and without replacing any', () => {
    expect(fileGroup('Photo.JPEG')).toBe('picture')
    expect(conversions('a.png', () => true).map((c: { to: string }) => c.to)).toEqual(['jpg', 'webp', 'pdf'])
    expect(conversions('a.pdf', (p: string) => p === 'pdftotext').map((c: { to: string }) => c.to)).toEqual(['txt'])
    expect(conversions('a.docx', (p: string) => p === 'soffice')).toEqual([]) // LibreOffice without Writer
    expect([conversions('a.docx', () => false), conversions('a.exe', () => true)]).toEqual([[], []])
    const { argv } = conversion('/x/$(rm -rf ~).mp4', '/x/out.mp3', 'mp3', '/tmp/s')
    expect(argv).toContain('/x/$(rm -rf ~).mp4')
    expect(argv).toContain('-n') // ffmpeg never overwrites
    expect(conversion('/x/My report.docx', '/x/My report.pdf', 'pdf', '/tmp/s').made).toBe('/tmp/s/My report.pdf')
    const taken = (p: string) => ['/x/a.pdf', '/x/a (2).pdf', '/x/b-1.png'].includes(p)
    expect(freeName('/x/a.docx', 'pdf', taken)).toBe('/x/a (3).pdf')
    expect(freeName('/x/b.pdf', 'png', taken)).toBe('/x/b (2).png')
    expect(freeName('/x/c.mkv', 'small.mp4', taken)).toBe('/x/c small.mp4')
  })

  it('reads how busy the computer is', () => {
    expect(parseCpu('cpu  10 0 10 70 10 0 0 0 0 0\ncpu0 1')).toEqual({ total: 100, idle: 80 })
    expect(parseMemory('MemTotal:  1000 kB\nMemFree: 1 kB\nMemAvailable:  250 kB\n')).toBe(75)
    expect(parseMemory('')).toBe(0)
    const disk = (name: string) => ` 259 0 ${name} 1 0 10 0 1 0 20 0 0 0 0`
    expect(parseDisks([disk('nvme0n1'), disk('nvme0n1p1'), disk('dm-0'), disk('sda'), disk('sda1'), disk('loop0')].join('\n'))).toBe(2 * 30 * 512)
    expect(parseNetwork('Inter-|\n face |\n lo: 9 0 0 0 0 0 0 0 9 0\nwlp2s0: 100 0 0 0 0 0 0 0 50 0\n tun0: 7 0 0 0 0 0 0 0 7 0\n')).toBe(150)
    expect(sizeText(1536000)).toBe('1.5 MB')
    expect(appGroup('0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-gnome-firefox-12.scope\n')).toMatch(/firefox-12\.scope$/)
    expect(appGroup('0::/user.slice/user-1000.slice/session-2.scope\n')).toBeNull()
  })

  it('counts screen time and forgets it after two weeks', () => {
    const days = addTime({ '2026-12-01': { a: 60 }, '2026-12-20': { a: 60 }, junk: { a: 1 } }, 'b', 120, now)
    expect(Object.keys(days).sort()).toEqual(['2026-12-20', '2026-12-24'])
    expect(screenTime(days, 1, now)).toMatchObject({ total: 120, apps: [{ app: 'b', seconds: 120 }] })
    expect(screenTime(days, 7, now)).toMatchObject({ total: 180, apps: [{ app: 'b' }, { app: 'a' }] })
    expect(screenTime(days, 1, now).bars.map((b: { seconds: number }) => b.seconds)).toEqual([0, 0, 60, 0, 0, 0, 120])
    expect(screenTime(undefined, 1, now).total).toBe(0)
  })
})
