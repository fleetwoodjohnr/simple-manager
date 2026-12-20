// A keyboard drawn on screen: for the modifier keys chosen, which keys already do something and what. Click a key in
// use to change that shortcut. Combinations GNOME keeps for itself are marked and can't be chosen here.
import { useState } from 'react'
import { parse, type Combo } from '../../shared/accelerator'
import type { DesktopShortcuts, ShortcutCommand, ShortcutItem } from '../../shared/ipc-types'
import { Card, Segmented, cx } from '../ui'

const ROWS: [name: string, label: string, wide?: number][][] = [
  [['Escape', 'Esc', 1.25], ...Array.from({ length: 12 }, (_, i): [string, string] => [`F${i + 1}`, `F${i + 1}`]), ['Print', 'PrtSc']],
  [['grave', '`'], ...'1234567890'.split('').map((c): [string, string] => [c, c]), ['minus', '-'], ['equal', '='], ['BackSpace', '⌫', 1.75]],
  [['Tab', 'Tab', 1.5], ...'qwertyuiop'.split('').map((c): [string, string] => [c, c.toUpperCase()]), ['bracketleft', '['], ['bracketright', ']'], ['backslash', '\\', 1.25]],
  [...'asdfghjkl'.split('').map((c): [string, string] => [c, c.toUpperCase()]), ['semicolon', ';'], ['apostrophe', "'"], ['Return', 'Enter', 2]],
  [...'zxcvbnm'.split('').map((c): [string, string] => [c, c.toUpperCase()]), ['comma', ','], ['period', '.'], ['slash', '/'], ['space', 'Space', 3]],
  [['Home', 'Home'], ['End', 'End'], ['Page_Up', 'PgUp'], ['Page_Down', 'PgDn'], ['Insert', 'Ins'], ['Delete', 'Del'], ['Left', '←'], ['Up', '↑'], ['Down', '↓'], ['Right', '→']]
]

type Mods = 'super' | 'super-shift' | 'super-alt' | 'ctrl-alt' | 'alt' | 'ctrl'
const MODS: { value: Mods; label: string }[] = [
  { value: 'super', label: 'Super' },
  { value: 'super-shift', label: 'Super + Shift' },
  { value: 'super-alt', label: 'Super + Alt' },
  { value: 'ctrl-alt', label: 'Ctrl + Alt' },
  { value: 'alt', label: 'Alt' },
  { value: 'ctrl', label: 'Ctrl' }
]
const want = (m: Mods): Omit<Combo, 'key'> => ({ super: m.startsWith('super'), ctrl: m.includes('ctrl'), alt: m.includes('alt'), shift: m.includes('shift') })
/** Handled by GNOME Shell, the session or apps everywhere, outside the settings listed here. */
const RESERVED: Record<string, string> = {
  'super:l': 'Lock the screen',
  'ctrl-alt:Delete': 'Log out or power off',
  'alt:Tab': 'Switch between apps',
  'alt:F4': 'Close the window',
  'alt:F2': 'Run a command',
  'super:Tab': 'Switch between apps',
  'ctrl:c': 'Copy (in apps)',
  'ctrl:v': 'Paste (in apps)',
  'ctrl:x': 'Cut (in apps)',
  'ctrl:z': 'Undo (in apps)',
  'ctrl:s': 'Save (in apps)',
  'ctrl:q': 'Quit (in apps)',
  'ctrl:w': 'Close a tab or window (in apps)'
}

export type Use = { label: string; who: 'gnome' | 'desktop' | 'yours'; open?: () => void }

export function KeyboardMap({ data, edit }: { data: DesktopShortcuts; edit: (x: { item: ShortcutItem } | { command: ShortcutCommand }) => void }) {
  const [mods, setMods] = useState<Mods>('super')
  const m = want(mods)
  const uses = new Map<string, Use[]>()
  const add = (accelerator: string, use: Use) => {
    const c = parse(accelerator)
    if (!c || c.super !== m.super || c.ctrl !== m.ctrl || c.alt !== m.alt || c.shift !== m.shift) return
    uses.set(c.key, [...(uses.get(c.key) ?? []), use])
  }
  for (const g of data.groups)
    for (const x of g.items)
      for (const k of x.keys) add(k, { label: x.label, who: x.schema.includes('desktop-studio') ? 'desktop' : 'gnome', open: () => edit({ item: x }) })
  for (const x of data.custom) if (x.binding) add(x.binding, { label: x.name || x.command, who: 'yours', open: () => edit({ command: x }) })
  const colour = { gnome: 'bg-amber-500/20 border-amber-500/60', desktop: 'bg-sky-500/20 border-sky-500/60', yours: 'bg-emerald-500/20 border-emerald-500/60' }

  return (
    <Card title="Keyboard map" className="mb-3">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <span className="text-[12.5px] text-text-2">Held down:</span>
        <Segmented label="Modifier keys held down" value={mods} options={MODS} onChange={setMods} />
      </div>
      <div role="group" aria-label="Keys" className="overflow-x-auto">
        <div className="inline-flex min-w-max flex-col gap-1">
          {ROWS.map((row, i) => (
            <div key={i} className="flex gap-1">
              {row.map(([name, label, wide = 1]) => {
                const used = uses.get(name) ?? []
                const reserved = RESERVED[`${mods}:${name}`]
                const what = reserved ? `Kept by GNOME or apps: ${reserved}` : used.length ? used.map((u) => u.label).join('; ') : 'Free'
                const clash = used.length > 1
                return (
                  <button
                    key={name}
                    type="button"
                    style={{ width: `${wide * 2.4}rem` }}
                    title={what}
                    aria-label={`${MODS.find((x) => x.value === mods)!.label} + ${label}: ${what}${clash ? ' (more than one)' : ''}`}
                    disabled={!used.length || !!reserved}
                    onClick={() => used[0]?.open?.()}
                    className={cx(
                      'h-9 rounded-md border text-[11.5px] disabled:cursor-default',
                      reserved ? 'border-dashed border-text-3 bg-panel text-text-3' : used.length ? colour[used[0].who] : 'border-border bg-panel text-text-2',
                      clash && 'ring-2 ring-danger'
                    )}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      </div>
      <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-text-2">
        <span><span className="mr-1 inline-block size-2.5 rounded-sm border border-amber-500/60 bg-amber-500/20" />GNOME’s</span>
        <span><span className="mr-1 inline-block size-2.5 rounded-sm border border-sky-500/60 bg-sky-500/20" />Desktop tiling and widgets</span>
        <span><span className="mr-1 inline-block size-2.5 rounded-sm border border-emerald-500/60 bg-emerald-500/20" />Your own</span>
        <span><span className="mr-1 inline-block size-2.5 rounded-sm border border-dashed border-text-3" />Kept by GNOME or apps</span>
        <span><span className="mr-1 inline-block size-2.5 rounded-sm ring-2 ring-danger" />Used twice</span>
      </p>
      <p className="mt-1 text-[12px] text-text-2">Click a key in use to change it. Free keys can be given to a shortcut below.</p>
    </Card>
  )
}
