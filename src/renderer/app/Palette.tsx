import { useMemo, useState, type KeyboardEvent } from 'react'
import { Dialog } from 'radix-ui'
import { ArrowRight, Moon, RefreshCw, SlidersHorizontal, Sun, type LucideIcon } from 'lucide-react'
import { cx } from '../ui'
import { useApp, go, updateSettings } from './store'
import { SECTIONS } from './sections'
import { rank } from './search'

interface Command {
  id: string
  label: string
  hint: string
  keywords: string[]
  icon: LucideIcon
  run: () => void
}

function commands(): Command[] {
  const { settings } = useApp.getState()
  const dark = document.documentElement.classList.contains('dark')
  return [
    ...SECTIONS.map((s) => ({ id: `go:${s.id}`, label: s.label, hint: s.available ? 'Open' : 'Not available yet', keywords: s.keywords, icon: s.icon, run: () => go(s.id) })),
    { id: 'theme', label: dark ? 'Switch to light appearance' : 'Switch to dark appearance', hint: 'Appearance', keywords: ['dark mode', 'light mode', 'theme'], icon: dark ? Sun : Moon, run: () => void updateSettings({ theme: dark ? 'light' : 'dark' }) },
    {
      id: 'mode',
      label: settings.mode === 'simple' ? 'Turn on Advanced mode' : 'Turn on Simple mode',
      hint: 'Interface',
      keywords: ['advanced', 'simple', 'technical details', 'expert'],
      icon: SlidersHorizontal,
      run: () => void updateSettings({ mode: settings.mode === 'simple' ? 'advanced' : 'simple' })
    },
    { id: 'self-update', label: 'Check for Simple Manager updates', hint: 'Updates', keywords: ['update simple manager', 'new version'], icon: RefreshCw, run: () => void window.simpleManager.checkForUpdates() }
  ]
}

export function Palette() {
  const open = useApp((s) => s.paletteOpen)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const results = useMemo(() => (open ? rank(query, commands()).slice(0, 12) : []), [open, query])

  const close = () => {
    useApp.setState({ paletteOpen: false })
    setQuery('')
    setActive(0)
  }
  const choose = (c: Command | undefined) => {
    if (!c) return
    close()
    c.run()
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') setActive((a) => Math.min(a + 1, results.length - 1))
    else if (e.key === 'ArrowUp') setActive((a) => Math.max(a - 1, 0))
    else if (e.key === 'Enter') choose(results[active])
    else return
    e.preventDefault()
  }

  return (
    <Dialog.Root open={open} onOpenChange={(o) => (o ? useApp.setState({ paletteOpen: true }) : close())}>
      <Dialog.Portal>
        <Dialog.Overlay className="fade-in fixed inset-0 z-[80] bg-black/25 dark:bg-black/50" />
        <Dialog.Content className="pop-in fixed left-1/2 top-[14%] z-[81] w-[560px] max-w-[calc(100vw-32px)] -translate-x-1/2 overflow-hidden rounded-2xl border border-border bg-elev shadow-[var(--shadow-pop)]">
          <Dialog.Title className="sr-only">Search Simple Manager</Dialog.Title>
          <Dialog.Description className="sr-only">Type a place or what you want to do, then press Enter.</Dialog.Description>
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-results"
            aria-activedescendant={results[active] ? `palette-${results[active].id}` : undefined}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActive(0)
            }}
            onKeyDown={onKey}
            placeholder="Try “free up storage” or “check my battery”"
            className="h-12 w-full border-b border-border bg-transparent px-4 text-[14px] outline-none placeholder:text-text-3"
          />
          <ul id="palette-results" role="listbox" aria-label="Results" className="max-h-[360px] overflow-y-auto p-1.5">
            {results.length === 0 && <li className="px-3 py-6 text-center text-[13px] text-text-3">Nothing matches. Try other words.</li>}
            {results.map((c, i) => (
              <li
                key={c.id}
                id={`palette-${c.id}`}
                role="option"
                aria-selected={i === active}
                onMouseMove={() => setActive(i)}
                onClick={() => choose(c)}
                className={cx('flex h-9 cursor-default items-center gap-3 rounded-lg px-3 text-[13px]', i === active && 'bg-hover')}
              >
                <c.icon className="size-4 shrink-0 text-text-2" aria-hidden="true" />
                <span className="flex-1 truncate">{c.label}</span>
                <span className="text-[11.5px] text-text-3">{c.hint}</span>
                {i === active && <ArrowRight className="size-3.5 text-text-3" aria-hidden="true" />}
              </li>
            ))}
          </ul>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
