// Firewall reads beyond detection: firewalld through the sidecar, nftables through the administrator helper.
import type { Checked, FirewallDetails, FirewallZone, NftState } from '../shared/ipc-types'
import * as activity from './activity'
import { runHelper } from './helper'
import { detect } from './platform/detect'
import { call } from './sidecar'

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** The sidecar's answer, checked field by field (it relays what firewalld said). */
export function toFirewallDetails(raw: unknown): FirewallDetails {
  const r = (raw ?? {}) as Record<string, unknown>
  const zones: Record<string, FirewallZone> = {}
  for (const [name, z] of Object.entries((r.zones ?? {}) as Record<string, Record<string, unknown>>)) {
    zones[name] = {
      interfaces: strs(z?.interfaces),
      sources: strs(z?.sources),
      target: typeof z?.target === 'string' ? z.target : null,
      services: strs(z?.services),
      ports: strs(z?.ports),
      protocols: strs(z?.protocols),
      sourcePorts: strs(z?.source_ports),
      forwardPorts: strs(z?.forward_ports),
      richRules: typeof z?.rich_rules === 'number' ? z.rich_rules : 0
    }
  }
  return { defaultZone: typeof r.default_zone === 'string' ? r.default_zone : '', panicMode: r.panic_mode === true, zones }
}

export async function details(): Promise<Checked<FirewallDetails> | null> {
  const info = await detect()
  if (info.firewall.backend !== 'firewalld' || info.firewall.running !== true) return null
  try {
    return { ok: true, value: toFirewallDetails(await call('firewall.summary')) }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}

export function toNftState(o: Record<string, unknown>): NftState {
  const chains = Array.isArray(o.input_chains) ? (o.input_chains as Record<string, unknown>[]) : []
  return {
    installed: o.installed === true,
    ...(typeof o.error === 'string' ? { error: o.error } : {}),
    ...(typeof o.tables === 'number' ? { tables: o.tables } : {}),
    legacyIptables: o.legacy_iptables === true,
    inputChains: chains.map((c) => ({ family: String(c?.family ?? ''), table: String(c?.table ?? ''), name: String(c?.name ?? ''), policy: String(c?.policy ?? '') }))
  }
}

export async function checkNft(): Promise<Checked<NftState>> {
  const info = await detect()
  if (info.firewall.backend !== 'nftables') return { ok: false, message: 'This computer does not use nftables directly.' }
  if (!info.install.privileged) return { ok: false, message: info.install.reason }
  const r = await runHelper('nft-state')
  if (!r.ok) {
    activity.record('firewall', 'Check nftables with administrator rights', r.cancelled ? 'cancelled' : 'failed', r.message)
    return { ok: false, message: r.message }
  }
  const state = toNftState(r.value)
  activity.record('firewall', 'Checked nftables with administrator rights', 'ok', state.error ?? `${state.tables ?? 0} tables, ${state.inputChains?.length ?? 0} input chains`)
  return { ok: true, value: state }
}
