// Network & Internet → DNS (spec §15), read-only so far.
import { useEffect, useState, type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import type { Checked, DnsLink, DnsStatus } from '../../shared/ipc-types'
import { Btn, Card, PageHeader, StatusChip, cx } from '../ui'

const DOT: Record<string, [Parameters<typeof StatusChip>[0]['status'], string, string]> = {
  yes: ['protected', 'Always', 'Lookups fail rather than go out unencrypted.'],
  opportunistic: ['attention', 'When the server supports it', 'Falls back to unencrypted lookups without saying so, if the server or the network doesn’t allow encryption.'],
  no: ['at-risk', 'No', 'Anyone on the network path can see which names this computer looks up.']
}
const DNSSEC: Record<string, string> = {
  yes: 'Checked: answers that fail the check are refused.',
  'allow-downgrade': 'Checked when the server supports it; otherwise answers are taken unchecked.',
  no: 'Not checked.'
}
const MODE: Record<string, string> = {
  stub: 'Programs ask systemd-resolved (through /etc/resolv.conf), so the settings below apply to them.',
  uplink: 'Programs ask the servers below directly (/etc/resolv.conf lists them), bypassing systemd-resolved’s checks.',
  static: 'Programs use a fixed /etc/resolv.conf that systemd-resolved provides.',
  foreign: 'Programs use an /etc/resolv.conf that something other than systemd-resolved wrote, so the settings below may not apply to them.',
  missing: 'There is no /etc/resolv.conf: programs that read it can’t look names up.'
}
const TYPES: Record<string, string> = { '802-11-wireless': 'Wi-Fi', '802-3-ethernet': 'Wired', vpn: 'VPN', wireguard: 'WireGuard' }

function Item({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-text-3">{name}</dt>
      <dd className="leading-relaxed">{children}</dd>
    </>
  )
}

function Link({ l, global }: { l: DnsLink; global: NonNullable<DnsStatus['resolved']> }) {
  const dot = l.dot || global.dot
  const dnssec = l.dnssec || global.dnssec
  const [status, label, why] = DOT[dot] ?? ['unknown', dot || 'Not set', '']
  return (
    <Card title={`On ${l.name}`} className="mb-3">
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-[12.5px]">
        <Item name="Servers">
          {l.servers.length ? l.servers.map((s) => (s === l.current ? `${s} (asked now)` : s)).join(', ') : 'none of its own'}
          {!l.defaultRoute && l.domains.length > 0 && <span className="block text-text-2">Only for names under {l.domains.join(', ')}.</span>}
        </Item>
        <Item name="Encrypted (DNS over TLS)">
          <StatusChip status={status} label={label} />
          {why && <span className="mt-1 block text-text-2">{why}</span>}
        </Item>
        <Item name="DNSSEC">
          {DNSSEC[dnssec] ?? (dnssec || 'Not set')}
          {dnssec !== 'no' && <span className="block text-text-2">{l.dnssecSupported ? 'The servers in use support it.' : 'The servers in use don’t support it, so answers aren’t checked.'}</span>}
        </Item>
      </dl>
    </Card>
  )
}

export function NetworkPage() {
  const [dns, setDns] = useState<Checked<DnsStatus> | null>(null)
  const [busy, setBusy] = useState(false)
  async function load() {
    setBusy(true)
    try {
      setDns(await window.simpleManager.dnsStatus())
    } catch (e) {
      setDns({ ok: false, message: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void load(), [])
  const d = dns?.ok ? dns.value : null
  const r = d?.resolved
  return (
    <>
      <PageHeader
        title="Network & Internet"
        description="DNS: which servers this computer asks to turn names into addresses, and how those lookups are protected. Reading asks for nothing."
        actions={
          <Btn onClick={() => void load()} disabled={busy}>
            <RefreshCw className={cx('size-3.5', busy && 'animate-spin')} />
            Check again
          </Btn>
        }
      />
      {!dns && <p className="text-[13px] text-text-2">Reading DNS settings…</p>}
      {dns && !dns.ok && (
        <Card title="DNS" className="mb-3">
          <p className="text-[13px] text-text-2">{dns.message}</p>
        </Card>
      )}
      {d && (
        <>
          <Card title="DNS" className="mb-3">
            {r ? (
              <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-[12.5px]">
                <Item name="Answered by">
                  systemd-resolved. {MODE[r.mode] ?? `/etc/resolv.conf: ${r.mode || 'unknown'}.`}
                </Item>
                {r.servers.length > 0 && <Item name="For every network">{r.servers.join(', ')}</Item>}
                {r.fallback.length > 0 && <Item name="When no network has servers">{r.fallback.join(', ')}</Item>}
                <Item name="Settings from">
                  {d.dropins.length ? d.dropins.map((f) => `/etc/systemd/resolved.conf.d/${f}`).join(', ') : '/etc/systemd/resolved.conf and the defaults'}
                  {d.firewallGui?.level && (
                    <span className="block text-text-2">
                      Fedora Firewall GUI’s “{d.firewallGui.level}” DNS level{d.firewallGui.localNames ? ', with local network names on' : ''}. Simple Manager leaves its files alone; change them there.
                    </span>
                  )}
                </Item>
              </dl>
            ) : (
              <p className="text-[13px] text-text-2">systemd-resolved isn’t running, so Simple Manager can’t read how lookups are made yet.</p>
            )}
          </Card>
          {r?.links.map((l) => <Link key={l.name} l={l} global={r} />)}
          {d.connections && d.connections.length > 0 && (
            <Card title="Set for each network" className="mb-3">
              <ul aria-label="DNS set for each network" className="flex flex-col gap-2 text-[12.5px]">
                {d.connections.map((c) => (
                  <li key={c.device}>
                    <b className="font-medium">{c.name}</b> <span className="text-text-3">({TYPES[c.type] ?? c.type}, {c.device})</span>
                    <span className="block text-text-2">
                      {c.ipv4 === undefined
                        ? 'Its settings couldn’t be read.'
                        : [...c.ipv4, ...(c.ipv6 ?? [])].length
                          ? `${[...c.ipv4, ...(c.ipv6 ?? [])].map((s) => s.replace(/#(.*)$/, ' ($1)')).join('; ')}${c.ignoreAuto ? ', instead of the network’s own' : ', after the network’s own'}`
                          : 'The servers the network offers.'}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card title="Not here yet" className="mb-3">
            <p className="text-[12.5px] leading-relaxed text-text-2">
              Choosing DNS providers and protection levels, for every network or one; DNS tests, benchmarks and leak checks; VPN DNS conflicts. DNS over HTTPS isn’t offered: systemd-resolved doesn’t support it (browsers can use their own). Encrypted DNS hides the names you look up from the network you’re on, not from the DNS provider, and doesn’t make you anonymous.
            </p>
          </Card>
        </>
      )}
    </>
  )
}
