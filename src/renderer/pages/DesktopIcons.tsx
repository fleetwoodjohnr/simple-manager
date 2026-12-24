// Desktop icons: put an installed app, or a program you chose, on the desktop, and take icons off again (to the Trash).
// GNOME shows them through Desktop Icons NG; the launchers are written by the sidecar (py/launchers.py). Folder colours,
// as in Desktop Studio, and shortcuts to those folders on the desktop: py/folders.py.
import { useEffect, useState } from 'react'
import { Folder, Loader2, Plus, Trash2 } from 'lucide-react'
import type { DesktopChange, DesktopIcons, DesktopOutcome, IconLook, IconStyle } from '../../shared/ipc-types'
import { Btn, Card, Field, Modal, PageHeader, Segmented, Switch, cx, inputCls } from '../ui'

function Picture({ src, name, size = 'size-10' }: { src: string | null; name: string; size?: string }) {
  return src ? (
    <img src={src} alt="" className={cx(size, 'shrink-0 object-contain')} />
  ) : (
    <span aria-hidden="true" className={cx(size, 'grid shrink-0 place-items-center rounded-lg bg-accent/15 text-[15px] font-semibold text-accent')}>
      {name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  )
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <span className="mb-1.5 block text-[12px] font-medium text-text-2">{label}</span>
      {children}
    </div>
  )
}

type LookChanges = Partial<IconStyle> & { size?: string; spacing?: NonNullable<IconLook['spacing']>; theme?: string }

/** Size, glass, tint, artwork and label colour of the desktop icons, and the icon theme. A change is sent once the
 * controls have been still for a moment, so dragging the strength slider doesn't restart Desktop Icons NG each step. */
function Look({ look, change }: { look: IconLook; change: (c: DesktopChange, done: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState<LookChanges>({})
  useEffect(() => {
    if (!Object.keys(draft).length) return
    const sent = draft
    const t = setTimeout(() => void change({ op: 'icon-style', changes: sent }, 'Desktop icons look different now.').then(() => setDraft((d) => (d === sent ? {} : d))), 600)
    return () => clearTimeout(t)
  }, [draft])
  const style = { ...look.style, ...draft }
  const set = (c: LookChanges) => setDraft((d) => ({ ...d, ...c }))
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {look.size !== null && (
        <Group label="Size">
          <Segmented label="Icon size" value={draft.size ?? look.size} onChange={(size) => set({ size })} options={look.sizes.map((s) => ({ value: s, label: s.charAt(0).toUpperCase() + s.slice(1) }))} />
        </Group>
      )}
      {look.spacing !== null && (
        <Group label="Space between them">
          <Segmented<NonNullable<IconLook['spacing']>>
            label="Space between icons"
            value={draft.spacing ?? look.spacing}
            onChange={(spacing) => set({ spacing })}
            options={[
              { value: 'normal', label: 'Normal' },
              { value: 'closer', label: 'Closer' },
              { value: 'much-closer', label: 'Much closer' }
            ]}
          />
          <p className="mt-1.5 text-[12px] text-text-3">Your icons keep their order; only the gaps change. They blink once while they move.</p>
        </Group>
      )}
      <Group label="Behind each icon">
        <Segmented<IconStyle['material']>
          label="Behind each icon"
          value={style.material}
          onChange={(material) => set({ material })}
          options={[
            { value: 'system', label: 'Nothing' },
            { value: 'solid', label: 'Solid' },
            { value: 'frosted', label: 'Frosted glass' },
            { value: 'liquid', label: 'Liquid glass' }
          ]}
        />
      </Group>
      {style.material !== 'system' && (
        <Group label="Tint and strength">
          <span className="flex items-center gap-3">
            <input type="color" aria-label="Tint" value={style.tint} onChange={(e) => set({ tint: e.target.value })} />
            <input type="range" aria-label="Strength" className="flex-1" min={0.05} max={1} step={0.05} value={style.opacity} onChange={(e) => set({ opacity: Number(e.target.value) })} />
            <span className="w-10 text-right text-[12px] text-text-2">{Math.round(style.opacity * 100)}%</span>
          </span>
        </Group>
      )}
      <Group label="Pictures">
        <Segmented<IconStyle['artwork']> label="Pictures" value={style.artwork} onChange={(artwork) => set({ artwork })} options={[{ value: 'original', label: 'In colour' }, { value: 'monochrome', label: 'Black and white' }]} />
      </Group>
      <Group label="Names under the icons">
        <span className="flex items-center gap-3">
          <Segmented<IconStyle['foreground_mode']>
            label="Name colour"
            value={style.foreground_mode}
            onChange={(foreground_mode) => set({ foreground_mode })}
            options={[{ value: 'auto', label: 'As usual' }, { value: 'custom', label: 'A colour' }]}
          />
          {style.foreground_mode === 'custom' && <input type="color" aria-label="Name colour" value={style.foreground} onChange={(e) => set({ foreground: e.target.value })} />}
        </span>
      </Group>
      <Field label="Icon theme" hint="Changes the icons in every app, not only on the desktop.">
        <select className={inputCls} aria-label="Icon theme" value={draft.theme ?? look.theme} onChange={(e) => set({ theme: e.target.value })}>
          {!look.themes.some((t) => t.id === look.theme) && <option value={look.theme}>{look.theme}</option>}
          {look.themes.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
              {t.id === look.defaultTheme ? ' (GNOME’s own)' : ''}
            </option>
          ))}
        </select>
      </Field>
    </div>
  )
}

