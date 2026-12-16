// CISA's catalog of known exploited vulnerabilities (spec §13): downloaded only when you ask, and matched here against
// the CVEs that the security advisories of waiting updates name. Fetching it sends nothing about this computer; the
// inventory never leaves it.
import type { Checked, KevStatus, UpdateItem, Vulnerability } from '../shared/ipc-types'
import { get } from './custom'
import { packageDb, runTool } from './exec'
import { atomicWrite, readJson, userFile } from './store'

const URL = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json'
const FILE = () => userFile('kev.json')
const CVE = /^CVE-\d{4}-\d{4,7}$/
const LIMIT = 32 * 1024 * 1024

export interface Catalog extends KevStatus {
  entries: Record<string, { name: string; added: string }>
}

/** The catalog as CISA publishes it, kept to what's matched and shown; null when it doesn't look like the catalog. */
export function toCatalog(raw: unknown, fetchedAt: number): Catalog | null {
  const r = raw as { catalogVersion?: unknown; dateReleased?: unknown; vulnerabilities?: unknown }
  if (!r || typeof r.catalogVersion !== 'string' || !/^[\d.]{1,20}$/.test(r.catalogVersion) || typeof r.dateReleased !== 'string' || Number.isNaN(Date.parse(r.dateReleased))) return null
  if (!Array.isArray(r.vulnerabilities) || r.vulnerabilities.length < 100) return null
  const entries: Catalog['entries'] = {}
  for (const v of r.vulnerabilities as Record<string, unknown>[]) {
    if (v && typeof v.cveID === 'string' && CVE.test(v.cveID)) entries[v.cveID] = { name: typeof v.vulnerabilityName === 'string' ? v.vulnerabilityName.slice(0, 200) : '', added: typeof v.dateAdded === 'string' ? v.dateAdded.slice(0, 10) : '' }
  }
  return { version: r.catalogVersion, released: new Date(r.dateReleased).toISOString(), fetchedAt, entries }
}

const CVE_IN = /CVE-\d{4}-\d{4,7}/g

/** The waiting updates whose advisory or links name CVEs, with CISA's flag where its list is here. Only what the
 * update metadata says: an old version number alone is never taken as a vulnerability. */
export function vulnerable(items: UpdateItem[], catalog: Catalog | null): Vulnerability[] {
  return items
    .filter((i) => !i.skipped)
    .map((i) => {
      const cves = [...new Set([...i.links, i.notes].flatMap((t) => t.match(CVE_IN) ?? []))].sort()
      return { name: i.name, installed: i.installed, fixed: i.available, source: i.source, cves, exploited: catalog ? cves.filter((c) => catalog.entries[c]) : [], links: i.links.filter((l) => /CVE-\d{4}-\d{4,7}|advisor|errata|security/i.test(l)).slice(0, 6) }
    })
    .filter((v) => v.cves.length)
    .sort((a, b) => b.exploited.length - a.exploited.length || b.cves.length - a.cves.length || a.name.localeCompare(b.name))
}

export async function cached(): Promise<Catalog | null> {
  const c = await readJson<Catalog | null>(FILE(), null)
  return c && typeof c.version === 'string' && typeof c.released === 'string' && typeof c.fetchedAt === 'number' && c.entries && typeof c.entries === 'object' ? c : null
}

export async function download(): Promise<Checked<KevStatus>> {
  try {
    const r = await get(URL)
    if (!r.ok || !r.body) return { ok: false, message: `cisa.gov answered ${r.status}.` }
    const parts: Buffer[] = []
    let n = 0
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
      if ((n += chunk.length) > LIMIT) return { ok: false, message: 'CISA’s list was far bigger than expected, so it wasn’t kept.' }
      parts.push(Buffer.from(chunk))
    }
    const c = toCatalog(JSON.parse(Buffer.concat(parts).toString('utf8')), Date.now())
    if (!c) return { ok: false, message: 'What cisa.gov sent doesn’t look like its list of exploited vulnerabilities, so it wasn’t kept.' }
    await atomicWrite(FILE(), JSON.stringify(c))
    return { ok: true, value: { version: c.version, released: c.released, fetchedAt: c.fetchedAt } }
  } catch (e) {
    return { ok: false, message: `CISA’s list couldn’t be downloaded: ${(e as Error).message}` }
  }
}

export interface Advisory {
  id: string
  title: string
  cves: string[]
}

/** dnf5's advisories as JSON. Fedora names CVEs in its Bugzilla references' titles, not as CVE references. */
export function toAdvisories(json: string): Advisory[] | null {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return null
  }
  if (!Array.isArray(raw)) return null
  return raw
    .filter((a) => a && typeof a.Name === 'string')
    .map((a) => ({
      id: String(a.Name).slice(0, 64),
      title: typeof a.Title === 'string' ? a.Title.slice(0, 200) : '',
      cves: [...new Set((Array.isArray(a.references) ? a.references : []).flatMap((r: Record<string, unknown>) => `${r?.Title ?? ''} ${r?.Id ?? ''}`.match(/CVE-\d{4}-\d{4,7}/g) ?? []))] as string[]
    }))
}

/** The security advisories for updates waiting now, from dnf5's cached lists (no download, no password); null where
 * dnf5 isn't there or couldn't say. */
export async function waiting(): Promise<Advisory[] | null> {
  const r = await packageDb(() => runTool('dnf5', ['-C', '-q', 'advisory', 'info', '--json', '--security', '--updates'], { timeoutMs: 60_000 }))
  return r?.code === 0 ? toAdvisories(r.stdout) : null
}
