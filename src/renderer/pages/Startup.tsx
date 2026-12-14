// Startup & Services (spec §21): what starts at sign-in and at start-up, what each is for and whether turning it off is
// appropriate. Only login apps and your own services can be turned off here, after a review; each is restored from
// Changes made here. System services are review-only.
import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { LoginApp, StartupStatus, StartupVerdict, UnitInfo, SecurityChange } from '../../shared/ipc-types'
import { Btn, Card, Modal, PageHeader, StatusChip, cx } from '../ui'
import { bytes } from './format'
import { useChanges } from './changes'

type Data = StartupStatus & { changes: SecurityChange[] }
const VERDICT: Record<StartupVerdict, { status: 'healthy' | 'protected' | 'unknown'; label: string }> = {
  'can-turn-off': { status: 'healthy', label: 'Can be turned off' },
  protected: { status: 'protected', label: 'Keep on' },
  review: { status: 'unknown', label: 'Review only' }
}
const when = (ms: number | null) => (ms ? new Date(ms).toLocaleString() : '—')

function Verdict({ v }: { v: StartupVerdict }) {
  return <StatusChip status={VERDICT[v].status} label={VERDICT[v].label} />
}

function Units({ list, label, onOff }: { list: UnitInfo[]; label: string; onOff?: (u: UnitInfo) => void }) {
  return (
    <ul aria-label={label} className="flex flex-col divide-y divide-border text-[13px]">
      {list.map((u) => (
        <li key={u.unit} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2">
          <div className="min-w-0 flex-1">
            <div className="font-medium">
              {u.description || u.unit} <span className="font-normal text-text-3">{u.unit}</span>
            </div>
            <div className="text-text-2">
              {u.state}, {u.trigger}
              {u.memory !== null ? ` · ${bytes(u.memory)} of memory now` : ''}
              {u.startSeconds != null ? ` · took ${u.startSeconds} s to start` : ''}
              {u.package ? ` · from ${u.package}` : ''}
            </div>
            <div className="text-[12.5px] text-text-3">{u.why}</div>
          </div>
          <Verdict v={u.verdict} />
          {onOff && u.verdict === 'can-turn-off' && !u.changedHere && (
            <Btn size="sm" onClick={() => onOff(u)}>
              Disable…
            </Btn>
          )}
        </li>
      ))}
    </ul>
  )
}

