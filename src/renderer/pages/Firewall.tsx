import { useEffect, useState, type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import type { FirewallDetails, FirewallPage as Page, FirewallZone, ListeningSocket } from '../../shared/ipc-types'
import { Btn, Card, PageHeader, StatusChip, cx } from '../ui'

const REACH: Record<ListeningSocket['reach'], [Parameters<typeof StatusChip>[0]['status'], string]> = {
  open: ['attention', 'Other computers can connect'],
  unknown: ['unknown', 'Can’t tell'],
  closed: ['protected', 'Firewall refuses others'],
  local: ['protected', 'This computer only']
}
const ANY: Record<string, string> = { '*': 'every address', '0.0.0.0': 'every IPv4 address', '::': 'every IPv6 address' }
const TYPES: Record<string, string> = { '802-11-wireless': 'Wi-Fi', '802-3-ethernet': 'Wired', vpn: 'VPN', wireguard: 'WireGuard', bridge: 'Bridge', loopback: 'Loopback' }
const LOG: Record<string, string> = { off: 'Off', unicast: 'On (connections to this computer)', all: 'On (everything refused)', broadcast: 'Broadcasts only', multicast: 'Multicasts only' }

function Row({ name, children, detail }: { name: string; children: ReactNode; detail?: string }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-border py-2.5 last:border-0">
      <div>
        <div className="text-[13px] font-medium">{name}</div>
        {detail && <div className="mt-0.5 text-[12px] leading-relaxed text-text-3">{detail}</div>}
      </div>
      <div className="shrink-0 text-right text-[13px] text-text-2">{children}</div>
    </div>
  )
}

