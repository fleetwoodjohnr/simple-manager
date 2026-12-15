// Security Center → VPN: the VPNs on this computer, and what commonly breaks the internet or name lookups around them.
import { useEffect, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import type { Checked, LookupResult, VpnRequest, VpnStatus } from '../../shared/ipc-types'
import { Btn, Card, Modal, PageHeader, StatusChip, cx } from '../ui'

export function VpnPage() {
  const [vpn, setVpn] = useState<Checked<VpnStatus> | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null)
  const [test, setTest] = useState<LookupResult | null>(null)
  const [confirm, setConfirm] = useState<'restore' | 'signout' | null>(null)

  const load = async () => setVpn(await window.simpleManager.vpnStatus().catch((e: Error) => ({ ok: false as const, message: e.message })))
  useEffect(() => void load(), [])

  const lookup = async () => {
    const r = await window.simpleManager.vpnLookup()
    if (r.ok) setTest(r.value)
    else setSaid({ ok: false, text: r.message })
  }
  /** One action: what it says while working, then the page read again (and lookups tested after a restore). */
  const run = async (working: string, what: () => Promise<{ ok: boolean; text: string } | void>) => {
    setBusy(working)
    setSaid(null)
    setTest(null)
    try {
      const r = await what()
      if (r) setSaid(r)
    } catch (e) {
      setSaid({ ok: false, text: (e as Error).message })
    }
    setConfirm(null)
    await load()
    setBusy(null)
  }
  const act = (working: string, request: VpnRequest) =>
    run(working, async () => {
      const r = await window.simpleManager.vpnAct(request)
      if (r.ok && request.do === 'restore') await lookup()
      return { ok: r.ok, text: r.ok ? r.value : r.message }
    })
  const balanced = () =>
    run('Changing the DNS level…', async () => {
      const r = await window.simpleManager.hardeningSet({ what: 'dns', level: 'balanced' })
      return r.ok ? { ok: true, text: 'The DNS level is Balanced now. It can be restored under Checks.' } : { ok: false, text: r.message }
    })

  const v = vpn?.ok ? vpn.value : null
  const protonUp = v?.connections?.some((c) => c.kind === 'proton' && c.active)
  const others = v?.connections?.filter((c) => c.kind === 'vpn' || c.kind === 'tunnel') ?? []
  const leftovers = v?.connections?.filter((c) => c.kind === 'leftover') ?? []

  return (
    <>
      <PageHeader
        title="VPN"
        description="Your VPNs, and what commonly breaks the internet or name lookups around them. Reading asks for nothing."
        actions={
          <>
            <Btn onClick={() => void run('Looking a name up…', lookup)} disabled={!!busy}>
              Test name lookups
            </Btn>
            <Btn onClick={() => void run('Checking…', async () => {})} disabled={!!busy}>
              <RefreshCw className={cx('size-3.5', busy && 'animate-spin')} />
              Check again
            </Btn>
          </>
        }
      />
      {(busy || !vpn) && (
        <p className="mb-3 flex items-center gap-2 text-[13px] text-text-2">
          <Loader2 className="size-4 animate-spin" /> {busy ?? 'Reading VPN settings…'}
        </p>
      )}
      {said && (
        <p role={said.ok ? 'status' : 'alert'} className={cx('mb-3 text-[13px]', !said.ok && 'text-[var(--st-bad)]')}>
          {said.text}
        </p>
      )}
      {test && (
        <p role="status" aria-label="Name lookup test" className={cx('mb-3 text-[13px]', !test.ok && 'text-[var(--st-bad)]')}>
          {test.ok ? `Name lookups work: ${test.name} was answered${test.interface ? ` over ${test.interface}` : ''}.` : `Name lookups are failing: ${test.message ?? `no address for ${test.name}`}`}
        </p>
      )}
      {vpn && !vpn.ok && <p className="mb-3 text-[13px] text-text-2">{vpn.message}</p>}
      {v && (
        <>
          {v.findings.map((f) => (
            <Card key={f.id} title={f.title} className="mb-3" actions={<StatusChip status={f.status} label={f.status === 'at-risk' ? 'Breaks the internet' : f.status === 'attention' ? 'Look at this' : 'Good to know'} />}>
              <p className="text-[12.5px] leading-relaxed text-text-2">{f.detail}</p>
              {f.fix === 'restore' && (
                <Btn variant="primary" className="mt-2" disabled={!!busy} onClick={() => setConfirm('restore')}>
                  Restore internet…
                </Btn>
              )}
              {f.fix === 'dns-level' && (
                <Btn className="mt-2" disabled={!!busy} onClick={() => void balanced()}>
                  Set the DNS level to Balanced
                </Btn>
              )}
            </Card>
          ))}
          {v.proton && (
            <Card title="Proton VPN" className="mb-3">
              <p className="text-[13px] font-medium">{v.proton.title}</p>
              <p className="mt-1 text-[12.5px] leading-relaxed text-text-2">
                {v.proton.detail} {v.proton.credential}
              </p>
              {v.proton.lastProblemAt && (
                <p className="mt-1 text-[12px] text-text-3">
                  Last problem in Proton’s log, {new Date(v.proton.lastProblemAt).toLocaleString()}: {v.proton.lastProblem}
                </p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <Btn variant="primary" disabled={!!busy} onClick={() => void act('Connecting Proton VPN…', { do: 'retry' })}>
                  {protonUp ? 'Reconnect' : 'Connect to the fastest server'}
                </Btn>
                {protonUp && (
                  <Btn disabled={!!busy} onClick={() => void act('Disconnecting Proton VPN…', { do: 'disconnect' })}>
                    Disconnect
                  </Btn>
                )}
                <Btn disabled={!!busy} onClick={() => void act('Opening Proton VPN…', { do: 'open' })}>
                  Open Proton VPN
                </Btn>
                <Btn variant="ghost" disabled={!!busy} onClick={() => setConfirm('signout')}>
                  Sign out…
                </Btn>
              </div>
              <p className="mt-2 text-[12px] text-text-3">Connecting, disconnecting and signing out close Proton VPN’s app and open it again: its app and command line can’t run together.</p>
            </Card>
          )}
          <Card title="Other VPNs" className="mb-3">
            {v.connections === null ? (
              <p className="text-[12.5px] text-text-2">NetworkManager’s connections couldn’t be read.</p>
            ) : others.length === 0 ? (
              <p className="text-[12.5px] text-text-2">No other VPN is set up. You can add or import one in your system’s network settings.</p>
            ) : (
              <ul aria-label="Other VPNs" className="flex flex-col gap-2 text-[12.5px]">
                {others.map((c) => (
                  <li key={c.uuid} className="flex items-center justify-between gap-3">
                    <span>
                      <b className="font-medium">{c.name}</b>
                      <span className="text-text-3">
                        {' '}
                        {c.active ? `Connected (${c.device})` : 'Not connected'}
                        {c.kind === 'tunnel' && ', run by another program'}
                      </span>
                    </span>
                    {c.kind === 'vpn' && (
                      <Btn size="sm" disabled={!!busy} aria-label={`${c.active ? 'Disconnect' : 'Connect'} “${c.name}”`} onClick={() => void act(c.active ? 'Disconnecting…' : 'Connecting…', { do: c.active ? 'down' : 'up', uuid: c.uuid })}>
                        {c.active ? 'Disconnect' : 'Connect'}
                      </Btn>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
      <Modal
        open={!!confirm}
        onOpenChange={(o) => !o && !busy && setConfirm(null)}
        title={confirm === 'signout' ? 'Sign out of Proton VPN?' : 'Restore internet?'}
        description={confirm === 'signout' ? 'You sign in again in Proton VPN afterwards' : 'Removes what Proton VPN left blocking'}
        width={520}
        footer={
          <>
            <Btn disabled={!!busy} onClick={() => setConfirm(null)}>
              Cancel
            </Btn>
            <Btn variant="primary" disabled={!!busy} onClick={() => void (confirm === 'signout' ? act('Signing out…', { do: 'signout' }) : act('Removing…', { do: 'restore' }))}>
              {confirm === 'signout' ? 'Sign out' : 'Remove them'}
            </Btn>
          </>
        }
      >
        {confirm === 'signout' ? (
          <p className="text-[12.5px] leading-relaxed text-text-2">Proton’s own sign-out: it disconnects and removes the stored sign-in. This helps when Proton reports an expired or invalid login.</p>
        ) : (
          <>
            <ul aria-label="What is removed" className="mb-2 list-disc pl-5 text-[12.5px]">
              {leftovers.map((c) => (
                <li key={c.uuid}>{c.name}</li>
              ))}
            </ul>
            <p className="text-[12.5px] leading-relaxed text-text-2">Traffic then goes out without the VPN. If the tunnel dropped by itself, Proton’s kill switch is blocking on purpose until it reconnects; connecting again is the other way out. Proton VPN makes these connections again when it next needs them.</p>
          </>
        )}
      </Modal>
    </>
  )
}
