import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JavaScript of the GNOME extension
import * as grid from '../../packaging/gnome-extension/studio/iconGridLogic.js'

const { cellSizes, closeRows, gridOn, moveToCells, withCells } = grid

// As in Desktop Icons NG 107
const ENUMS = `export var ICON_SIZE = {'tiny': 36, 'small': 48, 'standard': 64, 'large': 96};
export var ICON_WIDTH = {'tiny': 70, 'small': 90, 'standard': 120, 'large': 130};
export var ICON_HEIGHT = {'tiny': 80, 'small': 90, 'standard': 106, 'large': 138};
export var FileType = {NONE: null};
`
const area = (more = {}) => ({ x: 0, y: 0, width: 1536, height: 864, scaleFactor: 1, marginTop: 36, marginBottom: 78, marginLeft: 0, marginRight: 0, windowMarginTop: 0, windowMarginBottom: 0, windowMarginLeft: 0, windowMarginRight: 0, ...more })
const normal = cellSizes(ENUMS, 'normal').small
const tight = cellSizes(ENUMS, 'much-closer').small
const cellOf = (p: { x: number; y: number }, g: ReturnType<typeof gridOn>) => [Math.floor((p.x - g.x) / Math.floor(g.width / g.columns)), Math.floor((p.y - g.y) / Math.floor(g.height / g.rows))]

describe('cells of desktop icons', () => {
  it('get smaller step by step, never larger, for every icon size', () => {
    const all = ['normal', 'closer', 'much-closer'].map((s) => cellSizes(ENUMS, s))
    expect(all[0]).toEqual({ tiny: [70, 80], small: [90, 90], standard: [120, 106], large: [130, 138] })
    for (const size of ['tiny', 'small', 'standard', 'large'])
      for (const i of [0, 1]) {
        expect(all[1][size][i]).toBeLessThanOrEqual(all[0][size][i])
        expect(all[2][size][i]).toBeLessThanOrEqual(all[1][size][i])
      }
    expect(tight[0]).toBeLessThan(80)
  })
  it('are written into enums.js and nothing else is changed', () => {
    const cells = cellSizes(ENUMS, 'much-closer')
    const out = withCells(ENUMS, cells)
    expect(cellSizes(out, 'normal')).toEqual(Object.fromEntries(Object.entries(cells).map(([s, c]) => [s, (c as number[]).slice(0, 2)])))
    expect(out.replace(/ICON_(WIDTH|HEIGHT).*/g, '')).toBe(ENUMS.replace(/ICON_(WIDTH|HEIGHT).*/g, ''))
  })
  it('keep their height instead of filling the screen', () => {
    const line = 'this._maxRows = Math.floor(this._height / (Prefs.getDesiredHeight() + 4 * elementSpacing));'
    expect(closeRows(`a;\n${line}\nb;`)).toBe(`a;\n${line} this._height = this._maxRows * (Prefs.getDesiredHeight() + 4 * elementSpacing);\nb;`)
    expect(closeRows('something else')).toBeNull()
  })
  it('stay as they are when enums.js looks different', () => {
    expect(cellSizes('export const sizes = [1, 2]', 'closer')).toBeNull()
    expect(cellSizes(ENUMS.replace("'small': 90, ", ''), 'closer')).toBeNull()
  })
})

describe('icons in another grid', () => {
  const from = gridOn(area(), normal)
  const to = gridOn(area(), tight)
  // Desktop Icons NG saves places without the bar's margin while it starts and with it later
  const at = (c: number, r: number, g = from, margin = 0) => ({ x: g.x + Math.floor((g.width * c) / g.columns) + 2, y: g.y + Math.floor((g.height * r) / g.rows) + 2 + margin })

  it('is the grid measured on a real 1536 by 864 screen', () => expect([from.columns, from.rows, from.y, from.top]).toEqual([15, 7, 0, 36]))
  it('keep their column and row, there and back, whichever way their places were saved', () => {
    const cells = [0, 1, 2, 3].flatMap((c) => [0, 1, 2, 3, 4, 5, 6].map((r) => [c, r]))
    for (const margin of [0, 36]) {
      const moved = moveToCells(cells.map(([c, r]) => at(c, r, from, margin)), [area()], normal, tight)
      const back = moveToCells(moved, [area()], tight, normal)
      for (const [places, g] of [[moved, to], [back, from]]) {
        expect(places.map((p: { x: number; y: number }) => cellOf(p, g))).toEqual(cells) // read without the margin
        expect(places.map((p: { x: number; y: number }) => cellOf({ x: p.x, y: p.y - 36 }, g))).toEqual(cells) // and with it
      }
    }
  })
  it('from an older layout go to the cell they are shown in', () => {
    // y as found on a real desktop: saved when the bar and the dock had other heights
    const moved = moveToCells([136, 247, 357, 468, 578, 689].map((y) => ({ x: 2, y })), [area()], normal, normal)
    expect(moved.map((p: { x: number; y: number }) => cellOf(p, from)[1])).toEqual([1, 2, 3, 4, 5, 6])
  })
  it('never share a cell, and stay on the screen when the new grid has fewer', () => {
    const icons = Array.from({ length: to.rows * 3 }, (_, i) => at(Math.floor(i / to.rows), i % to.rows, to))
    const moved = moveToCells([...icons, { x: 9999, y: -50 }, icons[0]], [area()], tight, normal)
    expect(new Set(moved.map((p: { x: number; y: number }) => cellOf(p, from).join())).size).toBe(icons.length + 2)
    for (const p of moved) expect(p.x >= 0 && p.x < 1536 && p.y >= 36 && p.y < 786).toBe(true)
  })
  it('stay on their own display', () => {
    const two = [area(), area({ x: 1536, width: 1920, height: 1080, marginTop: 0, marginBottom: 0 })]
    const [a, b] = moveToCells([at(1, 1), { x: 1536 + 210, y: 230 }], two, normal, tight)
    expect(a.x).toBeLessThan(1536)
    expect(b.x).toBeGreaterThan(1536)
  })
  it('are left alone without a display', () => expect(moveToCells([at(0, 0)], [], normal, tight)).toEqual([null]))
})