function Sockets({ label, rows }: { label: string; rows: ListeningSocket[] }) {
  if (!rows.length) return <p className="text-[12.5px] text-text-2">None: every listening program is reachable from this computer only.</p>
  return (
    <table aria-label={label} className="w-full text-left text-[12.5px]">
      <thead className="text-[11.5px] text-text-3">
        <tr>
          <th className="py-1 pr-3 font-medium">Program</th>
          <th className="py-1 pr-3 font-medium">Port</th>
          <th className="py-1 pr-3 font-medium">Address</th>
          <th className="py-1 font-medium">Who can connect</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((s) => (
          <tr key={`${s.proto} ${s.address} ${s.port}`} className="border-t border-border align-top">
            <td className="py-1.5 pr-3">{s.program ?? <span className="text-text-3">not yours</span>}</td>
            <td className="py-1.5 pr-3 whitespace-nowrap">
              {s.port}/{s.proto}
            </td>
            <td className="py-1.5 pr-3 break-all">{ANY[s.address] ?? s.address}</td>
            <td className="py-1.5">
              <StatusChip status={REACH[s.reach][0]} label={REACH[s.reach][1]} />
              {(s.reach === 'open' || s.reach === 'unknown') && <span className="mt-0.5 block text-[12px] text-text-3">{s.why}</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function Zone({ name, z, d }: { name: string; z: FirewallZone; d: FirewallDetails }) {
  const used = [
    ...z.interfaces.map((i) => {
      const c = d.connections?.find((x) => x.device === i)
      return c ? `${c.name} (${TYPES[c.type] ?? c.type}, ${i})` : i
    }),
    ...z.sources.map((s) => `connections from ${s}`)
  ]
  const other = [
    ...z.protocols.map((p) => `all of protocol ${p}`),
    ...z.sourcePorts.map((p) => `connections from port ${p}`),
    ...z.forwardPorts.map((p) => `port ${p}, forwarded elsewhere`)
  ]
  return (
    <Card title={`Zone “${name}”`} className="mb-3">
      <p className="text-[12.5px] leading-relaxed text-text-2">
        {z.trust && <b className="font-medium text-text">{z.trust}. </b>}
        {z.description}
      </p>
      <p className="mt-2 text-[12.5px]">
        <span className="text-text-3">Used by: </span>
        {used.join(', ') || 'nothing right now'}
        {name === d.defaultZone && ' · the default zone for networks without one of their own'}
      </p>
      <h3 className="mt-3 text-[12px] font-semibold text-text-3">Lets in</h3>
      {z.target === 'ACCEPT' ? (
        <p className="mt-1 text-[12.5px]">Every incoming connection: this zone’s target accepts everything.</p>
      ) : (
        <ul aria-label={`What zone “${name}” lets in`} className="mt-1 flex flex-col gap-1.5 text-[12.5px]">
          {z.services.map((n) => {
            const s = d.services[n]
            return (
              <li key={n}>
                <b className="font-medium">{s?.label ?? n}</b> <span className="text-text-3">({s?.ports ? s.ports.join(', ') || 'no fixed ports' : 'its ports couldn’t be read'})</span>
                {s?.summary && <span className="block text-text-2">{s.summary}</span>}
              </li>
            )
          })}
          {z.ports.map((p) => (
            <li key={p}>
              <b className="font-medium">Port {p}</b>
            </li>
          ))}
          {other.map((o) => (
            <li key={o}>{o.charAt(0).toUpperCase() + o.slice(1)}</li>
          ))}
          {!z.services.length && !z.ports.length && !other.length && <li className="text-text-2">Nothing it lists: other computers can’t start connections to this one.</li>}
        </ul>
      )}
      {z.richRules > 0 && (
        <p className="mt-2 text-[12px] text-text-3">
          Also {z.richRules} rich {z.richRules === 1 ? 'rule' : 'rules'}, which Simple Manager doesn’t describe yet: what they let in isn’t counted above.
        </p>
      )}
    </Card>
  )
}

export function FirewallPage() {
  const [page, setPage] = useState<Page | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function load() {
    setBusy(true)
    setError(null)
    try {
      setPage(await window.simpleManager.firewallPage())
    } catch (e) {
      setError(`Couldn’t read the firewall: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void load(), [])

  const d = page?.details?.ok ? page.details.value : null
  const zones = d ? Object.entries(d.zones).sort(([a], [b]) => (a === d.defaultZone ? -1 : b === d.defaultZone ? 1 : a.localeCompare(b))) : []
  const events = page?.events?.ok ? page.events.value : null
  const covered = events ? (events.limited ? 24 - Math.max(0, events.hourly.findIndex((n) => n > 0)) : 24) : 0

  return (
    <>
      <PageHeader
        title="Firewall"
        description="What your firewall lets in, on which network, and which programs other computers can reach. This page only reads: nothing here changes your firewall, and nothing asks for a password."
        actions={
          <Btn onClick={() => void load()} disabled={busy}>
            <RefreshCw className={cx('size-3.5', busy && 'animate-spin')} />
            Check again
          </Btn>
        }
      />
      {error && (
        <p role="alert" className="mb-3 text-[13px] text-[var(--st-bad)]">
          {error}
        </p>
      )}
      {!page && !error && <p className="text-[13px] text-text-2">Reading the firewall…</p>}
      {page && (
        <>
          {page.details === null && (
            <Card title="firewalld" className="mb-3">
              <p className="text-[13px] text-text-2">firewalld isn’t this computer’s running firewall, so there are no zones to show. The Overview shows which firewall Simple Manager found.</p>
            </Card>
          )}
          {page.details && !page.details.ok && (
            <Card title="firewalld" className="mb-3">
              <p className="text-[13px] text-text-2">{page.details.message}</p>
            </Card>
          )}
          {d && (
            <Card title="Status" className="mb-3">
              <Row name="Panic mode" detail="Blocks all network traffic, in and out.">
                {d.panicMode ? <StatusChip status="at-risk" label="On: all traffic blocked" /> : 'Off'}
              </Row>
              <Row name="Logging refused connections" detail="firewalld’s LogDenied setting.">
                {d.logDenied === null ? 'Not read' : (LOG[d.logDenied] ?? d.logDenied)}
              </Row>
              <Row name="Default zone" detail="For networks that aren’t given a zone of their own.">
                {d.defaultZone}
              </Row>
            </Card>
          )}
          {zones.map(([name, z]) => d && <Zone key={name} name={name} z={z} d={d} />)}
          <Card title="Programs waiting for connections" className="mb-3">
            {!page.listening.ok ? (
              <p className="text-[13px] text-text-2">{page.listening.message}</p>
            ) : page.listening.value.length === 0 ? (
              <p className="text-[13px] text-text-2">No program is waiting for connections.</p>
            ) : (
              <>
                <p className="mb-2 text-[12px] leading-relaxed text-text-3">
                  A program listening isn’t the same as one other computers can reach: that depends on the address it listens on and on the zone of each network. Judged from firewalld’s settings alone: ports a container engine such as Docker publishes, and rules set outside firewalld, can be reachable anyway. Only your own programs are named; the rest belong to the system or other users.
                </p>
                <Sockets label="Programs other computers might reach" rows={page.listening.value.filter((s) => s.reach !== 'local')} />
                {page.listening.value.some((s) => s.reach === 'local') && (
                  <details className="mt-3">
                    <summary className="cursor-pointer text-[12.5px] text-text-2">Listening only for this computer ({page.listening.value.filter((s) => s.reach === 'local').length})</summary>
                    <Sockets label="Programs only this computer can reach" rows={page.listening.value.filter((s) => s.reach === 'local')} />
                  </details>
                )}
              </>
            )}
          </Card>
          {d && (
            <Card title="Refused connections" className="mb-3">
              {d.logDenied === 'off' ? (
                <p className="text-[13px] text-text-2">firewalld isn’t logging refused connections, so there’s nothing to count. The Security Center can turn logging on.</p>
              ) : !page.events ? (
                <p className="text-[13px] text-text-2">firewalld’s logging setting couldn’t be read, so refused connections weren’t counted.</p>
              ) : !page.events.ok ? (
                <p className="text-[13px] text-text-2">{page.events.message}</p>
              ) : (
                events && (
                  <>
                    <p className="text-[13px]">
                      {events.limited ? 'At least ' : ''}
                      <b>{events.total.toLocaleString()}</b> refused in the last {covered} {covered === 1 ? 'hour' : 'hours'}
                      {events.limited ? ': only the newest 20,000 kernel messages were read, and they go back no further.' : '.'}
                    </p>
                    {events.topPorts.length > 0 && (
                      <ul aria-label="Most refused ports" className="mt-2 flex flex-col gap-1 text-[12.5px]">
                        {events.topPorts.map((t) => (
                          <li key={t.port}>
                            Port {t.port}
                            {t.name ? ` (${t.name})` : ''}: {t.count.toLocaleString()}
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="mt-2 text-[12px] text-text-3">Counted from firewalld’s log lines in the system journal. Where they came from isn’t kept.</p>
                  </>
                )
              )}
            </Card>
          )}
          <Card title="Not here yet" className="mb-3">
            <p className="text-[12.5px] leading-relaxed text-text-2">
              Changing zones, services and ports; choosing a zone for each network; panic mode; rich rules, IP restrictions and outbound rules; rule import and export; UFW, nftables, Windows and macOS firewalls. Until then, the Security Center fixes the firewall findings it can.
            </p>
          </Card>
        </>
      )}
    </>
  )
}
