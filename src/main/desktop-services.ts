// The background services Desktop Studio runs for the desktop: the one that fetches widget data (weather, news, calendar,
// stocks), CLIVE, and the model runtime CLIVE can use. Simple Manager starts, stops and restarts them as your own user
// services; it doesn't replace them. Fixed unit names only: the page never names a unit.
import type { DesktopService } from '../shared/ipc-types'
import * as activity from './activity'
import { runTool } from './exec'

export const SERVICES = [
  { id: 'desktop-studiod', name: 'Widget data', about: 'Fetches the weather, news, calendar, stocks and system numbers the widgets show, and changes the wallpaper on schedule.' },
  { id: 'desktop-studio-clive', name: 'CLIVE', about: 'The assistant that can use your apps on request.' },
  { id: 'desktop-studio-ollama', name: 'CLIVE’s local model', about: 'Runs an AI model on this computer, if you chose one, so nothing leaves it.' }
] as const

const unit = (id: string) => `${id}.service`

/** `systemctl show` blocks for the services, as the page shows them. */
export function parseShow(text: string): Map<string, Record<string, string>> {
  const result = new Map<string, Record<string, string>>()
  for (const block of text.split(/\n\n+/)) {
    const fields: Record<string, string> = {}
    for (const line of block.split('\n')) {
      const i = line.indexOf('=')
      if (i > 0) fields[line.slice(0, i)] = line.slice(i + 1)
    }
    if (fields.Id) result.set(fields.Id, fields)
  }
  return result
}

export async function status(): Promise<DesktopService[]> {
  const r = await runTool('systemctl', ['--user', 'show', '--no-pager', '-p', 'Id,LoadState,ActiveState,SubState,UnitFileState', '--', ...SERVICES.map((s) => unit(s.id))], { timeoutMs: 8000 })
  const shown = r && r.code === 0 ? parseShow(r.stdout) : new Map()
  return SERVICES.map((s) => {
    const f = shown.get(unit(s.id))
    const installed = !!f && f.LoadState === 'loaded'
    return { id: s.id, name: s.name, about: s.about, installed, state: !f ? 'unknown' : !installed ? 'not-installed' : f.ActiveState === 'active' ? 'running' : f.ActiveState === 'failed' ? 'failed' : 'stopped', enabled: f?.UnitFileState === 'enabled' }
  })
}

export async function act(id: unknown, action: unknown): Promise<{ ok: true } | { ok: false; message: string }> {
  const s = SERVICES.find((x) => x.id === id)
  if (!s || (action !== 'start' && action !== 'stop' && action !== 'restart')) throw new Error('Invalid request')
  const label = `${action === 'start' ? 'Started' : action === 'stop' ? 'Stopped' : 'Restarted'} ${s.name}`
  const r = await runTool('systemctl', ['--user', action, '--', unit(s.id)], { timeoutMs: 30_000 })
  if (!r || r.code !== 0) {
    const message = r?.stderr.trim().split('\n')[0] || 'systemctl isn’t available.'
    activity.record('desktop', label, 'failed', message)
    return { ok: false, message }
  }
  activity.record('desktop', label, 'ok')
  return { ok: true }
}
