// Keyboard shortcuts (Desktop & Customization): the desktop's own, a chosen set of GNOME's, and your commands, with a
// warning before one takes a combination another already uses. The combination is pressed, or built from switches and a
// key list: GNOME handles combinations such as Super + Left itself, so pressing them can't always be seen from here.
import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { build, describe, empty, fromEvent, KEYS, parse, type Combo } from '../../shared/accelerator'
import type { DesktopChange, DesktopOutcome, DesktopShortcuts, ShortcutCommand, ShortcutItem, Checked } from '../../shared/ipc-types'
import { Btn, Card, Kbd, Modal, Switch, cx, inputCls } from '../ui'
import { KeyboardMap } from './KeyboardMap'

type Editing = { item: ShortcutItem } | { command: ShortcutCommand | null } | null

export function ShortcutsPage() {
  const [data, setData] = useState<Checked<DesktopShortcuts> | null>(null)
  const [editing, setEditing] = useState<Editing>(null)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const load = async () => setData(await window.simpleManager.desktopShortcuts().catch((e: Error): Checked<DesktopShortcuts> => ({ ok: false, message: e.message })))
  useEffect(() => void load(), [])

  /** Sends a change; what stopped it comes back as text, and a combination in use comes back as its names. */
  async function send(c: DesktopChange): Promise<DesktopOutcome> {
    setBusy(true)
    try {
      const r = await window.simpleManager.desktopChange(c)
      if (r.ok && !r.clashes?.length) {
        setResult(null)
        await load()
      }
      return r
    } catch (e) {
      return { ok: false, message: (e as Error).message }
    } finally {
      setBusy(false)
    }
  }
  async function direct(c: DesktopChange, done: string) {
    const r = await send(c)
    setResult({ ok: r.ok, text: r.ok ? done : r.message })
  }

  if (!data)
    return (
      <p className="flex items-center gap-2 text-[13px] text-text-2">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Reading your shortcuts…
      </p>
    )
  if (!data.ok) return <p role="alert" className="text-[13px]">{data.message}</p>
  const s = data.value
  return (
    <>
      {result && (
        <p role="status" aria-label="Result" className={cx('mb-3 rounded-lg border border-border bg-panel px-3 py-2 text-[13px]', !result.ok && 'text-danger')}>
          {result.text}
        </p>
      )}
      {!s.groups.some((g) => g.title === 'Tiling and the desktop') && (
        <p className="mb-3 text-[13px] leading-relaxed text-text-2">The tiling and desktop shortcuts need Simple Manager’s or Desktop Studio’s GNOME extension, which isn’t installed. GNOME’s own are below.</p>
      )}
      <KeyboardMap data={s} edit={setEditing} />
      {s.groups.map((g) => (
        <Card key={g.title} title={g.title} className="mb-3">
          {g.about && <p className="mb-1 text-[12px] leading-relaxed text-text-2">{g.about}</p>}
          <ul className="divide-y divide-border">
            {g.items.map((x) => (
              <li key={x.schema + x.key} className="flex items-center justify-between gap-3 py-2">
                <span className="text-[13px]">{x.label}</span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="text-[12px] text-text-2">{x.keys.length ? <Kbd>{describe(x.keys[0])}</Kbd> : 'Not set'}</span>
                  <Btn size="sm" disabled={busy} aria-label={`Change ${x.label}`} onClick={() => setEditing({ item: x })}>
                    Change
                  </Btn>
                  {!x.isDefault && (
                    <Btn size="sm" disabled={busy} aria-label={`Reset ${x.label}`} onClick={() => direct({ op: 'shortcut-reset', schema: x.schema, key: x.key }, `${x.label} is back to how it was.`)}>
                      Reset
                    </Btn>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ))}
      {s.customAvailable && (
        <Card title="Your own shortcuts" className="mb-3" actions={<Btn size="sm" disabled={busy} onClick={() => setEditing({ command: null })}>Add a shortcut…</Btn>}>
          <p className="mb-1 text-[12px] leading-relaxed text-text-2">A key combination that runs a command, such as opening an app. It runs as you, in your session.</p>
          {!s.custom.length && <p className="py-2 text-[13px] text-text-2">None yet.</p>}
          <ul className="divide-y divide-border">
            {s.custom.map((x) => (
              <li key={x.path} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="text-[13px]">{x.name || 'Unnamed'}</p>
                  <p className="truncate font-mono text-[12px] text-text-2" title={x.command}>{x.command}</p>
                </div>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="text-[12px] text-text-2">{x.binding ? <Kbd>{describe(x.binding)}</Kbd> : 'Not set'}</span>
                  <Btn size="sm" disabled={busy} aria-label={`Edit ${x.name}`} onClick={() => setEditing({ command: x })}>
                    Edit
                  </Btn>
                  <Btn size="sm" disabled={busy} aria-label={`Remove ${x.name}`} onClick={() => direct({ op: 'command-remove', path: x.path }, `${x.name} removed.`)}>
                    Remove
                  </Btn>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {editing && (
        <Editor
          key={'item' in editing ? editing.item.schema + editing.item.key : ((editing.command?.path ?? 'new') as string)}
          editing={editing}
          busy={busy}
          send={send}
          close={() => setEditing(null)}
        />
      )}
    </>
  )
}

/** Press the keys, or choose them. Shows the current choice in words. */
function KeyPicker({ value, onChange }: { value: string; onChange: (accelerator: string) => void }) {
  // kept here as chosen: with no key yet, the switches have nothing to be written into
  const [c, setC] = useState<Combo>(parse(value) ?? empty())
  const use = (next: Combo) => (setC(next), onChange(build(next)))
  const set = (patch: Partial<Combo>) => use({ ...c, ...patch })
  const shown = build(c) || value
  return (
    <div className="space-y-2">
      <button
        type="button"
        className="w-full rounded-lg border border-dashed border-border bg-panel px-3 py-3 text-center text-[13px] focus:border-accent focus:outline-none"
        aria-label="Press the keys you want"
        onKeyDown={(e) => {
          const combo = fromEvent(e)
          if (e.key === 'Tab' || e.key === 'Escape') return // leave the box, or close this
          e.preventDefault()
          if (combo) use(combo)
        }}
      >
        {shown ? <strong>{describe(shown)}</strong> : 'Click here, then press the keys'}
      </button>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {(['super', 'ctrl', 'alt', 'shift'] as const).map((m) => (
          <Switch key={m} label={m === 'super' ? 'Super' : m === 'ctrl' ? 'Ctrl' : m === 'alt' ? 'Alt' : 'Shift'} checked={c[m]} onChange={(on) => set({ [m]: on })} />
        ))}
        <span className="w-40">
          <select className={inputCls} aria-label="Key" value={c.key} onChange={(e) => set({ key: e.target.value })}>
            <option value="">Key…</option>
            {KEYS.map(([name, label]) => (
              <option key={name} value={name}>
                {label}
              </option>
            ))}
          </select>
        </span>
      </div>
      <p className="text-[12px] leading-relaxed text-text-2">Super is the Windows key. GNOME acts on some combinations, such as Super + Left, before this window sees them: then use the switches and the key list.</p>
    </div>
  )
}

function Editor({ editing, busy, send, close }: { editing: NonNullable<Editing>; busy: boolean; send: (c: DesktopChange) => Promise<DesktopOutcome>; close: () => void }) {
  const item = 'item' in editing ? editing.item : null
  const entry = 'command' in editing ? editing.command : null
  const [accelerator, setAccelerator] = useState(item?.keys[0] ?? entry?.binding ?? '')
  const [name, setName] = useState(entry?.name ?? '')
  const [command, setCommand] = useState(entry?.command ?? '')
  const [problem, setProblem] = useState('')
  const [clash, setClash] = useState<string[] | null>(null)

  const request = (replace: boolean): DesktopChange =>
    item
      ? { op: 'shortcut', schema: item.schema, key: item.key, accelerator, replace }
      : { op: 'command', name: name.trim(), command: command.trim(), binding: accelerator, path: entry?.path ?? null, replace }
  async function submit(replace: boolean, change = request(replace)) {
    setProblem('')
    const r = await send(change)
    if (!r.ok) return setProblem(r.message)
    if (r.clashes?.length) return setClash(r.clashes)
    close()
  }
  const what = item ? item.label : entry ? `${entry.name || 'shortcut'}` : 'new shortcut'
  const ready = item ? accelerator !== (item.keys[0] ?? '') : !!name.trim() && !!command.trim()
  const names = clash?.map((n) => `“${n}”`).join(', ')
  return (
    <Modal
      open
      onOpenChange={(o) => !o && close()}
      title={item ? `Change: ${item.label}` : entry ? 'Change a shortcut of yours' : 'Add a shortcut of yours'}
      footer={
        <>
          <Btn onClick={close}>Cancel</Btn>
          {item && item.keys.length > 0 && !clash && (
            <Btn disabled={busy} onClick={() => void submit(false, { op: 'shortcut', schema: item.schema, key: item.key, accelerator: '' })}>
              Clear it
            </Btn>
          )}
          {clash ? (
            <Btn variant="primary" disabled={busy} onClick={() => void submit(true)}>
              Use it for {what}
            </Btn>
          ) : (
            <Btn variant="primary" disabled={busy || !ready} onClick={() => void submit(false)}>
              {item ? 'Use this shortcut' : 'Save'}
            </Btn>
          )}
        </>
      }
    >
      <div className="space-y-3">
        {!item && (
          <>
            <label className="block text-[13px]">
              Name
              <input className={cx(inputCls, 'mt-1')} aria-label="Name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Files" />
            </label>
            <label className="block text-[13px]">
              Command
              <input className={cx(inputCls, 'mt-1 font-mono')} aria-label="Command" maxLength={500} value={command} onChange={(e) => setCommand(e.target.value)} placeholder="nautilus" />
              <span className="mt-1 block text-[12px] leading-relaxed text-text-2">Runs as you whenever the keys are pressed. Only enter a command you trust.</span>
            </label>
          </>
        )}
        <KeyPicker value={accelerator} onChange={(a) => (setAccelerator(a), setClash(null), setProblem(''))} />
        {clash && (
          <p role="alert" className="text-[13px] leading-relaxed">
            {describe(accelerator)} is already used by {names}. Use it for {what} instead? {names} won’t have a shortcut then.
          </p>
        )}
        {problem && <p role="alert" className="text-[13px] text-danger">{problem}</p>}
      </div>
    </Modal>
  )
}
