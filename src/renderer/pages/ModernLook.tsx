// The modern look (Desktop & Customization): an island, one glass dock and the person's own colors, switched on together
// and put back together. And the banner that says a new login is due after an update.
import { useEffect, useState } from 'react'
import { BatteryFull, LogOut, Search, Wifi } from 'lucide-react'
import type { DesktopChange, DesktopOwner, DesktopSettings } from '../../shared/ipc-types'
import { Btn, Card, Switch, cx } from '../ui'

export function LogOutBanner() {
  const [due, setDue] = useState<string | null>(null)
  const [error, setError] = useState('')
  useEffect(() => void window.simpleManager.desktopLoginDue().then(setDue, () => undefined), [])
  if (!due) return null
  return (
    <div role="region" aria-label="Log out to finish the update" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent bg-accent-soft p-4">
      <div className="max-w-[72ch] text-[13px] leading-relaxed">
        <p className="font-semibold">Log out to finish the update</p>
        <p className="text-text-2">{due}</p>
        {error && <p role="alert">{error}</p>}
      </div>
      <Btn
        variant="primary"
        onClick={() => void window.simpleManager.desktopLogOut().then((r) => setError(r.ok ? '' : r.message), (e: Error) => setError(e.message))}
      >
        <LogOut className="size-3.5" aria-hidden="true" /> Log out…
      </Btn>
    </div>
  )
}

const TILES = ['#e0593f', '#6d63e0', '#2b74e8', '#1f9d6b', '#2aa3c7', '#8b5cf0', '#e0608f']

/** What it will look like, drawn in the two colors. */
function Picture({ color, accent, hills }: { color: string; accent: string; hills: boolean }) {
  // the hills in this color's hue: light to dark
  const hill = (l: number, c = 0.08) => (hills ? `oklch(from ${color} ${l} min(c * 1.5, ${c}) h)` : `oklch(${l} 0.01 260)`)
  const glass = { background: `color-mix(in srgb, ${color} 62%, transparent)`, backdropFilter: 'blur(8px)', boxShadow: 'inset 0 0 0 1px rgb(255 255 255 / .14)' }
  return (
    <div
      role="img"
      aria-label="How your desktop will look"
      className="relative aspect-[16/8.4] w-full overflow-hidden rounded-lg text-white [container-type:inline-size]"
      style={{ background: `linear-gradient(${hill(0.3, 0.12)}, ${hill(0.5, 0.12)} 45%, ${hill(0.74, 0.1)})` }}
    >
      <svg className="absolute inset-x-0 bottom-0 h-[52%] w-full" viewBox="0 0 500 150" preserveAspectRatio="none" aria-hidden="true">
        <path style={{ fill: hill(0.48, 0.1) }} d="M0 52 Q90 20 207 62 T500 25 V150H0Z" />
        <path style={{ fill: hill(0.36) }} d="M0 75 Q95 50 220 88 T500 60 V150H0Z" />
        <path style={{ fill: hill(0.24, 0.06) }} d="M0 118 Q115 85 270 116 T500 95 V150H0Z" />
      </svg>
      <div className="absolute left-1/2 top-0 w-[48%] -translate-x-1/2 rounded-b-[2.4cqw] p-[1.8cqw] shadow-xl" style={glass}>
        <div className="flex items-center gap-[1.4cqw]">
          <span className="size-[6.5cqw] rounded-[1.2cqw]" style={{ background: `linear-gradient(135deg, ${accent}, ${color})` }} />
          <span className="flex-1 text-[1.7cqw] leading-tight">
            <strong className="block">Evening over the hills</strong>
            <span className="opacity-70">Now playing</span>
          </span>
          <strong className="text-[2cqw] tabular-nums">18:24</strong>
        </div>
        <span className="mt-[1.4cqw] block h-[.6cqw] rounded-full bg-white/25">
          <span className="block h-full w-2/5 rounded-full" style={{ background: accent }} />
        </span>
      </div>
      <div className="absolute bottom-[3.4%] left-1/2 flex -translate-x-1/2 items-center gap-[1.1cqw] rounded-[1.9cqw] px-[1.5cqw] py-[1cqw] shadow-xl" style={glass}>
        <Search size="2.2cqw" />
        {TILES.map((c, i) => (
          <span key={c} className="relative">
            <span className="block size-[3.7cqw] rounded-[1cqw]" style={{ background: c }} />
            {i === 1 && <span className="absolute -bottom-[.75cqw] left-1/4 h-[.4cqw] w-1/2 rounded-full" style={{ background: accent }} />}
          </span>
        ))}
        <span className="h-[2.6cqw] w-px bg-white/30" />
        <Wifi size="2cqw" />
        <BatteryFull size="2.2cqw" />
        <span className="whitespace-nowrap text-right text-[1.35cqw] leading-tight tabular-nums">
          <strong className="block">18:24</strong>
          <span className="opacity-70">24 Dec</span>
        </span>
      </div>
    </div>
  )
}

