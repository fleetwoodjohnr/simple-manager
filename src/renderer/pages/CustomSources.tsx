import { useEffect, useState } from 'react'
import type { CustomSource, InstalledApp } from '../../shared/ipc-types'
import { Btn, Field, Modal, Segmented, cx, inputCls } from '../ui'

const KIND: Record<CustomSource['kind'], { label: string; url: string; hint: string }> = {
  electron: { label: 'Update feed (latest-linux.yml)', url: 'Feed address', hint: 'The latest-linux.yml next to its downloads, as its publisher gives it. Its files are checked against the checksums in the feed.' },
  signed: { label: 'Signed manifest', url: 'Manifest address', hint: 'A JSON manifest with a signature next to it (.minisig or .sig), checked with the publisher’s public key.' },
  page: { label: 'Only a web page', url: 'Page address', hint: 'Simple Manager can’t check it: Updates shows a link to check it yourself.' }
}

/** Apps whose updates come from their publisher's own feed (spec §9): declared, never scripted. */
export function CustomSourcesDialog({ open, onOpenChange, onChanged }: { open: boolean; onOpenChange: (o: boolean) => void; onChanged: () => void }) {
  const [list, setList] = useState<CustomSource[]>([])
  const [apps, setApps] = useState<InstalledApp[]>([])
  const [appId, setAppId] = useState('')
  const [kind, setKind] = useState<CustomSource['kind']>('electron')
  const [url, setUrl] = useState('')
  const [key, setKey] = useState('')
  const [pattern, setPattern] = useState('')
  const [version, setVersion] = useState('')
  const [found, setFound] = useState<{ version: string | null; file: string | null; by: string | null; detail: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    void window.simpleManager.customSources().then(setList)
    // How an app is installed decides whether a release file can replace it: AppImages and packages installed from files
    void window.simpleManager.appsInventory().then((r) => setApps(r.ok ? r.value.apps.filter((a) => a.source === 'app_image' || a.source === 'rpm' || a.source === 'dpkg') : []))
  }, [open])
  const app = apps.find((a) => a.id === appId)
  const q = () => ({ appId, kind, url, key: key || undefined, pattern: pattern || undefined, version: version || undefined })

  const look = async () => {
    setBusy(true)
    setError(null)
    setFound(null)
    const r = await window.simpleManager.customLookup(q())
    setBusy(false)
    if (!r.ok) return setError(r.message)
    setFound(r.value)
  }
  const add = async () => {
    setBusy(true)
    const r = await window.simpleManager.customAdd(q())
    setBusy(false)
    if (!r.ok) return setError(r.message)
    setList(r.value)
    setFound(null)
    setUrl('')
    setKey('')
    onChanged()
  }
  const remove = async (id: string) => {
    const r = await window.simpleManager.customRemove(id)
    if (r.ok) setList(r.value)
    onChanged()
  }

  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Other update sources" description="For apps whose publisher has its own update feed. Nothing from a feed is ever run: Simple Manager only reads versions, files and checksums." width={640}>
      <div className="max-h-[62vh] space-y-4 overflow-y-auto pb-2 text-[13px]">
        <section aria-label="Your other sources">
          {list.length === 0 ? (
            <p className="text-text-2">None yet.</p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {list.map((s) => (
                <li key={s.appId} className="flex items-center justify-between gap-3 px-3 py-2">
                  <span className="min-w-0">
                    <span className="font-medium">{s.name}</span>
                    <span className="block truncate text-[12px] text-text-2">
                      {KIND[s.kind].label} · {s.url}
                    </span>
                  </span>
                  <Btn size="sm" variant="ghost" aria-label={`Remove ${s.name}`} onClick={() => void remove(s.appId)}>
                    Remove
                  </Btn>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-label="Add a source" className="space-y-3">
          <Field label="Installed app">
            <select className={inputCls} value={appId} onChange={(e) => (setAppId(e.target.value), setFound(null))}>
              <option value="">Choose…</option>
              {apps.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} {a.version ?? ''}
                </option>
              ))}
            </select>
          </Field>
          <Segmented label="What its publisher offers" value={kind} onChange={(v) => (setKind(v), setFound(null))} options={(Object.keys(KIND) as CustomSource['kind'][]).map((k) => ({ value: k, label: KIND[k].label }))} />
          <Field label={KIND[kind].url} hint={KIND[kind].hint}>
            <input className={inputCls} value={url} onChange={(e) => (setUrl(e.target.value), setFound(null))} placeholder="https://" />
          </Field>
          {kind === 'signed' && (
            <Field label="Publisher’s public key" hint="A minisign key (RW…), or an Ed25519 key in base64. Get it from the publisher, not from the same server as the manifest.">
              <textarea className={cx(inputCls, 'h-16 font-mono text-[12px]')} value={key} onChange={(e) => (setKey(e.target.value), setFound(null))} />
            </Field>
          )}
          {kind !== 'page' && (
            <Field label="Only use files matching (optional)" hint="When the feed lists files for several apps, e.g. *-x86_64.AppImage">
              <input className={inputCls} value={pattern} onChange={(e) => (setPattern(e.target.value), setFound(null))} />
            </Field>
          )}
          {app && !app.version && kind !== 'page' && (
            <Field label="Installed version" hint="This app doesn’t say which version it is.">
              <input className={inputCls} value={version} onChange={(e) => (setVersion(e.target.value), setFound(null))} />
            </Field>
          )}
          {found && (
            <dl className="grid grid-cols-[140px_1fr] gap-x-3 gap-y-1.5 rounded-lg bg-hover p-3" aria-label="What the source offers">
              {found.version && (
                <>
                  <dt className="text-text-2">Latest version</dt>
                  <dd>{found.version}</dd>
                  <dt className="text-text-2">File</dt>
                  <dd>{found.file}</dd>
                  <dt className="text-text-2">Checked against</dt>
                  <dd>{found.by}</dd>
                </>
              )}
              <dt className="text-text-2">Result</dt>
              <dd>{found.detail}</dd>
            </dl>
          )}
          <div className="flex justify-end gap-2">
            <Btn onClick={() => void look()} disabled={busy || !appId || !url}>
              Look up
            </Btn>
            <Btn variant="primary" onClick={() => void add()} disabled={busy || !found}>
              Add
            </Btn>
          </div>
          <p role="status" className={cx(error && 'text-[var(--st-bad)]')}>
            {busy ? 'Reading the source…' : error}
          </p>
        </section>
      </div>
    </Modal>
  )
}
