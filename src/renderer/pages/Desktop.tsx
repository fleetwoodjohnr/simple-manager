// Desktop & Customization (spec §23): Desktop Studio's presets, profiles and settings, and which of the two apps runs
// the desktop's widgets, tiling and effects. Changes apply at once; a preset is tried first and goes back unless kept.
import { useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import type { DesktopChange, DesktopOutcome, DesktopOwner, DesktopPage as Data, DesktopSetting, DesktopSettings } from '../../shared/ipc-types'
import { Btn, Card, Modal, PageHeader, StatusChip, Switch, cx, inputCls } from '../ui'
import { ClivePage } from './Clive'
import { ShortcutsPage } from './Shortcuts'
import { WidgetsPage } from './Widgets'
import { WindowRulesPage } from './WindowRules'

const PRESETS = 'presets'
const SHORTCUTS = 'shortcuts'
const RULES = 'window-rules'
const WIDGETS = 'widgets'
const CLIVE = 'clive'

export function DesktopPage() {
  const [data, setData] = useState<Data | { error: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [section, setSection] = useState(PRESETS)
  const [search, setSearch] = useState('')

  async function load() {
    try {
      setData(await window.simpleManager.desktopPage())
    } catch (e) {
      setData({ error: (e as Error).message })
    }
  }
  useEffect(() => void load(), [])

  async function run(action: () => Promise<DesktopOutcome>, done = '') {
    setBusy(true)
    try {
      const r = await action()
      setResult(!r.ok ? { ok: false, text: r.message } : r.problems.length ? { ok: false, text: `Not changed: ${r.problems.join('; ')}` } : done ? { ok: true, text: done } : null)
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message })
    } finally {
      await load()
      setBusy(false)
    }
  }
  const change = (c: DesktopChange, done?: string) => run(() => window.simpleManager.desktopChange(c), done)

  const d = data && 'supported' in data && data.supported ? data : null
  const s = d?.settings.ok ? d.settings.value : null
  const words = search.trim().toLowerCase()
  const found = s && words ? s.settings.filter((x) => `${x.label} ${x.description} ${x.group}`.toLowerCase().includes(words)) : null

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Desktop & Customization"
        description="How your desktop looks and behaves. A setting changes as soon as you set it; a preset is tried first and goes back unless you keep it."
        actions={
          <Btn onClick={() => void load()} disabled={busy}>
            <RefreshCw className={cx('size-3.5', busy && 'animate-spin')} aria-hidden="true" /> Refresh
          </Btn>
        }
      />
      {!data && (
        <p className="flex items-center gap-2 text-[13px] text-text-2">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Reading your desktop settings…
        </p>
      )}
      {data && 'error' in data && <p role="alert">{data.error}</p>}
      {data && 'supported' in data && !data.supported && <Card title="Not available here">{data.reason}</Card>}
      {result && (
        <p role="status" aria-label="Result" className={cx('mb-3 rounded-lg border border-border bg-panel px-3 py-2 text-[13px]', !result.ok && 'text-danger')}>
          {result.text}
        </p>
      )}
      {d && <Owner owner={d.owner} busy={busy} adopt={(on) => run(() => window.simpleManager.desktopAdopt(on), on ? 'Simple Manager runs your desktop now.' : 'Given back.')} />}
      {d && !d.settings.ok && <p role="alert" className="mt-3 text-[13px]">{d.settings.message}</p>}
      {s && (
        <>
          {s.pending && <Trying settings={s} busy={busy} change={change} reload={load} />}
          <div className="my-4 flex flex-wrap items-center gap-2">
            <span className="w-64">
            <select className={inputCls} aria-label="Show settings for" value={words ? '' : section} onChange={(e) => (setSection(e.target.value), setSearch(''))}>
              {words && <option value="">Search results</option>}
              <option value={PRESETS}>Presets and your profiles</option>
              <option value={WIDGETS}>Widgets</option>
              <option value={SHORTCUTS}>Keyboard shortcuts</option>
              <option value={RULES}>Window rules</option>
              <option value={CLIVE}>CLIVE assistant</option>
              {s.sections.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}
                </option>
              ))}
            </select>
            </span>
            <span className="w-56">
              <input className={inputCls} type="search" placeholder="Find a setting" aria-label="Find a setting" value={search} onChange={(e) => setSearch(e.target.value)} />
            </span>
          </div>
          {found ? (
            <Settings title="Search results" all={s} shown={found} busy={busy} change={change} />
          ) : section === CLIVE ? (
            <ClivePage />
          ) : section === WIDGETS ? (
            <WidgetsPage />
          ) : section === RULES ? (
            <WindowRulesPage />
          ) : section === SHORTCUTS ? (
            <ShortcutsPage />
          ) : section === PRESETS ? (
            <Profiles settings={s} busy={busy} change={change} />
          ) : (
            <Settings title={s.sections.find((x) => x.id === section)?.label ?? ''} section={section} all={s} shown={s.settings.filter((x) => x.section === section)} busy={busy} change={change} />
          )}
        </>
      )}
    </div>
  )
}

