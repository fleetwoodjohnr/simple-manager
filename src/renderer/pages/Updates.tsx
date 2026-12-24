import { useEffect, useMemo, useState } from 'react'
import { ExternalLink, FlaskConical, Loader2, RefreshCw } from 'lucide-react'
import type { GithubStatus, PermCategory, UpdateItem, UpdateList, UpdatePlan, UpdateRun, UpdateSource } from '../../shared/ipc-types'
import { permLabel } from './Applications'
import { CustomSourcesDialog } from './CustomSources'
import { GithubAppsDialog, GithubRow } from './GithubApps'
import { Btn, Card, Modal, PageHeader, Segmented, cx } from '../ui'
import { updateSettings, useApp } from '../app/store'
import { waitsBecause } from '../../shared/autoupdate'

type Show = 'all' | 'security' | 'apps' | 'system' | 'tools' | 'skipped'
const SOURCE: Record<UpdateSource, string> = { packagekit: 'System package', flatpak: 'Flatpak', brew: 'Homebrew', winget: 'winget', github: 'GitHub release', custom: 'From its publisher', tools: 'Developer tool' }
const RESTART = { app: 'Restart the app afterwards', session: 'Sign out and back in afterwards', system: 'Restart the computer afterwards' }
const SECURITY = { yes: 'Yes', no: 'Not marked as a security fix', unknown: 'Not said' }

const and = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
const versions = (u: UpdateItem) =>
  u.available && u.available === u.installed ? `${u.available}, newer build` : u.installed && u.available ? `${u.installed} → ${u.available}` : u.available ? `version ${u.available}` : 'newer build'

