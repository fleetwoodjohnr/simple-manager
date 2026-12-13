import { useEffect, useMemo, useState } from 'react'
import { FlaskConical, Loader2, RefreshCw, Trash2 } from 'lucide-react'
import type { InstalledApp, Inventory, PlanPackage, RemovalPlan, RemovalResult } from '../../shared/ipc-types'
import { Btn, Card, Modal, PageHeader, Segmented, cx, inputCls } from '../ui'
import { useApp } from '../app/store'
import { bytes } from './format'

const SOURCE: Record<string, string> = {
  rpm: 'System package (RPM)',
  dpkg: 'System package (Debian)',
  pacman: 'System package (pacman)',
  apk: 'System package (apk)',
  native: 'System package',
  flatpak: 'Flatpak',
  snap: 'Snap',
  app_image: 'AppImage',
  custom: 'Installed by hand',
  git_clone: 'Source checkout',
  manual: 'Added by hand',
  arp: 'Windows installer',
  msix: 'Microsoft Store',
  scoop: 'Scoop',
  choco: 'Chocolatey',
  brew: 'Homebrew',
  brew_cask: 'Homebrew cask',
  app_bundle: 'App bundle',
  pkg: 'macOS installer package',
  macports: 'MacPorts',
  cargo: 'Cargo (Rust)',
  pipx: 'pipx (Python)',
  npm: 'npm (Node.js)'
}
export const sourceLabel = (s: string) => SOURCE[s] ?? s

type Show = 'apps' | 'tools' | 'all'