/** Which app runs widgets, tiling and effects, and handing them over. */
function Owner({ owner, busy, adopt }: { owner: DesktopOwner | null; busy: boolean; adopt: (on: boolean) => void }) {
  const [asking, setAsking] = useState(false)
  const title = 'Widgets, tiling and effects'
  if (!owner)
    return (
      <Card title={title}>
        <p className="text-[13px] leading-relaxed text-text-2">
          These need Simple Manager’s GNOME extension, which the rpm and deb install, or Desktop Studio’s. GNOME’s own settings below work without either.
        </p>
      </Card>
    )
  const ours = owner.running === 'manager'
  const text = ours
    ? 'Simple Manager runs them.'
    : owner.running === 'studio'
      ? owner.adopted
        ? 'Desktop Studio’s extension was switched on again, so it runs them.'
        : 'Desktop Studio runs them now. What you change here works with it too.'
      : owner.adopted
        ? 'Simple Manager is meant to run them, but its extension isn’t running them.'
        : 'Nothing runs them now, so window effects, tiling and animations set below have no effect until something does.'
  return (
    <Card title={title} actions={<StatusChip status={owner.running === 'none' ? 'unsupported' : 'healthy'} label={ours ? 'Simple Manager' : owner.running === 'studio' ? 'Desktop Studio' : 'Off'} />}>
      <p className="text-[13px] leading-relaxed text-text-2">{text}</p>
      {owner.waiting && !ours && <p className="mt-1 text-[13px] leading-relaxed text-text-2">{owner.waiting}</p>}
      <div className="mt-3 flex gap-2">
        {!ours && (
          <Btn onClick={() => setAsking(true)} disabled={busy || !!owner.waiting}>
            {owner.studioInstalled ? 'Use Simple Manager instead…' : 'Turn on…'}
          </Btn>
        )}
        {owner.adopted && (
          <Btn onClick={() => adopt(false)} disabled={busy}>
            {owner.studioInstalled ? 'Give back to Desktop Studio' : 'Turn off'}
          </Btn>
        )}
      </div>
      <Modal
        open={asking}
        onOpenChange={setAsking}
        title="Let Simple Manager run your desktop?"
        footer={
          <>
            <Btn onClick={() => setAsking(false)}>Cancel</Btn>
            <Btn variant="primary" onClick={() => (setAsking(false), adopt(true))}>
              Use Simple Manager
            </Btn>
          </>
        }
      >
        <ul className="list-disc space-y-1.5 pl-5 text-[13px] leading-relaxed text-text-2">
          <li>Simple Manager’s extension runs your widgets, tiling and effects{owner.studioInstalled ? ', and Desktop Studio’s extension is turned off' : ''}.</li>
          <li>Your settings, widgets and keyboard shortcuts stay as they are: both read the same files.</li>
          <li>Keep Desktop Studio installed: it still fetches your widgets’ weather, news and calendar and runs CLIVE. Simple Manager sets up the widgets and starts or stops those services.</li>
          {owner.studioInstalled && <li>Don’t press Enable on Desktop Studio’s Widgets page: that hands the desktop back to it.</li>}
          <li>You can give it back here at any time. Do that before uninstalling Simple Manager.</li>
        </ul>
      </Modal>
    </Card>
  )
}

type ChangeFn = (c: DesktopChange, done?: string) => void

/** A preset being tried: keep it, undo it, or let the time run out. */
function Trying({ settings, busy, change, reload }: { settings: DesktopSettings; busy: boolean; change: ChangeFn; reload: () => Promise<void> }) {
  const pending = settings.pending!
  const [left, setLeft] = useState(pending.seconds)
  const name = settings.profiles.find((p) => p.id === pending.profile)?.name ?? 'the preset'
  useEffect(() => {
    setLeft(pending.seconds)
    const t = setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000)
    return () => clearInterval(t)
  }, [pending])
  useEffect(() => {
    if (left > 0) return
    // the sidecar undoes it on the second; ask again just after
    const t = setTimeout(() => void reload(), 1500)
    return () => clearTimeout(t)
  }, [left])
  return (
    <div className="mt-4 rounded-xl border border-accent bg-panel p-4" role="group" aria-label="Preset being tried">
      <p className="text-[13px]">
        You’re trying <strong>{name}</strong>. It goes back in {left} seconds unless you keep it.
      </p>
      <div className="mt-2 flex gap-2">
        <Btn variant="primary" disabled={busy} onClick={() => change({ op: 'keep' }, `${name} kept.`)}>
          Keep it
        </Btn>
        <Btn disabled={busy} onClick={() => change({ op: 'revert' }, 'Put back as it was.')}>
          Undo now
        </Btn>
      </div>
    </div>
  )
}

