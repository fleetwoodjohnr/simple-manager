// Widgets (Desktop & Customization): which widgets are on the desktop, their options, how they look, and saved
// arrangements. Drawn from the table in py/widgets.py, so a new option there shows up here with no page change.
import { useEffect, useState } from 'react'
import { WidgetCanvas } from './WidgetCanvas'
import { Loader2 } from 'lucide-react'
import type { Checked, DesktopChange, DesktopOutcome, DesktopService, DesktopWidget, DesktopWidgets, PlaceResult, WidgetField } from '../../shared/ipc-types'
import { Btn, Card, Modal, Switch, inputCls } from '../ui'

const STYLE_LABELS: Record<string, [label: string, about: string]> = {
  theme_mode: ['Glass appearance', 'Follow GNOME, or keep the widgets light or dark.'],
  colorful_accents: ['Colourful accents', 'Give every widget its own bright colour.'],
  opacity: ['Background opacity', ''],
  corner_radius: ['Corner roundness', ''],
  blur_radius: ['Glass blur', 'Zero gives translucent glass without blur.'],
  font_scale: ['Text size', ''],
  accent: ['Single accent colour', 'Used when colourful accents are off. Empty follows the default.'],
  background: ['Glass tint', 'Empty follows light or dark.'],
  text_color: ['Text colour', 'Empty follows light or dark.']
}