export function ApplicationsPage() {
  const advanced = useApp((s) => s.settings?.mode === 'advanced')
  const [inv, setInv] = useState<Inventory | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [show, setShow] = useState<Show>('apps')
  const [selected, setSelected] = useState<string | null>(null)

  const load = async (refresh: boolean) => {
    setBusy(true)
    const r = await window.simpleManager.appsInventory(refresh)
    setBusy(false)
    if (r.ok) {
      setInv(r.value)
      setError(null)
    } else setError(r.message)
  }
  useEffect(() => void load(false), [])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (inv?.apps ?? []).filter(
      (a) =>
        (show === 'all' || (show === 'apps' ? a.kind === 'desktop' : a.kind !== 'desktop')) &&
        (!q || `${a.name} ${a.nativeId} ${sourceLabel(a.source)} ${a.publisher ?? ''}`.toLowerCase().includes(q))
    )
  }, [inv, query, show])
  const current = inv?.apps.find((a) => a.id === selected) ?? null

  return (
    <>
      <PageHeader
        title="Applications"
        description="Every app on this computer, whatever installed it. Simple Manager shows what removing one would do before it does anything."
        actions={
          <Btn onClick={() => void load(true)} disabled={busy}>
            <RefreshCw className={cx('size-3.5', busy && 'animate-spin')} />
            Scan again
          </Btn>
        }
      />
      {error && (
        <p role="alert" className="mb-3 rounded-lg border border-border bg-panel p-3 text-[13px] text-[var(--st-bad)]">
          {error}
        </p>
      )}
      {!inv && !error && (
        <p role="status" className="flex items-center gap-2 text-[13px] text-text-2">
          <Loader2 className="size-4 animate-spin" /> Looking for installed apps… this takes a few seconds.
        </p>
      )}
      {inv && (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <input aria-label="Search apps" placeholder="Search apps" value={query} onChange={(e) => setQuery(e.target.value)} className={cx(inputCls, 'max-w-[280px]')} />
            <Segmented
              label="Show"
              value={show}
              onChange={setShow}
              options={[
                { value: 'apps', label: 'Apps' },
                { value: 'tools', label: 'Command-line tools' },
                { value: 'all', label: 'Everything' }
              ]}
            />
            <span className="text-[12px] text-text-3" role="status">
              {shown.length} shown · {inv.hiddenPackages.toLocaleString()} libraries and other packages not listed
            </span>
          </div>
          {inv.notes.length > 0 && (
            <ul className="mb-3 list-disc pl-5 text-[12px] text-text-2">
              {inv.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
            <ul aria-label="Installed apps" className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-panel">
              {shown.length === 0 && <li className="p-4 text-[13px] text-text-3">Nothing matches.</li>}
              {shown.map((a) => (
                <li key={a.id}>
                  <button
                    onClick={() => setSelected(a.id)}
                    aria-current={a.id === selected}
                    className={cx('flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-hover', a.id === selected && 'bg-accent-soft')}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">{a.name}</span>
                      <span className={cx('block truncate text-[11.5px]', a.id === selected ? 'text-text-2' : 'text-text-3')}>
                        {sourceLabel(a.source)}
                        {a.version ? ` · ${a.version}` : ''}
                        {a.system ? ' · came with the system' : ''}
                      </span>
                    </span>
                    {a.size != null && <span className={cx('shrink-0 text-[12px]', a.id === selected ? 'text-text-2' : 'text-text-3')}>{bytes(a.size)}</span>}
                  </button>
                </li>
              ))}
            </ul>
            <div className="lg:sticky lg:top-0 lg:self-start">
              {current ? <AppDetails app={current} advanced={advanced} onRemoved={() => void load(false)} /> : <Card><p className="text-[13px] text-text-3">Choose an app to see where it came from and what removing it would do.</p></Card>}
            </div>
          </div>
        </>
      )}
    </>
  )
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-text-3">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  )
}

function AppDetails({ app: a, advanced, onRemoved }: { app: InstalledApp; advanced: boolean; onRemoved: () => void }) {
  const [plan, setPlan] = useState<RemovalPlan | null>(null)
  const [planError, setPlanError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)

  useEffect(() => {
    setPlan(null)
    setPlanError(null)
  }, [a.id])

  const review = async () => {
    setChecking(true)
    setPlanError(null)
    const r = await window.simpleManager.appsPlanRemoval(a.id)
    setChecking(false)
    if (r.ok) setPlan(r.value)
    else setPlanError(r.message)
  }

  return (
    <Card title={a.name}>
      <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[12.5px]">
        <Fact label="Installed by">{sourceLabel(a.source)}</Fact>
        {a.version && <Fact label="Version">{a.version}</Fact>}
        <Fact label={a.source === 'flatpak' ? 'App ID' : a.path === a.nativeId ? 'File' : 'Package'}>
          <code className="text-[12px]">{a.nativeId}</code>
        </Fact>
        {a.repository && <Fact label="From">{a.repository}</Fact>}
        {a.size != null && <Fact label="Size">{bytes(a.size)}</Fact>}
        {a.publisher && <Fact label="Publisher">{a.publisher}</Fact>}
        {a.path && a.path !== a.nativeId && <Fact label="Location">{a.path}</Fact>}
        {a.github && <Fact label="GitHub">{a.github}</Fact>}
        {a.system && <Fact label="Origin">Came with the operating system</Fact>}
        {a.dataFolders.length > 0 && (
          <Fact label="Settings & data">
            {a.dataFolders.map((f) => (
              <span key={f} className="block">
                {f}
              </span>
            ))}
          </Fact>
        )}
      </dl>
      <details className="mt-3 text-[12px] text-text-2" open={advanced}>
        <summary className="cursor-pointer select-none text-text-3">How Simple Manager knows</summary>
        <ul className="mt-1 list-disc pl-5">
          {a.evidence.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      </details>
      <div className="mt-4 border-t border-border pt-3">
        {a.removal.how === 'none' ? (
          <p className="text-[12.5px] text-text-2">{a.removal.reason}</p>
        ) : (
          <>
            <Btn variant="secondary" onClick={() => void review()} disabled={checking}>
              {checking ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
              {checking ? 'Checking what would be removed…' : 'Remove…'}
            </Btn>
            {a.removal.experimental && (
              <p className="mt-2 flex items-center gap-1.5 text-[11.5px] text-text-3">
                <FlaskConical className="size-3.5" /> Experimental on this system: not yet tested end to end.
              </p>
            )}
          </>
        )}
        {planError && (
          <p role="alert" className="mt-2 text-[12.5px] text-[var(--st-bad)]">
            {planError}
          </p>
        )}
      </div>
      {plan && <RemovalDialog plan={plan} onClose={() => setPlan(null)} onRemoved={onRemoved} onReplan={setPlan} />}
    </Card>
  )
}

const GROUPS: { role: PlanPackage['role']; title: string }[] = [
  { role: 'selected', title: 'What you chose' },
  { role: 'dependent', title: 'These need it, so they are removed too' },
  { role: 'other', title: 'Also removed' },
  { role: 'unused', title: 'Nothing else needs these any more' }
]

function RemovalDialog({ plan, onClose, onRemoved, onReplan }: { plan: RemovalPlan; onClose: () => void; onRemoved: () => void; onReplan: (p: RemovalPlan) => void }) {
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<RemovalResult | null>(null)
  const blocked = plan.blocked.length > 0

  const go = async () => {
    setRunning(true)
    const r = await window.simpleManager.appsRemove(plan.token)
    setRunning(false)
    if (r.plan) {
      onReplan(r.plan)
      setResult({ ...r, plan: undefined })
      return
    }
    setResult(r)
  }
  const done = result && !result.plan && result.outcome !== 'not-removed'
  // The list is refreshed when the dialog closes: refreshing now would remove the app, and this dialog with it.
  const close = () => {
    onClose()
    if (result?.outcome === 'removed') onRemoved()
  }

  return (
    <Modal
      open
      onOpenChange={(o) => !o && !running && close()}
      title={blocked ? `${plan.appName} can’t be removed` : `Remove ${plan.appName}?`}
      width={560}
      footer={
        done ? (
          <Btn variant="primary" onClick={close}>
            Close
          </Btn>
        ) : (
          <>
            <Btn variant="ghost" onClick={close} disabled={running}>
              {blocked ? 'Close' : 'Cancel'}
            </Btn>
            {!blocked && (
              <Btn variant="danger" onClick={() => void go()} disabled={running}>
                {running && <Loader2 className="size-3.5 animate-spin" />}
                {running ? 'Removing…' : plan.packages.length > 1 ? `Remove ${plan.packages.length} packages` : 'Remove'}
              </Btn>
            )}
          </>
        )
      }
    >
      {result && (
        <p role={result.outcome === 'removed' ? 'status' : 'alert'} className={cx('mb-3 rounded-lg border border-border p-3 text-[13px]', result.outcome === 'removed' ? 'text-[var(--st-good)]' : result.outcome === 'cancelled' ? 'text-text-2' : 'text-[var(--st-bad)]')}>
          {result.message}
        </p>
      )}
      {blocked && (
        <ul role="alert" className="mb-3 list-disc pl-5 text-[13px] text-[var(--st-bad)]">
          {plan.blocked.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      )}
      {!done && (
        <>
          {GROUPS.map(({ role, title }) => {
            const items = plan.packages.filter((p) => p.role === role)
            if (!items.length) return null
            return (
              <section key={role} className="mb-3">
                <h3 className="mb-1 text-[12px] font-semibold text-text-2">
                  {title} ({items.length})
                </h3>
                <ul className="max-h-[180px] overflow-y-auto rounded-lg border border-border text-[12px]">
                  {items.map((p) => (
                    <li key={`${p.name}.${p.arch}`} className="flex gap-2 border-b border-border px-2 py-1 last:border-0">
                      <span className="font-medium">{p.name}</span>
                      <span className="text-text-3">{[p.version, p.arch].filter(Boolean).join(' · ')}</span>
                      <span className="min-w-0 flex-1 truncate text-right text-text-3">{p.summary !== p.name ? p.summary : ''}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )
          })}
          <ul className="space-y-1 text-[12.5px] text-text-2">
            {plan.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
            {plan.needsPassword && !blocked && <li>Your system will ask for an administrator password.</li>}
            {plan.experimental && <li>Experimental on this system: removal has not been tested end to end here.</li>}
          </ul>
          {running && (
            <p role="status" className="mt-3 text-[12.5px] text-text-2">
              Removing… If a password window opens, enter your password there. This can take a few minutes.
            </p>
          )}
        </>
      )}
    </Modal>
  )
}
