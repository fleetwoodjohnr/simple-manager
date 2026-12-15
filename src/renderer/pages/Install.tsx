import { useEffect, useState } from 'react'
import type { Checked, InstallCatalogEntry, InstallLookup, InstallPlan } from '../../shared/ipc-types'
import { Btn, Field, Modal, Segmented, cx, inputCls } from '../ui'
import { Loader2 } from 'lucide-react'
import { useApp } from '../app/store'

const HOW = { packagekit: 'Installed by your system’s package manager, which asks for your administrator password.', appimage: 'Saved as an AppImage in your Applications folder.' }

/** Installs a Simple Suite app or a GitHub project's release, checked like an update, reviewed first (spec §11). */
export function InstallDialog({ open, onOpenChange, onInstalled }: { open: boolean; onOpenChange: (o: boolean) => void; onInstalled: () => void }) {
  const [from, setFrom] = useState<'suite' | 'github' | 'file'>('suite')
  const [suite, setSuite] = useState<InstallCatalogEntry[] | string | null>(null) // string: why it couldn't be read
  const [repo, setRepo] = useState('')
  const [url, setUrl] = useState('')
  const [over, setOver] = useState(false)
  const [pattern, setPattern] = useState('')
  const [found, setFound] = useState<InstallLookup | null>(null)
  const [sure, setSure] = useState(false)
  const [plan, setPlan] = useState<InstallPlan | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  // appImage: the AppImage just installed, offered to open, add to the menu, or show (cleared with the message)
  const [message, setMessage] = useState<{ ok: boolean; text: string; appImage?: string | null } | null>(null)

  useEffect(() => {
    if (!open) return
    setPlan(null)
    setMessage(null)
    void window.simpleManager.installCatalog().then((r) => setSuite(r.ok ? r.value : r.message))
  }, [open])

  // A file Simple Manager was opened with (Files' "Open With") goes straight to its review. A package whose plan only
  // installs and updates goes on to the system's password prompt, which is then the confirmation; an AppImage asks
  // for no password, so it waits for the Install button.
  const opened = useApp((st) => st.opened)
  useEffect(() => {
    const o = useApp.getState().opened // once, also when React runs the effect twice
    if (!open || !o) return
    useApp.setState({ opened: null })
    setFrom('file')
    const p = o.ok ? o.value : null
    setPlan(p)
    setMessage(o.ok ? null : { ok: false, text: o.message })
    if (p && !busy && p.how === 'packagekit' && !p.blocked.length && p.packages.length && p.packages.every((x) => x.action !== 'remove')) void go(p)
  }, [open, opened])

  const look = async (r = repo) => {
    setBusy('Looking up the latest release…')
    setMessage(null)
    const res = await window.simpleManager.installLookup({ repo: r, pattern: pattern || undefined })
    setBusy(null)
    if (!res.ok) return setMessage({ ok: false, text: res.message })
    setFound(res.value)
    setSure(false)
  }
  const review = async (r: string) => {
    setBusy('Downloading and checking the file…')
    setMessage(null)
    const res = await window.simpleManager.installPlan({ repo: r, pattern: pattern || undefined, sure, tag: found?.release ?? undefined, file: found?.file ?? undefined })
    setBusy(null)
    if (!res.ok) return setMessage({ ok: false, text: res.message })
    setPlan(res.value)
  }
  const fromFile = async (what: string, get: () => Promise<Checked<InstallPlan | null>>) => {
    setBusy(what)
    setMessage(null)
    const res = await get()
    setBusy(null)
    if (!res.ok) return setMessage({ ok: false, text: res.message })
    if (res.value) setPlan(res.value)
  }
  const chooseFile = () => fromFile('Reading the file…', () => window.simpleManager.installChooseFile())
  const download = () => url.trim() && !busy && void fromFile('Downloading…', () => window.simpleManager.installFromUrl(url))
  const after = async (id: string, what: 'open' | 'menu' | 'show') => {
    const r = await window.simpleManager.appImage(id, what)
    if (!r.ok || r.value) setMessage({ ok: r.ok, text: r.ok ? r.value : r.message, appImage: id })
  }
  const go = async (p = plan!) => {
    setBusy('Installing…')
    const res = await window.simpleManager.installRun(p.token)
    setBusy(null)
    setPlan(null)
    setMessage(res.ok ? { ok: true, text: res.value.message, appImage: res.value.appImage } : { ok: false, text: res.message })
    if (res.ok) {
      onInstalled()
      void window.simpleManager.installCatalog().then((r) => setSuite(r.ok ? r.value : r.message))
    }
  }

  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Install an app" description="From Simple Suite, a GitHub release, or a file you downloaded. You see what it does before anything changes, except for a package opened with Simple Manager: that goes straight to your password prompt." width={620}>
      <div className="max-h-[62vh] space-y-4 overflow-y-auto pb-2 text-[13px]">
        {plan ? (
          <section aria-label="Review the install" className="space-y-3">
            <p>
              <span className="font-medium">{plan.file}</span> {plan.repo ? `from github.com/${plan.repo}` : '(a file you chose)'}. {HOW[plan.how]}
            </p>
            {plan.packages.length > 0 && (
              <ul aria-label="What changes" className="divide-y divide-border rounded-lg border border-border">
                {plan.packages.map((p) => (
                  <li key={`${p.name}-${p.arch}`} className="flex justify-between gap-3 px-3 py-1.5">
                    <span>{p.name}</span>
                    <span className="text-text-2">
                      {p.action} {p.version} {p.repo && `· ${p.repo}`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {plan.blocked.length > 0 && (
              <ul aria-label="Why it can’t be installed" className="list-disc space-y-1 pl-5 text-[var(--st-bad)]">
                {plan.blocked.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            )}
            <ul className="list-disc space-y-1 pl-5 text-text-2">
              {plan.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
            <div className="flex justify-end gap-2">
              <Btn variant="ghost" onClick={() => setPlan(null)} disabled={!!busy}>
                Back
              </Btn>
              <Btn variant="primary" onClick={() => void go()} disabled={!!busy || plan.blocked.length > 0}>
                Install
              </Btn>
            </div>
          </section>
        ) : (
          <>
            <Segmented label="Install from" value={from} onChange={(v) => (setFrom(v), setMessage(null))} options={[{ value: 'suite', label: 'Simple Suite' }, { value: 'github', label: 'A GitHub project' }, { value: 'file', label: 'A file' }]} />
            {from === 'file' ? (
              <section aria-label="From a file" className="space-y-3">
                <p className="text-text-2">An RPM or deb package, or an AppImage, from the app’s own website. Simple Manager can’t check where it came from.</p>
                <div
                  onDragOver={(e) => (e.preventDefault(), setOver(true))}
                  onDragLeave={() => setOver(false)}
                  onDrop={(e) => {
                    e.preventDefault()
                    setOver(false)
                    const f = e.dataTransfer.files[0]
                    if (f && !busy) void fromFile('Reading the file…', () => window.simpleManager.installDropFile(f))
                  }}
                  className={cx('flex items-center gap-3 rounded-lg border border-dashed p-4', over ? 'border-accent bg-accent-soft' : 'border-border')}
                >
                  <Btn onClick={() => void chooseFile()} disabled={!!busy}>
                    Choose a file…
                  </Btn>
                  <span className="text-text-2">or drop it here</span>
                </div>
                <Field label="Or its download address" hint="https only. It is downloaded, then you see what installing it does.">
                  <div className="flex gap-2">
                    <input className={inputCls} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" onKeyDown={(e) => e.key === 'Enter' && download()} />
                    <Btn onClick={() => download()} disabled={!url.trim() || !!busy}>
                      Download
                    </Btn>
                  </div>
                </Field>
              </section>
            ) : from === 'suite' && suite === null ? (
              <p role="status" className="flex items-center gap-2 text-text-2">
                <Loader2 className="size-4 animate-spin" /> Looking for installed apps… this takes a few seconds.
              </p>
            ) : from === 'suite' && typeof suite === 'string' ? (
              <p role="alert" className="text-[var(--st-bad)]">
                Couldn’t list Simple Suite apps: {suite}
              </p>
            ) : from === 'suite' ? (
              <ul aria-label="Simple Suite apps" className="divide-y divide-border rounded-lg border border-border">
                {(suite as InstallCatalogEntry[]).map((s) => (
                  <li key={s.repo} className="flex items-center justify-between gap-3 px-3 py-2">
                    <span>
                      <span className="font-medium">{s.name}</span>
                      <span className="block text-[12px] text-text-2">github.com/{s.repo}</span>
                    </span>
                    {s.installed ? (
                      <span className="text-text-2">Installed</span>
                    ) : (
                      <Btn aria-label={`Look up ${s.name}`} onClick={() => (setFrom('github'), setRepo(s.repo), void look(s.repo))} disabled={!!busy}>
                        Look up
                      </Btn>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <section aria-label="From a GitHub project" className="space-y-3">
                <Field label="GitHub project">
                  <div className="flex gap-2">
                    <input className={inputCls} value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="github.com/owner/name" onKeyDown={(e) => e.key === 'Enter' && void look()} />
                    <Btn onClick={() => void look()} disabled={!repo || !!busy}>
                      Look up
                    </Btn>
                  </div>
                </Field>
                <Field label="Only use files matching (optional)" hint="For projects with unusual file names, e.g. *-linux-x86_64.AppImage">
                  <input className={inputCls} value={pattern} onChange={(e) => setPattern(e.target.value)} onBlur={() => found && void look()} />
                </Field>
                {found && (
                  <dl className="grid grid-cols-[140px_1fr] gap-x-3 gap-y-1.5 rounded-lg bg-hover p-3" aria-label="What Simple Manager found">
                    <dt className="text-text-2">Latest release</dt>
                    <dd>{found.release ?? 'None it can use'}</dd>
                    <dt className="text-text-2">File</dt>
                    <dd>{found.file ?? found.detail}</dd>
                    {found.file && (
                      <>
                        <dt className="text-text-2">Why this file</dt>
                        <dd>{found.detail}</dd>
                        <dt className="text-text-2">Checked against</dt>
                        <dd className={cx(!found.checksum && 'text-[var(--st-bad)]')}>{found.checksum ?? 'Nothing: the project publishes no checksum, so Simple Manager won’t install it.'}</dd>
                        <dt className="text-text-2">Installing</dt>
                        <dd>{found.how ? HOW[found.how] : 'Not from here: get it from the release page.'}</dd>
                      </>
                    )}
                    {found.alike.length > 0 && (
                      <>
                        <dt className="text-text-2">Also fits</dt>
                        <dd className="space-y-1.5">
                          <span className="block text-[var(--st-warn)]">
                            {found.alike.join(', ')} fit{found.alike.length === 1 ? 's' : ''} just as well: Simple Manager chose {found.file} by its shorter name. If that isn’t the app you want, set a file pattern above.
                          </span>
                          <label className="flex items-center gap-2">
                            <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
                            {found.file} is the right file
                          </label>
                        </dd>
                      </>
                    )}
                  </dl>
                )}
                {found?.how && found.checksum && (
                  <div className="flex justify-end">
                    <Btn variant="primary" onClick={() => void review(found.repo)} disabled={!!busy || (found.alike.length > 0 && !sure)}>
                      Review…
                    </Btn>
                  </div>
                )}
              </section>
            )}
          </>
        )}
        <p role="status" className={cx(message && !message.ok && 'text-[var(--st-bad)]')}>
          {busy ?? message?.text}
        </p>
        {message?.appImage && !busy && (
          <div role="group" aria-label="Now that it is installed" className="flex flex-wrap gap-2">
            {(['open', 'menu', 'show'] as const).map((what) => (
              <Btn key={what} onClick={() => void after(message.appImage!, what)}>
                {{ open: 'Open', menu: 'Add to the app menu', show: 'Show in folder' }[what]}
              </Btn>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}