export function WidgetsPage({grid,snap}:{grid:number;snap:number}) {
  const [data, setData] = useState<Checked<DesktopWidgets> | null>(null)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState<DesktopWidget | null>(null)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const load = async () => setData(await window.simpleManager.desktopWidgets().catch((e: Error): Checked<DesktopWidgets> => ({ ok: false, message: e.message })))
  useEffect(() => void load(), [])

  /** One change; the page is read again after it, so what is shown is what was saved. */
  /** Export or import through the system's file dialog; what was left out of an import is said. */
  async function file<R extends DesktopOutcome>(action: () => Promise<R>, done: (r: R & { ok: true }) => string) {
    setBusy(true)
    try {
      const r = await action()
      setMessage(r.ok ? { ok: true, text: done(r as R & { ok: true }) } : { ok: false, text: r.message })
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message })
    } finally {
      await load()
      setBusy(false)
    }
  }

  async function send(c: DesktopChange, done?: string) {
    setBusy(true)
    try {
      const r = await window.simpleManager.desktopChange(c)
      setMessage(r.ok ? (done ? { ok: true, text: done } : null) : { ok: false, text: r.message })
    } catch (e) {
      setMessage({ ok: false, text: (e as Error).message })
    } finally {
      await load()
      setBusy(false)
    }
  }

  if (!data)
    return (
      <p className="flex items-center gap-2 text-[13px] text-text-2">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Reading your widgets…
      </p>
    )
  if (!data.ok) return <p role="alert" className="text-[13px]">{data.message}</p>
  const w = data.value
  return (
    <>
      {message && (
        <p role="status" aria-label="Result" className={`mb-3 rounded-lg border border-border bg-panel px-3 py-2 text-[13px] ${message.ok ? '' : 'text-danger'}`}>
          {message.text}
        </p>
      )}
      <WidgetCanvas key={JSON.stringify(w.widgets)} grid={grid} snap={snap} data={w} send={send} busy={busy}/>
      <Card
        title="Widgets on your desktop"
        actions={
          <span className="flex items-center gap-2">
            <span className="w-40">
              <select
                className={inputCls}
                aria-label="Add a widget"
                value=""
                disabled={busy}
                onChange={(e) => e.target.value && void send({ op: 'widget-add', type: e.target.value }, 'Added. Use Move them on the desktop to place it.')}
              >
                <option value="">Add a widget…</option>
                {w.types.map(([type, title]) => (
                  <option key={type} value={type}>
                    {title}
                  </option>
                ))}
              </select>
            </span>
            <Btn size="sm" disabled={busy} onClick={() => void send({ op: 'widget-edit' }, 'Drag the widgets on your desktop, then press Esc.')}>
              Move them on the desktop
            </Btn>
            <Btn size="sm" disabled={busy} onClick={() => void file(() => window.simpleManager.desktopWidgetsExport(), () => 'Exported. The file holds where your widgets are and how they look, not your weather place.')}>
              Export…
            </Btn>
            <Btn size="sm" disabled={busy} onClick={() => void file(() => window.simpleManager.desktopWidgetsImport(), (r) => `Added ${r.added ?? 0} widget${r.added === 1 ? '' : 's'}.${r.dropped?.length ? ` Left out: ${r.dropped.slice(0, 3).join('; ')}${r.dropped.length > 3 ? '…' : ''}.` : ''}`)}>
              Import…
            </Btn>
          </span>
        }
      >
        {!w.widgets.length && <p className="py-2 text-[13px] text-text-2">No widgets yet. Add one above.</p>}
        <ul className="divide-y divide-border">
          {w.widgets.map((x) => (
            <li key={x.id} className="py-2">
              <div className="flex items-center justify-between gap-3 text-[13px]">
                <button type="button" className="flex-1 cursor-pointer text-left font-medium" aria-expanded={open.has(x.id)} onClick={() => setOpen((o) => (o.has(x.id) ? new Set([...o].filter((i) => i !== x.id)) : new Set([...o, x.id])))}>
                  {x.title}
                </button>
                <Switch label={`Show ${x.title}${w.widgets.filter((o) => o.type === x.type).length > 1 ? ` ${w.widgets.filter((o) => o.type === x.type).indexOf(x) + 1}` : ''}`} checked={x.enabled} onChange={(on) => void send({ op: 'widget-enable', id: x.id, on })} />
              </div>
              {open.has(x.id) && (
                <div className="mt-2 space-y-1 pl-1">
                  <Row label="Display">
                    <select className={inputCls} aria-label={`Display for ${x.title}`} value={String(x.monitor)} disabled={busy} onChange={(e) => void send({ op: 'widget-monitor', id: x.id, value: e.target.value === '0' ? 0 : e.target.value })}>
                      <option value="0">The main display</option>
                      {w.monitors.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                      {x.monitor !== 0 && !w.monitors.includes(String(x.monitor)) && <option value={String(x.monitor)}>{String(x.monitor)} (not connected)</option>}
                    </select>
                  </Row>
                  {x.fields.filter((f) => !f.requires || x.fields.find((o) => o.key === f.requires)?.value === true).map((f) => (
                    <Field key={f.scope + f.key} widget={x} field={f} busy={busy} send={send} />
                  ))}
                  <div className="flex flex-wrap gap-2 pt-2">
                    <Btn size="sm" disabled={busy} aria-label={`Copy ${x.title}`} onClick={() => void send({ op: 'widget-duplicate', id: x.id }, `A copy of ${x.title} is on the desktop, a little lower and to the right.`)}>
                      Copy
                    </Btn>
                    <Btn size="sm" disabled={busy} aria-pressed={x.locked} aria-label={`${x.locked ? 'Unlock' : 'Lock'} ${x.title} in place`} onClick={() => void send({ op: 'widget-lock', id: x.id, on: !x.locked }, x.locked ? `${x.title} can be moved again.` : `${x.title} stays where it is when you move widgets.`)}>
                      {x.locked ? 'Unlock' : 'Lock in place'}
                    </Btn>
                    <Btn size="sm" disabled={busy} aria-label={`Bring ${x.title} to the front`} onClick={() => void send({ op: 'widget-order', id: x.id, where: 'front' }, `${x.title} is in front of the others.`)}>
                      To front
                    </Btn>
                    <Btn size="sm" disabled={busy} aria-label={`Send ${x.title} to the back`} onClick={() => void send({ op: 'widget-order', id: x.id, where: 'back' }, `${x.title} is behind the others.`)}>
                      To back
                    </Btn>
                    <Btn size="sm" disabled={busy} aria-label={`Remove ${x.title}`} onClick={() => setRemoving(x)}>
                      Remove this widget
                    </Btn>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>
      <Card title="How widgets look" className="mt-3">
        {Object.entries(w.styleSpec).map(([key, spec]) => (
          <StyleRow key={key} name={key} spec={spec} value={w.style[key]} busy={busy} send={send} />
        ))}
      </Card>
      <Layouts layouts={w.layouts} busy={busy} send={send} />
      <Services />
      <Modal
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Remove ${removing?.title ?? ''}?`}
        footer={
          <>
            <Btn onClick={() => setRemoving(null)}>Cancel</Btn>
            <Btn variant="primary" onClick={() => (void send({ op: 'widget-remove', id: removing!.id }, `${removing!.title} removed.`), setRemoving(null))}>
              Remove
            </Btn>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-text-2">It leaves your desktop and its options are forgotten. To bring it back, add it again.</p>
      </Modal>
    </>
  )
}

const Row = ({ label, about, children }: { label: string; about?: string; children: React.ReactNode }) => (
  <div className="flex items-center justify-between gap-4 py-1 text-[13px]">
    <span className="min-w-0">
      {label}
      {about && <span className="block text-[12px] leading-relaxed text-text-2">{about}</span>}
    </span>
    <span className="w-56 shrink-0">{children}</span>
  </div>
)

type Send = (c: DesktopChange, done?: string) => Promise<void>

function Field({ widget, field: f, busy, send }: { widget: DesktopWidget; field: WidgetField; busy: boolean; send: Send }) {
  const set = (value: unknown) => send({ op: 'widget-field', id: widget.id, scope: f.scope, key: f.key, value })
  const label = `${f.label} (${widget.title})`
  const [draft, setDraft] = useState<unknown>(f.value)
  useEffect(() => setDraft(f.value), [f.value])
  const shared = f.scope === 'provider' ? 'Shared by every widget of this kind. ' : ''
  if (f.kind === 'bool')
    return (
      <div className="flex items-center justify-between gap-4 py-1 text-[13px]">
        <span>
          {f.label}
          {f.about && <span className="block text-[12px] leading-relaxed text-text-2">{f.about}</span>}
        </span>
        <Switch label={label} checked={f.value === true} onChange={(v) => void set(v)} />
      </div>
    )
  if (f.kind === 'enum')
    return (
      <Row label={f.label}>
        <select className={inputCls} aria-label={label} value={String(f.value)} disabled={busy} onChange={(e) => void set(e.target.value)}>
          {f.choices!.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </Row>
    )
  if (f.kind === 'int')
    return (
      <Row label={f.label} about={f.about}>
        <span className="flex items-center gap-2">
          <input
            className={inputCls}
            type="number"
            aria-label={label}
            min={f.min}
            max={f.max}
            value={Number(draft)}
            disabled={busy}
            onChange={(e) => setDraft(Number(e.target.value))}
            onBlur={() => draft !== f.value && void set(Number(draft))}
            onKeyDown={(e) => e.key === 'Enter' && draft !== f.value && void set(Number(draft))}
          />
          <span className="text-[12px] text-text-2">{f.unit}</span>
        </span>
      </Row>
    )
  if (f.kind === 'checks') {
    const on = new Set(f.value as string[])
    return (
      <div className="py-1 text-[13px]">
        <p>{f.label}</p>
        {f.about && <p className="text-[12px] leading-relaxed text-text-2">{f.about}</p>}
        <div className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1">
          {f.choices!.map(([v, l]) => (
            <label key={v} className="flex items-center gap-2 text-[13px]">
              <input type="checkbox" checked={on.has(v)} disabled={busy} onChange={(e) => void set(f.choices!.map(([c]) => c).filter((c) => (c === v ? e.target.checked : on.has(c))))} />
              {l}
            </label>
          ))}
        </div>
      </div>
    )
  }
  if (f.kind === 'lines' || f.kind === 'words') {
    const lines = f.kind === 'lines'
    const text = Array.isArray(draft) ? (draft as string[]).join(lines ? '\n' : ', ') : String(draft ?? '')
    const commit = () => {
      const next = lines ? text.split('\n') : text.split(',')
      if (JSON.stringify(next.map((s) => s.trim()).filter(Boolean)) !== JSON.stringify(f.value)) void set(next.map((s) => s.trim()).filter(Boolean))
    }
    return (
      <div className="py-1 text-[13px]">
        <label>
          {f.label}
          {f.about && <span className="block text-[12px] leading-relaxed text-text-2">{shared}{f.about}</span>}
          {lines ? (
            <textarea className={`${inputCls} mt-1 h-24 py-1 font-mono text-[12px]`} aria-label={label} value={text} disabled={busy} onChange={(e) => setDraft(e.target.value.split('\n'))} onBlur={commit} />
          ) : (
            <input className={`${inputCls} mt-1`} aria-label={label} value={text} disabled={busy} onChange={(e) => setDraft(e.target.value.split(','))} onBlur={commit} />
          )}
        </label>
      </div>
    )
  }
  if (f.kind === 'place') return <Place widget={widget} field={f} busy={busy} set={set} />
  return (
    <Row label={f.label} about={f.about}>
      <input className={inputCls} aria-label={label} value={String(draft ?? '')} disabled={busy} onChange={(e) => setDraft(e.target.value)} onBlur={() => draft !== f.value && void set(draft)} onKeyDown={(e) => e.key === 'Enter' && draft !== f.value && void set(draft)} />
    </Row>
  )
}

function Place({ widget, field: f, busy, set }: { widget: DesktopWidget; field: WidgetField; busy: boolean; set: (v: unknown) => Promise<void> }) {
  const current = f.value as { place: string; latitude: number | null }
  const [query, setQuery] = useState(current.place)
  const [found, setFound] = useState<PlaceResult[] | null>(null)
  const [problem, setProblem] = useState('')
  async function search() {
    setProblem('')
    const r = await window.simpleManager.desktopPlaces(query)
    if (!r.ok) return setProblem(r.message)
    setFound(r.value)
    if (!r.value.length) setProblem('No place found. Try the town name alone.')
  }
  return (
    <div className="py-1 text-[13px]">
      <p>{f.label}</p>
      <p className="text-[12px] leading-relaxed text-text-2">{current.latitude === null ? 'Not set yet. ' : ''}{f.about} Shared by every weather widget.</p>
      <form className="mt-1 flex gap-2" onSubmit={(e) => (e.preventDefault(), void search())}>
        <input className={inputCls} aria-label={`Place for ${widget.title}`} value={query} maxLength={100} onChange={(e) => setQuery(e.target.value)} />
        <Btn type="submit" size="sm" disabled={busy || !query.trim()}>
          Search
        </Btn>
      </form>
      {problem && <p role="alert" className="mt-1 text-[12px] text-danger">{problem}</p>}
      {found && found.length > 0 && (
        <ul className="mt-1 space-y-1" aria-label="Places found">
          {found.map((p) => (
            <li key={`${p.latitude},${p.longitude}`}>
              <Btn size="sm" disabled={busy} onClick={() => (setFound(null), setQuery(p.name), void set({ place: p.name, latitude: p.latitude, longitude: p.longitude }))}>
                {p.name}
              </Btn>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function StyleRow({ name, spec, value, busy, send }: { name: string; spec: DesktopWidgets['styleSpec'][string]; value: string | number | boolean | undefined; busy: boolean; send: Send }) {
  const [label, about] = STYLE_LABELS[name] ?? [name, '']
  const set = (v: string | number | boolean) => send({ op: 'widget-style', key: name, value: v })
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  if (spec.kind === 'bool')
    return (
      <div className="flex items-center justify-between gap-4 py-1 text-[13px]">
        <span>{label}{about && <span className="block text-[12px] leading-relaxed text-text-2">{about}</span>}</span>
        <Switch label={label} checked={value === true} onChange={(v) => void set(v)} />
      </div>
    )
  if (spec.kind === 'enum')
    return (
      <Row label={label} about={about}>
        <select className={inputCls} aria-label={label} value={String(value)} disabled={busy} onChange={(e) => void set(e.target.value)}>
          {(spec.range as [string, string][]).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </Row>
    )
  if (spec.kind === 'color')
    return (
      <Row label={label} about={about}>
        <span className="flex items-center gap-2">
          <input type="color" aria-label={label} value={typeof draft === 'string' && draft ? draft : '#808080'} disabled={busy} onChange={(e) => setDraft(e.target.value)} onBlur={() => draft && draft !== value && void set(String(draft))} />
          <Btn size="sm" disabled={busy || !value} aria-label={`Use the default for ${label}`} onClick={() => void set('')}>
            Default
          </Btn>
        </span>
      </Row>
    )
  const [low, high] = spec.range as [number, number]
  const step = spec.kind === 'float' ? 0.05 : 1
  const commit = () => draft !== value && void set(Number(draft))
  return (
    <Row label={label} about={about}>
      <span className="flex items-center gap-2">
        <input type="range" className="w-full" aria-label={label} min={low} max={high} step={step} value={Number(draft)} disabled={busy} onChange={(e) => setDraft(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
        <span className="w-10 text-right text-[12px] tabular-nums text-text-2">{Number(draft)}</span>
      </span>
    </Row>
  )
}

function Layouts({ layouts, busy, send }: { layouts: DesktopWidgets['layouts']; busy: boolean; send: Send }) {
  const [name, setName] = useState('')
  return (
    <Card title="Saved arrangements" className="mt-3">
      <p className="mb-1 text-[12px] leading-relaxed text-text-2">Remembers which widgets are shown and where they are. Using one puts them back.</p>
      <ul className="divide-y divide-border">
        {layouts.map((l) => (
          <li key={l.name} className="flex items-center justify-between gap-3 py-2 text-[13px]">
            <span>
              {l.name} <span className="text-[12px] text-text-2">{l.shown} shown</span>
            </span>
            <span className="flex gap-2">
              <Btn size="sm" disabled={busy} aria-label={`Use ${l.name}`} onClick={() => void send({ op: 'widget-layout', action: 'use', name: l.name }, `Widgets arranged as ${l.name}.`)}>
                Use
              </Btn>
              <Btn size="sm" disabled={busy} aria-label={`Delete ${l.name}`} onClick={() => void send({ op: 'widget-layout', action: 'delete', name: l.name })}>
                Delete
              </Btn>
            </span>
          </li>
        ))}
      </ul>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void send({ op: 'widget-layout', action: 'save', name }, `Saved as ${name}.`)
          setName('')
        }}
      >
        <span className="w-64">
          <input className={inputCls} aria-label="Arrangement name" placeholder="A name, such as Work" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
        </span>
        <Btn type="submit" disabled={busy || !name.trim()}>
          Save how it is now
        </Btn>
      </form>
    </Card>
  )
}

const STATE_WORDS: Record<DesktopService['state'], string> = { running: 'Running', stopped: 'Stopped', failed: 'Stopped with an error', 'not-installed': 'Not installed', unknown: 'Can’t tell' }

/** The widget data services. Widget data can have only one owner. */
export function Services() {
  const [list, setList] = useState<DesktopService[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const load = async () => setList(await window.simpleManager.desktopServices().catch(() => []))
  useEffect(() => void load(), [])
  const [review, setReview] = useState<'adopt'|'restore'|null>(null)
  async function act(id: string, action: Parameters<typeof window.simpleManager.desktopServiceAct>[1]) {
    setReview(null)
    setBusy(true)
    setProblem('')
    try {
      const r = await window.simpleManager.desktopServiceAct(id, action)
      if (!r.ok) setProblem(r.message)
    } finally {
      await load()
      setBusy(false)
    }
  }
  const manager = list?.find(s=>s.migration)
  const legacy = list?.find(s=>s.id==='desktop-studiod')
  const switching = manager && (manager.migration!=='available'||manager.enabled||manager.state==='running')
  const shown = list ?? []
  return (
    <Card title="Background services" className="mt-3">
      <p className="mb-1 text-[12px] leading-relaxed text-text-2">{manager ? 'Choose one provider for widget updates and wallpaper slideshows. You can switch back here.' : 'Widget updates require Desktop Studio or the Simple Manager service included in the RPM and DEB packages.'}</p>
      {problem && <p role="alert" className="text-[13px] text-danger">{problem}</p>}
      {list && !shown.length && <p className="py-2 text-[13px] text-text-2">None found. Install Desktop Studio, or Simple Manager’s rpm or deb, for widget data.</p>}
      <ul className="divide-y divide-border">
        {shown.map((x) => (
          <li key={x.id} className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0">
              <p className="text-[13px]">
                {x.name} <span className="text-[12px] text-text-2">{STATE_WORDS[x.state]}</span>
              </p>
              <p className="text-[12px] leading-relaxed text-text-2">{x.about}</p>
              {x.state === 'failed' && (
                <div role="alert" className="mt-1 text-[12px] text-text-2">
                  It stopped with an error and systemd stopped trying to restart it, so widgets don’t update and slideshows don’t change. What it logged last:
                  <pre aria-label={`What ${x.name} logged last`} className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap rounded border border-border bg-panel p-1.5 text-[11.5px]">{x.log?.length ? x.log.join('\n') : 'Nothing could be read.'}</pre>
                </div>
              )}
            </div>
            {x.state === 'failed' && x.installed ? (
              <Btn size="sm" disabled={busy} aria-label={`Restart ${x.name}`} onClick={() => void act(x.id, 'restart')}>
                Restart
              </Btn>
            ) : x.migration ? (
              x.migration==='invalid' ? <p role="alert">Recovery record damaged. Check the user services manually.</p> :
              x.migration==='available' ? (switching ? <p>Managed outside this app</p> :
                <Btn size="sm" disabled={busy || x.state==='unknown' || !legacy || legacy.state==='unknown'} onClick={()=>setReview('adopt')}>Use Simple Manager…</Btn>) :
                <Btn size="sm" disabled={busy} onClick={()=>setReview('restore')}>{x.migration==='started'?'Resume recovery…':'Restore previous service…'}</Btn>
            ) : x.installed && !(x.id==='desktop-studiod' && switching) && (
              <span className="flex shrink-0 gap-2">
                {x.state !== 'running' && (
                  <Btn size="sm" disabled={busy} aria-label={`Start ${x.name}`} onClick={() => void act(x.id, 'start')}>
                    Start
                  </Btn>
                )}
                {x.state === 'running' && (
                  <>
                    <Btn size="sm" disabled={busy} aria-label={`Restart ${x.name}`} onClick={() => void act(x.id, 'restart')}>
                      Restart
                    </Btn>
                    <Btn size="sm" disabled={busy} aria-label={`Stop ${x.name}`} onClick={() => void act(x.id, 'stop')}>
                      Stop
                    </Btn>
                  </>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
      <Modal open={!!review} onOpenChange={o=>!o && setReview(null)}
        title={review==='adopt'?'Switch widget data to Simple Manager?':'Restore previous service?'}
        footer={<>
          <Btn onClick={()=>setReview(null)}>Cancel</Btn>
          <Btn variant="primary" onClick={()=>review && manager && void act(manager.id,review)}>{review==='adopt'?'Back up and switch':'Restore service'}</Btn>
        </>}>
        {review==='adopt' ? <ol className="list-decimal space-y-2 pl-5">
          <li>Verify your settings and back up existing widget and desktop configuration inside Simple Manager’s user data folder.</li>
          <li>{legacy?.installed ? 'Stop Desktop Studio’s widget service and turn off its automatic start. Desktop Studio stays installed.' : 'No previous widget service was detected.'}</li>
          <li>Start the new service now and at graphical login. It uses the same settings, contacts any configured feeds and runs slideshows even with the app closed.</li>
          <li>Verify the switch. If startup fails, try to restore the previous service automatically.</li>
        </ol> : <p>Stop Simple Manager’s widget service and restore the previous startup and running state. Your current settings and edits will stay in place.</p>}
      </Modal>
    </Card>
  )
}
