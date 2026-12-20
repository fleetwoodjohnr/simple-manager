// Window rules (Desktop & Customization): "when this window opens, do that" — float it, put it on a workspace or
// display, give it a size, keep it on top. The first rule that matches a window applies; the order is the list's order.
import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Loader2 } from 'lucide-react'
import type { Checked, DesktopRules, WindowRule } from '../../shared/ipc-types'
import { Btn, Card, IconBtn, Modal, Switch, cx, inputCls } from '../ui'

const blank = (): WindowRule => ({
  name: '',
  enabled: true,
  match: { app: '', wm_class: '', title: '', title_regex: false, type: 'any' },
  actions: { mode: 'default', workspace: 0, monitor: -1, center: false, maximize: false, fullscreen: false, above: false, sticky: false, opacity: 1, no_effects: false, width: 0, height: 0 }
})
const plain = ({ name, enabled, match, actions }: WindowRule): WindowRule => ({ name, enabled, match, actions })

/** The number of an earlier rule that is on and catches every window this one would, so this one never applies; or -1. */
export function shadowedBy(rules: WindowRule[], i: number): number {
  const m = rules[i].match
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  return rules.findIndex((o, j) => {
    const e = o.match
    return j < i && o.enabled && same(e.app, m.app) && same(e.wm_class, m.wm_class) && (!e.title.trim() || (same(e.title, m.title) && e.title_regex === m.title_regex)) && (e.type === 'any' || e.type === m.type)
  })
}

/** This screen, with the window drawn at the rule's size; drag its corner to size it. 0 leaves a side as the app opens it. */
function SizeCanvas({ width, height, set }: { width: number; height: number; set: (w: number, h: number) => void }) {
  const screen = { w: window.screen.width * window.devicePixelRatio, h: window.screen.height * window.devicePixelRatio }
  const board = useRef<HTMLDivElement>(null)
  const w = width || Math.round(screen.w / 2)
  const h = height || Math.round(screen.h / 2)
  const step = (n: number, most: number) => Math.max(200, Math.min(most, Math.round(n / 10) * 10))
  return (
    <div ref={board} className="relative mt-1 w-full overflow-hidden rounded-md border border-border bg-panel-2" style={{ aspectRatio: `${screen.w}/${screen.h}` }} aria-hidden="true">
      <div
        className={cx('absolute rounded-sm border-2', width || height ? 'border-accent bg-accent/15' : 'border-dashed border-text-3')}
        style={{ left: `${50 - (w / screen.w) * 50}%`, top: `${50 - (h / screen.h) * 50}%`, width: `${(w / screen.w) * 100}%`, height: `${(h / screen.h) * 100}%` }}
      >
        <span className="absolute left-1 top-0.5 text-[11px] tabular-nums text-text-2">{width || height ? `${width || 'as it opens'} × ${height || 'as it opens'}` : 'Size as it opens'}</span>
        <span
          className="absolute -bottom-1 -right-1 size-3 cursor-nwse-resize touch-none rounded-sm bg-accent"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            e.preventDefault()
          }}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId) || !board.current) return
            const r = board.current.getBoundingClientRect()
            // centred: the corner's distance from the middle is half the size
            set(step(Math.abs(e.clientX - (r.left + r.width / 2)) * 2 * (screen.w / r.width), screen.w), step(Math.abs(e.clientY - (r.top + r.height / 2)) * 2 * (screen.h / r.height), screen.h))
          }}
        />
      </div>
    </div>
  )
}

