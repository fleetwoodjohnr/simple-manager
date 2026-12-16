import { describe, expect, it } from 'vitest'
import { sanitizeSettings } from '../../src/main/store'
import { DEFAULT_SETTINGS } from '../../src/shared/ipc-types'

describe('settings from the renderer', () => {
  it('keeps known keys of the right type and allowed values only', () => {
    const s = sanitizeSettings({ theme: 'dark', mode: 'root', uiScale: 9, updateCheck: 'yes', reduceMotion: true, evil: 1, __proto__: { x: 1 } }, DEFAULT_SETTINGS)
    expect(s.theme).toBe('dark')
    expect(s.mode).toBe('simple')
    expect(s.uiScale).toBe(1)
    expect(s.updateCheck).toBe(true)
    expect(s.reduceMotion).toBe(true)
    expect('evil' in s).toBe(false)
    expect(sanitizeSettings({ temperatureUnit: 'F' }, DEFAULT_SETTINGS).temperatureUnit).toBe('F')
    expect(sanitizeSettings({ cleanupExclude: ['/home/u/keep'], malwareExclude: ['/home/u/VMs'] }, DEFAULT_SETTINGS)).toMatchObject({ cleanupExclude: ['/home/u/keep'], malwareExclude: ['/home/u/VMs'] })
    for (const bad of [['relative'], ['/a\nb'], Array(201).fill('/x')]) expect(sanitizeSettings({ malwareExclude: bad }, DEFAULT_SETTINGS).malwareExclude).toEqual([])
    expect(sanitizeSettings({ temperatureUnit: 'K' }, DEFAULT_SETTINGS).temperatureUnit).toBe('C')
  })
  it('ignores non-objects', () => {
    expect(sanitizeSettings(null, DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS)
    expect(sanitizeSettings('x', DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS)
  })
})