export function UpdatesPage() {
  const [list, setList] = useState<UpdateList | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [show, setShow] = useState<Show>('all')
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [current, setCurrent] = useState<string | null>(null)
  const [plan, setPlan] = useState<UpdatePlan | null>(null)
  const [planning, setPlanning] = useState(false)
  const [githubOpen, setGithubOpen] = useState(false)
  const [customOpen, setCustomOpen] = useState(false)
  const [run, setRun] = useState<UpdateRun | null>(null)

  const load = async (refresh: boolean, force = refresh) => {
    setBusy(true)
    const r = await window.simpleManager.updatesList(refresh, force)
    setBusy(false)
    if (r.ok) {
      setList(r.value)
      setError(null)
      setChosen((c) => new Set([...c].filter((id) => r.value.items.some((i) => i.id === id))))
      return r.value.checkedAt
    }
    setError(r.message)
  }
  // The last list at once, then a new check behind it when that list is over ten minutes old
  useEffect(() => {
    void load(false).then((at) => void (at && Date.now() - at > 10 * 60_000 && load(true, false)))
  }, [])

  // An update run lives in the main process: it goes on when you leave this page, and is shown when you come back
  const running = !!run && !run.done
  useEffect(() => {
    let live = true
    const read = async () => {
      const r = await window.simpleManager.updatesRun()
      if (!live) return
      setRun(r)
      if (r?.done) {
        useApp.setState({ updating: false })
        setChosen(new Set())
        void load(false) // the full list, checked again once every source finished
      } else if (r) useApp.setState({ updating: true })
    }
    void read()
    if (!running) return () => void (live = false)
    const t = setInterval(() => void read(), 1500)
    return () => {
      live = false
      clearInterval(t)
    }
  }, [running])
  const update = (p: UpdatePlan) => {
    setRun({ started: Date.now(), done: false, sources: p.groups.map((g) => ({ source: g.source, title: g.title, names: g.packages.map((x) => x.name), state: 'waiting', outcome: null })) })
    useApp.setState({ updating: true })
    void window.simpleManager.updatesApply(p.token).then((r) => {
      if (!r.outcomes.length && !r.list.ok) {
        setError(r.list.message)
        setRun(null)
        useApp.setState({ updating: false })
      }
    })
  }
  const seen = () => {
    setRun(null)
    void window.simpleManager.updatesRun(true)
  }

  const shown = useMemo(
    () =>
      (list?.items ?? []).filter((u) =>
        show === 'skipped' ? u.skipped : !u.skipped && (show === 'all' || (show === 'security' ? u.security === 'yes' : show === 'apps' ? u.kind === 'app' : show === 'tools' ? u.kind === 'tool' : u.kind !== 'app' && u.kind !== 'tool'))
      ),
    [list, show]
  )
  const selectable = shown.filter((u) => !u.blocked && !u.skipped)
  const allChosen = selectable.length > 0 && selectable.every((u) => chosen.has(u.id))
  const item = list?.items.find((u) => u.id === current) ?? null
  const toggle = (id: string) => setChosen((c) => (c.has(id) ? new Set([...c].filter((x) => x !== id)) : new Set([...c, id])))

  const review = async () => {
    setPlanning(true)
    const r = await window.simpleManager.updatesPlan([...chosen])
    setPlanning(false)
    if (r.ok) setPlan(r.value)
    else setError(r.message)
  }

  return (
    <>
      <PageHeader
        title="Updates"
        description="Updates for this computer, from the package manager or store that installed each app. Simple Manager shows what each update would do before anything changes."
        actions={
          <>
            <Btn onClick={() => setGithubOpen(true)}>GitHub apps…</Btn>
            <Btn onClick={() => setCustomOpen(true)}>Other sources…</Btn>
            {/* Nothing to check on this system: no button that would only pretend to. */}
            {list && list.checked.length === 0 && list.problems.length === 0 ? null : (
              <Btn onClick={() => void load(true)} disabled={busy}>
                <RefreshCw className={cx('size-3.5', busy && 'animate-spin')} />
                Check again
              </Btn>
            )}
          </>
        }
      />
      <GithubAppsDialog status={list?.github ?? []} open={githubOpen} onOpenChange={setGithubOpen} onChanged={() => void load(true, false)} />
      <CustomSourcesDialog open={customOpen} onOpenChange={setCustomOpen} onChanged={() => void load(true, false)} />
      {error && (
        <p role="alert" className="mb-3 rounded-lg border border-border bg-panel p-3 text-[13px] text-[var(--st-bad)]">
          {error}
        </p>
      )}
      {run && !plan && <RunCard run={run} onDone={seen} />}
      {!list && !error && (
        <p role="status" className="flex items-center gap-2 text-[13px] text-text-2">
          <Loader2 className="size-4 animate-spin" /> Checking for updates… this can take a minute.
        </p>
      )}
      {list && list.checked.length === 0 && list.problems.length === 0 && (
        <Card>
          <p role="status" className="text-[13px]">
            Simple Manager can’t check for updates on this system yet.
          </p>
          <p className="mt-1 text-[12.5px] text-text-2">Not covered yet: {and(list.notChecked)}.</p>
        </Card>
      )}
      {list && (list.checked.length > 0 || list.problems.length > 0) && (
        <>
          {list.problems.length > 0 && (
            <ul className="mb-3 list-disc pl-5 text-[12px] text-text-2">
              {list.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <Segmented
              label="Show"
              value={show}
              onChange={setShow}
              options={[
                { value: 'all', label: 'All' },
                { value: 'security', label: 'Security' },
                { value: 'apps', label: 'Apps' },
                { value: 'system', label: 'System and runtimes' },
                { value: 'tools', label: 'Developer tools' },
                { value: 'skipped', label: 'Skipped' }
              ]}
            />
            <span className="text-[12px] text-text-3" role="status">
              {list.items.filter((u) => !u.skipped).length === 0
                ? list.checked.length
                  ? `No updates from ${and(list.checked)} · checked ${new Date(list.checkedAt).toLocaleTimeString()}`
                  : 'Nothing could be checked.'
                : `${list.items.filter((u) => !u.skipped).length} available · checked ${new Date(list.checkedAt).toLocaleTimeString()}`}
            </span>
            <Btn variant="primary" className="ml-auto" disabled={chosen.size === 0 || planning} onClick={() => void review()}>
              {planning && <Loader2 className="size-3.5 animate-spin" />}
              {planning ? 'Checking what would change…' : `Review ${chosen.size || ''} update${chosen.size === 1 ? '' : 's'}…`}
            </Btn>
          </div>
          <p className="-mt-1 mb-3 text-[12px] text-text-3">Not checked yet: {and(list.notChecked)}.</p>
          {list.github.length > 0 && <OnGithub apps={list.github} />}
          {list.byHand.length > 0 && (
            <section aria-label="Check these yourself" className="mb-3 rounded-xl border border-border bg-panel p-3 text-[12.5px]">
              <h2 className="mb-1.5 font-medium">Check these yourself</h2>
              <ul className="space-y-1.5">
                {list.byHand.map((b) => (
                  <li key={b.name} className="flex items-center justify-between gap-3">
                    <span>
                      <span className="font-medium">{b.name}</span> <span className="text-text-2">— {b.reason}</span>
                    </span>
                    <Btn size="sm" aria-label={`Open ${b.name}’s update page`} onClick={() => void window.simpleManager.openExternal(b.page)}>
                      <ExternalLink className="size-3.5" />
                      Open its page
                    </Btn>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
            <div className="overflow-hidden rounded-xl border border-border bg-panel">
              {selectable.length > 0 && (
                <label className="flex items-center gap-2 border-b border-border px-3 py-2 text-[12.5px] text-text-2">
                  <input type="checkbox" checked={allChosen} onChange={() => setChosen(allChosen ? new Set() : new Set([...chosen, ...selectable.map((u) => u.id)]))} />
                  Choose all shown
                </label>
              )}
              <ul aria-label="Available updates" className="divide-y divide-border">
                {shown.length === 0 && <li className="p-4 text-[13px] text-text-3">Nothing here.</li>}
                {shown.map((u) => (
                  <li key={u.id} className={cx('flex items-center gap-3 px-3 py-2', u.id === current && 'bg-accent-soft')}>
                    <input type="checkbox" aria-label={`Update ${u.name}`} checked={chosen.has(u.id)} disabled={!!u.blocked || u.skipped} onChange={() => toggle(u.id)} />
                    <button onClick={() => setCurrent(u.id)} aria-current={u.id === current} className="min-w-0 flex-1 text-left">
                      <span className="block truncate text-[13px] font-medium">{u.name}</span>
                      <span className={cx('block truncate text-[11.5px]', u.id === current ? 'text-text-2' : 'text-text-3')}>
                        {SOURCE[u.source]} · {versions(u)}
                        {u.security === 'yes' ? ' · security' : ''}
                        {u.blocked ? ' · can’t update from here' : ''}
                      </span>
                    </button>
                    {u.size && <span className={cx('shrink-0 text-[12px]', u.id === current ? 'text-text-2' : 'text-text-3')}>{u.size}</span>}
                  </li>
                ))}
              </ul>
            </div>
            <div className="lg:sticky lg:top-0 lg:self-start">
              {item ? <UpdateDetails u={item} onSkip={(l) => setList(l)} /> : <Card><p className="text-[13px] text-text-3">Choose an update to see what changed.</p></Card>}
            </div>
          </div>
        </>
      )}
      {plan && (
        <UpdateDialog
          plan={plan}
          run={run}
          onUpdate={() => update(plan)}
          onClose={() => {
            setPlan(null)
            if (run?.done) seen()
          }}
        />
      )}
    </>
  )
}

/** Every app looked at on GitHub, so one that is up to date is seen to have been checked. */
function OnGithub({ apps }: { apps: GithubStatus[] }) {
  const n = (s: GithubStatus['state']) => apps.filter((a) => a.state === s).length
  const said = [n('update') && `${n('update')} with an update`, n('current') && `${n('current')} up to date`, n('failed') && `${n('failed')} couldn’t be checked`, n('elsewhere') && `${n('elsewhere')} updated another way`].filter(Boolean) as string[]
  return (
    <details className="mb-3 rounded-xl border border-border bg-panel p-3 text-[12.5px]" open={n('failed') > 0 || undefined}>
      <summary className="cursor-pointer">
        <span className="font-medium">
          {apps.length} GitHub app{apps.length === 1 ? '' : 's'}
        </span>
        <span className="text-text-2">: {and(said)}</span>
      </summary>
      <ul aria-label="GitHub apps" className="mt-2 grid gap-x-6 sm:grid-cols-2">
        {apps.map((a) => (
          <li key={a.appId} className="border-b border-border py-1.5">
            <GithubRow a={a} />
          </li>
        ))}
      </ul>
    </details>
  )
}

function UpdateDetails({ u: listed, onSkip }: { u: UpdateItem; onSkip: (l: UpdateList) => void }) {
  const [error, setError] = useState<string | null>(null)
  const [read, setRead] = useState<UpdateItem | null>(null)
  useEffect(() => {
    setRead(null)
    setError(null)
    if (!listed.detailsLater) return
    let live = true
    void window.simpleManager.updatesDetail(listed.id).then((r) => {
      if (!live) return
      if (r.ok) setRead(r.value)
      else setError(r.message)
    })
    return () => {
      live = false
    }
  }, [listed])
  const u = read ?? listed
  const settings = useApp((st) => st.settings)
  const mine = settings.autoExcept.includes(u.key)
  const auto = settings.autoUpdates === 'install' ? (waitsBecause(u, settings.autoExcept) ?? 'Yes, when your conditions in Settings allow.') : null
  const skip = async (on: boolean) => {
    const r = await window.simpleManager.updatesSkip(u.id, on)
    if (r.ok) onSkip(r.value)
    else setError(r.message)
  }
  return (
    <Card title={u.name}>
      <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[12.5px]">
        <dt className="text-text-3">From</dt>
        <dd className="min-w-0 break-words">
          {SOURCE[u.source]}
          {u.origin ? ` · ${u.origin}` : ''}
        </dd>
        <dt className="text-text-3">Installed</dt>
        <dd>{u.installed ?? 'Unknown'}</dd>
        <dt className="text-text-3">Available</dt>
        <dd>{u.available ?? 'A newer build (no version number given)'}</dd>
        {u.issued && (
          <>
            <dt className="text-text-3">Released</dt>
            <dd>{u.issued}</dd>
          </>
        )}
        {u.size && (
          <>
            <dt className="text-text-3">Download</dt>
            <dd>{u.size}</dd>
          </>
        )}
        <dt className="text-text-3">Security fix</dt>
        <dd>{SECURITY[u.security]}</dd>
        {u.restart && (
          <>
            <dt className="text-text-3">Afterwards</dt>
            <dd>{RESTART[u.restart]}</dd>
          </>
        )}
        {auto && (
          <>
            <dt className="text-text-3">Automatically</dt>
            <dd>
              {auto}
              <label className="mt-1 flex items-center gap-1.5">
                <input type="checkbox" checked={mine} onChange={() => void updateSettings({ autoExcept: mine ? settings.autoExcept.filter((k) => k !== u.key) : [...settings.autoExcept, u.key] })} />
                I’ll update {u.name} myself
              </label>
            </dd>
          </>
        )}
      </dl>
      {u.blocked && <p className="mt-3 text-[12.5px] text-[var(--st-bad)]">{u.blocked}</p>}
      {u.experimental && (
        <p className="mt-2 flex items-center gap-1.5 text-[11.5px] text-text-3">
          <FlaskConical className="size-3.5" /> Experimental on this system: not yet tested end to end.
        </p>
      )}
      {u.detailsLater && !error && (
        <p role="status" className="mt-3 flex items-center gap-1.5 text-[12px] text-text-3">
          <Loader2 className="size-3.5 animate-spin" /> Reading the release notes…
        </p>
      )}
      {u.notes && <p className="mt-3 max-h-48 overflow-auto whitespace-pre-wrap text-[12px] text-text-2">{u.notes}</p>}
      {u.links.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-[12px]">
          {u.links.slice(0, 8).map((l) => (
            <li key={l}>
              <button className="inline-flex max-w-full items-center gap-1 text-accent hover:underline" onClick={() => void window.simpleManager.openExternal(l)}>
                <ExternalLink className="size-3 shrink-0" />
                <span className="truncate">{l}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 border-t border-border pt-3">
        <Btn size="sm" variant="secondary" onClick={() => void skip(!u.skipped)}>
          {u.skipped ? 'Offer this version again' : 'Skip this version'}
        </Btn>
        {error && (
          <p role="alert" className="mt-2 text-[12.5px] text-[var(--st-bad)]">
            {error}
          </p>
        )}
      </div>
    </Card>
  )
}

const ACTION = { update: 'update', install: 'install', remove: 'remove' }
const OUTCOME = { updated: 'Installed', partly: 'Partly installed', 'not-updated': 'Not updated', cancelled: 'Cancelled', failed: 'Failed', blocked: 'Not run' }

/** The run going on (or the last one, until you say you've seen it), shown on the page when its dialog is closed. */
function RunCard({ run, onDone }: { run: UpdateRun; onDone: () => void }) {
  return (
    <section aria-label={run.done ? 'Last update run' : 'Updates being installed'} className="mb-3 rounded-lg border border-border bg-panel p-3 text-[13px]">
      <div className="flex items-center gap-2">
        {!run.done && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
        <p role="status" className="flex-1 font-medium">
          {run.done ? 'Updates finished.' : 'Installing updates. It keeps going if you leave this page; your system may ask for your password.'}
        </p>
        {run.done && <Btn onClick={onDone}>Done</Btn>}
      </div>
      <ul className="mt-2 space-y-1">
        {run.sources.map((s) => (
          <li key={s.source}>
            <span className="font-medium">{s.title}</span>{' '}
            {s.outcome ? (
              <span className={s.outcome.outcome === 'updated' ? 'text-[var(--st-good)]' : 'text-[var(--st-bad)]'}>
                {OUTCOME[s.outcome.outcome]}: {s.outcome.message}
              </span>
            ) : (
              <span className="text-text-2">{s.state === 'running' ? `updating ${s.names.length === 1 ? s.names[0] : `${s.names.length} updates`}…` : 'waiting'}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

function UpdateDialog({ plan, run, onUpdate, onClose }: { plan: UpdatePlan; run: UpdateRun | null; onUpdate: () => void; onClose: () => void }) {
  const running = !!run && !run.done
  const runnable = plan.groups.filter((g) => g.blocked.length === 0)
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Review updates"
      description="Each source runs on its own, one after another. If one fails, the others still run."
      width={560}
      footer={
        run ? (
          <Btn variant={run.done ? 'primary' : 'ghost'} onClick={onClose}>
            Close
          </Btn>
        ) : (
          <>
            <Btn variant="ghost" onClick={onClose}>
              Cancel
            </Btn>
            <Btn variant="primary" disabled={runnable.length === 0} onClick={onUpdate}>
              Update
            </Btn>
          </>
        )
      }
    >
      <div className="max-h-[52vh] space-y-4 overflow-auto px-6 pb-2 text-[12.5px]">
        {plan.groups.map((g) => {
          const outcome = run?.sources.find((s) => s.source === g.source)?.outcome
          return (
            <section key={g.source} aria-label={g.title}>
              <h3 className="font-medium">
                {g.title} ({g.packages.length})
              </h3>
              <ul className="mt-1 space-y-0.5">
                {g.packages.slice(0, 50).map((p) => (
                  <li key={`${p.name}-${p.arch}-${p.version}-${p.action}`} className="flex justify-between gap-2">
                    <span className={cx('min-w-0 truncate', p.role === 'other' && 'text-text-2')}>{p.name}</span>
                    <span className={cx('shrink-0', p.action === 'remove' ? 'text-[var(--st-bad)]' : 'text-text-3')}>
                      {ACTION[p.action]} {p.version}
                    </span>
                  </li>
                ))}
                {g.packages.length > 50 && <li className="text-text-3">…and {g.packages.length - 50} more</li>}
              </ul>
              {g.access.length > 0 && (
                <div className="mt-2 rounded-lg border border-[var(--st-warn)] p-2">
                  <p className="font-medium">New access: updating approves it</p>
                  <ul className="mt-1 list-disc pl-5">
                    {g.access.map((a) => (
                      <li key={`${a.app}-${a.category}-${a.item}`}>
                        {a.app}: {a.category.endsWith('_bus') ? `talks to ${a.item}` : permLabel(a.category as PermCategory, a.item)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {g.blocked.length > 0 && (
                <ul role="alert" className="mt-1 list-disc pl-5 text-[var(--st-bad)]">
                  {g.blocked.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              )}
              {g.notes.length > 0 && (
                <ul className="mt-1 list-disc pl-5 text-text-2">
                  {g.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                  {g.experimental && <li>Experimental on this system: not yet tested end to end.</li>}
                </ul>
              )}
              {outcome && (
                <p role="status" className={cx('mt-1 font-medium', outcome.outcome === 'updated' ? 'text-[var(--st-good)]' : 'text-[var(--st-bad)]')}>
                  {OUTCOME[outcome.outcome]}: {outcome.message}
                </p>
              )}
            </section>
          )
        })}
        {running && (
          <p role="status" className="flex items-center gap-2">
            <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
            Updating. You can close this and use the rest of Simple Manager: it keeps going, and Updates shows how it went. Your system may ask for your password. If another program is installing updates (dnf-automatic or Software), this waits for it, up to ten minutes.
          </p>
        )}
      </div>
    </Modal>
  )
}