export function WindowRulesPage() {
  const [data, setData] = useState<Checked<DesktopRules> | null>(null)
  const [editing, setEditing] = useState<{ index: number; rule: WindowRule } | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const load = async () => setData(await window.simpleManager.desktopRules().catch((e: Error): Checked<DesktopRules> => ({ ok: false, message: e.message })))
  useEffect(() => void load(), [])

  /** Saves the whole list; what the sidecar refuses comes back as words. */
  async function save(rules: WindowRule[]): Promise<boolean> {
    setBusy(true)
    try {
      const r = await window.simpleManager.desktopChange({ op: 'rules', rules })
      setMessage(r.ok ? null : r.message)
      if (r.ok) await load()
      return r.ok
    } catch (e) {
      setMessage((e as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }

  if (!data)
    return (
      <p className="flex items-center gap-2 text-[13px] text-text-2">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Reading your window rules…
      </p>
    )
  if (!data.ok) return <p role="alert" className="text-[13px]">{data.message}</p>
  const { rules, apps, max } = data.value
  const list = rules.map(plain)
  const move = (i: number, by: number) => {
    const next = [...list]
    ;[next[i], next[i + by]] = [next[i + by], next[i]]
    void save(next)
  }
  return (
    <>
      {message && <p role="alert" className="mb-3 rounded-lg border border-border bg-panel px-3 py-2 text-[13px] text-danger">{message}</p>}
      <Card title="Window rules" actions={<Btn size="sm" disabled={busy || rules.length >= max} onClick={() => setEditing({ index: -1, rule: blank() })}>Add a rule…</Btn>}>
        <p className="mb-1 text-[12px] leading-relaxed text-text-2">
          A rule changes how a window opens: for example, always float the calculator, or put the chat app on workspace 2. When two rules match a window, the one higher up applies. They need Simple Manager’s or Desktop Studio’s GNOME extension to be running the desktop.
        </p>
        {!rules.length && <p className="py-2 text-[13px] text-text-2">No rules yet.</p>}
        <ul className="divide-y divide-border">
          {rules.map((r, i) => (
            <li key={i} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="text-[13px]">{r.name || r.summary.split(' · ')[0]}</p>
                <p className="truncate text-[12px] text-text-2">{r.enabled ? r.summary : `Off · ${r.summary}`}</p>
                {r.enabled && shadowedBy(list, i) >= 0 && (
                  <p className="text-[12px] text-warn">Never applies: rule {shadowedBy(list, i) + 1} above already catches the same windows. Move this one up, or narrow rule {shadowedBy(list, i) + 1}.</p>
                )}
              </div>
              <span className="flex shrink-0 items-center gap-1.5">
                <Switch label={`Use ${r.name || r.summary.split(' · ')[0]}`} checked={r.enabled} onChange={(on) => void save(list.map((x, j) => (j === i ? { ...x, enabled: on } : x)))} />
                <IconBtn label={`Move rule ${i + 1} up`} disabled={busy || i === 0} onClick={() => move(i, -1)}>
                  <ArrowUp className="size-3.5" aria-hidden="true" />
                </IconBtn>
                <IconBtn label={`Move rule ${i + 1} down`} disabled={busy || i === rules.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDown className="size-3.5" aria-hidden="true" />
                </IconBtn>
                <Btn size="sm" disabled={busy} aria-label={`Edit rule ${i + 1}`} onClick={() => setEditing({ index: i, rule: list[i] })}>
                  Edit
                </Btn>
                <Btn size="sm" disabled={busy} aria-label={`Remove rule ${i + 1}`} onClick={() => void save(list.filter((_, j) => j !== i))}>
                  Remove
                </Btn>
              </span>
            </li>
          ))}
        </ul>
      </Card>
      {editing && (
        <Editor
          key={editing.index}
          start={editing.rule}
          apps={apps}
          busy={busy}
          close={() => setEditing(null)}
          save={async (rule) => {
            const ok = await save(editing.index < 0 ? [...list, rule] : list.map((x, j) => (j === editing.index ? rule : x)))
            if (ok) setEditing(null)
            return ok
          }}
          message={message}
        />
      )}
    </>
  )
}

const row = 'flex items-center justify-between gap-4 py-1.5 text-[13px]'
const narrow = 'w-48 shrink-0'

function Editor({ start, apps, busy, close, save, message }: { start: WindowRule; apps: DesktopRules['apps']; busy: boolean; close: () => void; save: (r: WindowRule) => Promise<boolean>; message: string | null }) {
  const [r, setR] = useState<WindowRule>(start)
  const match = (patch: Partial<WindowRule['match']>) => setR({ ...r, match: { ...r.match, ...patch } })
  const act = (patch: Partial<WindowRule['actions']>) => setR({ ...r, actions: { ...r.actions, ...patch } })
  const a = r.actions
  const known = apps.some((x) => x.id === r.match.app)
  const number = (value: number, set: (n: number) => void, label: string, max: number) => (
    <span className="w-24 shrink-0">
      <input className={inputCls} type="number" min={0} max={max} aria-label={label} value={value} onChange={(e) => set(Math.max(0, Math.min(max, Number(e.target.value) || 0)))} />
    </span>
  )
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={start.match.app || start.match.wm_class || start.match.title ? 'Change a window rule' : 'Add a window rule'}
      width={560}
      footer={
        <>
          <Btn onClick={close}>Cancel</Btn>
          <Btn variant="primary" disabled={busy || !(r.match.app || r.match.wm_class || r.match.title.trim())} onClick={() => void save(r)}>
            Save the rule
          </Btn>
        </>
      }
    >
      <div className="max-h-[60vh] overflow-y-auto pr-1">
        <p className="text-[12px] font-semibold uppercase tracking-wide text-text-3">Which windows</p>
        <div className={row}>
          <span>App</span>
          <span className={narrow}>
            <select className={inputCls} aria-label="App" value={r.match.app} onChange={(e) => match({ app: e.target.value })}>
              <option value="">Any app</option>
              {!known && r.match.app && <option value={r.match.app}>{r.match.app}</option>}
              {apps.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </span>
        </div>
        <div className={row}>
          <span>Title contains</span>
          <span className={narrow}>
            <input className={inputCls} aria-label="Title contains" maxLength={200} value={r.match.title} onChange={(e) => match({ title: e.target.value })} />
          </span>
        </div>
        {r.match.title && (
          <div className={row}>
            <span>
              Read the title as a pattern <span className="text-text-2">(regular expression)</span>
            </span>
            <Switch label="Read the title as a pattern" checked={r.match.title_regex} onChange={(on) => match({ title_regex: on })} />
          </div>
        )}
        <div className={row}>
          <span>Window class <span className="text-text-2">(for apps not listed)</span></span>
          <span className={narrow}>
            <input className={inputCls} aria-label="Window class" maxLength={200} value={r.match.wm_class} onChange={(e) => match({ wm_class: e.target.value })} />
          </span>
        </div>
        <div className={row}>
          <span>Kind of window</span>
          <span className={narrow}>
            <select className={inputCls} aria-label="Kind of window" value={r.match.type} onChange={(e) => match({ type: e.target.value as WindowRule['match']['type'] })}>
              <option value="any">Any</option>
              <option value="normal">Normal windows</option>
              <option value="dialog">Dialogs</option>
            </select>
          </span>
        </div>
        <p className="mt-3 text-[12px] font-semibold uppercase tracking-wide text-text-3">What happens to them</p>
        <div className={row}>
          <span>Tiling</span>
          <span className={narrow}>
            <select className={inputCls} aria-label="Tiling" value={a.mode} onChange={(e) => act({ mode: e.target.value as WindowRule['actions']['mode'] })}>
              <option value="default">Leave as it is</option>
              <option value="float">Always floating</option>
              <option value="tile">Always tiled</option>
            </select>
          </span>
        </div>
        <div className={row}>
          <span>Workspace <span className="text-text-2">(0 = leave)</span></span>
          {number(a.workspace, (workspace) => act({ workspace }), 'Workspace', 36)}
        </div>
        <div className={row}>
          <span>Display</span>
          <span className={narrow}>
            <select className={inputCls} aria-label="Display" value={a.monitor} onChange={(e) => act({ monitor: Number(e.target.value) })}>
              <option value={-1}>Leave as it is</option>
              {[0, 1, 2, 3].map((n) => (
                <option key={n} value={n}>
                  Display {n + 1}
                </option>
              ))}
            </select>
          </span>
        </div>
        <div className={row}>
          <span>Width and height <span className="text-text-2">(0 = leave)</span></span>
          <span className="flex gap-2">
            {number(a.width, (width) => act({ width }), 'Width', 8192)}
            {number(a.height, (height) => act({ height }), 'Height', 8192)}
          </span>
        </div>
        {!a.maximize && !a.fullscreen && (
          <div className="pb-1">
            <SizeCanvas width={a.width} height={a.height} set={(width, height) => act({ width, height })} />
            {(a.width > 0 || a.height > 0) && (
              <Btn size="sm" className="mt-1" onClick={() => act({ width: 0, height: 0 })}>
                Size as it opens
              </Btn>
            )}
          </div>
        )}
        <div className={row}>
          <span>Opacity</span>
          <span className="flex items-center gap-2">
            <input type="range" className="w-32" aria-label="Opacity" min={20} max={100} value={Math.round(a.opacity * 100)} onChange={(e) => act({ opacity: Number(e.target.value) / 100 })} />
            <span className="w-10 text-right text-[12px] tabular-nums text-text-2">{Math.round(a.opacity * 100)}%</span>
          </span>
        </div>
        {(
          [
            ['center', 'Centre it'],
            ['maximize', 'Maximise it'],
            ['fullscreen', 'Make it fullscreen'],
            ['above', 'Keep it on top'],
            ['sticky', 'Show it on every workspace'],
            ['no_effects', 'Turn off window effects for it']
          ] as const
        ).map(([key, label]) => (
          <div key={key} className={row}>
            <span>{label}</span>
            <Switch label={label} checked={a[key]} onChange={(on) => act({ [key]: on })} />
          </div>
        ))}
        <div className={row}>
          <span>A name <span className="text-text-2">(optional)</span></span>
          <span className={narrow}>
            <input className={inputCls} aria-label="Name" maxLength={80} value={r.name} onChange={(e) => setR({ ...r, name: e.target.value })} />
          </span>
        </div>
      </div>
      {message && <p role="alert" className="mt-2 text-[13px] text-danger">{message}</p>}
    </Modal>
  )
}
