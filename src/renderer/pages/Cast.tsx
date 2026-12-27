// Casting to a TV or projector (Desktop & Customization): setting it up once, and where its buttons are. The casting
// itself is in the island and in GNOME's quick settings (packaging/gnome-extension/studio/smFeatures/cast.js).
import { useEffect, useState } from 'react'
import { Cast as CastIcon } from 'lucide-react'
import type { CastPlan, CastState, DesktopChange, DesktopOwner, DesktopSettings } from '../../shared/ipc-types'
import { Btn, Card, Modal, StatusChip, Switch } from '../ui'

export function Cast({ settings, owner, busy, change }: { settings: DesktopSettings; owner: DesktopOwner | null; busy: boolean; change: (c: DesktopChange, done?: string) => Promise<boolean> }) {
  const [state, setState] = useState<CastState | null>(null)
  const [plan, setPlan] = useState<CastPlan | null>(null)
  const [working, setWorking] = useState<'' | 'plan' | 'install'>('')
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null)
  const load = () => window.simpleManager.desktopCast().then(setState, () => undefined)
  useEffect(() => void load(), [])

  async function step(what: 'plan' | 'install', act: () => Promise<void>) {
    setWorking(what)
    setSaid(null)
    try {
      await act()
    } catch (e) {
      setSaid({ ok: false, text: (e as Error).message })
    }
    setWorking('')
  }
  const review = () =>
    step('plan', async () => {
      const r = await window.simpleManager.desktopCastPlan()
      if (r.ok) setPlan(r.value)
      else setSaid({ ok: false, text: r.message })
    })
  const install = () =>
    step('install', async () => {
      const r = await window.simpleManager.desktopCastInstall()
      setPlan(null)
      setSaid(r.ok ? { ok: true, text: 'Casting is set up.' } : { ok: false, text: r.message })
      await load()
    })

  const value = (id: string) => settings.settings.find((s) => s.id === id)?.value === true
  const island = value('top_bar.island')
  const toggle = (id: string, label: string, about: string) => (
    <div className="flex items-start justify-between gap-3 text-[13px]">
      <span className="leading-snug">
        {label} <span className="block text-[12px] text-text-3">{about}</span>
      </span>
      <Switch label={label} checked={value(id)} disabled={busy} onChange={(v) => void change({ op: 'set', id, value: v })} />
    </div>
  )
  const ready = state?.program === 'ready'
  return (
    <Card
      title="Cast to a TV or projector"
      className="mb-4"
      actions={state && <StatusChip status={ready ? 'healthy' : 'unsupported'} label={ready ? 'Set up' : 'Not set up'} />}
    >
      <div className="grid gap-4 min-[900px]:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <div className="text-[13px] leading-relaxed text-text-2">
          <p>Shows your screen on a TV or projector without a cable, and plays your sound there.</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>On the TV, open Screen Mirroring, Smart View or Wireless Display. A Chromecast only has to be on.</li>
            <li>{island ? 'Open the island, choose Cast and click the TV.' : 'Open the quick settings at the edge of your screen, choose Cast and click the TV.'}</li>
            <li>Choose what to show: a whole screen, one app’s window, or a virtual monitor, which makes the TV an extra screen.</li>
          </ol>
          <p className="mt-2 text-[12px] text-text-3">
            Works with Miracast screens (most smart TVs and wireless projectors) and with Chromecast and Google TV. Apple TV and other screens that only know AirPlay can’t be
            used: there is no program for that on Linux.
          </p>
        </div>
        <div className="flex flex-col gap-3.5">
          {toggle('cast.button', 'Cast button in quick settings', 'Beside Wi-Fi and Bluetooth')}
          {island && toggle('island.tab_cast', 'Cast in the island', 'The screens nearby, one click away')}
          {state?.program === 'old' && <p className="text-[12.5px]">Your system’s version of GNOME Network Displays is too old for this. It can still cast from its own window.</p>}
          {state?.miracast === false && (
            <p className="text-[12.5px]">The Wi-Fi in this computer can’t connect to Miracast screens directly (it has no Wi-Fi Direct, or Wi-Fi is off). A Chromecast on your network still works.</p>
          )}
          {ready && owner?.running !== 'manager' && (
            <p role="note" className="text-[12.5px] text-text-2">
              {owner?.waiting ?? 'Let Simple Manager run your desktop first, under “Widgets, tiling and effects” below.'}
            </p>
          )}
          {said && (
            <p role={said.ok ? 'status' : 'alert'} className="text-[12.5px]">
              {said.text}
            </p>
          )}
          {state?.program === 'missing' && (
            <Btn variant="primary" className="mt-auto self-start" disabled={!!working} onClick={() => void review()}>
              <CastIcon className="size-3.5" aria-hidden="true" /> {working === 'plan' ? 'Checking…' : 'Set up casting…'}
            </Btn>
          )}
        </div>
      </div>
      <Modal
        open={!!plan}
        onOpenChange={(o) => !o && !working && setPlan(null)}
        title={plan?.blocked.length ? 'Casting can’t be set up' : 'Set up casting?'}
        footer={
          <>
            <Btn disabled={!!working} onClick={() => setPlan(null)}>
              {plan?.blocked.length ? 'Close' : 'Cancel'}
            </Btn>
            {!plan?.blocked.length && (
              <Btn variant="primary" disabled={!!working} onClick={() => void install()}>
                {working === 'install' ? 'Installing…' : 'Install'}
              </Btn>
            )}
          </>
        }
      >
        {plan?.blocked.length ? (
          <ul className="list-disc space-y-1.5 pl-5 text-[13px] leading-relaxed">{plan.blocked.map((b) => <li key={b}>{b}</li>)}</ul>
        ) : (
          <div className="space-y-2 text-[13px] leading-relaxed text-text-2">
            <p>This installs GNOME Network Displays, the program that does the casting, from your system’s own repositories:</p>
            <ul className="list-disc pl-5">
              {plan?.packages.map((p) => (
                <li key={`${p.name}.${p.arch}`}>
                  {p.name} {p.version} <span className="text-text-3">{p.action === 'update' ? '(update)' : ''} {p.repo && `from ${p.repo}`}</span>
                </li>
              ))}
            </ul>
            <p>Your system may ask for your administrator password. Your firewall is loaded again, which drops rules that were only added for now and never saved.</p>
            <p>When a TV connects over your home network, your firewall may have to let that one TV in, for five minutes. You are asked for your password then.</p>
          </div>
        )}
      </Modal>
    </Card>
  )
}
