import { useEffect, useMemo, useState } from 'react'
import { Leftovers, UnusedRuntimes } from './UnusedRuntimes'
import { FlaskConical, LayoutGrid, Loader2, Plus, RefreshCw, Trash2 } from 'lucide-react'
import type { FlatpakPermissions, InstalledApp, Inventory, PermCategory, PermChange, PlanPackage, RemovalPlan, RemovalResult } from '../../shared/ipc-types'
import { Btn, Card, Modal, PageHeader, Segmented, cx, inputCls } from '../ui'
import { useApp } from '../app/store'
import { bytes } from './format'
import { InstallDialog } from './Install'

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
  const [installing, setInstalling] = useState(false)
  const [query, setQuery] = useState('')
  const [show, setShow] = useState<Show>('apps')
  const [selected, setSelected] = useState<string | null>(null)
  // Kept here, not in the app's details: a list refresh that drops the app mustn't close this dialog mid-removal
  const [removal, setRemoval] = useState<RemovalPlan | null>(null)
  const [leftoversKey, setLeftoversKey] = useState(0)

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
  const opened = useApp((s) => s.opened)
  useEffect(() => {
    if (opened) setInstalling(true)
  }, [opened])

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
          <>
            <Btn onClick={() => setInstalling(true)}>
              <Plus className="size-3.5" />
              Install…
            </Btn>
            <Btn onClick={() => void load(true)} disabled={busy}>
              <RefreshCw className={cx('size-3.5', busy && 'animate-spin')} />
              Scan again
            </Btn>
          </>
        }
      />
      <InstallDialog open={installing} onOpenChange={setInstalling} onInstalled={() => void load(true)} />
      {removal && <RemovalDialog plan={removal} onClose={() => setRemoval(null)} onRemoved={() => (void load(false), setLeftoversKey((k) => k + 1))} onReplan={setRemoval} />}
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
              <UnusedRuntimes />
              <Leftovers key={leftoversKey} onReview={setRemoval} />
              {current ? <AppDetails app={current} advanced={advanced} onReview={setRemoval} /> : <Card><p className="text-[13px] text-text-3">Choose an app to see where it came from and what removing it would do.</p></Card>}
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

function AppDetails({ app: a, advanced, onReview }: { app: InstalledApp; advanced: boolean; onReview: (p: RemovalPlan) => void }) {
  const [planError, setPlanError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [entries, setEntries] = useState<{ apps: string[]; program: string | null } | null>(null)
  const [placed, setPlaced] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    setPlanError(null)
    setPlaced(null)
    setEntries(null)
    let live = true
    void window.simpleManager.desktopEntriesFor(a.id).then((e) => live && setEntries(e))
    return () => void (live = false)
  }, [a.id])

  const toDesktop = async () => {
    const r = entries!.apps.length
      ? await window.simpleManager.desktopChange({ op: 'icon-add-app', app: entries!.apps[0] })
      : await window.simpleManager.desktopChange({ op: 'icon-add-own', name: a.name, program: entries!.program!, icon: '', terminal: false })
    setPlaced(r.ok ? { ok: true, text: `${a.name} is on the desktop.` } : { ok: false, text: r.message })
  }

  const review = async () => {
    setChecking(true)
    setPlanError(null)
    const r = await window.simpleManager.appsPlanRemoval(a.id)
    setChecking(false)
    if (r.ok) onReview(r.value)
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
      {a.source === 'flatpak' && <FlatpakPermissionsPanel key={a.id} appId={a.id} advanced={advanced} />}
      {entries && (entries.apps.length > 0 || entries.program) && (
        <div className="mt-4 border-t border-border pt-3">
          <Btn variant="secondary" onClick={() => void toDesktop()}>
            <LayoutGrid className="size-3.5" aria-hidden="true" /> Add to desktop
          </Btn>
          {placed && (
            <p role="status" aria-label="Desktop icon" className={cx('mt-2 text-[12.5px]', !placed.ok && 'text-[var(--st-bad)]')}>
              {placed.text}
            </p>
          )}
        </div>
      )}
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
    </Card>
  )
}

