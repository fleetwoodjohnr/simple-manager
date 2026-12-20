// User service management. Only fixed unit names and actions cross the process boundary.
import type { DesktopService } from '../shared/ipc-types'
import * as activity from './activity'
import { runTool } from './exec'

const manager = 'simple-manager-widgets'
export const SERVICES = [
  { id: manager, name: 'Simple Manager widget data', about: 'Runs widgets and wallpaper slideshows independently after you close this window.' },
  {
    id: 'desktop-studiod',
    name: 'Widget data',
    about: 'Fetches the weather, news, calendar, stocks and system numbers the widgets show, and changes the wallpaper on schedule.'
  },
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
  const r = await runTool(
    'systemctl',
    ['--user', 'show', '--no-pager', '-p', 'Id,LoadState,ActiveState,SubState,UnitFileState', '--', ...SERVICES.map((s) => unit(s.id))],
    { timeoutMs: 8000 }
  )
  const shown = r && r.code === 0 ? parseShow(r.stdout) : new Map()
  const migration =
    shown.get(unit(manager))?.LoadState === 'loaded'
      ? await import('./widget-migration').then(async (m) => (await m.previous())?.state ?? ('available' as const)).catch(() => 'invalid' as const)
      : undefined
  const list = SERVICES.filter((s) => s.id !== manager || migration).map((s) => {
    const f = shown.get(unit(s.id))
    const installed = !!f && f.LoadState === 'loaded'
    return {
      ...(s.id === manager ? { migration } : {}),
      id: s.id,
      name: s.name,
      about: s.about,
      installed,
      state:
        !f ||
        !['loaded', 'not-found'].includes(f.LoadState) ||
        (installed && (!['active', 'inactive', 'failed'].includes(f.ActiveState) || f.UnitFileState === 'enabled-runtime'))
          ? 'unknown'
          : !installed
            ? 'not-installed'
            : f.ActiveState === 'active'
              ? 'running'
              : f.ActiveState === 'failed'
                ? 'failed'
                : 'stopped',
      enabled: f?.UnitFileState === 'enabled'
    } as DesktopService
  })
  // Stopped with an error (systemd gave up restarting it): the last lines it logged, so the page can say why
  for (const s of list.filter((x) => x.state === 'failed')) {
    const j = await runTool('journalctl', ['--user', '--no-pager', '-o', 'cat', '-n', '6', '-u', unit(s.id)], { timeoutMs: 8000 })
    s.log = j?.code === 0 ? j.stdout.split('\n').map((l) => l.trim().slice(0, 300)).filter(Boolean) : []
  }
  return list
}

let changing = false
export async function act(id: unknown, action: unknown): Promise<{ ok: true } | { ok: false; message: string }> {
  if (changing) return { ok: false, message: 'A service change is in progress.' }
  changing = true
  try {
    if (id === manager && (action === 'adopt' || action === 'restore')) {
      const label = action === 'adopt' ? 'Switched to Simple Manager widget data' : 'Restored previous widget service'
      try {
        await (await import('./widget-migration')).switchWidgets(action === 'adopt', status)
        activity.record('desktop', label, 'ok')
        return { ok: true }
      } catch (e) {
        const message = (e as Error).message
        activity.record('desktop', label, 'failed', message)
        return { ok: false, message }
      }
    }
    // Restart after it stopped with an error, whoever started it
    if (id === manager && action === 'restart' && (await status()).find((s) => s.id === manager)?.state === 'failed') return await simpleAction(id, action)
    if (id === manager) throw new Error('Invalid request')
    if (id === 'desktop-studiod' && (action === 'start' || action === 'restart')) {
      const current = (await status()).find((s) => s.id === manager)
      if (current && (current.migration !== 'available' || current.enabled || current.state === 'running'))
        return { ok: false, message: 'Restore the previous widget service first.' }
    }
    return await simpleAction(id, action)
  } finally {
    changing = false
  }
}

async function simpleAction(id: unknown, action: unknown): Promise<{ ok: true } | { ok: false; message: string }> {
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
