// Desktop & Customization (spec §23): Desktop Studio's presets, profiles and settings, and which of the two apps runs
// the desktop's widgets, tiling and effects. Changes apply at once; a preset is tried first and goes back unless kept.
import { useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import type { DesktopChange, DesktopOutcome, DesktopOwner, DesktopPage as Data, DesktopSetting, DesktopSettings } from '../../shared/ipc-types'
import { Btn, Card, Modal, PageHeader, StatusChip, cx, inputCls } from '../ui'
import { Cast } from './Cast'
import { Control } from './DesktopControl'
import { LogOutBanner, ModernLook } from './ModernLook'
import { Studio } from './Studio'
import { ShortcutsPage } from './Shortcuts'
import { WidgetsPage } from './Widgets'
import { go } from '../app/store'
import { WindowRulesPage } from './WindowRules'

const PRESETS = 'presets'
const SHORTCUTS = 'shortcuts'
const RULES = 'window-rules'
const WIDGETS = 'widgets'
const ICONS = 'desktop-icons'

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

  async function run(action: () => Promise<DesktopOutcome>, then: string | ((r: DesktopOutcome) => string) = '') {
    setBusy(true)
    try {
      const r = await action()
      const success = r.ok && !r.problems.length
      const done = r.ok && r.nextLogin ? 'Saved. You’ll see it after you log out and back in.' : typeof then === 'function' ? then(r) : then
      setResult(!r.ok ? { ok: false, text: r.message } : r.problems.length ? { ok: false, text: `Not changed: ${r.problems.join('; ')}` } : done ? { ok: true, text: done } : null)
      return success
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message })
      return false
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
    <div className="mx-auto max-w-[1050px]">
      <PageHeader
        title="Desktop & Customization"
        description="Preview changes in the studio. The individual editors below change settings directly."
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
      <LogOutBanner />
      {s && !s.pending && <ModernLook settings={s} owner={d?.owner ?? null} busy={busy} change={change} />}
      {s && !s.pending && <Cast settings={s} owner={d?.owner ?? null} busy={busy} change={change} />}
      {s && !s.pending && <Studio settings={s} busy={busy} submit={change} open={id=>{setSection(id);setSearch('');document.getElementById('desktop-editors')?.scrollIntoView()}}/>}
      {d && <Owner owner={d.owner} busy={busy} adopt={(on) => run(() => window.simpleManager.desktopAdopt(on), on ? 'Simple Manager runs your desktop now.' : 'Given back.')} />}
      {d && !d.settings.ok && <p role="alert" className="mt-3 text-[13px]">{d.settings.message}</p>}
      {s && (
        <>
          {s.pending && <Trying settings={s} busy={busy} change={change} reload={load} />}
          <div id="desktop-editors" className="my-4 flex flex-wrap items-center gap-2">
            <span className="w-64">
            <select className={inputCls} aria-label="Show settings for" value={words ? '' : section} onChange={(e) => (e.target.value === ICONS ? go('icons') : (setSection(e.target.value), setSearch('')))}>
              {words && <option value="">Search results</option>}
              <option value={PRESETS}>Presets and your profiles</option>
              <option value={ICONS}>Desktop icons (own page)</option>
              <option value={WIDGETS}>Widgets</option>
              <option value={SHORTCUTS}>Keyboard shortcuts</option>
              <option value={RULES}>Window rules</option>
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
          ) : section === WIDGETS ? (
            <WidgetsPage grid={Number(s.settings.find(x=>x.id==='desktop.grid')?.value??8)} snap={Number(s.settings.find(x=>x.id==='desktop.snap_distance')?.value??12)} />
          ) : section === RULES ? (
            <WindowRulesPage />
          ) : section === SHORTCUTS ? (
            <ShortcutsPage />
          ) : section === PRESETS ? (
            <Profiles settings={s} busy={busy} change={change} run={run} />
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
          <li>Choose a widget data service under Widgets → Background services.</li>
          {owner.studioInstalled && <li>Don’t press Enable on Desktop Studio’s Widgets page: that hands the desktop back to it.</li>}
          <li>You can give it back here at any time. Do that before uninstalling Simple Manager.</li>
        </ul>
      </Modal>
    </Card>
  )
}

type ChangeFn = (c: DesktopChange, done?: string) => void
type RunFn = (action: () => Promise<DesktopOutcome>, then?: string | ((r: DesktopOutcome) => string)) => void

/** A preset being tried: keep it, undo it, or let the time run out. */
function Trying({ settings, busy, change, reload }: { settings: DesktopSettings; busy: boolean; change: ChangeFn; reload: () => Promise<void> }) {
  const pending = settings.pending!
  const [left, setLeft] = useState(pending.seconds)
  const name = settings.profiles.find((p) => p.id === pending.profile)?.name ?? 'your desktop draft'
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
  const changed = pending.changed
  return (
    // pinned to the top while the page scrolls, so Keep is always in sight
    <div className="sticky top-0 z-20 mt-4 rounded-xl border border-accent bg-panel p-4 shadow-lg" role="group" aria-label="Preset being tried">
      <p className="text-[13px]">
        You’re trying <strong>{name}</strong>. It goes back in {left} seconds unless you keep it.
      </p>
      <p className="mt-1 text-[12px] leading-relaxed text-text-2">
        {changed.length
          ? `Changed: ${changed.slice(0, 8).join(', ')}${changed.length > 8 ? ` and ${changed.length - 8} more` : ''}.`
          : 'Nothing changed: your desktop already looked like this.'}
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

function Profiles({ settings, busy, change, run }: { settings: DesktopSettings; busy: boolean; change: ChangeFn; run: RunFn }) {
  const [name, setName] = useState('')
  const [naming, setNaming] = useState<{ op: 'duplicate' | 'rename'; id: string; name: string } | null>(null)
  const [comparing, setComparing] = useState<string | null>(null)
  const compared = settings.profiles.find((p) => p.id === comparing)
  // Daily switches (systemd user timers, written by main)
  const [times, setTimes] = useState<Record<string, string>>({})
  const [timing, setTiming] = useState<{ id: string; name: string; time: string; error: string } | null>(null)
  useEffect(() => void window.simpleManager.desktopProfileSchedules().then(setTimes, () => undefined), [settings.profiles.length])
  const schedule = (time: string | null) =>
    timing && void window.simpleManager.desktopProfileSchedule(timing.id, time).then((t) => (setTimes(t), setTiming(null)), (e: Error) => setTiming({ ...timing, error: e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }))
  const label = (v: unknown) => (typeof v === 'boolean' ? (v ? 'On' : 'Off') : Array.isArray(v) ? v.join(', ') || 'None' : String(v))
  const differs = compared
    ? settings.settings.filter((x) => x.id in compared.values && JSON.stringify(compared.values[x.id]) !== JSON.stringify(x.value))
    : []
  return (
    <>
      <Modal
        open={!!naming}
        onOpenChange={(o) => !o && setNaming(null)}
        title={naming?.op === 'rename' ? 'Rename the profile' : 'Copy the profile'}
        footer={
          <>
            <Btn onClick={() => setNaming(null)}>Cancel</Btn>
            <Btn variant="primary" disabled={!naming?.name.trim()} onClick={() => naming && (change({ op: naming.op, profile: naming.id, name: naming.name.trim() }, naming.op === 'rename' ? 'Renamed.' : 'Copied.'), setNaming(null))}>
              {naming?.op === 'rename' ? 'Rename' : 'Copy'}
            </Btn>
          </>
        }
      >
        <input className={inputCls} aria-label="New name" maxLength={80} value={naming?.name ?? ''} onChange={(e) => naming && setNaming({ ...naming, name: e.target.value })} />
      </Modal>
      <Modal open={!!compared} onOpenChange={(o) => !o && setComparing(null)} title={`${compared?.name ?? ''} compared with your desktop now`} footer={<Btn onClick={() => setComparing(null)}>Close</Btn>}>
        {differs.length ? (
          <table className="w-full text-left text-[12.5px]">
            <thead className="text-text-2">
              <tr><th className="py-1 font-medium">Setting</th><th className="py-1 font-medium">Now</th><th className="py-1 font-medium">{compared?.name}</th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {differs.map((x) => (
                <tr key={x.id}><td className="py-1 pr-2">{x.label}</td><td className="py-1 pr-2">{label(x.value)}</td><td className="py-1">{label(compared?.values[x.id])}</td></tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-[13px] text-text-2">Trying it would change nothing: your desktop already matches it.</p>
        )}
      </Modal>
      <Modal
        open={!!timing}
        onOpenChange={(o) => !o && setTiming(null)}
        title={`Switch to ${timing?.name ?? ''} every day?`}
        description="At that time each day your desktop switches to this profile, as Try and then Keep would. If the computer is off or you’re logged out then, that day’s switch is skipped."
        footer={
          <>
            {timing && times[timing.id] && <Btn onClick={() => schedule(null)}>Stop switching</Btn>}
            <Btn onClick={() => setTiming(null)}>Cancel</Btn>
            <Btn variant="primary" disabled={!timing?.time} onClick={() => schedule(timing!.time)}>
              Switch every day
            </Btn>
          </>
        }
      >
        <label className="flex items-center gap-2 text-[13px]">
          At
          <input type="time" className={inputCls + ' w-32'} value={timing?.time ?? ''} onChange={(e) => timing && setTiming({ ...timing, time: e.target.value, error: '' })} />
        </label>
        {timing?.error && <p role="alert" className="mt-2 text-[13px] text-danger">{timing.error}</p>}
      </Modal>
      <Card title="Presets and your profiles">
        <ul className="divide-y divide-border">
          {settings.profiles.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 py-2.5">
              <div>
                <p className="text-[13px] font-medium">
                  {p.name}{' '}
                  {p.active ? (
                    <span className="ml-1 text-[12px] font-normal text-text-2">{p.changed ? `In use, ${p.changed} settings changed since` : 'In use'}</span>
                  ) : (
                    !p.differences && <span className="ml-1 text-[12px] font-normal text-text-2">Matches your desktop now</span>
                  )}
                </p>
                <p className="text-[12px] leading-relaxed text-text-2">{p.description || 'Saved by you.'}</p>
                {times[p.id] && <p className="text-[12px] text-text-2">Switches to it every day at {times[p.id]}.</p>}
              </div>
              <div className="flex shrink-0 gap-2">
                <Btn size="sm" disabled={busy} aria-label={`Compare ${p.name}`} onClick={() => setComparing(p.id)}>
                  Compare
                </Btn>
                <Btn size="sm" disabled={busy || !!settings.pending} aria-label={`Copy ${p.name}`} onClick={() => setNaming({ op: 'duplicate', id: p.id, name: `${p.name} (copy)` })}>
                  Copy
                </Btn>
                {!p.builtin && (
                  <Btn size="sm" disabled={busy || !!settings.pending} aria-label={`Rename ${p.name}`} onClick={() => setNaming({ op: 'rename', id: p.id, name: p.name })}>
                    Rename
                  </Btn>
                )}
                <Btn size="sm" disabled={busy} aria-label={`Export ${p.name}`} onClick={() => run(() => window.simpleManager.desktopProfileExport(p.id), `${p.name} exported.`)}>
                  Export…
                </Btn>
                {!p.builtin && (
                  <Btn size="sm" disabled={busy || !!settings.pending} aria-label={`Delete ${p.name}`} onClick={() => change({ op: 'delete', profile: p.id }, `${p.name} deleted.`)}>
                    Delete
                  </Btn>
                )}
                <Btn size="sm" disabled={busy} aria-label={`Schedule ${p.name}`} onClick={() => setTiming({ id: p.id, name: p.name, time: times[p.id] ?? '09:00', error: '' })}>
                  Schedule…
                </Btn>
                <Btn size="sm" disabled={busy || !p.differences} aria-label={`Try ${p.name}`} onClick={() => change({ op: 'preview', profile: p.id })}>
                  {p.differences ? `Try (${p.differences} change${p.differences === 1 ? '' : 's'})` : 'Already like this'}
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
          <Btn type="button" disabled={busy || !!settings.pending} onClick={() => {
            let note = ''
            run(async () => {
              const r = await window.simpleManager.desktopProfileImport()
              const left = r.ok ? (r.dropped?.length ?? 0) : 0
              const fitted = r.ok ? (r.clamped?.length ?? 0) : 0
              note = `Imported ${r.ok ? r.name : ''}.${left ? ` ${left} setting${left === 1 ? '' : 's'} Simple Manager doesn’t know ${left === 1 ? 'was' : 'were'} left out.` : ''}${fitted ? ` ${fitted} ${fitted === 1 ? 'was' : 'were'} brought into the allowed range.` : ''} Try it to see it.`
              return r
            }, () => note)
          }}>
            Import…
          </Btn>
        </form>
        <p className="mt-2 text-[12px] leading-relaxed text-text-2">An imported profile is only a list of desktop settings, each checked against what it may be. Nothing in it runs, and nothing changes until you try it.</p>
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
