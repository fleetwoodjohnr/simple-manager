// Network & Internet → DNS (spec §15): what's in use, and one provider for every saved network.
import { useEffect, useState, type ReactNode } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import type { Checked, DnsLink, DnsStatus } from '../../shared/ipc-types'
import { Btn, Card, Modal, PageHeader, Segmented, StatusChip, cx } from '../ui'
import { useChanges } from './changes'

const NM_ADMIN = 'Needs administrator rights: your system asks for an administrator password, unless it already lets you change network settings (Fedora lets administrators at the computer do so without one).'
const VPN = ['vpn', 'wireguard', 'tun']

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
  const [review, setReview] = useState(false)
  const [provider, setProvider] = useState('')
  const [always, setAlways] = useState<'tried' | 'always'>('tried')
  async function load() {
    setBusy(true)
    try {
      const s = await window.simpleManager.dnsStatus()
      setDns(s)
      return s.ok ? s.value : undefined
    } catch (e) {
      setDns({ ok: false, message: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void load(), [])
  const d = dns?.ok ? dns.value : null
  const r = d?.resolved
  const { working, act, view, list } = useChanges({ changes: d?.changes ?? [], load, busy, settled: () => setReview(false) })
  const chosen = d?.providers.find((p) => p.id === provider)
  const saved = d?.saved ?? []
  const names = saved.map((c) => `“${c.name}”`)
  const listed = names.length > 6 ? `${names.slice(0, 6).join(', ')} and ${names.length - 6} more` : names.join(', ')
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
          {view}
          {d.vpn && (
            <p role="note" className="mb-3 rounded-lg border border-border bg-panel-2 px-3 py-2 text-[12.5px] leading-relaxed">
              <b className="font-medium">“{d.vpn}” is answering lookups now.</b> While a VPN is connected it uses its own DNS, which keeps your lookups inside the tunnel. The DNS you choose here is used again when it disconnects. Simple Manager never changes a VPN’s connections.
            </p>
          )}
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
                  {d.level && (
                    <span className="block text-text-2">
                      {d.level.byFirewallGui ? 'Fedora Firewall GUI’s' : 'The'} “{d.level.dns}” DNS protection level{d.level.localNames ? ', with local network names on' : ''}. {d.level.byFirewallGui ? 'Take it over in the Security Center to change it here.' : 'Change it in the Security Center.'}
                    </span>
                  )}
                </Item>
              </dl>
            ) : (
              <p className="text-[13px] text-text-2">systemd-resolved isn’t running, so Simple Manager can’t read how lookups are made yet.</p>
            )}
          </Card>
          {r?.links.map((l) => <Link key={l.name} l={l} global={r} />)}
          {(saved.length > 0 || (d.connections && d.connections.length > 0)) && (
            <Card
              title="Connected now"
              className="mb-3"
              actions={
                !d.unavailable &&
                saved.length > 0 && (
                  <Btn size="sm" variant="primary" onClick={() => (setReview(true), setProvider(''), setAlways('tried'))}>
                    Choose DNS for all networks…
                  </Btn>
                )
              }
            >
              {saved.length > 0 && (
                <p className="mb-2 text-[12.5px] text-text-2">
                  A DNS choice is saved with all {saved.length === 1 ? 'your saved network' : `${saved.length} of your saved Wi-Fi and wired networks`}, so it stays when you move between them: {listed}.
                </p>
              )}
              <ul aria-label="DNS set for each network" className="flex flex-col gap-2 text-[12.5px]">
                {(d.connections ?? []).map((c) => (
                  <li key={c.device}>
                    <b className="font-medium">{c.name}</b> <span className="text-text-3">({TYPES[c.type] ?? c.type}, {c.device})</span>
                    {VPN.includes(c.type) && <span className="block text-text-2">A VPN: it sets its own DNS while connected. Simple Manager leaves it alone.</span>}
                    <span className={cx('block text-text-2', VPN.includes(c.type) && 'hidden')}>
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
          {list}
          {d.unavailable && <p className="mb-3 text-[12.5px] text-text-3">Simple Manager can’t change DNS from here. {d.unavailable}</p>}
          <Card title="Not here yet" className="mb-3">
            <p className="text-[12.5px] leading-relaxed text-text-2">
              Protection levels for every network (systemd-resolved’s own settings); your own DNS servers, NextDNS and Google Public DNS; DNS benchmarks and leak checks. VPN trouble (leftover kill switch, lookups going around the tunnel, encrypted-only DNS) is under Security Center → VPN. DNS over HTTPS isn’t offered: systemd-resolved doesn’t support it (browsers can use their own). Encrypted DNS hides the names you look up from the network you’re on, not from the DNS provider, and doesn’t make you anonymous.
            </p>
          </Card>
        </>
      )}
      <Modal
        open={review}
        onOpenChange={(o) => !o && !working && setReview(false)}
        title="Choose DNS for all networks"
        description="Applied now, and saved with every Wi-Fi and wired network you’ve saved"
        width={560}
        footer={
          <>
            <Btn disabled={working} onClick={() => setReview(false)}>
              Cancel
            </Btn>
            <Btn
              variant="primary"
              disabled={working || !chosen}
              onClick={() => chosen && void act(window.simpleManager.dnsSetProvider({ provider: chosen.id, always: always === 'always' }), (c) => (c ? `Done: ${c.label}.${c.note ? ` ${c.note}` : ''}` : 'Nothing needed changing: they already use that.'))}
            >
              {working && <Loader2 className="size-3.5 animate-spin" />}
              {working ? 'Changing…' : 'Use it'}
            </Btn>
          </>
        }
      >
        <fieldset className="mb-3">
          <legend className="mb-1.5 text-[12px] font-medium text-text-2">Who answers lookups on this network</legend>
          <div className="flex flex-col gap-1">
            {d?.providers.map((p) => (
              <label key={p.id} className="flex items-center gap-2 text-[13px]">
                <input type="radio" name="provider" value={p.id} checked={provider === p.id} onChange={() => setProvider(p.id)} />
                {p.label}
              </label>
            ))}
          </div>
        </fieldset>
        {chosen && <p className="mb-3 whitespace-pre-line text-[12.5px] leading-relaxed text-text-2">{chosen.detail}</p>}
        {chosen?.name && (
          <div className="mb-3">
            <Segmented
              label="Encrypted"
              value={always}
              onChange={setAlways}
              options={[
                { value: 'tried', label: 'When the server supports it' },
                { value: 'always', label: 'Always' }
              ]}
            />
            <p className="mt-1 text-[12px] text-text-3">{always === 'always' ? 'Lookups fail rather than go out unencrypted, for instance on networks that block DNS over TLS.' : 'Falls back to unencrypted lookups without saying so.'}</p>
          </div>
        )}
        {d?.vpn && (
          <p role="note" className="mb-3 rounded-lg border border-border p-2.5 text-[12.5px]">
            “{d.vpn}” is connected and keeps answering lookups until it disconnects. Your choice is saved now and used after that. The VPN’s own connections aren’t changed.
          </p>
        )}
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-[12.5px]">
          <Item name="What changes">{chosen && chosen.ipv4.length + chosen.ipv6.length === 0 ? 'This computer asks the servers each network offers again.' : `This computer asks ${chosen ? chosen.label.split(' — ')[0] : 'the provider you choose'} instead of the servers each network offers, now and whenever it joins one of them. The provider sees every name looked up.`}</Item>
          <Item name="Networks">{listed || 'None saved yet.'} Networks you join later use their own servers until you choose again.</Item>
          <Item name="Undo">It goes back by itself after 60 seconds unless you keep it, in case lookups stop working. Later, Restore under “Changes made here”. Only at the computer: from a remote session it couldn’t undo itself.</Item>
          {d?.firewallGuiInstalled && <Item name="Fedora Firewall GUI">It’s set up here too. If it chose this network’s servers, it sets them again the next time you change its DNS provider or level.</Item>}
          <Item name="Password">{NM_ADMIN}</Item>
        </dl>
      </Modal>
    </>
  )
}
