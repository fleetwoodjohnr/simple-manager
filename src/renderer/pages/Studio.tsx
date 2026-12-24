import { useState } from 'react'
import { AppWindow, BatteryFull, Clock, Folder, Globe, Image, LayoutGrid, Monitor, Music, Redo2, Settings, Undo2, Wifi } from 'lucide-react'
import type { DesktopChange, DesktopEdit, DesktopSetting, DesktopSettings } from '../../shared/ipc-types'
import { Btn, cx, inputCls, Modal } from '../ui'
import { Control } from './DesktopControl'

type Values = Record<string, DesktopSetting['value']>
type Picture = Awaited<ReturnType<typeof window.simpleManager.desktopPictures>>[number]
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const display = (v: DesktopSetting['value']) => (typeof v === 'boolean' ? (v ? 'On' : 'Off') : String(v) || 'Default')
const fit: Record<string, string> = { zoom: 'cover', scaled: 'contain', stretched: '100% 100%', wallpaper: '30%', centered: 'auto', spanned: 'cover' }

function Scene({ v, image, select }: { v: Values; image?: string; select: (section: string) => void }) {
  const dock = String(v['dock.position']).toLowerCase()
  const vertical = dock === 'left' || dock === 'right'
  const bottom = v['chrome.top_bar.position'] === 'bottom'
  const tile = v['tiling.enabled']
  const edge = (s: string) => (s === 'top' || s === 'bottom' || s === 'left' || s === 'right' ? s : 'bottom')
  const status = !!v['dock.status'] && dock === 'bottom'
  const panel = String(v['look.color'] || v['chrome.top_bar.background'] || '#171720')
  const opacity = Number(v['chrome.top_bar.opacity'])
  const radius = Number(v['windows.corner_radius']) || 8
  const size = Number(v['dock.icon_size']) / 12
  const style = String(v['wallpaper.options'])
  const island = !!v['top_bar.island']
  const floating = !!v['top_bar.floating'] && !island
  const glass = !!v['look.glass_dock']
  const mark = String(v['look.accent'] || 'var(--accent)')
  const bar = { backgroundColor: `color-mix(in srgb, ${panel} ${Math.max(20, opacity * 100)}%, transparent)`, borderRadius: island ? '1.7cqw' : floating ? Number(v['top_bar.radius']) / 9 + 'cqw' : 0, backdropFilter: v['top_bar.blur'] ? 'blur(6px)' : undefined }
  const pill = island ? 'flex h-[80%] items-center gap-1 px-[1.6cqw]' : 'flex items-center gap-1'
  return (
    <div
      className="relative isolate aspect-video w-full overflow-hidden rounded-lg bg-slate-900 shadow-lg [container-type:inline-size]"
      role="group"
      aria-label="Interactive desktop preview"
    >
      <button
        aria-label="Edit wallpaper"
        onClick={() => select('wallpaper')}
        className="absolute inset-0 overflow-hidden"
        style={{ backgroundColor: String(v['wallpaper.color']) }}
      >
        <span
          className="absolute inset-0"
          style={{
            backgroundImage: image
              ? 'url(' + image + ')'
              : 'radial-gradient(ellipse at 75% 20%, #ffbca2, transparent 47%), linear-gradient(145deg,#162b62,#8f79c9 56%,#e594a0)',
            backgroundPosition: 'center',
            backgroundSize: fit[style],
            backgroundRepeat: style === 'wallpaper' ? 'repeat' : 'no-repeat',
            filter: 'blur(' + Number(v['wallpaper.blur']) / 4 + 'px) brightness(' + (1 - Number(v['wallpaper.dim'])) + ')'
          }}
        />
        {!image && (
          <svg className="absolute inset-x-0 bottom-0 w-full" viewBox="0 0 500 150" aria-hidden="true">
            <path fill="#514681" opacity=".72" d="M0 65 Q90 20 207 96 T500 15 V150H0Z" />
            <path fill="#2e315e" d="M0 35 Q85 114 200 110 T500 67 V150H0Z" />
            <path fill="#191f42" d="M0 123 Q115 83 270 130 T500 95 V150H0Z" />
          </svg>
        )}
      </button>
      <button
        aria-label="Edit top bar"
        onClick={() => select('top_bar')}
        className={cx('absolute flex items-center justify-between text-[2.2cqw] text-white hover:ring-2 hover:ring-inset', island ? 'px-[1%]' : 'px-[3%]')}
        style={{
          [bottom ? 'bottom' : 'top']: floating ? Number(v['top_bar.margin']) / 9 + 'cqw' : 0,
          left: floating ? Number(v['top_bar.margin']) / 9 + 'cqw' : 0,
          right: floating ? Number(v['top_bar.margin']) / 9 + 'cqw' : 0,
          height: Math.max(5, Number(v['chrome.top_bar.height']) / 6) + 'cqw',
          ...(island || status ? {} : bar)
        }}
      >
        <span className={cx(pill, status && 'invisible')} style={island ? bar : undefined}>
          <span className="h-1 w-4 rounded bg-current" />
          <span className="size-1 rounded-full bg-current" />
        </span>
        <span
          className={island ? 'absolute left-1/2 top-0 flex h-[115%] -translate-x-1/2 items-center gap-1 rounded-b-[2cqw] px-[3cqw] shadow-lg' : pill}
          style={island ? { backgroundColor: `color-mix(in srgb, ${v['look.color'] ? panel : '#15131f'} 92%, transparent)` } : undefined}
        >
          {!!v['top_bar.now_playing'] && (
            <>
              <Music size="2.4cqw" /> {'Song ·\u00a0'}
            </>
          )}
          Mon 10∶24
        </span>
        <span className={cx(pill, status && 'invisible')} style={island ? bar : undefined}>
          <Wifi size="3cqw" />
          <BatteryFull size="3cqw" />
        </span>
      </button>
      <button
        aria-label="Edit window layout"
        onClick={() => select('tiling')}
        className="absolute overflow-hidden bg-slate-200 shadow-xl hover:ring-2 hover:ring-white"
        style={{
          opacity: Number(v['windows.inactive_opacity']),
          left: tile ? '52%' : '42%',
          top: tile ? '16%' : '21%',
          width: tile ? '39%' : '34%',
          height: tile ? '59%' : '44%',
          borderRadius: radius / 10 + 'cqw'
        }}
      >
        <span className="absolute inset-x-0 top-0 h-1/5 bg-slate-300" />
        <LayoutGrid className="absolute right-[13%] bottom-[28%] text-slate-600" size="6cqw" />
      </button>
      <button
        aria-label="Edit sample window"
        onClick={() => select('windows')}
        className="absolute flex flex-col overflow-hidden bg-white text-slate-700 shadow-2xl hover:ring-2 hover:ring-white"
        style={{
          top: tile ? '16%' : '29%',
          left: tile ? '9%' : '19%',
          height: tile ? '59%' : '45%',
          width: tile ? '39%' : '43%',
          opacity: Number(v['windows.active_opacity']),
          borderRadius: radius / 10 + 'cqw',
          border: Number(v['windows.border_width']) / 2 + 'px solid ' + (v['windows.border_accent'] ? 'var(--accent)' : String(v['windows.border_color']))
        }}
      >
        <span className="flex h-1/4 w-full items-center justify-between bg-slate-100 px-[6%] text-[2.3cqw] font-semibold">
          <Folder size="3cqw" /> Files <span>×</span>
        </span>
        <span className="flex w-full flex-1">
          <span className="w-1/4 bg-violet-100" />
          <span className="grid flex-1 grid-cols-3 place-items-center p-[4%]">
            {Array.from({ length: 6 }, (_, i) => (
              <Folder key={i} size="4cqw" className="fill-sky-300 text-sky-600" />
            ))}
          </span>
        </span>
      </button>
      <button
        aria-label="Edit dock"
        onClick={() => select('dock')}
        className={cx(
          'absolute flex gap-[1.4cqw] rounded-[2cqw] p-[1.5cqw] text-white shadow-lg hover:ring-2',
          vertical ? 'top-1/2 -translate-y-1/2 flex-col' : 'left-1/2 -translate-x-1/2'
        )}
        style={{
          [edge(dock)]: !vertical && bottom === (dock !== 'top') ? '15%' : '3%',
          background: `color-mix(in srgb, ${String(v['look.color'] || v['chrome.dock.background'] || '#19172e')} ${Math.max(30, Number(v['chrome.dock.opacity']) * 100)}%, transparent)`,
          backdropFilter: glass ? 'blur(6px)' : undefined
        }}
      >
        {[Globe, Folder, Image, Clock, Music, Settings, LayoutGrid].map((Icon, i) => (
          <Icon
            key={i}
            className={cx(
              'rounded-[1cqw] p-[.65cqw]',
              ['bg-indigo-500', 'bg-sky-500', 'bg-emerald-600', 'bg-slate-600', 'bg-pink-600', 'bg-slate-500', 'bg-violet-600'][i]
            )}
            size={size + 'cqw'}
          />
        ))}
        {status && (
          <span className="flex items-center gap-[1cqw] border-l border-white/25 pl-[1.2cqw] text-[1.8cqw]">
            <Wifi size="2.6cqw" />
            <BatteryFull size="2.6cqw" /> 10∶24
          </span>
        )}
      </button>
    </div>
  )
}