export function DesktopIconsPage() {
  const [data, setData] = useState<DesktopIcons | { error: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [search, setSearch] = useState('')
  const [own, setOwn] = useState<{ name: string; program: string; icon: string; terminal: boolean } | null>(null)
  /** The folder whose colour is being chosen: one just picked (`path`), or one listed */
  const [colour, setColour] = useState<{ path: string; name: string; color: string } | null>(null)

  async function load() {
    const r = await window.simpleManager.desktopIcons()
    setData(r.ok ? r.value : { error: r.message })
  }
  useEffect(() => void load(), [])

  async function act(action: () => Promise<DesktopOutcome>, done: string) {
    setBusy(true)
    try {
      const r = await action()
      setResult(r.ok ? { ok: true, text: [done, ...r.problems].join(' ') } : { ok: false, text: r.message })
      return r.ok
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message })
      return false
    } finally {
      await load()
      setBusy(false)
    }
  }
  const change = (c: DesktopChange, done: string) => act(() => window.simpleManager.desktopChange(c), done)

  if (!data)
    return (
      <p className="flex items-center gap-2 text-[13px] text-text-2">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Reading your desktop…
      </p>
    )
  if ('error' in data) return <p role="alert" className="text-[13px]">{data.error}</p>

  const onDesktop = new Set(data.icons.map((i) => i.file))
  const words = search.trim().toLowerCase()
  const apps = data.apps.filter((a) => !words || `${a.name} ${a.about}`.toLowerCase().includes(words))
  const addFolder = async () => {
    const path = await window.simpleManager.desktopPick('folder')
    if (path) setColour({ path, name: path.split('/').pop() || path, color: data.presets[0]?.color ?? '#3584e4' })
  }
  const locate = async (uri: string, name: string) => {
    const path = await window.simpleManager.desktopPick('folder')
    if (path) await change({ op: 'folder-locate', uri, path }, `${name} found again.`)
  }
  const pick = async (kind: 'program' | 'picture') => {
    const file = await window.simpleManager.desktopPick(kind)
    if (file && own) setOwn({ ...own, ...(kind === 'program' ? { program: file, name: own.name || file.split('/').pop()!.replace(/\.(AppImage|sh|py)$/i, '') } : { icon: file }) })
  }

  return (
    <>
      {result && (
        <p role="status" aria-label="Result" className={cx('mb-3 rounded-lg border border-border bg-panel px-3 py-2 text-[13px]', !result.ok && 'text-danger')}>
          {result.text}
        </p>
      )}
      {data.ding !== 'on' && (
        <Card title="Icons don’t show on the desktop yet" className="mb-3">
          <p className="text-[13px] leading-relaxed text-text-2">
            GNOME shows desktop icons through the Desktop Icons NG extension.{' '}
            {data.ding === 'off' ? 'It is installed but turned off.' : 'Install it from Software (on Fedora the package is gnome-shell-extension-desktop-icons), then log out and back in.'} Icons
            you add here are saved in your Desktop folder either way.
          </p>
          {data.ding === 'off' && (
            <Btn className="mt-3" disabled={busy} onClick={() => act(() => window.simpleManager.desktopDingOn(), 'Desktop Icons NG is on.')}>
              Turn it on
            </Btn>
          )}
        </Card>
      )}
      <Card title="Add an app">
        <span className="mb-3 block w-64">
          <input className={inputCls} type="search" placeholder="Find an app" aria-label="Find an app" value={search} onChange={(e) => setSearch(e.target.value)} />
        </span>
        <ul className="grid max-h-[460px] grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-2 overflow-y-auto p-0.5">
          {apps.map((a) => {
            const there = onDesktop.has(a.id)
            return (
              <li key={a.id}>
                <button
                  type="button"
                  aria-label={`Add ${a.name} to the desktop`}
                  title={a.about || a.name}
                  disabled={busy || there}
                  onClick={() => change({ op: 'icon-add-app', app: a.id }, `${a.name} is on the desktop.`)}
                  className="flex w-full flex-col items-center gap-1.5 rounded-lg border border-border p-3 text-center transition-colors hover:bg-hover disabled:cursor-default disabled:hover:bg-transparent"
                >
                  <Picture src={a.picture} name={a.name} size="size-12" />
                  <span className="line-clamp-2 w-full text-[12.5px] leading-tight">{a.name}</span>
                  <span className={cx('text-[11.5px]', there ? 'text-text-2' : 'text-accent')}>{there ? 'On the desktop' : 'Add'}</span>
                </button>
              </li>
            )
          })}
        </ul>
        {!apps.length && <p className="text-[13px] text-text-2">No app matches.</p>}
      </Card>
      <Card
        title="On your desktop"
        className="mt-3"
        actions={
          <Btn size="sm" disabled={busy} onClick={() => setOwn({ name: '', program: '', icon: '', terminal: false })}>
            <Plus className="size-3.5" aria-hidden="true" /> Add your own…
          </Btn>
        }
      >
        {data.icons.length ? (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2">
            {data.icons.map((i) => (
              <li key={i.file} className="flex items-center gap-2 rounded-lg border border-border p-2">
                <Picture src={i.picture} name={i.name} size="size-8" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px]" title={i.name}>{i.name}</span>
                  {!i.trusted && <span className="block text-[11.5px] text-text-2">Asks before it opens</span>}
                </span>
                <Btn size="sm" aria-label={`Remove ${i.name} from the desktop`} disabled={busy} onClick={() => change({ op: 'icon-remove', file: i.file }, `${i.name} is in the Trash.`)}>
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </Btn>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-text-2">No app icons on the desktop yet. Click an app above to add it.</p>
        )}
        <p className="mt-2 text-[12px] text-text-2">Saved in {data.desktop}. Removing one moves it to the Trash; the app itself stays installed.</p>
      </Card>
      <Card title="How icons look" className="mt-3">
        {data.look.ok ? <Look look={data.look.value} change={change} /> : <p role="alert" className="text-[13px]">{data.look.message}</p>}
      </Card>
      <Card
        title="Folder colours"
        className="mt-3"
        actions={
          <Btn size="sm" disabled={busy} onClick={() => void addFolder()}>
            <Plus className="size-3.5" aria-hidden="true" /> Add a folder…
          </Btn>
        }
      >
        {!data.folders.ok ? (
          <p role="alert" className="text-[13px]">{data.folders.message}</p>
        ) : data.folders.value.length ? (
          <ul aria-label="Coloured folders" className="space-y-1.5">
            {data.folders.value.map((f) => (
              <li key={f.uri} className="flex flex-wrap items-center gap-2 rounded-lg border border-border p-2">
                <Folder className="size-7 shrink-0" style={{ color: f.color, fill: f.color }} aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px]" title={f.path}>{f.name}</span>
                  <span className="block truncate text-[11.5px] text-text-2">{f.exists ? f.path : `Not found at ${f.path}: moved or renamed?`}</span>
                </span>
                {f.exists ? (
                  <>
                    <Btn size="sm" disabled={busy} onClick={() => setColour({ path: f.path, name: f.name, color: f.color })}>
                      Change colour
                    </Btn>
                    <Btn size="sm" disabled={busy} onClick={() => change({ op: 'folder-shortcut', uri: f.uri, on: !f.shortcut }, f.shortcut ? `${f.name} is off the desktop.` : `${f.name} is on the desktop.`)}>
                      {f.shortcut ? 'Take off the desktop' : 'Put on the desktop'}
                    </Btn>
                    <Btn size="sm" aria-label={`Reset ${f.name}`} disabled={busy} onClick={() => change({ op: 'folder-reset', uri: f.uri }, `${f.name} has its usual icon again.`)}>
                      Reset
                    </Btn>
                  </>
                ) : (
                  <>
                    <Btn size="sm" disabled={busy} onClick={() => void locate(f.uri, f.name)}>
                      Locate…
                    </Btn>
                    <Btn size="sm" aria-label={`Forget ${f.name}`} disabled={busy} onClick={() => change({ op: 'folder-forget', uri: f.uri }, `${f.name} is forgotten.`)}>
                      Forget
                    </Btn>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-text-2">No coloured folders yet. Add a folder to give it a colour in Files and on the desktop.</p>
        )}
        <p className="mt-2 text-[12px] text-text-2">
          The colour is the folder’s icon in Files (Reset puts the one it had back). A shortcut on the desktop is a link to the folder: taking it off leaves the folder as it is.
        </p>
      </Card>
      <Modal
        open={!!colour}
        onOpenChange={(o) => !o && setColour(null)}
        title={colour ? `A colour for ${colour.name}` : ''}
        footer={
          <>
            <Btn onClick={() => setColour(null)}>Cancel</Btn>
            <Btn
              variant="primary"
              disabled={busy}
              onClick={async () => {
                if (colour && (await change({ op: 'folder-color', path: colour.path, color: colour.color }, `${colour.name} is coloured.`))) setColour(null)
              }}
            >
              Use this colour
            </Btn>
          </>
        }
      >
        {colour && (
          <div className="flex items-start gap-4">
            <Folder className="size-16 shrink-0" style={{ color: colour.color, fill: colour.color }} aria-label="Preview" />
            <div className="space-y-3">
              <div role="radiogroup" aria-label="Colours" className="flex flex-wrap gap-1.5">
                {data.presets.map((p) => (
                  <button
                    key={p.color}
                    type="button"
                    role="radio"
                    aria-checked={colour.color.toLowerCase() === p.color}
                    aria-label={p.name}
                    title={p.name}
                    onClick={() => setColour({ ...colour, color: p.color })}
                    className={cx('size-7 rounded-full border-2', colour.color.toLowerCase() === p.color ? 'border-text' : 'border-transparent')}
                    style={{ background: p.color }}
                  />
                ))}
              </div>
              <label className="flex items-center gap-2 text-[13px]">
                Your own:
                <input type="color" aria-label="Your own colour" value={colour.color} onChange={(e) => setColour({ ...colour, color: e.target.value })} />
              </label>
            </div>
          </div>
        )}
      </Modal>
      <Modal
        open={!!own}
        onOpenChange={(o) => !o && setOwn(null)}
        title="An icon for your own program"
        footer={
          <>
            <Btn onClick={() => setOwn(null)}>Cancel</Btn>
            <Btn
              variant="primary"
              disabled={busy || !own?.name.trim() || !own.program}
              onClick={async () => {
                if (own && (await change({ op: 'icon-add-own', ...own, name: own.name.trim() }, `${own.name.trim()} is on the desktop.`))) setOwn(null)
              }}
            >
              Add to desktop
            </Btn>
          </>
        }
      >
        {own && (
          <div className="space-y-3">
            <Field label="Program, script or AppImage" hint="It must already be allowed to run (in Files: Properties → Executable as Program). Simple Manager never changes that, and runs nothing.">
              <div className="flex items-center gap-2">
                <Btn onClick={() => void pick('program')}>Choose…</Btn>
                <span className="min-w-0 truncate text-[12.5px] text-text-2" title={own.program}>{own.program || 'Nothing chosen'}</span>
              </div>
            </Field>
            <Field label="Name under the icon">
              <input className={inputCls} aria-label="Name under the icon" maxLength={80} value={own.name} onChange={(e) => setOwn({ ...own, name: e.target.value })} />
            </Field>
            <Field label="Picture (optional)">
              <div className="flex items-center gap-2">
                <Btn onClick={() => void pick('picture')}>Choose…</Btn>
                <span className="min-w-0 truncate text-[12.5px] text-text-2" title={own.icon}>{own.icon || 'A plain program icon'}</span>
              </div>
            </Field>
            <Switch label="Opens in a terminal window (for scripts that print things)" checked={own.terminal} onChange={(terminal) => setOwn({ ...own, terminal })} />
          </div>
        )}
      </Modal>
    </>
  )
}

/** The Desktop Icons section: the page above, under its own heading. */
export function DesktopIconsSection() {
  return (
    <div className="mx-auto max-w-[1050px]">
      <PageHeader title="Desktop Icons" description="Put an app, a program of your own or a folder on the desktop, and give folders a colour. Click an app to add it; nothing is run when you do." />
      {window.simpleManager.platform === 'linux' ? <DesktopIconsPage /> : <Card title="Not available here">Desktop icons are made for GNOME on Linux for now.</Card>}
    </div>
  )
}
