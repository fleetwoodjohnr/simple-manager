import { useEffect, useMemo, useState } from 'react'
import { Download } from 'lucide-react'
import type { ActivityEntry, Outcome, SecurityChange } from '../../shared/ipc-types'
import { Btn, Card, Menu, MenuContent, MenuItem, MenuTrigger, PageHeader, Segmented, cx, inputCls } from '../ui'

const OUTCOME: Record<Outcome, { label: string; cls: string }> = {
  ok: { label: 'Done', cls: 'text-[var(--st-good)]' },
  failed: { label: 'Failed', cls: 'text-[var(--st-bad)]' },
  cancelled: { label: 'Cancelled', cls: 'text-text-3' },
  info: { label: 'Note', cls: 'text-text-3' }
}

export function ActivityPage() {
  const [entries, setEntries] = useState<ActivityEntry[] | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | Outcome>('all')
  const [exported, setExported] = useState<string | null>(null)
  const [area, setArea] = useState('')
  const [changes, setChanges] = useState<SecurityChange[]>([])
  const [said, setSaid] = useState<string | null>(null)

  const load = () => Promise.all([window.simpleManager.activityList().then(setEntries), window.simpleManager.changesList().then(setChanges)])
  useEffect(() => void load(), [])

  const areas = useMemo(() => [...new Set((entries ?? []).map((e) => e.module))].sort(), [entries])
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (entries ?? []).filter((e) => (filter === 'all' || e.outcome === filter) && (!area || e.module === area) && (!q || `${e.module} ${e.action} ${e.detail ?? ''}`.toLowerCase().includes(q)))
  }, [entries, query, filter, area])
  // A change that can still be undone, recorded with the same words within a few seconds of the entry
  const undoable = (e: ActivityEntry) => (e.outcome === 'ok' || e.outcome === 'info' ? changes.find((c) => c.label === e.action && Math.abs(c.at - e.time) < 10_000) : undefined)
  const undo = async (c: SecurityChange) => {
    const r = await window.simpleManager.undoChange(c.id)
    setSaid(r.ok ? `Undone: ${c.label}.` : `Not undone: ${r.message}`)
    await load()
  }
  const days = useMemo(() => {
    const out: [string, ActivityEntry[]][] = []
    for (const e of shown) {
      const day = new Date(e.time).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
      if (out.at(-1)?.[0] === day) out.at(-1)![1].push(e)
      else out.push([day, [e]])
    }
    return out
  }, [shown])

  const exportAs = async (format: 'json' | 'csv') => {
    const p = await window.simpleManager.activityExport(format)
    if (p) setExported(p)
  }

  return (
    <>
      <PageHeader
        title="Activity & History"
        description="Everything Simple Manager has done on this computer, newest first. Passwords, keys and tokens are removed before anything is written here."
        actions={
          <Menu>
            <MenuTrigger asChild>
              <Btn>
                <Download className="size-3.5" />
                Export
              </Btn>
            </MenuTrigger>
            <MenuContent align="end">
              <MenuItem onSelect={() => void exportAs('csv')}>As CSV (spreadsheet)</MenuItem>
              <MenuItem onSelect={() => void exportAs('json')}>As JSON</MenuItem>
            </MenuContent>
          </Menu>
        }
      />
      {exported && <p className="mb-3 text-[12px] text-text-2" role="status">Saved to {exported}</p>}
      {said && <p className="mb-3 rounded-lg border border-border bg-panel-2 px-3 py-2 text-[13px]" role="status" aria-label="Result">{said}</p>}
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <input aria-label="Search activity" placeholder="Search activity" value={query} onChange={(e) => setQuery(e.target.value)} className={cx(inputCls, 'max-w-[320px]')} />
        <Segmented
          label="Show"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All' },
            { value: 'ok', label: 'Done' },
            { value: 'failed', label: 'Failed' },
            { value: 'cancelled', label: 'Cancelled' }
          ]}
        />
        {areas.length > 1 && (
          <select aria-label="Area" value={area} onChange={(e) => setArea(e.target.value)} className={cx(inputCls, 'max-w-[200px] capitalize')}>
            <option value="">Every area</option>
            {areas.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        )}
      </div>
      <Card>
        {entries === null ? (
          <p className="text-[13px] text-text-3">Loading…</p>
        ) : shown.length === 0 ? (
          <p className="text-[13px] text-text-3">{entries.length ? 'Nothing matches.' : 'Nothing has happened yet.'}</p>
        ) : (
          <ol aria-label="Timeline" className="flex flex-col gap-4">
            {days.map(([day, list]) => (
              <li key={day}>
                <h3 className="mb-1 text-[12px] font-semibold text-text-2">{day}</h3>
                <table className="w-full text-left text-[13px]">
                  <thead className="sr-only">
                    <tr>
                      <th>Time</th>
                      <th>Area</th>
                      <th>What happened</th>
                      <th>Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((e) => {
                      const c = undoable(e)
                      return (
                        <tr key={e.id} className="border-t border-border align-top">
                          <td className="w-20 whitespace-nowrap py-2 pr-4 text-text-2 tabular-nums">{new Date(e.time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</td>
                          <td className="w-28 py-2 pr-4 capitalize text-text-2">{e.module}</td>
                          <td className="py-2 pr-4">
                            {e.action}
                            {e.detail && <div className="mt-0.5 whitespace-pre-wrap text-[12px] text-text-3 select-text">{e.detail}</div>}
                            {c && (
                              <div className="mt-1 flex items-center gap-2 text-[12px] text-text-2">
                                Can be undone.
                                <Btn size="sm" aria-label={`Undo: ${c.label}`} onClick={() => void undo(c)}>
                                  Undo
                                </Btn>
                              </div>
                            )}
                          </td>
                          <td className={cx('w-24 py-2 font-medium', OUTCOME[e.outcome].cls)}>{OUTCOME[e.outcome].label}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </li>
            ))}
          </ol>
        )}
      </Card>
    </>
  )
}
