import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { GithubApp, GithubLookup, GithubStatus, GithubTokenStatus } from '../../shared/ipc-types'
import { Btn, Field, Modal, Segmented, StatusChip, cx, inputCls } from '../ui'

const HOW = { packagekit: 'installs the package through your system’s package manager, which asks for your administrator password', appimage: 'replaces the AppImage file' }

const STATE = { current: ['healthy', 'Up to date'], update: ['attention', 'Update available'], failed: ['unknown', 'Couldn’t check'], elsewhere: ['healthy', 'Updated another way'] } as const

/** One app on GitHub, as the last check found it. */
export function GithubRow({ a }: { a: GithubStatus }) {
  const [status, label] = STATE[a.state]
  return (
    <span className="flex items-start justify-between gap-3">
      <span className="min-w-0">
        <span className="font-medium">{a.name}</span> <span className="text-text-2">{a.state === 'update' ? `${a.installed} → ${a.latest}` : a.installed}</span>
        <span className="block truncate text-[12px] text-text-2" title={`github.com/${a.repo}`}>
          github.com/{a.repo}
          {a.signed ? ' · signed releases' : ''}
        </span>
        {a.why && <span className="block text-[12px] text-text-2">{a.why}</span>}
      </span>
      <StatusChip status={status} label={label} />
    </span>
  )
}