// Plain words for Flatpak's permission names; anything else is shown as Flatpak writes it.
const PERM: Record<string, string> = {
  'shared:network': 'Internet and local network',
  'shared:ipc': 'Shared memory with other programs',
  'sockets:x11': 'X11 display (can read other X11 windows and keystrokes)',
  'sockets:fallback-x11': 'X11 display when Wayland isn’t available',
  'sockets:wayland': 'Wayland display',
  'sockets:pulseaudio': 'Sound and microphone',
  'sockets:session-bus': 'Every service on your session bus',
  'sockets:system-bus': 'Every service on the system bus',
  'sockets:ssh-auth': 'Your SSH keys (through the agent)',
  'sockets:gpg-agent': 'Your GPG keys (through the agent)',
  'sockets:pcsc': 'Smart cards',
  'sockets:cups': 'Printing',
  'devices:dri': 'Graphics acceleration',
  'devices:all': 'All devices: webcams, USB, game controllers…',
  'devices:kvm': 'Virtual machines (KVM)',
  'devices:input': 'Input devices',
  'devices:usb': 'USB devices',
  'devices:shm': 'Shared memory folder',
  'features:bluetooth': 'Bluetooth',
  'features:devel': 'Debugging tools (ptrace)',
  'features:multiarch': '32-bit programs',
  'features:canbus': 'CAN bus',
  'filesystems:host': 'All your files and the system’s',
  'filesystems:host-os': 'System programs and libraries',
  'filesystems:host-etc': 'System settings (/etc)',
  'filesystems:home': 'Your home folder',
  'filesystems:xdg-download': 'Downloads',
  'filesystems:xdg-documents': 'Documents',
  'filesystems:xdg-pictures': 'Pictures',
  'filesystems:xdg-music': 'Music',
  'filesystems:xdg-videos': 'Videos',
  'filesystems:xdg-desktop': 'Desktop'
}
const CATEGORY: [PermCategory, string][] = [
  ['filesystems', 'Files and folders'],
  ['shared', 'Network'],
  ['sockets', 'Display, sound and services'],
  ['devices', 'Devices'],
  ['features', 'Other']
]
export function permLabel(category: PermCategory, item: string): string {
  const [base, mode] = category === 'filesystems' ? item.split(/:(?=ro$|rw$|create$)/) : [item]
  const name = PERM[`${category}:${base}`] ?? base
  return mode === 'ro' ? `${name} (read only)` : mode === 'create' ? `${name} (created if missing)` : name
}