export function StartupPage() {
  const [data, setData] = useState<Data | { error: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState<{ kind: 'login'; app: LoginApp } | { kind: 'user-unit'; unit: UnitInfo } | null>(null)
  const [showSystem, setShowSystem] = useState(false)
  async function load() {
    setBusy(true)
    try {
      const s = await window.simpleManager.startupStatus()
      setData(s)
      return s
    } catch (e) {
      setData({ error: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void load(), [])
  const d = data && 'loginApps' in data ? data : null
  const { working, act, view, list } = useChanges({ changes: d?.changes ?? [], load, busy, settled: () => setReview(null) })

  return (
    <>
      <PageHeader
        title="Startup & Services"
        description="What starts when you sign in and when the computer starts, what each is for, and whether turning it off makes sense. Reading changes nothing."
        actions={
          <Btn onClick={() => void load()} disabled={busy}>
            <RefreshCw className={cx('size-3.5', busy && 'animate-spin')} />
            Check again
          </Btn>
        }
      />
      {!data && <p className="text-[13px] text-text-2">Reading what starts…</p>}
      {data && 'error' in data && (
        <p role="alert" className="text-[13px]">
          Startup items couldn’t be read: {data.error}
        </p>
      )}
      {d && (
        <>
          {view}
          {list}
          {d.unavailable && <p className="mb-3 text-[12.5px] text-text-3">{d.unavailable}</p>}
          {d.boot && <p className="mb-3 text-[13px]">The last start-up took {d.boot.replace(/s$/, ' seconds')} (systemd-analyze), from power-on to the sign-in screen, including any time spent typing a disk-encryption password.</p>}
          <div className="flex flex-col gap-3">
            {!d.unavailable && (
              <Card title="Login apps">
                {d.loginApps.length === 0 ? (
                  <p className="text-[13px] text-text-2">Nothing starts by itself when you sign in.</p>
                ) : (
                  <ul aria-label="Login apps" className="flex flex-col divide-y divide-border text-[13px]">
                    {d.loginApps.map((a) => (
                      <li key={a.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2">
                        <div className="min-w-0 flex-1">
                          <div className="font-medium">
                            {a.name} <span className="font-normal text-text-3">{a.on ? 'starts at sign-in' : 'off'}</span>
                          </div>
                          {a.comment && <div className="text-text-2">{a.comment}</div>}
                          <div className="text-[12.5px] text-text-3">
                            {a.from}. {a.why}
                          </div>
                        </div>
                        <Verdict v={a.verdict} />
                        {a.on && a.verdict === 'can-turn-off' && (
                          <Btn size="sm" onClick={() => setReview({ kind: 'login', app: a })}>
                            Turn off…
                          </Btn>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            )}
            {d.userServices && (
              <Card title="Your services">
                {d.userServices.length === 0 ? <p className="text-[13px] text-text-2">None enabled.</p> : <Units list={d.userServices} label="Your services" onOff={(u) => setReview({ kind: 'user-unit', unit: u })} />}
              </Card>
            )}
            {d.systemServices && (
              <Card
                title="System services"
                actions={
                  <Btn size="sm" onClick={() => setShowSystem(!showSystem)} aria-expanded={showSystem}>
                    {showSystem ? 'Hide' : `Show all ${d.systemServices.length}`}
                  </Btn>
                }
              >
                <p className="mb-2 text-[13px] text-text-2">
                  Review-only: changing system services needs administrator rights, and Simple Manager doesn’t change them. Services start side by side, so one taking long doesn’t mean start-up waited for it.
                </p>
                {showSystem && <Units list={d.systemServices} label="System services" />}
              </Card>
            )}
            {(d.timers.length > 0 || d.userTimers.length > 0) && (
              <Card title="Scheduled tasks">
                <table className="w-full text-[12.5px]" aria-label="Scheduled tasks">
                  <thead className="text-left text-text-3">
                    <tr>
                      <th className="py-1 font-medium">Timer</th>
                      <th className="font-medium">Runs</th>
                      <th className="font-medium">Last</th>
                      <th className="font-medium">Next</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...d.userTimers.map((t) => ({ ...t, yours: true })), ...d.timers.map((t) => ({ ...t, yours: false }))].map((t) => (
                      <tr key={`${t.yours}${t.unit}`} className="border-t border-border">
                        <td className="py-0.5">
                          {t.unit}
                          {t.yours ? <span className="text-text-3"> (yours)</span> : null}
                        </td>
                        <td>{t.activates ?? '—'}</td>
                        <td>{when(t.last)}</td>
                        <td>{when(t.next)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-2 text-[12px] text-text-3">Review-only.</p>
              </Card>
            )}
            <p className="text-[12.5px] text-text-3">Not checked: {d.notChecked.join('; ')}.</p>
          </div>
        </>
      )}
      {review && (
        <Modal
          open
          onOpenChange={(o) => !o && setReview(null)}
          title={review.kind === 'login' ? `Turn off ${review.app.name} at sign-in?` : `Disable ${review.unit.unit}?`}
          footer={
            <>
              <Btn onClick={() => setReview(null)} disabled={working}>
                Cancel
              </Btn>
              <Btn
                variant="primary"
                disabled={working}
                onClick={() =>
                  void act(window.simpleManager.startupTurnOff(review.kind === 'login' ? { kind: 'login', id: review.app.id } : { kind: 'user-unit', id: review.unit.unit }), () =>
                    review.kind === 'login' ? `${review.app.name} won’t start at your next sign-in.` : `${review.unit.unit} won’t start at your next sign-in.`
                  )
                }
              >
                {review.kind === 'login' ? 'Turn off' : 'Disable'}
              </Btn>
            </>
          }
        >
          <div className="flex flex-col gap-2 text-[13px] leading-relaxed">
            {review.kind === 'login' ? (
              <>
                <p>{review.app.why}</p>
                <p>
                  What changes: an entry with <code>Hidden=true</code> in your autostart folder ({review.app.from.startsWith('Your') ? 'your own entry, with that line added' : 'over the system’s entry, which stays as it is'}). It’s running now and stays running until you close it or sign out.
                </p>
              </>
            ) : (
              <>
                <p>{review.unit.why}</p>
                <p>
                  What changes: <code>systemctl --user disable {review.unit.unit}</code>. Its file stays; only the link that starts it at sign-in goes.
                </p>
              </>
            )}
            <p>No password is needed. Restore it any time from Changes made here.</p>
          </div>
        </Modal>
      )}
    </>
  )
}