function Profiles({ settings, busy, change }: { settings: DesktopSettings; busy: boolean; change: ChangeFn }) {
  const [name, setName] = useState('')
  return (
    <>
      <Card title="Presets and your profiles">
        <ul className="divide-y divide-border">
          {settings.profiles.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 py-2.5">
              <div>
                <p className="text-[13px] font-medium">
                  {p.name} {p.active && <span className="ml-1 text-[12px] font-normal text-text-2">{p.changed ? `In use, ${p.changed} settings changed since` : 'In use'}</span>}
                </p>
                <p className="text-[12px] leading-relaxed text-text-2">{p.description || 'Saved by you.'}</p>
              </div>
              <div className="flex shrink-0 gap-2">
                {!p.builtin && (
                  <Btn size="sm" disabled={busy || !!settings.pending} aria-label={`Delete ${p.name}`} onClick={() => change({ op: 'delete', profile: p.id }, `${p.name} deleted.`)}>
                    Delete
                  </Btn>
                )}
                <Btn size="sm" disabled={busy} aria-label={`Try ${p.name}`} onClick={() => change({ op: 'preview', profile: p.id })}>
                  Try
                </Btn>
              </div>
            </li>
          ))}
        </ul>
      </Card>
      <Card title="Save how it is now" className="mt-3">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            change({ op: 'save', name }, `Saved as ${name}.`)
            setName('')
          }}
        >
          <span className="w-64">
            <input className={inputCls} aria-label="Profile name" placeholder="A name, such as Work" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </span>
          <Btn type="submit" disabled={busy || !name.trim() || !!settings.pending}>
            Save
          </Btn>
        </form>
      </Card>
    </>
  )
}

function Settings({ title, section, all, shown, busy, change }: { title: string; section?: string; all: DesktopSettings; shown: DesktopSetting[]; busy: boolean; change: ChangeFn }) {
  const [resetting, setResetting] = useState(false)
  const on = new Set(all.settings.filter((x) => x.value === true).map((x) => x.id))
  const groups = new Map<string, DesktopSetting[]>()
  for (const x of shown) if (!x.requires || on.has(x.requires)) groups.set(x.group, [...(groups.get(x.group) ?? []), x])
  return (
    <>
      {!shown.length && <p className="text-[13px] text-text-2">No setting matches.</p>}
      {[...groups].map(([group, items]) => (
        <Card key={group} title={group} className="mb-3">
          <ul className="divide-y divide-border">
            {items.map((x) => (
              <li key={x.id} className="flex items-center justify-between gap-4 py-2">
                <div className="min-w-0">
                  <p className="text-[13px]">
                    {x.label}
                    {x.experimental && <span className="ml-1.5 text-[11.5px] text-text-3">Experimental</span>}
                  </p>
                  {(x.problem || x.description) && <p className="text-[12px] leading-relaxed text-text-2">{x.problem || x.description}</p>}
                </div>
                <Control setting={x} disabled={busy || !!x.problem || !!all.pending} set={(value) => value !== x.value && change({ op: 'set', id: x.id, value })} />
              </li>
            ))}
          </ul>
        </Card>
      ))}
      {section && shown.length > 0 && (
        <Btn disabled={busy || !!all.pending} onClick={() => setResetting(true)}>
          Reset {title} to defaults…
        </Btn>
      )}
      <Modal
        open={resetting}
        onOpenChange={setResetting}
        title={`Reset ${title}?`}
        footer={
          <>
            <Btn onClick={() => setResetting(false)}>Cancel</Btn>
            <Btn variant="primary" onClick={() => (setResetting(false), change({ op: 'reset', section: section! }, `${title} reset.`))}>
              Reset
            </Btn>
          </>
        }
      >
        <p className="text-[13px] leading-relaxed text-text-2">
          Every setting in this section goes back to its default, GNOME’s own included. To keep how it is now, save it as a profile first.
        </p>
      </Modal>
    </>
  )
}

function Control({ setting: x, disabled, set }: { setting: DesktopSetting; disabled: boolean; set: (v: DesktopSetting['value']) => void }) {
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
        <input type="range" className="w-40" aria-label={x.label} disabled={disabled} min={x.min ?? 0} max={x.max ?? 100} step={x.step} value={Number(draft)} onChange={(e) => setDraft(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
        <span className="w-16 text-right text-[12px] tabular-nums text-text-2">
          {String(draft)} {x.unit}
        </span>
      </span>
    )
  }
  if (x.kind === 'color')
    return (
      <span className="flex shrink-0 items-center gap-2">
        <input type="color" aria-label={x.label} disabled={disabled} value={String(draft) || '#000000'} onChange={(e) => setDraft(e.target.value)} onBlur={() => draft !== x.value && set(draft)} />
        <span className="w-16 text-[12px] text-text-2">{String(draft) || 'Automatic'}</span>
      </span>
    )
  const text = Array.isArray(draft) ? draft.join(', ') : String(draft)
  const commit = () => {
    const value = x.kind === 'list' ? text.split(',').map((v) => v.trim()).filter(Boolean) : text
    if (JSON.stringify(value) !== JSON.stringify(x.value)) set(value)
  }
  return (
    <form className="w-52 shrink-0" onSubmit={(e) => (e.preventDefault(), commit())}>
      <input className={inputCls} aria-label={x.label} disabled={disabled} value={text} onChange={(e) => setDraft(e.target.value)} onBlur={commit} />
    </form>
  )
}
