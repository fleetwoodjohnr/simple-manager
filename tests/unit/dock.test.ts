import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JavaScript of the GNOME extension
import * as dock from '../../packaging/gnome-extension/studio/dockLogic.js'
// @ts-expect-error plain JavaScript of the GNOME extension
import * as chrome from '../../packaging/gnome-extension/studio/chromeLogic.js'

const { iconShape, tileColors, tileFit } = dock
const { barShouldShow, chromeStylesheet, contrast, glassColor, glassOpacity, glassStylesheet, mixHex, readableAccent, resolveChrome } = chrome

const SIZE = 64
/** An icon drawn by a rule: which color a pixel has, or null for none. */
function icon(at: (x: number, y: number) => [number, number, number] | null) {
  const data = new Uint8Array(SIZE * SIZE * 4)
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const c = at(x, y)
      if (c) data.set([...c, 255], (y * SIZE + x) * 4)
    }
  return iconShape(data, SIZE, SIZE, SIZE * 4, 4)
}
const rounded = (from: number, to: number, r: number) => (x: number, y: number) => {
  const d = (v: number) => Math.max(from + r - v, v - (to - 1 - r), 0)
  return x >= from && x < to && y >= from && y < to && Math.hypot(d(x), d(y)) <= r
}

describe('icon tiles', () => {
  it('leaves an icon that already is a tile without one, drawn as large as the others', () => {
    const inside = rounded(6, 58, 12)
    const shape = icon((x, y) => (inside(x, y) ? [40, 90, 220] : null))
    expect(shape.full).toBe(true)
    expect(tileFit(shape, 48).inner).toBe(Math.round((48 * 64) / 52)) // its empty edge falls outside
    expect(tileFit(icon(() => [1, 2, 3]), 48).inner).toBe(48)
  })
  it('puts a circle, a wide or a ragged logo on a tile in its own color', () => {
    const circle = icon((x, y) => (Math.hypot(x - 31.5, y - 31.5) < 30 ? [30, 215, 96] : null))
    const wide = icon((x, y) => (y > 20 && y < 44 ? [230, 40, 40] : null))
    const ragged = icon((x, y) => ((x >> 3) + (y >> 3)) % 2 ? [255, 120, 0] : null)
    for (const s of [circle, wide, ragged]) expect(s.full).toBe(false)
    expect(circle.color).toBe('#1ed760')
    const [top] = tileColors(circle)
    expect(contrast(circle.color, top)).toBeGreaterThan(3)
    expect(tileFit(circle, 48).inner).toBeLessThan(48)
  })
  it('gives a black logo a light tile, and an empty icon none', () => {
    const black = icon((x, y) => (Math.abs(x - y) < 8 ? [12, 12, 12] : null))
    expect(contrast('#0c0c0c', tileColors(black)[1])).toBeGreaterThan(7)
    expect(icon(() => null)).toBeNull()
  })
  it('reads pictures without an alpha channel', () => {
    expect(iconShape(new Uint8Array(12 * 3).fill(200), 3, 4, 9, 3)).toMatchObject({ full: false }) // 3 by 4: not square
  })
})

describe('glass in any color', () => {
  const colors = ['#2a2344', '#12304d', '#17372b', '#45203a', '#26282e', '#ffffff', '#000000', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#808080']
  it('keeps white text readable over the brightest wallpaper', () => {
    for (const color of colors)
      for (const opacity of [0, 0.3, 0.45, 0.7, 1])
        for (const [blurred, behind] of [[true, '#999999'], [false, '#ffffff']] as const) {
          const glass = glassColor(color, opacity, blurred)
          expect(contrast('#ffffff', mixHex(behind, glass, glassOpacity(glass, opacity, blurred))), `${color} ${opacity} ${blurred}`).toBeGreaterThanOrEqual(4.49)
        }
    expect(glassColor('#2a2344', 0.45)).toBe('#2a2344') // the default is used as it is
  })
  it('keeps the highlight readable as text', () => {
    for (const glass of colors.map((c) => glassColor(c, 0.45))) for (const accent of colors) expect(contrast(readableAccent(accent, glass), glass)).toBeGreaterThanOrEqual(4.5)
  })
  it('writes no broken styles', () => {
    for (const gone of [true, false])
      for (const color of ['', '#12304d']) {
        const resolved = resolveChrome({}, true)
        const css = glassStylesheet({ island: !gone, notch: true, menus: true, dock: true, overview: true, gone, color, accent: '#5cc8ff' }, resolved, true) + chromeStylesheet(resolved)
        expect(css).not.toMatch(/undefined|NaN|null|\[object/)
        expect(css.split('{').length).toBe(css.split('}').length)
        expect(css.includes('#smDockGlass')).toBe(gone)
      }
  })
  it('makes notification cards solid: GNOME piles them on top of each other', () => {
    for (const dark of [true, false])
      for (const color of ['', '#12304d', '#ffff00']) {
        const css = glassStylesheet({ menus: true, color, accent: '#5cc8ff' }, resolveChrome({}, dark), dark)
        // The last rule for a selector counts.
        const shade = (state: string) => [...css.matchAll(/([^{}]+)\{ background-color: ([^;]+);/g)].filter(([, to]) => to.split(',').some((one: string) => one.trim() === `.popup-menu-content .message${state}`)).at(-1)?.[2]
        const shades = ['', ':hover', ':active', ':second-in-stack', ':lower-in-stack'].map(shade)
        for (const one of shades) {
          expect(one, `${dark} ${color} ${shades}`).toMatch(/^#[0-9a-f]{6}$/)
          expect(contrast(dark ? '#ffffff' : '#222226', one!)).toBeGreaterThanOrEqual(4.5)
        }
        expect(new Set([shades[0], shades[3], shades[4]]).size).toBe(3)
      }
  })
  it('has no bar while its buttons are in the dock, except on the lock screen', () => {
    for (const mode of ['always', 'auto', 'hover']) {
      expect(barShouldShow({ mode, gone: true })).toBe(false)
      expect(barShouldShow({ mode, gone: true, overview: true })).toBe(false)
      expect(barShouldShow({ mode, gone: true, locked: true })).toBe(true)
    }
  })
})
