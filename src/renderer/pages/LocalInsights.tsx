import { useState } from 'react'
import { Cpu, Monitor, ShieldCheck, HardDrive } from 'lucide-react'
import type { Checked, LocalInsight } from '../../shared/ipc-types'
import { go } from '../app/store'
import { Btn, Card } from '../ui'

const tools = [
  ['system', 'System information', Cpu],
  ['desktop', 'Check widget displays', Monitor],
  ['health', 'Review last checkup', ShieldCheck],
  ['cleanup', 'Explain cleanup risks', HardDrive]
] as const

function Report({ value: v }: { value: LocalInsight }) {
  if (v.kind === 'system') return <p>{v.platform} · {v.architecture} · {v.processors ? v.processors + ' logical processors' : 'Processor count unavailable'}</p>
  if (v.kind === 'desktop') return <>
    <p>{v.widgets} enabled widgets in {v.saved ? 'your saved settings' : 'the default layout'}.</p>
    <p>{v.displays === null ? 'GNOME display information is unavailable. Monitor assignments could not be checked.'
      : v.missing ? `${v.missing} assigned to disconnected displays. Choose the primary display in Widgets to keep them visible when undocked.`
      : `All explicit assignments match connected displays (${v.displays}). This checks configuration only.`}</p>
  </>
  return <>
    <p className="mb-1 text-xs text-text-2">Scan from {new Date(v.at).toLocaleString()}</p>
    {v.kind === 'health' ? <>
      <p>{v.findings} recommendations · {v.security} security findings · {v.critical} critical · {v.limitations} coverage limitations</p>
      <p>{v.critical ? 'Review critical findings in Security Center first. ' : ''}{v.fixable} fixes available for review. Check the evidence, compatibility and undo options before approval.</p>
      <Btn size="sm" onClick={() => go('checkup')}>Open System Checkup</Btn>
    </> : <>
      <p>{v.safe} app leftovers · {v.regenerable} rebuildable caches · {v.review} items for manual review · {v.blocked} blocked</p>
      <p>Rebuilding caches can slow the next launch. Review each download before moving it. Items on the same drive still use space in the Trash.</p>
      <Btn size="sm" onClick={() => go('storage')}>Open Storage &amp; Cleanup</Btn>
    </>}
  </>
}

export function LocalInsights() {
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState<Checked<LocalInsight> | null>(null)
  async function read(tool: LocalInsight['kind']) {
    setBusy(true)
    setAnswer(null)
    try {
      setAnswer(await window.simpleManager.cliveInspect(tool))
    } catch {
      setAnswer({ok:false, message:'Could not read this local report.'})
    } finally {
      setBusy(false)
    }
  }
  return <Card title="Local CLIVE tools" className="mb-3">
    <p className="mb-3 text-xs text-text-2">Read-only reports run inside Simple Manager. No model is required. Reports stay out of the Desktop Studio chat.</p>
    <div className="flex flex-wrap gap-2">
      {tools.map(([key, label, Icon]) => <Btn key={key} size="sm" disabled={busy} onClick={() => void read(key)}>
        <Icon size={14} aria-hidden="true" /> {label}
      </Btn>)}
    </div>
    <div role="status" aria-label="Local report" className="space-y-2 text-[13px] leading-relaxed">
      {(answer || busy) && <div className="mt-3 space-y-2 rounded-lg bg-panel-2 p-3">
        {busy ? 'Reading…' : answer?.ok ? <Report value={answer.value} /> : answer?.message}
      </div>}
    </div>
  </Card>
}
