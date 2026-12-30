// Storage & Cleanup (spec §19): drives, what uses the space in your home folder (a treemap and lists), cleanup in
// classes with a review of each item, the Trash, and duplicate files. Your files go to the Trash; caches and what tools
// can fetch again are deleted, after a review that says which is which.
import { useEffect, useState } from 'react'
import { ChevronRight, RefreshCw } from 'lucide-react'
import type { CleanupClass, CleanupItem, DirView, DupGroupView, RemovalPlan, StorageStatus, TrashReview } from '../../shared/ipc-types'
import { Btn, Card, Modal, PageHeader, StatusChip, cx } from '../ui'
import { bytes } from './format'
import { updateSettings, useApp } from '../app/store'
import { RemovalDialog } from './Applications'
import { SystemLeftovers } from './SystemLeftovers'
import { Leftovers, UnusedRuntimes } from './UnusedRuntimes'

const CLASS: Record<CleanupClass, { title: string; status: 'healthy' | 'attention' | 'unknown'; note: string }> = {
  safe: { title: 'Verified safe', status: 'healthy', note: 'Simple Manager’s own leftovers.' },
  regenerable: { title: 'Regenerable', status: 'attention', note: 'Caches their programs make again when needed.' },
  unused: { title: 'Not needed any more', status: 'unknown', note: 'Left by development tools. Never removed automatically.' },
  review: { title: 'Requires your review', status: 'unknown', note: 'Only you know whether you still need these.' }
}
const day = (ms: number) => new Date(ms).toLocaleDateString()
const lastUsed = (ms: number | null) => {
  if (ms === null) return 'Not known when it was last used.'
  const days = Math.floor((Date.now() - ms) / 86400000)
  return days < 1 ? 'Used in the last day.' : `Last used ${days} day${days === 1 ? '' : 's'} ago.`
}
/** The lists shown, in order: a class, and for what tools left behind each kind under its own heading. */
const GROUPS: [CleanupClass, string | null][] = [['safe', null], ['regenerable', null], ...['Rust toolchains', 'Stopped containers', 'Container images', 'Other Podman leftovers', 'Old versions of tools', 'Project folders', 'Downloads of development tools', 'Other caches'].map((g): [CleanupClass, string] => ['unused', g]), ['review', null]]

/** Squarified treemap (Bruls, Huijing, van Wijk): rectangles as close to square as the sizes allow. */
export function squarify(values: number[], x: number, y: number, w: number, h: number): { x: number; y: number; w: number; h: number }[] {
  const total = values.reduce((a, v) => a + v, 0)
  if (!total || w <= 0 || h <= 0) return []
  const areas = values.map((v) => (v * w * h) / total)
  const out: { x: number; y: number; w: number; h: number }[] = []
  const worst = (row: number[], side: number) => {
    const s = row.reduce((a, v) => a + v, 0)
    return Math.max((side * side * Math.max(...row)) / (s * s), (s * s) / (side * side * Math.min(...row)))
  }
  for (let i = 0; i < areas.length; ) {
    const side = Math.min(w, h)
    const row = [areas[i++]]
    while (i < areas.length && worst([...row, areas[i]], side) <= worst(row, side)) row.push(areas[i++])
    const thick = row.reduce((a, v) => a + v, 0) / side
    let off = 0
    for (const a of row) {
      const len = a / thick
      out.push(w >= h ? { x, y: y + off, w: thick, h: len } : { x: x + off, y, w: len, h: thick })
      off += len
    }
    if (w >= h) (x += thick), (w -= thick)
    else (y += thick), (h -= thick)
  }
  return out
}

