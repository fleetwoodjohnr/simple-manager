// Key combinations in GNOME's notation (<Super><Alt>Left), as the shortcuts page shows, builds and reads them.
export interface Combo {
  super: boolean
  ctrl: boolean
  alt: boolean
  shift: boolean
  key: string
}

/** The keys offered besides letters and digits, by GNOME's name. */
export const KEYS: [name: string, label: string][] = [
  ...'abcdefghijklmnopqrstuvwxyz0123456789'.split('').map((c): [string, string] => [c, c.toUpperCase()]),
  ...Array.from({ length: 12 }, (_, i): [string, string] => [`F${i + 1}`, `F${i + 1}`]),
  ['Left', 'Left arrow'], ['Right', 'Right arrow'], ['Up', 'Up arrow'], ['Down', 'Down arrow'],
  ['space', 'Space'], ['Return', 'Enter'], ['Tab', 'Tab'], ['BackSpace', 'Backspace'], ['Delete', 'Delete'], ['Insert', 'Insert'],
  ['Home', 'Home'], ['End', 'End'], ['Page_Up', 'Page up'], ['Page_Down', 'Page down'], ['Print', 'Print Screen'],
  ['grave', '` (backtick)'], ['minus', '-'], ['equal', '='], ['bracketleft', '['], ['bracketright', ']'], ['backslash', '\\'],
  ['semicolon', ';'], ['apostrophe', '\''], ['comma', ','], ['period', '.'], ['slash', '/']
]
const BY_CODE: Record<string, string> = {
  ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', Space: 'space', Enter: 'Return', NumpadEnter: 'Return',
  Tab: 'Tab', Backspace: 'BackSpace', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'Page_Up', PageDown: 'Page_Down',
  PrintScreen: 'Print', Backquote: 'grave', Minus: 'minus', Equal: 'equal', BracketLeft: 'bracketleft', BracketRight: 'bracketright',
  Backslash: 'backslash', Semicolon: 'semicolon', Quote: 'apostrophe', Comma: 'comma', Period: 'period', Slash: 'slash'
}
const NAMES = new Map(KEYS.map(([name]) => [name.toLowerCase(), name]))

export const empty = (): Combo => ({ super: false, ctrl: false, alt: false, shift: false, key: '' })

/** What a key press means as a combination, or null for a press of a modifier alone or a key not offered. */
export function fromEvent(e: { key: string; code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }): Combo | null {
  const letter = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : ''
  const digit = /^Digit\d$/.test(e.code) ? e.code.slice(5) : ''
  const name = letter || digit || (/^F([1-9]|1[0-2])$/.test(e.code) ? e.code : BY_CODE[e.code])
  if (!name) return null
  return { super: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, key: name }
}

export const build = (c: Combo) => (c.key ? `${c.super ? '<Super>' : ''}${c.ctrl ? '<Control>' : ''}${c.alt ? '<Alt>' : ''}${c.shift ? '<Shift>' : ''}${c.key}` : '')

/** Reads GNOME's notation; null when it isn't a combination of the keys offered (so it is shown as written). */
export function parse(text: string): Combo | null {
  const c = empty()
  let rest = text.trim()
  for (let m = /^<(\w+)>/.exec(rest); m; m = /^<(\w+)>/.exec(rest)) {
    const mod = m[1].toLowerCase()
    if (mod === 'super' || mod === 'mod4' || mod === 'meta') c.super = true
    else if (mod === 'control' || mod === 'ctrl' || mod === 'primary') c.ctrl = true
    else if (mod === 'alt' || mod === 'mod1') c.alt = true
    else if (mod === 'shift') c.shift = true
    else return null
    rest = rest.slice(m[0].length)
  }
  const name = NAMES.get(rest.toLowerCase())
  return name ? { ...c, key: name } : null
}

/** In words: Super + Alt + Left arrow. */
export function describe(text: string): string {
  const c = parse(text)
  if (!c) return text
  const label = KEYS.find(([n]) => n === c.key)?.[1] ?? c.key
  return [c.super && 'Super', c.ctrl && 'Ctrl', c.alt && 'Alt', c.shift && 'Shift', label].filter(Boolean).join(' + ')
}