/** Apps whose updates come from a GitHub project's releases: the list, and adding one (spec §8). */
export function GithubAppsDialog({ status, open, onOpenChange, onChanged }: { status: GithubStatus[]; open: boolean; onOpenChange: (o: boolean) => void; onChanged: () => void }) {
  const [apps, setApps] = useState<GithubApp[]>([])
  const [repo, setRepo] = useState('')
  const [appId, setAppId] = useState('')
  const [channel, setChannel] = useState<'stable' | 'beta'>('stable')
  const [pattern, setPattern] = useState('')
  const [version, setVersion] = useState('')
  const [found, setFound] = useState<GithubLookup | null>(null)
  const [sure, setSure] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (open) void window.simpleManager.githubTracked().then(setApps)
  }, [open])

  const look = async (over: { appId?: string; channel?: 'stable' | 'beta' } = {}) => {
    setBusy(true)
    setError(null)
    const r = await window.simpleManager.githubLookup({ repo, appId: over.appId ?? (appId || undefined), channel: over.channel ?? channel, pattern: pattern || undefined, version: version || undefined })
    setBusy(false)
    if (!r.ok) return setError(r.message)
    setFound(r.value)
    setSure(false)
    setAppId(r.value.appId ?? '')
  }
  const add = async () => {
    setBusy(true)
    const r = await window.simpleManager.githubAdd({ repo: found!.repo, appId, channel, pattern: pattern || undefined, version: version || undefined })
    setBusy(false)
    if (!r.ok) return setError(r.message)
    setApps(r.value)
    setFound(null)
    setRepo('')
    setPattern('')
    setVersion('')
    onChanged()
  }
  /** Recognized without being added. */
  const recognized = status.filter((s) => !apps.some((a) => a.appId === s.appId))
  const chosen = found?.candidates.find((c) => c.id === appId)

  return (
    <Modal open={open} onOpenChange={onOpenChange} title="GitHub apps" description="Apps that get their updates from a GitHub project’s releases. Apps that name their project are found by themselves; add any other below." width={620}>
      <div className="max-h-[62vh] space-y-4 overflow-y-auto pb-2 text-[13px]">
        <section aria-label="Your GitHub apps">
          {apps.length + recognized.length === 0 ? (
            <p className="text-text-2">None found on this computer. Add one below.</p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {apps.map((a) => (
                <li key={a.appId} className="flex items-center justify-between gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{a.name}</span>
                    <span className="block text-[12px] text-text-2">
                      github.com/{a.repo} · {a.channel === 'beta' ? 'beta releases too' : 'stable releases'}
                      {a.pattern ? ` · files matching ${a.pattern}` : ''}
                    </span>
                    {status.find((s) => s.appId === a.appId)?.why && <span className="block text-[12px] text-text-2">{status.find((s) => s.appId === a.appId)!.why}</span>}
                  </span>
                  {status.find((s) => s.appId === a.appId) && <StatusChip status={STATE[status.find((s) => s.appId === a.appId)!.state][0]} label={STATE[status.find((s) => s.appId === a.appId)!.state][1]} />}
                  <Btn
                    aria-label={`Stop checking GitHub for ${a.name}`}
                    onClick={async () => {
                      const r = await window.simpleManager.githubRemove(a.appId)
                      if (r.ok) setApps(r.value)
                      onChanged()
                    }}
                  >
                    Remove
                  </Btn>
                </li>
              ))}
              {recognized.map((a) => (
                <li key={a.appId} className="px-3 py-2">
                  <GithubRow a={a} />
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-label="Add a GitHub app" className="space-y-3 rounded-lg border border-border p-3">
          <Field label="GitHub project">
            <div className="flex gap-2">
              <input className={inputCls} placeholder="https://github.com/owner/name" value={repo} onChange={(e) => setRepo(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && repo && void look()} />
              <Btn onClick={() => void look()} disabled={!repo || busy}>
                {busy && <Loader2 className="size-3.5 animate-spin" />}
                Look up
              </Btn>
            </div>
          </Field>
          {error && (
            <p role="alert" className="text-[var(--st-bad)]">
              {error}
            </p>
          )}
          {found && (
            <>
              <Field label="Installed app it updates">
                <select
                  className={inputCls}
                  value={appId}
                  onChange={(e) => {
                    setAppId(e.target.value)
                    void look({ appId: e.target.value })
                  }}
                >
                  <option value="">Choose…</option>
                  {found.candidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {c.version ?? ''} ({c.source}){c.matches ? ' — names this project' : ''}
                    </option>
                  ))}
                </select>
              </Field>
              {chosen && !chosen.version && (
                <Field label="Installed version" hint="This app doesn’t say which version it is. Type the version you installed, as the release names it.">
                  <input className={inputCls} value={version} onChange={(e) => setVersion(e.target.value)} onBlur={() => void look()} />
                </Field>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <Segmented
                  label="Releases"
                  value={channel}
                  onChange={(c) => {
                    setChannel(c)
                    void look({ channel: c })
                  }}
                  options={[
                    { value: 'stable', label: 'Stable releases' },
                    { value: 'beta', label: 'Beta releases too' }
                  ]}
                />
              </div>
              <Field label="Only use files matching (optional)" hint="For projects with unusual file names, e.g. *-linux-x86_64.AppImage">
                <input className={inputCls} value={pattern} onChange={(e) => setPattern(e.target.value)} onBlur={() => void look()} />
              </Field>
              <dl className="grid grid-cols-[140px_1fr] gap-x-3 gap-y-1.5 rounded-lg bg-hover p-3" aria-label="What Simple Manager found">
                <dt className="text-text-2">Latest release</dt>
                <dd>{found.release ? `${found.release}${found.prerelease ? ' (beta)' : ''}` : 'None it can use'}</dd>
                <dt className="text-text-2">File</dt>
                <dd>{found.file ?? found.detail}</dd>
                {found.file && (
                  <>
                    <dt className="text-text-2">Why this file</dt>
                    <dd>{found.detail}</dd>
                    <dt className="text-text-2">Checked against</dt>
                    <dd className={cx(!found.checksum && 'text-[var(--st-bad)]')}>{found.checksum ?? 'Nothing: the project publishes no checksum, so Simple Manager won’t install it.'}</dd>
                  </>
                )}
                {found.alike.length > 0 && (
                  <>
                    <dt className="text-text-2">Also fits</dt>
                    <dd className="space-y-1.5">
                      <span className="block text-[var(--st-warn)]">
                        {found.alike.join(', ')} fit{found.alike.length === 1 ? 's' : ''} just as well: Simple Manager chose {found.file} by its shorter name. If that isn’t the app you have, set a file pattern above.
                      </span>
                      <label className="flex items-center gap-2">
                        <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />
                        {found.file} is the right file
                      </label>
                    </dd>
                  </>
                )}
                <dt className="text-text-2">Installed</dt>
                <dd>{found.installed ?? 'Unknown'}</dd>
                <dt className="text-text-2">Updating</dt>
                <dd>{!chosen ? 'Choose the installed app.' : found.how ? `Simple Manager ${HOW[found.how]}.` : 'Simple Manager tells you about new releases; you install them yourself.'}</dd>
              </dl>
              <div className="flex justify-end">
                <Btn variant="primary" onClick={() => void add()} disabled={!appId || busy || (!chosen?.version && !version) || (found.alike.length > 0 && !sure)}>
                  Add
                </Btn>
              </div>
            </>
          )}
        </section>
        <PrivateProjects />
      </div>
    </Modal>
  )
}

/** A token for private projects: write-only (it is never shown again), kept in the system keyring or not at all. */
function PrivateProjects() {
  const [status, setStatus] = useState<GithubTokenStatus | null>(null)
  const [tok, setTok] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => {
    void window.simpleManager.githubToken().then(setStatus)
  }, [])
  const save = async (t: string | null) => {
    const r = await window.simpleManager.githubSetToken(t)
    setTok('')
    if (!r.ok) return setMsg(r.message)
    setStatus(r.value)
    setMsg(t === null ? 'The token is removed.' : 'The token is saved.')
  }
  return (
    <section aria-label="Private projects" className="space-y-2 rounded-lg border border-border p-3">
      <h3 className="font-medium">Private projects</h3>
      <p className="text-text-2">
        A GitHub token that can read a private project’s contents lets Simple Manager see its releases. It is kept in your system’s keyring, and sent only to api.github.com, only for projects GitHub doesn’t show without it.
      </p>
      {status?.saved ? (
        <div className="flex items-center justify-between gap-3">
          <span>A token is saved.</span>
          <Btn onClick={() => void save(null)}>Remove token</Btn>
        </div>
      ) : status?.problem ? (
        <p className="text-[var(--st-bad)]">{status.problem}</p>
      ) : (
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <Field label="GitHub token">
              <input type="password" autoComplete="off" spellCheck={false} className={inputCls} value={tok} onChange={(e) => setTok(e.target.value)} />
            </Field>
          </div>
          <Btn onClick={() => void save(tok)} disabled={!tok}>
            Save token
          </Btn>
        </div>
      )}
      <p role="status">{msg}</p>
    </section>
  )
}
