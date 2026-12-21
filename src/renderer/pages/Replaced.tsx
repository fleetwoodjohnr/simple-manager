// Settings → Apps Simple Manager replaced: Fedora Firewall GUI and Desktop Studio, while anything of theirs is left.
// Each step is a button; files go to the Trash and packages through the package manager's own review.
import { useEffect, useState } from 'react'
import type { RemovalPlan, ReplacedApps } from '../../shared/ipc-types'
import { Btn, Card, Modal, cx } from '../ui'
import { RemovalDialog } from './Applications'

export function ReplacedCard() {
  const [data, setData] = useState<ReplacedApps | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [plan, setPlan] = useState<RemovalPlan | null>(null)
  const [asking, setAsking] = useState<'studio' | 'firewall' | null>(null)

  const load = () => window.simpleManager.replacedStatus().then(setData, () => setData(null))
  useEffect(() => void load(), [])

  async function act(action: () => Promise<{ ok: true; value: unknown } | { ok: false; message: string } | { ok: boolean; message?: string }>, done: string) {
    setBusy(true)
    try {
      const r = await action()
      setResult(r.ok ? { ok: true, text: 'value' in r && typeof r.value === 'string' ? r.value : done } : { ok: false, text: ('message' in r && r.message) || 'It couldn’t be done.' })
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message })
    } finally {
      await load()
      setBusy(false)
    }
  }
  async function review(id: string) {
    setBusy(true)
    const r = await window.simpleManager.appsPlanRemoval(id).finally(() => setBusy(false))
    if (r.ok) setPlan(r.value)
    else setResult({ ok: false, text: r.message })
  }

  // kept while a result is shown, so the last removal still says it was done
  if (!data || (!data.firewallGui && !data.desktopStudio && !result)) return null
  const fw = data.firewallGui
  const ds = data.desktopStudio
  return (
    <Card title="Apps Simple Manager replaced">
      <p className="text-[12.5px] leading-relaxed text-text-2">
        Simple Manager does what these did, so what they left on this computer can go. Nothing happens until you press a button, files go to the Trash, and
        packages are removed through the same review as in Applications.
      </p>
      {result && (
        <p role="status" aria-label="Result" className={cx('mt-3 rounded-lg border border-border px-3 py-2 text-[13px]', !result.ok && 'text-danger')}>
          {result.text}
        </p>
      )}
      {fw && (
        <div className="mt-3 border-t border-border pt-3">
          <p className="text-[13px] font-medium">Fedora Firewall GUI</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-[12.5px] leading-relaxed text-text-2">
            {fw.systemSettings && <li>Its DNS protection, encryption and SSH settings are still in its own system files. Taking them over keeps them exactly as they are, under Simple Manager’s files, and removes its files (asks for your password).</li>}
            {fw.files.length > 0 && <li>Its own settings file: {fw.files.join(', ')}</li>}
            {fw.package && <li>The app itself is still installed ({fw.package.name}).</li>}
            {!fw.package && fw.helperInstalled && <li>Its administrator helper is still installed. Uninstall Fedora Firewall GUI from where you installed it.</li>}
          </ul>
          <div className="mt-2 flex flex-wrap gap-2">
            {fw.systemSettings && (
              <Btn disabled={busy} onClick={() => setAsking('firewall')}>
                Take over its settings…
              </Btn>
            )}
            {!fw.systemSettings && fw.files.length > 0 && (
              <Btn disabled={busy} onClick={() => act(() => window.simpleManager.replacedRemoveFirewallFiles(), 'Done.')}>
                Move its settings file to the Trash
              </Btn>
            )}
            {fw.package && (
              <Btn disabled={busy} onClick={() => void review(fw.package!.id)}>
                Remove the app…
              </Btn>
            )}
          </div>
        </div>
      )}
      {ds && (
        <div className="mt-3 border-t border-border pt-3">
          <p className="text-[13px] font-medium">Desktop Studio and CLIVE</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-[12.5px] leading-relaxed text-text-2">
            {(ds.files.length > 0 || ds.services.length > 0) && (
              <li>
                Its files in your home folder{ds.services.length > 0 && <> and its background services ({ds.services.join(', ')})</>}. Your widgets, profiles, to-dos, reminders and
                folder colours move into Simple Manager’s own folders first, and your desktop icons and coloured folders keep their look.
              </li>
            )}
            {ds.package && <li>The app itself ({ds.package.name}), removed through the package manager.</li>}
          </ul>
          {ds.files.length > 0 && (
            <details className="mt-1 text-[12px] text-text-3">
              <summary className="cursor-pointer">What goes to the Trash</summary>
              <ul className="mt-1 space-y-0.5 pl-4">
                {ds.files.map((f) => (
                  <li key={f} className="break-all">{f}</li>
                ))}
              </ul>
            </details>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            {(ds.files.length > 0 || ds.services.length > 0) && (
              <Btn disabled={busy} onClick={() => setAsking('studio')}>
                Remove Desktop Studio’s files…
              </Btn>
            )}
            {ds.package && (
              <Btn disabled={busy} onClick={() => void review(ds.package!.id)}>
                Remove the app…
              </Btn>
            )}
          </div>
        </div>
      )}
      <Modal
        open={!!asking}
        onOpenChange={(o) => !o && setAsking(null)}
        title={asking === 'studio' ? 'Remove Desktop Studio’s files?' : 'Take over Fedora Firewall GUI’s settings?'}
        footer={
          <>
            <Btn onClick={() => setAsking(null)}>Cancel</Btn>
            <Btn
              variant="primary"
              onClick={() => {
                const which = asking
                setAsking(null)
                if (which === 'studio') void act(() => window.simpleManager.replacedRemoveStudio(), 'Done.')
                else
                  void act(async () => {
                    const r = await window.simpleManager.hardeningAdopt()
                    if (!r.ok) return r
                    const f = await window.simpleManager.replacedRemoveFirewallFiles()
                    return f.ok ? { ok: true, value: 'Simple Manager has its settings now, unchanged, and its files are gone.' } : f
                  }, 'Done.')
              }}
            >
              {asking === 'studio' ? 'Remove' : 'Take them over'}
            </Btn>
          </>
        }
      >
        {asking === 'studio' ? (
          <ul className="list-disc space-y-1.5 pl-5 text-[13px] leading-relaxed text-text-2">
            <li>Your widgets pause for a moment while your desktop data is copied into Simple Manager’s folders, then come back.</li>
            <li>Desktop Studio’s services (widget data, CLIVE and its Ollama) are stopped and turned off, and its extension is taken off GNOME’s list.</li>
            <li>Its files, including CLIVE’s models, go to the Trash. They take up space until you empty the Trash.</li>
            <li>Its source code, if you have it, is not touched.</li>
          </ul>
        ) : (
          <p className="text-[13px] leading-relaxed text-text-2">
            Simple Manager keeps the same DNS protection, encryption and SSH settings under its own files, so nothing changes in effect. Then Fedora Firewall GUI’s system files and
            its settings file in your home folder go. Asks for your password.
          </p>
        )}
      </Modal>
      {plan && <RemovalDialog plan={plan} onClose={() => setPlan(null)} onRemoved={() => (setPlan(null), void load())} onReplan={setPlan} />}
    </Card>
  )
}
