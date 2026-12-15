import { describe, expect, it } from 'vitest'
import { build, describe as words, fromEvent, parse } from '../../src/shared/accelerator'

const press = (o: Partial<Parameters<typeof fromEvent>[0]>) => fromEvent({ key: '', code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...o })

describe('key combinations', () => {
  it('turns a key press into GNOME’s notation', () => {
    expect(build(press({ key: 'ArrowLeft', code: 'ArrowLeft', metaKey: true, altKey: true })!)).toBe('<Super><Alt>Left')
    expect(build(press({ key: 'T', code: 'KeyT', metaKey: true, shiftKey: true })!)).toBe('<Super><Shift>t')
    // Shift+1 types "!" but is still the 1 key
    expect(build(press({ key: '!', code: 'Digit1', ctrlKey: true, shiftKey: true })!)).toBe('<Control><Shift>1')
    expect(build(press({ key: 'F5', code: 'F5' })!)).toBe('F5')
    expect(build(press({ key: ' ', code: 'Space', metaKey: true })!)).toBe('<Super>space')
  })
  it('ignores a modifier pressed alone and keys it cannot name', () => {
    expect(press({ key: 'Meta', code: 'MetaLeft', metaKey: true })).toBeNull()
    expect(press({ key: 'Shift', code: 'ShiftLeft', shiftKey: true })).toBeNull()
    expect(press({ key: 'MediaPlayPause', code: 'MediaPlayPause' })).toBeNull()
  })
  it('reads and describes what GNOME stores, however it is written', () => {
    expect(parse('<Primary><Alt>Delete')).toEqual({ super: false, ctrl: true, alt: true, shift: false, key: 'Delete' })
    expect(parse('<super>Q')?.key).toBe('q')
    expect(words('<Super><Alt>Left')).toBe('Super + Alt + Left arrow')
    expect(words('<Control><Shift>Page_Up')).toBe('Ctrl + Shift + Page up')
    // anything not offered is shown as written, never lost
    expect(words('XF86AudioMute')).toBe('XF86AudioMute')
    expect(parse('<Foo>a')).toBeNull()
  })
})
