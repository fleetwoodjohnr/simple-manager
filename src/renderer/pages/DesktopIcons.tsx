// Desktop icons: put an installed app, or a program you chose, on the desktop, and take icons off again (to the Trash).
// GNOME shows them through Desktop Icons NG; the launchers are written by the sidecar (py/launchers.py).
import { useEffect, useState } from 'react'
import { Loader2, Plus, Trash2 } from 'lucide-react'
import type { DesktopChange, DesktopIcons, DesktopOutcome } from '../../shared/ipc-types'
import { Btn, Card, Field, Modal, PageHeader, Switch, cx, inputCls } from '../ui'

function Picture({ src, name, size = 'size-10' }: { src: string | null; name: string; size?: string }) {
  return src ? (
    <img src={src} alt="" className={cx(size, 'shrink-0 object-contain')} />
  ) : (
    <span aria-hidden="true" className={cx(size, 'grid shrink-0 place-items-center rounded-lg bg-accent/15 text-[15px] font-semibold text-accent')}>
      {name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  )
}

export function DesktopIconsPage() {
  const [data, setData] = useState<DesktopIcons | { error: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [search, setSearch] = useState('')
  const [own, setOwn] = useState<{ name: string; program: string; icon: string; terminal: boolean } | null>(null)

  async function load() {
    const r = await window.simpleManager.desktopIcons()
    setData(r.ok ? r.value : { error: r.message })
  }
  useEffect(() => void load(), [])

  async function act(action: () => Promise<DesktopOutcome>, done: string) {
    setBusy(true)
    try {
      const r = await action()
      setResult(r.ok ? { ok: true, text: done } : { ok: false, text: r.message })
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
      <PageHeader title="Desktop Icons" description="Put an app, or a program of your own, on the desktop. Click an app to add it; nothing is run when you do." />
      {window.simpleManager.platform === 'linux' ? <DesktopIconsPage /> : <Card title="Not available here">Desktop icons are made for GNOME on Linux for now.</Card>}
    </div>
  )
}
