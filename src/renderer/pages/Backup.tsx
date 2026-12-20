// Backup & Recovery (spec §25): which snapshot or backup tools are set up and how recent, as far as an ordinary user can
// read it, restore points (snapper, through the administrator helper), and every change made from Simple Manager that
// can be undone. Nothing here restores a snapshot.
import { useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import type { BackupStatus, SecurityChange, Status } from '../../shared/ipc-types'
import { Btn, Card, PageHeader, StatusChip, cx } from '../ui'
import { useChanges } from './changes'
import { RestorePoints } from './RestorePoints'

const SAYS: Record<BackupStatus['protection'], { status: Status; label: string; text: string }> = {
  recent: { status: 'protected', label: 'Protected', text: 'A snapshot or backup was made in the last two weeks.' },
  old: { status: 'attention', label: 'Out of date', text: 'The last snapshot or backup is more than two weeks old.' },
  none: { status: 'at-risk', label: 'Nothing set up', text: 'No snapshot or backup tool is set up that Simple Manager can see. If this disk fails, or an update goes wrong, there is nothing to go back to.' },
  unknown: { status: 'unknown', label: 'Can’t tell', text: 'A tool is set up, but how recent its last snapshot is couldn’t be read.' }
}

export function BackupPage() {
  const [status, setStatus] = useState<BackupStatus | { error: string } | null>(null)
  const [changes, setChanges] = useState<SecurityChange[]>([])
  const [busy, setBusy] = useState(false)
  async function load(): Promise<{ changes: SecurityChange[] } | undefined> {
    try {
      const list = await window.simpleManager.changesList()
      setChanges(list)
      return { changes: list }
    } catch {
      return undefined
    }
  }
  async function check() {
    setBusy(true)
    try {
      setStatus(await window.simpleManager.backupStatus())
    } catch (e) {
      setStatus({ error: (e as Error).message })
    }
    await load()
    setBusy(false)
  }
  useEffect(() => {
    void check()
  }, [])
  const ch = useChanges({ changes, load, busy })
  const s = status && !('error' in status) ? status : null
  const says = s && SAYS[s.protection]
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Backup & Recovery"
        description="Whether you can go back if something goes wrong: snapshots and backups that are set up, and the changes made from here that can be undone."
        actions={
          <Btn onClick={() => void check()} disabled={busy}>
            <RefreshCw className={cx('size-3.5', busy && 'animate-spin')} aria-hidden="true" /> Check again
          </Btn>
        }
      />
      {!status && (
        <p className="flex items-center gap-2 text-[13px] text-text-2">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" /> Looking for snapshot and backup tools…
        </p>
      )}
      {status && 'error' in status && <p role="alert" className="text-[13px]">{status.error}</p>}
      {ch.view}
      {s && says && (
        <>
          <Card title="Protection" actions={<StatusChip status={says.status} label={says.label} />}>
            <p className="text-[13px] leading-relaxed text-text-2">{says.text}</p>
            {s.rootFilesystem && <p className="mt-1 text-[12px] text-text-2">Your system disk uses {s.rootFilesystem}{s.rootFilesystem === 'btrfs' ? ', which can keep snapshots cheaply.' : '.'}</p>}
          </Card>
          <Card title="Snapshot and backup tools" className="mt-3">
            {!s.tools.length && <p className="text-[13px] text-text-2">None found. Snapper (btrfs), Timeshift and Déjà Dup are the ones looked for here.</p>}
            <ul className="divide-y divide-border">
              {s.tools.map((t) => (
                <li key={t.id} className="py-2.5">
                  <p className="text-[13px] font-medium">
                    {t.name}{' '}
                    <span className="text-[12px] font-normal text-text-2">{t.state === 'configured' ? 'Set up' : t.state === 'installed' ? 'Installed, not set up' : 'Can’t tell'}{t.experimental ? ' · Experimental here' : ''}</span>
                  </p>
                  <p className="text-[12px] leading-relaxed text-text-2">{t.detail}</p>
                </li>
              ))}
            </ul>
          </Card>
          {s.rootFilesystem && <RestorePoints unavailable={s.restorePointsUnavailable} tool={s.restoreTool} />}
          <Card title="Not checked" className="mt-3">
            <ul className="list-disc space-y-1 pl-5 text-[12px] leading-relaxed text-text-2">
              {s.notChecked.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </Card>
        </>
      )}
      {status && ch.list}
      {status && !changes.length && (
        <Card title="Changes made here" className="mt-3">
          <p className="text-[13px] text-text-2">Nothing to undo. Changes made from the Security Center, Firewall, Network, Privacy and Startup pages that can be undone are listed here.</p>
        </Card>
      )}
    </div>
  )
}
