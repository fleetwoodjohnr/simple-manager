import { useEffect, useMemo, useState } from 'react'
import { Download } from 'lucide-react'
import type { ActivityEntry, Outcome } from '../../shared/ipc-types'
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

  useEffect(() => {
    void window.simpleManager.activityList().then(setEntries)
  }, [])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (entries ?? []).filter((e) => (filter === 'all' || e.outcome === filter) && (!q || `${e.module} ${e.action} ${e.detail ?? ''}`.toLowerCase().includes(q)))
  }, [entries, query, filter])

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
      </div>
      <Card>
        {entries === null ? (
          <p className="text-[13px] text-text-3">Loading…</p>
        ) : shown.length === 0 ? (
          <p className="text-[13px] text-text-3">{entries.length ? 'Nothing matches.' : 'Nothing has happened yet.'}</p>
        ) : (
          <table className="w-full text-left text-[13px]">
            <thead className="text-[12px] text-text-3">
              <tr>
                <th className="pb-2 font-medium">When</th>
                <th className="pb-2 font-medium">Area</th>
                <th className="pb-2 font-medium">What happened</th>
                <th className="pb-2 font-medium">Result</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((e) => (
                <tr key={e.id} className="border-t border-border align-top">
                  <td className="whitespace-nowrap py-2 pr-4 text-text-2 tabular-nums">{new Date(e.time).toLocaleString()}</td>
                  <td className="py-2 pr-4 capitalize text-text-2">{e.module}</td>
                  <td className="py-2 pr-4">
                    {e.action}
                    {e.detail && <div className="mt-0.5 whitespace-pre-wrap text-[12px] text-text-3 select-text">{e.detail}</div>}
                  </td>
                  <td className={cx('py-2 font-medium', OUTCOME[e.outcome].cls)}>{OUTCOME[e.outcome].label}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  )
}
