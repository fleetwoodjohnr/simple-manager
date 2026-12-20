import { describe, expect, it } from 'vitest'
import { shadowedBy } from '../../src/renderer/pages/WindowRules'
import type { WindowRule } from '../../src/shared/ipc-types'

const rule = (match: Partial<WindowRule['match']>, enabled = true): WindowRule => ({
  name: '',
  enabled,
  match: { app: '', wm_class: '', title: '', title_regex: false, type: 'any', ...match },
  actions: { mode: 'default', workspace: 0, monitor: -1, center: false, maximize: false, fullscreen: false, above: false, sticky: false, opacity: 1, no_effects: false, width: 0, height: 0 }
})

describe('window rules that never apply', () => {
  it('is caught by an earlier rule that is on and at least as broad', () => {
    const calc = 'org.gnome.Calculator.desktop'
    expect(shadowedBy([rule({ app: calc }), rule({ app: calc, title: 'Advanced' })], 1)).toBe(0)
    expect(shadowedBy([rule({ app: calc, title: 'Advanced' }), rule({ app: calc })], 1)).toBe(-1) // the earlier one is narrower
    expect(shadowedBy([rule({ app: calc }, false), rule({ app: calc })], 1)).toBe(-1) // off
    expect(shadowedBy([rule({ app: calc, type: 'dialog' }), rule({ app: calc, type: 'normal' })], 1)).toBe(-1)
    expect(shadowedBy([rule({ wm_class: 'Firefox' }), rule({ wm_class: 'firefox ', type: 'dialog' })], 1)).toBe(0)
    expect(shadowedBy([rule({ app: calc })], 0)).toBe(-1)
  })
})