function Treemap({ view, open }: { view: DirView; open: (rel: string) => void }) {
  const W = 1100
  const H = 320
  const shown = view.items.slice(0, 60)
  const rects = squarify(
    shown.map((i) => i.alloc),
    0,
    0,
    W,
    H
  )
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`What uses the space in ${view.path}: ${shown.slice(0, 5).map((i) => `${i.name} ${bytes(i.alloc)}`).join(', ')}`}>
      {rects.map((r, k) => {
        const it = shown[k]
        return (
          <g key={`${it.name}-${k}`} onClick={() => it.rel !== null && open(it.rel)} className={it.rel !== null ? 'cursor-pointer' : undefined}>
            <title>{`${it.name}: ${bytes(it.alloc)}`}</title>
            <rect x={r.x + 1} y={r.y + 1} width={Math.max(0, r.w - 2)} height={Math.max(0, r.h - 2)} rx={3} fill={it.folder ? 'var(--color-accent)' : 'var(--color-text-3)'} fillOpacity={it.folder ? 0.14 + 0.24 * (1 - k / shown.length) : 0.12} />
            {r.w > 70 && r.h > 30 && (
              <text x={r.x + 7} y={r.y + 18} fontSize={13} fill="var(--color-text)">
                {it.name.length * 7 > r.w - 12 ? `${it.name.slice(0, Math.max(3, Math.floor((r.w - 12) / 7) - 1))}…` : it.name}
                <tspan x={r.x + 7} dy={15} fill="var(--color-text-2)">
                  {bytes(it.alloc)}
                </tspan>
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}

/** The 200 largest files of the last scan, narrowed by size and by how long since each was changed. */
function LargestFiles({ files, home, onDone }: { files: { path: string; alloc: number; mtime: number }[]; home: string; onDone?: (message: string | null) => void }) {
  const cut = home.endsWith('/') ? home.length : home.length + 1
  const [trash, setTrash] = useState<string | null>(null)
  const act = async (op: 'open' | 'show' | 'trash', p: string) => {
    const r = await window.simpleManager.storageLargest(op, p)
    setTrash(null)
    onDone?.(r.ok ? (op === 'trash' ? `${p.slice(cut)} is in the Trash: restore it from Files, or empty the Trash to get the space back.` : null) : r.message)
  }
  const small = 'rounded px-1.5 py-0.5 text-[12px] text-accent-ink hover:bg-hover'
  const [min, setMin] = useState(0)
  const [years, setYears] = useState(0)
  const [all, setAll] = useState(false)
  const now = Date.now()
  const shown = files.filter((f) => f.alloc >= min && (!years || now - f.mtime >= years * 365 * 86400000))
  const select = 'rounded-md border border-border bg-panel px-1.5 py-0.5 text-[12px]'
  return (
    <Card title="Largest files">
      <div className="mb-2 flex flex-wrap gap-2 text-[12px] text-text-2">
        <select className={select} aria-label="Larger than" value={min} onChange={(e) => setMin(Number(e.target.value))}>
          <option value={0}>Any size</option>
          <option value={100e6}>Over 100 MB</option>
          <option value={1e9}>Over 1 GB</option>
        </select>
        <select className={select} aria-label="Not changed for" value={years} onChange={(e) => setYears(Number(e.target.value))}>
          <option value={0}>Changed any time</option>
          <option value={1}>Not changed for a year</option>
          <option value={3}>Not changed for 3 years</option>
        </select>
      </div>
      {!shown.length && <p className="text-[13px] text-text-2">None of the largest files fits.</p>}
      <ul aria-label="Largest files" className="text-[13px]">
        {shown.slice(0, all ? 200 : 12).map((f) => (
          <li key={f.path} className="flex items-center justify-between gap-3 border-b border-border py-1">
            <span className="min-w-0 flex-1 truncate" title={f.path}>
              {f.path.slice(cut)}
            </span>
            {onDone && (
              <span className="flex shrink-0 gap-0.5">
                <button type="button" className={small} aria-label={`Open ${f.path.slice(cut)}`} onClick={() => void act('open', f.path)}>
                  Open
                </button>
                <button type="button" className={small} aria-label={`Show ${f.path.slice(cut)} in its folder`} onClick={() => void act('show', f.path)}>
                  Show in folder
                </button>
                <button type="button" className={small} aria-label={`Move ${f.path.slice(cut)} to the Trash`} onClick={() => setTrash(f.path)}>
                  Trash…
                </button>
              </span>
            )}
            <span className="w-16 shrink-0 text-right text-text-2" title={`Changed ${new Date(f.mtime).toLocaleDateString()}`}>
              {bytes(f.alloc)}
            </span>
          </li>
        ))}
      </ul>
      {shown.length > 12 && (
        <Btn size="sm" className="mt-2" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${shown.length}`}
        </Btn>
      )}
      <Modal
        open={!!trash}
        onOpenChange={(o) => !o && setTrash(null)}
        title="Move this file to the Trash?"
        description="It’s checked first: if it changed since the scan, nothing is moved. You can restore it from the Trash in Files until the Trash is emptied; the space comes back then."
        footer={
          <>
            <Btn onClick={() => setTrash(null)}>Cancel</Btn>
            <Btn variant="primary" onClick={() => trash && void act('trash', trash)}>
              Move to the Trash
            </Btn>
          </>
        }
      >
        <p className="break-all text-[13px]">{trash}</p>
      </Modal>
    </Card>
  )
}

/** "2 of 3 moved to the Trash", "1 deleted for good", or both. */
function runSummary(r: StorageStatus['runs'][number]): string {
  const moved = r.items.filter((i) => i.ok && !i.deleted).length
  const deleted = r.items.filter((i) => i.ok && i.deleted).length
  const parts = [moved || !deleted ? `${moved} of ${r.items.length} moved to the Trash` : '', deleted ? `${deleted} of ${r.items.length} deleted for good` : ''].filter(Boolean)
  return parts.join(', ')
}

export function StoragePage() {
  const [s, setS] = useState<StorageStatus | { error: string } | null>(null)
  const [view, setView] = useState<DirView | null>(null)
  /** What the space view shows: your home folder, or another drive by its mount point. */
  const [where, setWhere] = useState('home')
  const which = where === 'home' ? 'home' : 'drive'
  const [items, setItems] = useState<CleanupItem[] | null>(null)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [confirm, setConfirm] = useState<'clean' | 'trash' | { path: string; keep: string } | null>(null)
  const [trashReview, setTrashReview] = useState<TrashReview | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [dups, setDups] = useState<DupGroupView[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [removal, setRemoval] = useState<RemovalPlan | null>(null)
  const [leftoversKey, setLeftoversKey] = useState(0)
  const excluded = useApp((s) => s.settings.cleanupExclude)
  async function exclude(p: string, on: boolean) {
    await updateSettings({ cleanupExclude: on ? [...excluded.filter((x) => x !== p), p] : excluded.filter((x) => x !== p) })
    setChosen((c) => new Set([...c].filter((id) => (items ?? []).find((i) => i.id === id)?.path !== p)))
    setItems(await window.simpleManager.storageItems())
  }

  async function load() {
    try {
      const st = await window.simpleManager.storageStatus()
      setS(st)
      if (which === 'home' ? st.scan : st.drive?.root === where) setView(await window.simpleManager.storageDir(view?.rel ?? '', which))
      setItems(await window.simpleManager.storageItems())
      return st
    } catch (e) {
      setS({ error: (e as Error).message })
    }
  }
  useEffect(() => void load(), [])
  const d = s && 'drives' in s ? s : null
  // While a scan, cleanup or the Trash runs (in main: it carries on if you leave), follow its progress; when it ends,
  // read the page again.
  useEffect(() => {
    if (!d?.progress) return
    const t = setTimeout(
      () =>
        void window.simpleManager.storageProgress().then(({ progress }) => {
          if (progress) setS((x) => (x && 'drives' in x ? { ...x, progress } : x))
          else void load()
        }),
      800
    )
    return () => clearTimeout(t)
  }, [d])
  const started = (progress: StorageStatus['progress']) => setS((x) => (x && 'drives' in x ? { ...x, progress } : x))

  async function scan() {
    setMessage(null)
    setDups(null)
    const run = which === 'home' ? window.simpleManager.storageScan() : window.simpleManager.storageScanDrive(where)
    setS(await window.simpleManager.storageStatus())
    const r = await run
    if (!r.ok) setMessage(`The scan didn’t finish: ${r.message}`)
    setView(null)
    await load()
    setView(await window.simpleManager.storageDir('', which))
  }
  async function open(rel: string) {
    const v = await window.simpleManager.storageDir(rel, which)
    if (v) setView(v)
  }
  async function show(next: string) {
    setWhere(next)
    setView(null)
    const has = next === 'home' ? d?.scan : d?.drive?.root === next
    if (has) setView(await window.simpleManager.storageDir('', next === 'home' ? 'home' : 'drive'))
  }
  async function clean() {
    setBusy(true)
    const list = (items ?? []).filter((i) => chosen.has(i.id)).map((i) => ({ id: i.id, stamp: i.stamp }))
    const run = window.simpleManager.storageClean(list)
    started({ kind: 'clean', done: 0, of: list.length })
    const r = await run
    setBusy(false)
    setConfirm(null)
    setChosen(new Set())
    if (!r.ok) setMessage(r.message)
    else {
      const moved = r.run.items.filter((i) => i.ok && !i.deleted)
      const deleted = r.run.items.filter((i) => i.ok && i.deleted)
      const not = r.run.items.filter((i) => !i.ok)
      const said = [
        moved.length ? `${moved.length} moved to the Trash (${bytes(moved.reduce((a, i) => a + i.bytes, 0))}): restore from Files, or empty the Trash to get the space back.` : '',
        deleted.length ? `${deleted.length} deleted for good, ${bytes(deleted.reduce((a, i) => a + i.bytes, 0))} freed.` : ''
      ].filter(Boolean)
      setMessage(`${said.join(' ') || 'Nothing was moved or deleted.'}${not.length ? ` Not done: ${not.map((i) => `${i.name} (${i.message})`).join('; ')}` : ''}`)
    }
    await load()
  }
  /** Every entry in the Trash walked first (it can take a while; it carries on if you leave), then the review. */
  async function reviewTrash() {
    setMessage(null)
    const run = window.simpleManager.storageReviewTrash()
    started({ kind: 'trash-review', done: 0, of: 0 })
    const r = await run
    if (!r.ok) setMessage(r.message)
    else if (r.value.items === 0) setMessage(r.value.left.length ? `Nothing in the Trash can be emptied here: ${r.value.left.map(([n, why]) => `${n} (${why})`).join('; ')}. Empty it in Files.` : 'The Trash is empty.')
    else {
      setTrashReview(r.value)
      setConfirm('trash')
    }
  }
  async function emptyTrash() {
    if (!trashReview) return
    const { review, items: n } = trashReview
    setConfirm(null)
    setTrashReview(null)
    const run = window.simpleManager.storageEmptyTrash(review)
    started({ kind: 'trash-empty', done: 0, of: n })
    const r = await run
    setMessage(r.message)
    await load()
  }
  async function findDups() {
    setDups(null)
    const run = window.simpleManager.storageDuplicates()
    setS(await window.simpleManager.storageStatus())
    const r = await run
    if (r.ok) setDups(r.groups)
    else setMessage(r.message)
    setS(await window.simpleManager.storageStatus())
  }
  async function trashCopy(req: { path: string; keep: string }) {
    setBusy(true)
    const r = await window.simpleManager.storageTrashCopy(req)
    setBusy(false)
    setConfirm(null)
    if (r.ok) {
      setDups((g) => (g ?? []).map((x) => ({ ...x, files: x.files.filter((f) => f.path !== req.path) })).filter((x) => x.files.length > 1))
      setMessage(`${req.path} moved to the Trash.`)
    } else setMessage(`Not moved: ${r.message}`)
  }

  const crumbs = view && d ? ['', ...view.rel.split('/').filter(Boolean).map((_, i, a) => a.slice(0, i + 1).join('/'))] : []
  const picked = (items ?? []).filter((i) => chosen.has(i.id))
  // Caches and build folders are deleted for good (their programs make them again); the rest go to the Trash
  const deleting = picked.filter((i) => i.removal === 'delete').length
  /** Used in the last week: what programs will most likely download or build again. */
  const recent = picked.filter((i) => i.class === 'unused' && i.group !== 'Other Podman leftovers' && i.used !== null && Date.now() - i.used < 7 * 86400_000)
  const cleanLabel = deleting ? `Clean up ${picked.length}` : `Move ${picked.length} to the Trash`
  const eligible = (items ?? []).filter((i) => !i.blockedBy)
  // Recommended: Simple Manager's own leftovers, caches programs rebuild, and tools' downloads not used for 30 days.
  // What needs your review, or can't be fetched again, is never in it.
  const recommended = eligible.filter((i) => i.recommended)
  const choose = (list: CleanupItem[], on: boolean) => {
    const n = new Set(chosen)
    for (const i of list) {
      if (on) n.add(i.id)
      else n.delete(i.id)
    }
    setChosen(n)
  }
  const scanning = d?.progress?.kind === 'scan'
  const sc = !d ? null : where === 'home' ? d.scan : d.drive?.root === where ? d.drive : null
  const root = where === 'home' ? (d?.home ?? '') : where

  return (
    <>
      <PageHeader
        title="Storage & Cleanup"
        description="What uses the space and what can safely go. You choose each item. Your files go to the Trash, where you can restore them; caches and what a tool can fetch or build again are deleted."
        actions={
          <Btn onClick={() => void load()}>
            <RefreshCw className="size-3.5" />
            Check again
          </Btn>
        }
      />
      {!s && <p className="text-[13px] text-text-2">Reading drives…</p>}
      {s && 'error' in s && (
        <p role="alert" className="text-[13px]">
          Storage couldn’t be read: {s.error}
        </p>
      )}
      {message && (
        <p role="status" className="mb-3 rounded-lg border border-border bg-panel-2 px-3 py-2 text-[13px]">
          {message}
        </p>
      )}
      {d && (
        <div className="flex flex-col gap-3">
          <Card title="Drives">
            <ul aria-label="Drives" className="flex flex-col gap-2 text-[13px]">
              {d.drives.map((v) => {
                const used = v.total - v.free
                const then = d.history.length > 1 ? d.history.find((h) => h.day >= new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10))?.used[v.mount] : undefined
                return (
                  <li key={v.mount}>
                    <div className="flex justify-between gap-3">
                      <span className="font-medium">
                        {v.mount} <span className="font-normal text-text-3">{v.type}</span>
                      </span>
                      <span className="text-text-2">
                        {bytes(v.free)} free of {bytes(v.total)}
                      </span>
                    </div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-panel-2" role="meter" aria-label={`${v.mount} used`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((used / v.total) * 100)}>
                      <div className={cx('h-full rounded-full', v.free / v.total < 0.05 ? 'bg-danger' : v.free / v.total < 0.15 ? 'bg-warn' : 'bg-accent')} style={{ width: `${(used / v.total) * 100}%` }} />
                    </div>
                    {then !== undefined && then !== used && (
                      <div className="mt-0.5 text-[12.5px] text-text-3">
                        {used > then ? `${bytes(used - then)} more used` : `${bytes(then - used)} less used`} than on {d.history.find((h) => h.used[v.mount] === then)?.day}.
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
            {d.snapshots && <p className="mt-2 text-[12.5px] text-text-3">This system keeps snapshots (/.snapshots): space they hold isn’t measured here.</p>}
          </Card>

          <Card
            title="What uses the space"
            actions={
              <span className="flex items-center gap-2">
                {d.cleanupHere && d.drives.length > 0 && (
                  <select
                    className="rounded-md border border-border bg-panel px-1.5 py-0.5 text-[12.5px]"
                    aria-label="Show"
                    value={where}
                    disabled={scanning}
                    onChange={(e) => void show(e.target.value)}
                  >
                    <option value="home">Your home folder</option>
                    {d.drives.map((v) => (
                      <option key={v.mount} value={v.mount}>
                        The drive at {v.mount}
                      </option>
                    ))}
                  </select>
                )}
                {scanning ? (
                <Btn size="sm" onClick={() => void window.simpleManager.storageStop()}>
                  Stop
                </Btn>
              ) : (
                <Btn size="sm" variant={sc ? 'secondary' : 'primary'} onClick={() => void scan()} disabled={!!d.progress}>
                  {sc ? 'Scan again' : 'Scan'}
                </Btn>
              )}
              </span>
            }
          >
            {scanning && (
              <p role="status" className="text-[13px] text-text-2">
                Scanning {root}: {d.progress!.done.toLocaleString()} files, {bytes(d.progress!.of)} so far…
              </p>
            )}
            {!sc && !scanning && <p className="text-[13px] text-text-2">Scan {root} to see what uses the space. It only reads: links aren’t followed, other drives mounted inside aren’t entered, and a file with several names counts once.</p>}
            {sc && view && !scanning && (
              <>
                <p className="mb-2 text-[13px]">
                  {bytes(sc.totals.alloc)} in {sc.totals.files.toLocaleString()} files, scanned {new Date(sc.at).toLocaleString()}.
                </p>
                <nav aria-label="Folder" className="mb-2 flex flex-wrap items-center gap-1 text-[13px]">
                  {crumbs.map((c, i) => (
                    <span key={c} className="flex items-center gap-1">
                      {i > 0 && <ChevronRight className="size-3.5 text-text-3" />}
                      <button className={cx('rounded px-1 hover:bg-hover', c === view.rel && 'font-semibold')} onClick={() => void open(c)} aria-current={c === view.rel ? 'location' : undefined}>
                        {c === '' ? (where === 'home' ? 'Home' : where) : c.split('/').at(-1)}
                      </button>
                    </span>
                  ))}
                </nav>
                <Treemap view={view} open={(r) => void open(r)} />
                <ul aria-label={`In ${view.path}`} className="mt-2 grid gap-x-6 text-[13px] sm:grid-cols-2">
                  {view.items.slice(0, 20).map((i) => (
                    <li key={`${i.name}-${i.rel}`} className="flex justify-between gap-3 border-b border-border py-1">
                      {i.rel !== null ? (
                        <button className="truncate text-left text-accent-ink hover:underline" onClick={() => void open(i.rel!)}>
                          {i.name}/
                        </button>
                      ) : (
                        <span className="truncate">{i.name}</span>
                      )}
                      <span className="shrink-0 text-text-2">{bytes(i.alloc)}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-[12.5px] text-text-3">
                  Sizes are space used on the drive.
                  {sc.totals.sparse > 1e6 ? ` Sparse files (disk images) say they’re ${bytes(sc.totals.sparse)} bigger than the space they use.` : ''}
                  {sc.totals.hardLinked > 1e6 ? ` ${bytes(sc.totals.hardLinked)} of further names for files already counted (hard links) isn’t counted again.` : ''}
                  {sc.skipped.mounts.length ? ` Not entered (another drive): ${sc.skipped.mounts.join(', ')}.` : ''}
                  {sc.skipped.unreadable ? ` ${sc.skipped.unreadable} items couldn’t be read.` : ''} Not measured: space shared by compression, copies that share blocks (reflinks) or snapshots.
                </p>
              </>
            )}
          </Card>

          {sc && (
            <div className="grid gap-3 lg:grid-cols-2">
              <Card title="By type">
                <ul aria-label="By type" className="text-[13px]">
                  {sc.types.map((t) => (
                    <li key={t.name} className="border-b border-border py-1">
                      <span className="flex justify-between">
                        <span>{t.name}</span>
                        <span className="text-text-2">
                          {bytes(t.size)} · {t.files.toLocaleString()} files
                        </span>
                      </span>
                      <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-panel-2" aria-hidden="true">
                        <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.max(1, (t.size / Math.max(1, sc.types[0]?.size ?? 1)) * 100)}%` }} />
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
              <LargestFiles files={sc.largest} home={root} onDone={where === 'home' ? (m) => (m && setMessage(m), m && void load()) : undefined} />
            </div>
          )}

          {d.insights.length > 0 && (
            <Card title="Worth knowing">
              <ul aria-label="Worth knowing" className="text-[13px]">
                {d.insights.map((i) => (
                  <li key={i.name} className="border-b border-border py-1.5">
                    <div className="flex justify-between">
                      <span className="font-medium">{i.name}</span>
                      <span className="text-text-2">{bytes(i.bytes)}</span>
                    </div>
                    <div className="flex items-center justify-between gap-3 text-[12.5px] text-text-3">
                      <span>
                        {i.where.join(', ')}. {i.note !== null ? `What isn’t needed is in the cleanup list. ${i.note}` : 'Remove these with the program that made them, not here.'}
                      </span>
                      {i.note !== null && (items ?? []).some((x) => x.class === 'unused') && (
                        <Btn size="sm" className="shrink-0" aria-label={`Choose what to remove: ${i.name}`} onClick={() => document.getElementById('cleanup')?.scrollIntoView({ block: 'start' })}>
                          Choose what to remove…
                        </Btn>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <div id="cleanup">
          <Card
            title="Cleanup"
            actions={
              d.cleanupHere &&
              eligible.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {recommended.length > 0 && (
                    <Btn size="sm" onClick={() => setChosen(new Set(recommended.map((i) => i.id)))}>
                      Select recommended
                    </Btn>
                  )}
                  <Btn size="sm" onClick={() => setChosen(new Set(eligible.map((i) => i.id)))}>
                    Select all
                  </Btn>
                  {picked.length > 0 && (
                    <Btn size="sm" onClick={() => setChosen(new Set())}>
                      Clear
                    </Btn>
                  )}
                  {picked.length > 0 && (
                    <Btn size="sm" variant="primary" onClick={() => setConfirm('clean')}>
                      {cleanLabel}…
                    </Btn>
                  )}
                </div>
              )
            }
          >
            {d.cleanupHere && picked.length > 0 && (
              <p role="status" className="mb-2 text-[12.5px] text-text-2">
                {picked.length} chosen, {bytes(picked.reduce((a, i) => a + i.bytes, 0))} in all.
              </p>
            )}
            {!d.cleanupHere && <p className="text-[13px] text-text-2">Cleanup suggestions are made on Linux only for now.</p>}
            {d.cleanupHere && items && items.length === 0 && <p className="text-[13px] text-text-2">{d.scan ? 'Nothing to suggest.' : 'Scan your home folder first: suggestions come from what the scan finds.'}</p>}
            {d.cleanupHere &&
              items &&
              GROUPS.map(([c, g]) => {
                const list = items.filter((i) => i.class === c && i.group === g)
                const title = g ?? CLASS[c].title
                if (!list.length) return null
                const open = list.filter((i) => !i.blockedBy)
                const all = open.length > 0 && open.every((i) => chosen.has(i.id))
                return (
                  <section key={title} aria-label={title} className="mb-3">
                    <div className="mb-1 flex items-center gap-2">
                      <input
                        type="checkbox"
                        aria-label={`Select all: ${title}`}
                        checked={all}
                        disabled={!open.length}
                        ref={(el) => {
                          if (el) el.indeterminate = !all && open.some((i) => chosen.has(i.id))
                        }}
                        onChange={() => choose(open, !all)}
                      />
                      <h3 className="flex items-center gap-2 text-[13px] font-semibold">
                        <StatusChip status={CLASS[c].status} label={title} />
                        <span className="font-normal text-text-3">{CLASS[c].note}</span>
                      </h3>
                    </div>
                    <ul className="flex flex-col divide-y divide-border text-[13px]">
                      {list.map((i) => (
                        <li key={i.id} className="py-2">
                          <label className="flex items-start gap-2">
                            <input
                              type="checkbox"
                              className="mt-1"
                              checked={chosen.has(i.id)}
                              disabled={!!i.blockedBy}
                              onChange={(e) => {
                                const n = new Set(chosen)
                                if (e.target.checked) n.add(i.id)
                                else n.delete(i.id)
                                setChosen(n)
                              }}
                            />
                            <span className="min-w-0 flex-1">
                              <span className="flex justify-between gap-3">
                                <span className="font-medium">{i.name}</span>
                                <span className="shrink-0 text-text-2">{bytes(i.bytes)}</span>
                              </span>
                              <span className="block truncate text-[12.5px] text-text-3" title={i.path}>
                                {i.path.startsWith('/podman/') ? 'In Podman' : i.path}
                              </span>
                              <span className="block text-text-2">
                                {i.found}
                                {c === 'unused' && g !== 'Container images' && ` ${g === 'Stopped containers' ? lastUsed(i.used).replace('used', 'ran').replace('Used', 'Ran') : lastUsed(i.used)}`}
                              </span>
                              {i.blockedBy && <span className="block text-[12.5px] text-warn">{i.blockedBy}</span>}
                            </span>
                          </label>
                          <Btn size="sm" variant="ghost" className="ml-4 mt-1" aria-label={`Never suggest: ${i.path}`} onClick={() => void exclude(i.path, true)}>
                            Never suggest
                          </Btn>
                          <details className="ml-6 mt-1 text-[12.5px] text-text-2">
                            <summary className="cursor-pointer text-text-3">Why, and what happens</summary>
                            <dl className="mt-1 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5">
                              <dt className="text-text-3">Why</dt>
                              <dd>{i.why}</dd>
                              <dt className="text-text-3">Speed</dt>
                              <dd>{i.performance}</dd>
                              <dt className="text-text-3">Programs</dt>
                              <dd>{i.functionality}</dd>
                              <dt className="text-text-3">Getting it back</dt>
                              <dd>{i.recovery}</dd>
                            </dl>
                          </details>
                        </li>
                      ))}
                    </ul>
                  </section>
                )
              })}
            {d.cleanupHere && <p className="text-[12.5px] text-text-3">Everything else (your documents, settings, app data, the system) is protected and never suggested.</p>}
            {d.cleanupHere && excluded.length > 0 && (
              <details className="mt-2 text-[12.5px]">
                <summary className="cursor-pointer text-text-2">Never suggested, at your request ({excluded.length})</summary>
                <ul aria-label="Never suggested" className="mt-1 divide-y divide-border">
                  {excluded.map((x) => (
                    <li key={x} className="flex items-center justify-between gap-2 py-1">
                      <span className="truncate" title={x}>{x}</span>
                      <Btn size="sm" aria-label={`Suggest again: ${x}`} onClick={() => void exclude(x, false)}>
                        Suggest again
                      </Btn>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </Card>
          </div>

          <SystemLeftovers />
          {d.cleanupHere && <UnusedRuntimes />}
          {d.cleanupHere && <Leftovers key={leftoversKey} onReview={setRemoval} />}

          {d.trash && (
            <Card
              title="Trash"
              actions={
                !!d.trash.items &&
                !d.progress?.kind.startsWith('trash') && (
                  <Btn size="sm" variant="danger" onClick={() => void reviewTrash()}>
                    Empty the Trash…
                  </Btn>
                )
              }
            >
              <p className="text-[13px]">
                {d.trash.items === null ? '' : d.trash.items === 0 ? 'The Trash in your home folder is empty.' : `${d.trash.items.toLocaleString()} ${d.trash.items === 1 ? 'item' : 'items'}. Shared data and open files can still take up space after emptying.`}
              </p>
              {d.progress?.kind === 'trash-review' && (
                <p role="status" className="mt-1 text-[12.5px] text-text-2">
                  Checking every file in the Trash: {d.progress.done.toLocaleString()} so far… It carries on if you leave this page.
                </p>
              )}
              {d.progress?.kind === 'trash-empty' && (
                <p role="status" className="mt-1 text-[12.5px] text-text-2">
                  Emptying the Trash: {d.progress.done.toLocaleString()} of {d.progress.of.toLocaleString()} items deleted… It carries on if you leave this page.
                </p>
              )}
              {d.trash.result && !d.progress?.kind.startsWith('trash') && (
                <p role="status" className="mt-1 text-[12.5px] text-text-2">
                  {d.trash.result}
                </p>
              )}
            </Card>
          )}

          {d.scan && d.cleanupHere && (
            <Card
              title="Duplicate files"
              actions={
                d.progress?.kind === 'dups' ? (
                  <Btn size="sm" onClick={() => void window.simpleManager.storageStop()}>
                    Stop
                  </Btn>
                ) : (
                  <Btn size="sm" onClick={() => void findDups()} disabled={!!d.progress}>
                    {dups ? 'Search again' : 'Find duplicates'}
                  </Btn>
                )
              }
            >
              {d.progress?.kind === 'dups' && (
                <p role="status" className="text-[13px] text-text-2">
                  Comparing {d.progress.done.toLocaleString()} of {d.progress.of.toLocaleString()} files…
                </p>
              )}
              {!dups && d.progress?.kind !== 'dups' && <p className="text-[13px] text-text-2">Files of 1 MB and more in your own folders (not app data, virtual machines, games or development tools) with exactly the same content. Nothing is removed by itself: you choose which copy goes.</p>}
              {dups && dups.length === 0 && <p className="text-[13px] text-text-2">No duplicates found.</p>}
              {dups && dups.length > 0 && (
                <ul aria-label="Duplicate files" className="flex flex-col divide-y divide-border text-[13px]">
                  {dups.slice(0, 50).map((g) => (
                    <li key={g.files[0].path} className="py-2">
                      <div className="font-medium">
                        {g.files.length} copies of {bytes(g.size)}
                      </div>
                      <ul>
                        {g.files.map((f, k) => (
                          <li key={f.path} className="flex items-center justify-between gap-3 py-0.5">
                            <span className="truncate" title={f.path}>
                              {f.path.slice(d.home.length + 1)} <span className="text-text-3">changed {day(f.mtime)}</span>
                            </span>
                            <Btn size="sm" onClick={() => setConfirm({ path: f.path, keep: g.files[k === 0 ? 1 : 0].path })}>
                              Move to the Trash…
                            </Btn>
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}

          {d.runs.length > 0 && (
            <Card title="Cleanup history">
              <ul aria-label="Cleanup history" className="text-[13px]">
                {d.runs.map((r) => (
                  <li key={r.at} className="border-b border-border py-1">
                    {new Date(r.at).toLocaleString()}: {runSummary(r)}
                    <span className="text-text-3"> ({r.items.map((i) => i.name).join(', ')})</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}

      {removal && <RemovalDialog plan={removal} onClose={() => setRemoval(null)} onRemoved={() => setLeftoversKey((k) => k + 1)} onReplan={setRemoval} />}
      <Modal
        open={confirm === 'clean'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`${cleanLabel}?`}
        description={
          deleting === picked.length
            ? 'They’re deleted for good, not moved to the Trash. “Why, and what happens” on each says how to get it back. Each is checked again just before.'
            : deleting
              ? 'Those marked “deleted” go for good; “Why, and what happens” on each says how to get it back. The rest go to the Trash, where you can restore them until it’s emptied. Each is checked again just before.'
              : 'Each is checked again just before it’s moved. You can restore them from the Trash in Files until it’s emptied; the space comes back then.'
        }
        footer={
          <>
            {busy && d?.progress?.kind === 'clean' && (
              <span role="status" className="mr-auto min-w-0 truncate text-[12.5px] text-text-2">
                {d.progress.done + 1} of {d.progress.of}
                {d.progress.name ? `: ${d.progress.name}` : ''}
              </span>
            )}
            {busy ? (
              <Btn onClick={() => void window.simpleManager.storageCleanStop()}>Stop</Btn>
            ) : (
              <Btn onClick={() => setConfirm(null)}>Cancel</Btn>
            )}
            <Btn variant="primary" onClick={() => void clean()} disabled={busy}>
              {busy ? 'Working…' : deleting ? 'Clean up' : 'Move to the Trash'}
            </Btn>
          </>
        }
      >
        {recent.length > 0 && !busy && (
          <div role="note" aria-label="Used in the last week" className="mb-2 flex items-center justify-between gap-3 rounded-lg border border-border bg-panel-2 px-3 py-2 text-[13px]">
            <span>
              {recent.length === 1 ? 'One of these was' : `${recent.length} of these were`} used in the last week ({bytes(recent.reduce((a, i) => a + i.bytes, 0))}). Your programs will probably download or build {recent.length === 1 ? 'it' : 'them'} again soon, so little space stays free.
            </span>
            {recent.length < picked.length && (
              <Btn size="sm" className="shrink-0" onClick={() => choose(recent, false)}>
                Leave {recent.length === 1 ? 'it' : 'them'} out
              </Btn>
            )}
          </div>
        )}
        <ul className="text-[13px]" aria-label="Chosen">
          {picked.map((i) => (
            <li key={i.id} className="flex justify-between gap-3 border-b border-border py-1">
              <span className="min-w-0 truncate">{i.name}</span>
              <span className="shrink-0 text-text-2">
                {bytes(i.bytes)} · {i.removal === 'delete' ? 'deleted' : 'to the Trash'}
              </span>
            </li>
          ))}
        </ul>
      </Modal>
      <Modal
        open={confirm === 'trash'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Empty the Trash?"
        description={trashReview ? `${trashReview.items.toLocaleString()} ${trashReview.items === 1 ? 'item' : 'items'}, ${bytes(trashReview.bytes)}, deleted for good: they can’t be restored afterwards. One added or changed from now on stays in the Trash.` : ''}
        footer={
          <>
            <Btn onClick={() => setConfirm(null)}>Cancel</Btn>
            <Btn variant="danger" onClick={() => void emptyTrash()} disabled={busy}>
              Empty the Trash
            </Btn>
          </>
        }
      >
        {trashReview && trashReview.left.length > 0 && (
          <>
            <p className="text-[13px]">These stay in the Trash (empty them in Files if you want them gone):</p>
            <ul className="mt-1 list-disc pl-5 text-[12.5px] text-text-2">
              {trashReview.left.map(([n, why]) => (
                <li key={n}>
                  {n}: {why}
                </li>
              ))}
            </ul>
          </>
        )}
      </Modal>
      <Modal
        open={typeof confirm === 'object' && confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Move this copy to the Trash?"
        description="Both are compared byte for byte first; if they differ now, nothing is moved."
        footer={
          <>
            <Btn onClick={() => setConfirm(null)}>Cancel</Btn>
            <Btn variant="primary" onClick={() => typeof confirm === 'object' && confirm && void trashCopy(confirm)} disabled={busy}>
              Move to the Trash
            </Btn>
          </>
        }
      >
        {typeof confirm === 'object' && confirm && (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-[13px]">
            <dt className="text-text-3">Moved</dt>
            <dd className="break-all">{confirm.path}</dd>
            <dt className="text-text-3">Kept</dt>
            <dd className="break-all">{confirm.keep}</dd>
          </dl>
        )}
      </Modal>
    </>
  )
}