export function ModernLook({
  settings,
  owner,
  busy,
  change
}: {
  settings: DesktopSettings
  owner: DesktopOwner | null
  busy: boolean
  change: (c: DesktopChange, done?: string) => Promise<boolean>
}) {
  const { look } = settings
  const [color, setColor] = useState(look.color || look.sets[0].color)
  const [accent, setAccent] = useState(look.accent || look.sets[0].accent)
  const [hills, setHills] = useState(!look.on || String(settings.settings.find((s) => s.id === 'wallpaper.dark')?.value ?? '').includes('simple-manager-hills'))
  const [windows, setWindows] = useState(!look.on || look.windows)
  const [error, setError] = useState('')
  const ready = owner?.running === 'manager'
  async function fromWallpaper() {
    const r = await window.simpleManager.desktopWallpaperColors()
    setError(r.ok ? '' : r.message)
    if (r.ok) (setColor(r.value.color), setAccent(r.value.accent))
  }
  const picker = (label: string, about: string, value: string, set: (v: string) => void) => (
    <label className="flex items-center gap-2.5 text-[13px]">
      <input type="color" className="h-8 w-11 cursor-pointer rounded-md border border-border bg-transparent p-0.5" value={value} onChange={(e) => set(e.target.value)} aria-label={label} />
      <span className="leading-tight">
        {label} <span className="block text-[12px] text-text-3">{about}</span>
      </span>
    </label>
  )
  const toggle = (label: string, about: string, value: boolean, set: (v: boolean) => void) => (
    <div className="flex items-start justify-between gap-3 text-[13px]">
      <span className="leading-snug">
        {label} <span className="block text-[12px] text-text-3">{about}</span>
      </span>
      <Switch label={label} checked={value} onChange={set} />
    </div>
  )
  return (
    <Card title="Modern look" className="mb-4">
      <div className="grid gap-4 min-[900px]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div>
          <Picture color={color} accent={accent} hills={hills} />
          <p className="mt-2 text-[12px] leading-relaxed text-text-2">
            One glass dock with your apps, Wi-Fi, battery and clock, and an island at the top for music, search, casting to a TV and quick controls. The top bar goes away, so your windows
            get its space. Your windows, files and widgets stay where they are.
          </p>
        </div>
        <div className="flex flex-col gap-3.5">
          <div role="group" aria-label="Colors" className="flex flex-wrap gap-1.5">
            {look.sets.map((s) => {
              const on = s.color === color && s.accent === accent
              return (
                <button
                  key={s.id}
                  aria-pressed={on}
                  onClick={() => (setColor(s.color), setAccent(s.accent))}
                  className={cx('flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-[12.5px] hover:bg-hover', on ? 'border-accent bg-accent-soft font-semibold' : 'border-border')}
                >
                  <span className="size-4 rounded-full" style={{ background: `linear-gradient(135deg, ${s.color} 50%, ${s.accent} 50%)`, boxShadow: '0 0 0 1px rgb(128 128 128 / .4)' }} aria-hidden="true" />
                  {s.name}
                </button>
              )
            })}
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            {picker('Glass color', 'Island, dock, menus', color, setColor)}
            {picker('Highlight color', 'What is on or in use', accent, setAccent)}
          </div>
          <Btn size="sm" className="self-start" disabled={busy} onClick={() => void fromWallpaper().catch((e: Error) => setError(e.message))}>
            Take colors from my wallpaper
          </Btn>
          {error && <p role="alert" className="text-[12.5px]">{error}</p>}
          {toggle('Use the hills wallpaper', 'In your colors. Off keeps your own picture', hills, setHills)}
          {toggle('Color app windows too', 'Files, Settings and other GNOME apps, after you reopen them', windows, setWindows)}
          {!look.dock && <p className="text-[12.5px] text-text-2">Dash to Dock isn’t installed, so your dock and the top bar stay as they are.</p>}
          {!ready && (
            <p role="note" className="text-[12.5px] text-text-2">
              {owner?.waiting ?? 'Let Simple Manager run your desktop first, under “Widgets, tiling and effects” below.'}
            </p>
          )}
          <div className="mt-auto flex flex-wrap gap-2 pt-1">
            <Btn
              variant="primary"
              disabled={busy || !ready}
              onClick={() => void change({ op: 'look', color, accent, wallpaper: hills, windows }, look.on ? 'Colors changed.' : 'Your new look is on. “Put my old desktop back” undoes it.')}
            >
              {look.on ? 'Use these colors' : 'Use this look'}
            </Btn>
            {look.before && (
              <Btn disabled={busy} onClick={() => void change({ op: 'look-undo' }, 'Your old desktop is back.')}>
                Put my old desktop back
              </Btn>
            )}
          </div>
          <p className="text-[12px] text-text-3">Your desktop as it is now is saved first, wallpaper included.</p>
        </div>
      </div>
    </Card>
  )
}