function FlatpakPermissionsPanel({ appId, advanced }: { appId: string; advanced: boolean }) {
  const [perms, setPerms] = useState<FlatpakPermissions | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = async (change?: PermChange) => {
    setBusy(true)
    const r = await window.simpleManager.appsFlatpakPermissions(appId, change)
    setBusy(false)
    if (r.ok) {
      setPerms(r.value)
      setError(null)
    } else setError(r.message)
  }
  useEffect(() => {
    void load()
  }, [appId])

  if (!perms) return error ? <p role="alert" className="mt-3 text-[12.5px] text-[var(--st-bad)]">{error}</p> : null
  const rows = CATEGORY.flatMap(([cat, title]) => {
    const base = (g: string) => (cat === 'filesystems' ? g.replace(/:(ro|rw|create)$/, '') : g)
    const came = perms.baseline[cat].granted.map(base)
    // Only what the app came with can be taken away: anything else couldn't be given back afterwards.
    const granted = perms.effective[cat].granted.map((item) => ({ item, allow: false, added: perms.yours[cat].granted.includes(item), fixed: !came.includes(base(item)) }))
    const yours = perms.yours[cat].revoked.filter((item) => came.includes(item)).map((item) => ({ item, allow: true, added: false, fixed: false }))
    return granted.length + yours.length ? [{ cat, title, items: [...granted, ...yours] }] : []
  })
  const buses = [...Object.entries(perms.effective.session_bus), ...Object.entries(perms.effective.system_bus)]
  return (
    <section aria-labelledby="fp-perms" className="mt-4 border-t border-border pt-3 text-[12.5px]">
      <h3 id="fp-perms" className="font-medium">
        Sandbox permissions
      </h3>
      <p className="mt-0.5 text-text-2">What this app may reach outside its sandbox. Changes are yours alone and apply the next time it starts.</p>
      {rows.length === 0 && <p className="mt-2 text-text-2">None: it is fully sandboxed.</p>}
      {rows.map(({ cat, title, items }) => (
        <div key={cat} className="mt-2">
          <h4 className="text-text-3">{title}</h4>
          <ul className="mt-1 space-y-1">
            {items.map(({ item, allow, added, fixed }) => (
              <li key={`${allow}:${item}`} className="flex items-center justify-between gap-2">
                <span className={cx('min-w-0 break-words', allow && 'text-text-3 line-through')}>
                  {permLabel(cat, item)}
                  {advanced && <code className="ml-1.5 text-[11.5px] text-text-3">{item}</code>}
                  {allow && <span className="sr-only"> (taken away by you)</span>}
                  {added && <span className="text-text-3"> · added by you</span>}
                </span>
                {!fixed && (
                  <Btn size="sm" variant="ghost" disabled={busy} aria-label={`${allow ? 'Give back' : 'Take away'}: ${permLabel(cat, item)}`} onClick={() => void load({ category: cat, item, allow })}>
                    {allow ? 'Give back' : 'Take away'}
                  </Btn>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {buses.length > 0 && (
        <details className="mt-2 text-text-2" open={advanced}>
          <summary className="cursor-pointer select-none text-text-3">Can talk to {buses.length} other service{buses.length === 1 ? '' : 's'} (D-Bus)</summary>
          <ul className="mt-1 list-disc pl-5">
            {buses.map(([name, policy]) => (
              <li key={name}>
                <code className="text-[11.5px]">{name}</code> ({policy})
              </li>
            ))}
          </ul>
        </details>
      )}
      {Object.keys(perms.yours.environment).length > 0 && (
        <p className="mt-2 text-text-2">
          Your changes also set:{' '}
          {Object.entries(perms.yours.environment).map(([k, v]) => (
            <code key={k} className="mr-1.5 text-[11.5px]">
              {k}={v}
            </code>
          ))}
        </p>
      )}
      {perms.has_yours && (
        <Btn size="sm" variant="secondary" className="mt-2" disabled={busy} onClick={() => void load('reset')}>
          Undo all my changes
        </Btn>
      )}
      {error && (
        <p role="alert" className="mt-2 text-[var(--st-bad)]">
          {error}
        </p>
      )}
    </section>
  )
}

const GROUPS: { role: PlanPackage['role']; title: string }[] = [
  { role: 'selected', title: 'What you chose' },
  { role: 'dependent', title: 'These need it, so they are removed too' },
  { role: 'other', title: 'Also removed' },
  { role: 'unused', title: 'Nothing else needs these any more' }
]

/** "What this changes": the removal's effect on this computer, in sentences, with long lists folded. */
function Impact({ impact: i, appName }: { impact: RemovalPlan['impact']; appName: string }) {
  const some = (list: string[], max = 6) => list.slice(0, max).join(', ') + (list.length > max ? ` and ${list.length - max} more` : '')
  const rows: { key: string; text: string; warn?: boolean; all?: string[] }[] = []
  if (i.apps.length) rows.push({ key: 'apps', warn: true, text: `Your apps removed with it: ${i.apps.join(', ')}.` })
  if (i.running.length) rows.push({ key: 'running', warn: true, text: `Running now: ${i.running.join(', ')}. Close ${i.running.length === 1 && i.running[0] === appName ? 'it' : 'them'} first; a program that keeps running uses the removed files until it stops.` })
  if (i.services.length) rows.push({ key: 'services', warn: true, text: `Its services, stopped and removed with it: ${i.services.join('; ')}.` })
  if (i.login.length) rows.push({ key: 'login', text: `It no longer starts when you log in (${i.login.join(', ')}).` })
  if (i.freed) rows.push({ key: 'freed', text: `Frees about ${bytes(i.freed)} of disk space.` })
  if (i.unused.length) rows.push({ key: 'unused', text: `Left unused, but still installed: ${some(i.unused)}. Packages nothing needs, below the app list, can remove them afterwards.`, all: i.unused })
  if (i.stays.length) rows.push({ key: 'stays', text: `It uses ${i.stays.length === 1 ? 'one package that stays' : `${i.stays.length} packages that stay`} installed, because other things need them or you installed them: ${some(i.stays)}.`, all: i.stays })
  for (const d of i.data) rows.push({ key: d.path, text: `Kept: ${d.path}${d.size !== null ? ` (${bytes(d.size)})` : ''}. Your settings and data stay; delete the folder yourself if you won’t use ${appName} again.` })
  if (!rows.length) return null
  return (
    <section aria-label="What this changes" className="mb-3">
      <h3 className="mb-1 text-[12px] font-semibold text-text-2">What this changes</h3>
      <ul className="space-y-1 rounded-lg border border-border p-2 text-[12.5px]">
        {rows.map((r) => (
          <li key={r.key} className={cx(r.warn && 'text-[var(--st-warn)]')}>
            {r.text}
            {r.all && r.all.length > 6 && (
              <details className="mt-0.5 text-text-3">
                <summary className="cursor-pointer">Show all {r.all.length}</summary>
                {r.all.join(', ')}
              </details>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

export function RemovalDialog({ plan, onClose, onRemoved, onReplan }: { plan: RemovalPlan; onClose: () => void; onRemoved: () => void; onReplan: (p: RemovalPlan) => void }) {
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
          <Impact impact={plan.impact} appName={plan.appName} />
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
              Removing… If a password window opens, enter your password there. This can take a few minutes, and up to ten more if another program is installing updates.
            </p>
          )}
        </>
      )}
    </Modal>
  )
}
