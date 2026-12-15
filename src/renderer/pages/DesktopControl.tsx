import { useEffect, useState } from 'react'
import type { DesktopSetting } from '../../shared/ipc-types'
import { Btn, Switch, inputCls } from '../ui'

export function Control({
  setting: x,
  disabled,
  set,
  live = false
}: {
  setting: DesktopSetting
  disabled: boolean
  live?: boolean
  set: (v: DesktopSetting['value']) => void
}) {
  // Sliders and text fields change while you use them; they are saved when you let go or press Enter.
  const [draft, setDraft] = useState(x.value)
  useEffect(() => setDraft(x.value), [x.value])
  const dim = disabled ? 'pointer-events-none opacity-50' : ''
  if (x.kind === 'bool')
    return (
      <span className={dim}>
        <Switch label={x.label} checked={x.value === true} onChange={(v) => !disabled && set(v)} />
      </span>
    )
  if (x.kind === 'enum')
    return (
      <span className="w-52 shrink-0">
        <select className={inputCls} aria-label={x.label} disabled={disabled} value={String(x.value)} onChange={(e) => set(e.target.value)}>
          {x.choices.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </span>
    )
  if (x.kind === 'int' || x.kind === 'float') {
    const commit = () => set(Number(draft))
    return (
      <span className="flex shrink-0 items-center gap-2">
        <input
          type="range"
          className="w-40"
          aria-label={x.label}
          disabled={disabled}
          min={x.min ?? 0}
          max={x.max ?? 100}
          step={x.kind === 'float' && x.step === 1 ? 0.01 : x.step}
          value={Number(draft)}
          onChange={(e) => {
            setDraft(Number(e.target.value))
            if (live) set(Number(e.target.value))
          }}
          onPointerUp={commit}
          onKeyUp={commit}
          onBlur={commit}
        />
        <span className="w-16 text-right text-[12px] tabular-nums text-text-2">
          {String(draft)} {x.unit}
        </span>
      </span>
    )
  }
  if (x.kind === 'color')
    return (
      <span className="flex shrink-0 items-center gap-2">
        <input
          type="color"
          aria-label={x.label}
          disabled={disabled}
          value={String(draft) || '#000000'}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => draft !== x.value && set(draft)}
        />
        <span className="w-16 text-[12px] text-text-2">{String(draft) || 'Automatic'}</span>
      </span>
    )
  const text = Array.isArray(draft) ? draft.join(', ') : String(draft)
  const commit = () => {
    const value =
      x.kind === 'list'
        ? text
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean)
        : text
    if (JSON.stringify(value) !== JSON.stringify(x.value)) set(value)
  }
  return (
    <form className="w-52 shrink-0" onSubmit={(e) => (e.preventDefault(), commit())}>
      {x.id === 'wallpaper.folder' && (
        <div className="mb-2 space-y-1 text-xs text-text-2">
          <p>Slideshows need a running widget data service. Check Widgets → Background services.</p>
          <Btn size="sm" type="button" disabled={disabled} onClick={async () => {
            const folder = await window.simpleManager.desktopSlideshowFolder()
            if (folder) set(folder)
          }}>Choose folder…</Btn>
        </div>
      )}
      <input className={inputCls} aria-label={x.label} disabled={disabled} value={text} onChange={(e) => setDraft(e.target.value)} onBlur={commit} />
    </form>
  )
}
