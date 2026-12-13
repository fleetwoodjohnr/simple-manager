// Developer tools installed with cargo (from crates.io), pipx and npm: checked and updated with each tool's own
// command, as you. Their build and install scripts run as when you install them yourself; the registry's checksum is
// the only check, so they are never updated automatically.
import os from 'node:os'
import path from 'node:path'
import type { InstalledApp, UpdateItem } from '../shared/ipc-types'
import { anyTool, run } from './exec'
import { compareVersions } from './release-meta'

export type Tool = 'cargo' | 'pipx' | 'npm'
const ORIGIN: Record<Tool, string> = { cargo: 'crates.io', pipx: 'PyPI', npm: 'npm registry' }
// Plain names only, as discovery lists them (an npm scope allowed): never an option, a path or a URL
const NAME = /^@?[A-Za-z0-9][A-Za-z0-9._-]{0,213}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,213})?$/
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/

export const newer = (a: string, b: string): boolean => {
  try {
    return compareVersions(a, b) > 0
  } catch {
    return a !== b
  }
}

/** `cargo search --limit 1 <name>`: the first line, only when it is that exact crate (`name = "1.2.3"    # …`). */
export function cargoLatest(out: string, name: string): string | null {
  const m = /^(\S+) = "([^"]+)"/.exec(out.split('\n')[0] ?? '')
  return m && m[1] === name && VERSION.test(m[2]) ? m[2] : null
}

/** `npm outdated --global --json`: {name: {current, latest}}; null when it isn't that. */
export function npmOutdated(out: string): { name: string; current: string; latest: string }[] | null {
  let v: unknown
  try {
    v = JSON.parse(out.trim() || '{}')
  } catch {
    return null
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  return Object.entries(v as Record<string, { current?: unknown; latest?: unknown }>).flatMap(([name, d]) =>
    typeof d?.current === 'string' && typeof d?.latest === 'string' && VERSION.test(d.latest) ? [{ name, current: d.current, latest: d.latest }] : []
  )
}

/** `pip list --outdated --format=json` inside a pipx venv: the main package's latest version (names compared as pip does). */
export function pipLatest(out: string, name: string): string | null {
  const norm = (s: string) => s.toLowerCase().replace(/[-_.]+/g, '-')
  try {
    const hit = (JSON.parse(out) as { name?: unknown; latest_version?: unknown }[]).find((p) => typeof p?.name === 'string' && norm(p.name) === norm(name))
    return typeof hit?.latest_version === 'string' && VERSION.test(hit.latest_version) ? hit.latest_version : null
  } catch {
    return null
  }
}

function item(tool: Tool, a: InstalledApp, latest: string, blocked: string | null): UpdateItem {
  return {
    id: `tools:${tool}:${a.nativeId}@${latest}`,
    key: `tools:${tool}:${a.nativeId}`,
    source: 'tools',
    name: a.name,
    kind: 'tool',
    installed: a.version,
    available: latest,
    origin: ORIGIN[tool],
    security: 'unknown',
    restart: null,
    notes: '',
    issued: null,
    size: null,
    links: [],
    blocked,
    skipped: false,
    experimental: false
  }
}

const inHome = (p: string) => {
  const home = os.homedir()
  return p === home || p.startsWith(home + path.sep)
}

export async function check(apps: InstalledApp[]): Promise<{ items: UpdateItem[]; problems: string[] }> {
  const items: UpdateItem[] = []
  const problems: string[] = []
  const of = (t: Tool) => apps.filter((a) => a.source === t && NAME.test(a.nativeId) && a.version)
  const cargo = anyTool('cargo')
  for (const a of cargo ? of('cargo') : []) {
    const r = await run(cargo!.path, ['search', '--limit', '1', '--', a.nativeId], { timeoutMs: 60_000 })
    const latest = r.code === 0 ? cargoLatest(r.stdout, a.nativeId) : null
    if (!latest) problems.push(`${a.name} (cargo): crates.io didn’t give its latest version.`)
    else if (newer(latest, a.version!)) items.push(item('cargo', a, latest, null))
  }
  const pipx = anyTool('pipx')
  for (const a of pipx ? of('pipx') : []) {
    const r = await run(pipx!.path, ['runpip', a.nativeId, 'list', '--outdated', '--format=json'], { timeoutMs: 120_000 })
    if (r.code !== 0) problems.push(`${a.name} (pipx): ${(r.stderr || r.stdout).trim().split('\n').pop() ?? 'pip failed'}`)
    const latest = r.code === 0 ? pipLatest(r.stdout, a.nativeId) : null
    if (latest && newer(latest, a.version!)) items.push(item('pipx', a, latest, null))
  }
  const npm = anyTool('npm')
  if (npm && of('npm').length) {
    const prefix = (await run(npm.path, ['config', 'get', 'prefix'])).stdout.trim()
    const r = await run(npm.path, ['outdated', '--global', '--json'], { timeoutMs: 120_000 }) // exits 1 when anything is
    const outdated = npmOutdated(r.stdout)
    if (!outdated) problems.push(`npm tools: ${(r.stderr || r.stdout).trim().split('\n').pop() ?? 'npm failed'}`)
    for (const o of outdated ?? []) {
      const a = of('npm').find((x) => x.nativeId === o.name)
      if (a && newer(o.latest, o.current))
        items.push(item('npm', a, o.latest, prefix && inHome(prefix) ? null : `It is installed for everyone (in ${prefix || 'an unknown folder'}). Simple Manager only updates npm tools installed in your home folder.`))
    }
  }
  return { items, problems }
}

/** The one command for each update: exactly the reviewed version, except pipx, which can only upgrade to the newest. */
export function command(i: UpdateItem): { tool: string; args: string[] } | string {
  const [, t, name] = i.key.split(':') as [string, Tool, string]
  const tool = anyTool(t)
  if (!tool) return `${t} isn’t installed.`
  if (!NAME.test(name) || !i.available || !VERSION.test(i.available)) return 'Its name or version can’t be passed safely.'
  if (t === 'cargo') return { tool: tool.path, args: ['install', '--version', i.available, '--', name] }
  if (t === 'npm') return { tool: tool.path, args: ['install', '--global', '--', `${name}@${i.available}`] }
  return { tool: tool.path, args: ['upgrade', '--', name] }
}