export function Studio({
  settings: s,
  busy,
  submit,
  open
}: {
  settings: DesktopSettings
  busy: boolean
  submit: (change: DesktopChange, message: string) => Promise<boolean>
  open: (id: string) => void
}) {
  const [section, select] = useState('windows')
  const [history, setHistory] = useState<Values[]>([{}])
  const [index, setIndex] = useState(0)
  const [review, setReview] = useState<'apply' | 'try' | 'save' | null>(null)
  const [name, setName] = useState('')
  const [pictures, setPictures] = useState<Picture[]>([])
  const [error, setError] = useState('')
  const [wall, setWall] = useState('wallpaper.light')
  const original: Values = Object.fromEntries(s.settings.map((x) => [x.id, x.value]))
  const draft = history[index]
  const values = { ...original, ...draft }
  const changes: DesktopEdit[] = s.settings.filter((x) => !equal(x.value, values[x.id])).map((x) => ({ id: x.id, before: x.value, value: values[x.id] }))
  function edit(patch: Values) {
    const next = { ...draft, ...patch }
    if (equal(next, draft)) return
    const stack = [...history.slice(0, index + 1), next].slice(-100)
    setHistory(stack)
    setIndex(stack.length - 1)
  }
  const items = s.settings.filter((x) => x.section === section && x.id !== 'snap.gnome_edge_before')
  const shown = items.filter((x) => !x.requires || values[x.requires])
  const defaults = (settings: DesktopSetting[]) =>
    edit(Object.fromEntries(settings.filter((x) => !x.problem && x.id !== 'snap.gnome_edge_before').map((x) => [x.id, x.defaultValue])))
  async function browse() {
    try {
      setError('')
      const selected = await window.simpleManager.desktopPictures()
      if (selected.length) {
        setPictures(selected)
        edit({ [wall]: selected[0].uri })
      }
    } catch (e) {
      setError((e as Error).message)
    }
  }
  async function own() {
    try {
      setError('')
      const [light, dark] = await window.simpleManager.desktopOwnWallpaper()
      setPictures((p) => [light, dark, ...p.filter((x) => x.uri !== light.uri && x.uri !== dark.uri)])
      edit({ 'wallpaper.light': light.uri, 'wallpaper.dark': dark.uri, 'wallpaper.options': 'zoom' })
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const image = pictures.find((p) => p.uri === values[wall])?.thumbnail
  const disabled = busy || !!s.pending
  return (
    <section aria-label="Desktop studio" className="mb-4 rounded-xl border border-border bg-panel p-3">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="mr-auto flex items-center gap-2 font-semibold">
          <Monitor size={16} /> Desktop studio{' '}
          <span className="text-xs font-normal text-text-2" aria-live="polite">
            {changes.length} pending
          </span>
        </span>
        <Btn size="sm" aria-label="Undo draft edit" disabled={!index || disabled} onClick={() => setIndex(index - 1)}>
          <Undo2 size={15} />
        </Btn>
        <Btn size="sm" aria-label="Redo draft edit" disabled={index === history.length - 1 || disabled} onClick={() => setIndex(index + 1)}>
          <Redo2 size={15} />
        </Btn>
        <Btn
          size="sm"
          disabled={disabled || !changes.length}
          onClick={() => {
            setHistory([{}])
            setIndex(0)
          }}
        >
          Discard
        </Btn>
        <Btn size="sm" disabled={disabled || !changes.length} onClick={() => setReview('try')}>
          Try for 20s
        </Btn>
        <Btn size="sm" variant="primary" disabled={disabled || !changes.length} onClick={() => setReview('apply')}>
          Review changes
        </Btn>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_238px] gap-3 max-[960px]:grid-cols-1 min-[1240px]:grid-cols-[145px_minmax(0,1fr)_238px]">
        <div className="flex flex-wrap content-start gap-1 max-[1239px]:col-span-full min-[1240px]:flex-col">
          {s.sections.map((x) => (
            <button
              key={x.id}
              aria-pressed={x.id === section}
              onClick={() => select(x.id)}
              className={cx(
                'rounded-md px-2 py-1.5 text-left text-xs',
                x.id === section ? 'bg-accent-soft font-semibold text-accent-ink' : 'text-text-2 hover:bg-hover'
              )}
            >
              {x.label}
            </button>
          ))}
          {['widgets', 'shortcuts', 'window-rules'].map((id, i) => (
            <button className="rounded-md px-2 py-1.5 text-left text-xs font-medium text-accent-ink hover:bg-hover" key={id} onClick={() => open(id)}>
              {['Widgets', 'Shortcuts', 'Window rules'][i]} ↘
            </button>
          ))}
        </div>
        <div className="min-w-0">
          <Scene v={values} image={image} select={select} />
          <p className="my-2 text-xs leading-relaxed text-text-2">
            Illustration · {image ? 'Selected wallpaper' : 'Sample wallpaper'}. Select the bar, windows, dock or background to edit. Effects depend on the
            active extension.
          </p>
          <div className="flex flex-wrap gap-2">
            <Btn size="sm" disabled={disabled} onClick={() => defaults(items)}>
              Reset section
            </Btn>
            <Btn size="sm" disabled={disabled} onClick={() => defaults(s.settings)}>
              Restore defaults
            </Btn>
            <Btn
              size="sm"
              disabled={disabled || !changes.length || changes.some((c) => !s.settings.find((x) => x.id === c.id)?.profile)}
              onClick={() => setReview('save')}
            >
              Save as profile
            </Btn>
          </div>
          {section === 'wallpaper' && (
            <div className="mt-3">
              <div className="flex flex-wrap gap-1">
                {['wallpaper.light', 'wallpaper.dark'].map((k, i) => (
                  <Btn size="sm" key={k} variant={wall === k ? 'soft' : 'ghost'} aria-pressed={wall === k} onClick={() => setWall(k)}>
                    {i ? 'Dark' : 'Light'}
                  </Btn>
                ))}
                <Btn size="sm" onClick={browse} disabled={disabled || !!items.find((x) => x.id === wall)?.problem}>
                  Choose pictures…
                </Btn>
                <Btn size="sm" onClick={own} disabled={disabled || ['wallpaper.light', 'wallpaper.dark'].some((k) => !!items.find((x) => x.id === k)?.problem)}>
                  Island hills
                </Btn>
              </div>
              {error && <p role="alert">{error}</p>}
              <div className="mt-2 grid grid-cols-3 gap-2">
                {pictures.map((p) => (
                  <button
                    disabled={disabled || !!items.find((x) => x.id === wall)?.problem}
                    key={p.uri}
                    onClick={() => edit({ [wall]: p.uri })}
                    aria-pressed={p.uri === values[wall]}
                    className="overflow-hidden rounded-lg border border-border aria-pressed:ring-2 aria-pressed:ring-accent"
                  >
                    <img src={p.thumbnail} className="aspect-video w-full object-cover" alt={p.label} />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="max-h-[420px] overflow-y-auto rounded-lg bg-panel-2 px-3 pb-2">
          <strong className="sticky top-0 z-10 flex items-center gap-2 bg-panel-2 py-3">
            <AppWindow size={15} />
            {s.sections.find((x) => x.id === section)?.label}
          </strong>
          {shown.map((x) => (
            <div key={x.id} className="border-t border-border py-2 text-xs">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className={cx(!equal(values[x.id], x.value) && 'font-semibold text-accent-ink')}>{x.label}</span>
                {x.kind === 'bool' && (
                  <Control setting={{ ...x, value: values[x.id] }} disabled={disabled || !!x.problem} set={(v) => edit({ [x.id]: v })} />
                )}
              </div>
              {x.problem ? (
                <p className="text-text-2">{x.problem}</p>
              ) : x.kind === 'enum' ? (
                <div className="flex flex-wrap gap-1">
                  {x.choices.map(([v, label]) => (
                    <button
                      key={v}
                      disabled={disabled}
                      onClick={() => edit({ [x.id]: v })}
                      aria-pressed={v === values[x.id]}
                      className="flex items-center gap-1 rounded-md border border-border bg-panel px-2 py-1 aria-pressed:border-accent aria-pressed:text-accent-ink"
                    >
                      {/^(top|bottom|left|right)$/i.test(v) && (
                        <span className="relative inline-block h-4 w-6 rounded-sm border border-current">
                          <span
                            className="absolute bg-current"
                            style={{
                              [v.toLowerCase()]: 0,
                              ...(/top|bottom/i.test(v) ? { left: 0, width: '100%', height: 3 } : { top: 0, height: '100%', width: 3 })
                            }}
                          />
                        </span>
                      )}
                      {label}
                    </button>
                  ))}
                </div>
              ) : (
                x.kind !== 'bool' && (
                  <div className="[&_input]:min-w-0 [&_input]:max-w-full [&_span]:max-w-full [&_form]:max-w-full">
                    <Control setting={{ ...x, value: values[x.id] }} disabled={disabled} set={(v) => edit({ [x.id]: v })} live />
                  </div>
                )
              )}
              {!x.problem && x.description && <p className="mt-1 leading-relaxed text-text-2">{x.description}</p>}
            </div>
          ))}
        </div>
      </div>
      <details className="mt-3 border-t border-border pt-3">
        <summary className="cursor-pointer font-medium">Preview a layout in the studio</summary>
        <div className="mt-3 grid grid-cols-2 gap-2 min-[1100px]:grid-cols-4">
          {s.profiles.map((p) => {
            const patch = Object.fromEntries(
              Object.entries(p.values).filter(([key]) => key !== 'snap.gnome_edge_before' && s.settings.some((x) => x.id === key && !x.problem))
            )
            const look = { ...values, ...patch }
            return (
              <button
                key={p.id}
                disabled={disabled || !Object.keys(patch).length}
                className="rounded-lg border border-border p-2 text-left text-xs hover:bg-hover"
                onClick={() => edit(patch)}
              >
                <span
                  className="relative mb-2 block aspect-video overflow-hidden rounded-md bg-linear-to-br from-blue-800 via-indigo-400 to-pink-300"
                  aria-hidden="true"
                >
                  <span
                    className="absolute inset-x-0 h-[10%] bg-slate-900"
                    style={{ [String(look['chrome.top_bar.position'])]: 0, opacity: Number(look['chrome.top_bar.opacity']) }}
                  />
                  <span
                    className={cx(
                      'absolute top-[20%] h-[52%] w-[40%] rounded-sm bg-slate-200 shadow',
                      look['tiling.enabled'] ? 'right-[7%]' : 'right-[18%]'
                    )}
                  />
                  <span
                    className={cx(
                      'absolute h-[52%] w-[40%] rounded-sm bg-white shadow',
                      look['tiling.enabled'] ? 'left-[7%] top-[20%]' : 'left-[20%] top-[28%]'
                    )}
                    style={{ opacity: Number(look['windows.active_opacity']) }}
                  />
                </span>
                <strong>{p.name}</strong>
                <span className="mt-1 block text-text-2">
                  {p.description || 'Saved profile'} · {Object.keys(patch).filter((k) => !equal(values[k], patch[k])).length} differences
                </span>
              </button>
            )
          })}
        </div>
      </details>
      <Modal
        open={!!review}
        onOpenChange={(v) => {
          if (!v) setReview(null)
        }}
        title={review === 'save' ? 'Save draft as profile' : 'Review desktop changes'}
        footer={
          <>
            <Btn onClick={() => setReview(null)}>Cancel</Btn>
            <Btn
              variant="primary"
              disabled={disabled || !changes.length || (review === 'save' && !name.trim())}
              onClick={async () => {
                if (!review) return
                const mode = review
                setReview(null)
                if (
                  await submit(
                    { op: 'draft', changes, mode, name },
                    mode === 'apply' ? 'Desktop changes verified.' : mode === 'save' ? 'Draft saved as a profile.' : 'Trying your changes.'
                  )
                ) {
                  if (mode !== 'save') {
                    setHistory([{}])
                    setIndex(0)
                  }
                }
              }}
            >
              {review === 'save' ? 'Save draft' : review === 'try' ? 'Preview on desktop' : 'Apply changes'}
            </Btn>
          </>
        }
      >
        {review === 'save' && <input aria-label="Draft name" className={inputCls} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />}
        <p className="my-2 text-text-2">
          {review === 'try'
            ? 'These settings revert after 20 seconds unless kept.'
            : review === 'save'
              ? 'Your desktop stays as it is.'
              : 'Changes take effect immediately. Save a profile first if you want to return to your current settings.'}
        </p>
        {changes.map((c) => (
          <div key={c.id} className="border-t border-border py-2 break-all">
            <strong>{s.settings.find((x) => x.id === c.id)?.label}</strong>
            <p>
              {display(c.before)} → <span className="text-accent-ink">{display(c.value)}</span>
            </p>
          </div>
        ))}
        {changes.some((c) => ['tiling.enabled', 'snap.quarters', 'snap.gaps'].includes(c.id)) && (
          <p>Custom tiling and snapping manage GNOME edge snapping to avoid conflicts.</p>
        )}
      </Modal>
    </section>
  )
}
