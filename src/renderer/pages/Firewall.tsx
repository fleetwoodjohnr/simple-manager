import { useEffect, useState, type ReactNode } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import type { FirewallDetails, FirewallPage as Page, FirewallZone, ListeningSocket, ZoneChange } from '../../shared/ipc-types'
import { Btn, Card, Field, Modal, PageHeader, Segmented, StatusChip, Switch, cx, inputCls } from '../ui'
import { useChanges } from './changes'

/** What a review is about: a service or port in a zone, panic mode, or a network's zone. */
type Review = { kind: 'remove'; change: ZoneChange; what: string } | { kind: 'add'; zone: string } | { kind: 'panic' } | { kind: 'network'; uuid: string; name: string; from: string }
const PORT = /^(\d{1,5})(?:-(\d{1,5}))?$/
const NOT_CHOSEN = '*'
const NM_ADMIN = 'Needs administrator rights: your system asks for an administrator password, unless it already lets you change network settings (Fedora lets administrators at the computer do so without one).'
const ADMIN = 'Needs administrator rights: your system asks for an administrator password, unless it already lets you make this change (Fedora Workstation and KDE let administrators change the firewall without one).'

const REACH: Record<ListeningSocket['reach'], [Parameters<typeof StatusChip>[0]['status'], string]> = {
  open: ['attention', 'Other computers can connect'],
  unknown: ['unknown', 'Can’t tell'],
  closed: ['protected', 'Firewall refuses others'],
  local: ['protected', 'This computer only']
}
const ANY: Record<string, string> = { '*': 'every address', '0.0.0.0': 'every IPv4 address', '::': 'every IPv6 address' }
const TYPES: Record<string, string> = { '802-11-wireless': 'Wi-Fi', '802-3-ethernet': 'Wired', vpn: 'VPN', wireguard: 'WireGuard', bridge: 'Bridge', loopback: 'Loopback' }
const LOG: Record<string, string> = { off: 'Off', unicast: 'On (connections to this computer)', all: 'On (everything refused)', broadcast: 'Broadcasts only', multicast: 'Multicasts only' }

/** A zone's openings in one line, for comparing two zones. */
const lets = (z: FirewallZone | undefined, d: FirewallDetails) =>
  !z ? 'not read' : z.target === 'ACCEPT' ? 'every incoming connection' : [...z.services.map((n) => d.services[n]?.label ?? n), ...z.ports.map((p) => `port ${p}`), ...z.protocols.map((p) => `all of protocol ${p}`)].join(', ') || 'nothing it lists'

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

function Zone({ name, z, d, edit }: { name: string; z: FirewallZone; d: FirewallDetails; edit: ((r: Review) => void) | null }) {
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
              <li key={n} className="flex items-start gap-3">
                <span className="min-w-0 flex-1">
                  <b className="font-medium">{s?.label ?? n}</b> <span className="text-text-3">({s?.ports ? s.ports.join(', ') || 'no fixed ports' : 'its ports couldn’t be read'})</span>
                  {s?.summary && <span className="block text-text-2">{s.summary}</span>}
                </span>
                {edit && (
                  <Btn size="sm" aria-label={`Stop allowing ${s?.label ?? n} in “${name}”…`} onClick={() => edit({ kind: 'remove', change: { zone: name, op: 'remove', service: n }, what: s?.label ?? n })}>
                    Stop allowing…
                  </Btn>
                )}
              </li>
            )
          })}
          {z.ports.map((p) => (
            <li key={p} className="flex items-start gap-3">
              <b className="min-w-0 flex-1 font-medium">Port {p}</b>
              {edit && (
                <Btn size="sm" aria-label={`Stop allowing port ${p} in “${name}”…`} onClick={() => edit({ kind: 'remove', change: { zone: name, op: 'remove', port: p }, what: `port ${p}` })}>
                  Stop allowing…
                </Btn>
              )}
            </li>
          ))}
          {other.map((o) => (
            <li key={o}>{o.charAt(0).toUpperCase() + o.slice(1)}</li>
          ))}
          {!z.services.length && !z.ports.length && !other.length && <li className="text-text-2">Nothing it lists: other computers can’t start connections to this one.</li>}
        </ul>
      )}
      {edit && z.target !== 'ACCEPT' && (
        <Btn size="sm" className="mt-2" onClick={() => edit({ kind: 'add', zone: name })}>
          Allow a service or port…
        </Btn>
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

  const [review, setReview] = useState<Review | null>(null)
  const [kind, setKind] = useState<'service' | 'port'>('service')
  const [service, setService] = useState('')
  const [port, setPort] = useState('')
  const [proto, setProto] = useState('tcp')
  const [zone, setZone] = useState(NOT_CHOSEN)

  async function load() {
    setBusy(true)
    setError(null)
    try {
      const p = await window.simpleManager.firewallPage()
      setPage(p)
      return p
    } catch (e) {
      setError(`Couldn’t read the firewall: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void load(), [])
  const { working, act, view, list } = useChanges({ changes: page?.changes ?? [], load, busy, settled: () => setReview(null) })

  const d = page?.details?.ok ? page.details.value : null
  const edit = d && page && !page.unavailable ? (r: Review) => (setReview(r), setService(''), setPort(''), setKind('service'), setZone(NOT_CHOSEN)) : null
  const m = PORT.exec(port.trim())
  const portOk = !!m && Number(m[1]) >= 1 && Number(m[1]) <= Number(m[2] ?? m[1]) && Number(m[2] ?? m[1]) <= 65535
  const nets = d?.connections?.filter((c) => c.type !== 'loopback') ?? []
  const allZones = d ? { ...d.otherZones, ...d.zones } : {}
  const adding: ZoneChange | null = review?.kind === 'add' ? (kind === 'service' ? (service ? { zone: review.zone, op: 'add', service } : null) : portOk ? { zone: review.zone, op: 'add', port: `${port.trim()}/${proto}` } : null) : null
  // What the review names: the programs other computers reach this way now
  const via = review?.kind === 'remove' ? `zone “${review.change.zone}” allows ${review.change.port ? `port ${review.change.port}` : review.what}` : ''
  const cut = via ? (page?.listening.ok ? page.listening.value : []).filter((s) => s.reach === 'open' && [';', '.', ' (from'].some((end) => s.why.includes(via + end))) : []
  const zones = d ? Object.entries(d.zones).sort(([a], [b]) => (a === d.defaultZone ? -1 : b === d.defaultZone ? 1 : a.localeCompare(b))) : []
  const events = page?.events?.ok ? page.events.value : null
  const covered = events ? (events.limited ? 24 - Math.max(0, events.hourly.findIndex((n) => n > 0)) : 24) : 0

  return (
    <>
      <PageHeader
        title="Firewall"
        description="What your firewall lets in, on which network, and which programs other computers can reach. Reading asks for nothing; each change is shown to you before it’s made."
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
          {view}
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
              <Row
                name="Firewall"
                detail={`firewalld is running: it refuses incoming connections that the zones below don’t let in.${events ? ` ${events.limited ? 'At least ' : ''}${events.total.toLocaleString()} refused in the last ${covered} ${covered === 1 ? 'hour' : 'hours'}.` : ''}`}
              >
                <StatusChip status="protected" label={d.panicMode ? 'On: blocking all traffic' : 'On'} />
              </Row>
              {page.shield && (
                <Row name="Shield in the top bar" detail={`A shield beside the battery while the firewall is on. It only reads the firewall’s state.${page.shield.note ? ` ${page.shield.note}` : ''}`}>
                  <Switch
                    checked={page.shield.on}
                    label="Shield in the top bar"
                    onChange={(on) => void act(window.simpleManager.firewallShield(on), () => (on ? 'The shield is on.' : 'The shield is off.'))}
                  />
                </Row>
              )}
              <Row name="Panic mode" detail="Blocks all network traffic, in and out. For an emergency, such as a computer being broken into.">
                <span className="inline-flex items-center gap-2">
                  {d.panicMode ? <StatusChip status="at-risk" label="On: all traffic blocked" /> : 'Off'}
                  {edit &&
                    (d.panicMode ? (
                      <Btn size="sm" disabled={working} onClick={() => void act(window.simpleManager.firewallPanic(false), () => 'Panic mode is off: network traffic flows again.')}>
                        Turn off
                      </Btn>
                    ) : (
                      <Btn size="sm" onClick={() => edit({ kind: 'panic' })}>
                        Block all traffic…
                      </Btn>
                    ))}
                </span>
              </Row>
              <Row name="Logging refused connections" detail="firewalld’s LogDenied setting.">
                {d.logDenied === null ? 'Not read' : (LOG[d.logDenied] ?? d.logDenied)}
              </Row>
              <Row name="Default zone" detail="For networks that aren’t given a zone of their own.">
                {d.defaultZone}
              </Row>
            </Card>
          )}
          {d && nets.length > 0 && (
            <Card title="Networks" className="mb-3">
              {nets.map((c) => (
                <Row key={c.uuid ?? c.device} name={c.name} detail={`${TYPES[c.type] ?? c.type}, ${c.device}`}>
                  <span className="inline-flex items-center gap-2">
                    {c.zone === null ? 'Zone not read' : c.zone ? `Zone “${c.zone}”` : `The default zone (“${d.defaultZone}”)`}
                    {edit && c.uuid && c.zone !== null && (
                      <Btn size="sm" aria-label={`Change the zone of “${c.name}”…`} onClick={() => edit({ kind: 'network', uuid: c.uuid!, name: c.name, from: c.zone! })}>
                        Change zone…
                      </Btn>
                    )}
                  </span>
                </Row>
              ))}
            </Card>
          )}
          {d && page.unavailable && <p className="mb-3 text-[12.5px] text-text-3">Simple Manager can’t change the firewall from here. {page.unavailable}</p>}
          {zones.map(([name, z]) => d && <Zone key={name} name={name} z={z} d={d} edit={edit} />)}
          {list}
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
              Zones that aren’t in use; rich rules, IP restrictions and outbound rules; temporary rules; rule import and export; UFW, nftables, Windows and macOS firewalls.
            </p>
          </Card>
        </>
      )}
      <Modal
        open={!!review}
        onOpenChange={(o) => !o && !working && setReview(null)}
        title={review?.kind === 'panic' ? 'Block all network traffic' : review?.kind === 'add' ? `Allow a service or port in “${review.zone}”` : review?.kind === 'network' ? `Change the zone of “${review.name}”` : review ? `Stop allowing ${review.what} in “${review.change.zone}”` : ''}
        description={review?.kind === 'panic' ? 'firewalld’s panic mode' : review?.kind === 'network' ? 'Saved with the network' : 'Now and after restarts'}
        width={540}
        footer={
          <>
            <Btn disabled={working} onClick={() => setReview(null)}>
              Cancel
            </Btn>
            <Btn
              variant="primary"
              disabled={working || (review?.kind === 'add' && !adding) || (review?.kind === 'network' && zone === NOT_CHOSEN)}
              onClick={() => {
                if (review?.kind === 'panic') void act(window.simpleManager.firewallPanic(true), (c) => (c ? 'Panic mode is on: all network traffic is blocked.' : 'Panic mode was already on.'))
                else if (review?.kind === 'remove') void act(window.simpleManager.firewallChange(review.change), (c) => (c ? `Done: ${c.label}.${c.note ? ` ${c.note}` : ''}` : 'Nothing needed changing: it wasn’t allowed.'))
                else if (review?.kind === 'network') void act(window.simpleManager.firewallNetworkZone({ uuid: review.uuid, zone }), (c) => (c ? `Done: ${c.label}.${c.note ? ` ${c.note}` : ''}` : 'Nothing needed changing: it was already in that zone.'))
                else if (adding) void act(window.simpleManager.firewallChange(adding), (c) => (c ? `Done: ${c.label}.${c.note ? ` ${c.note}` : ''}` : 'Nothing needed changing: it was already allowed.'))
              }}
            >
              {working && <Loader2 className="size-3.5 animate-spin" />}
              {working ? 'Changing…' : review?.kind === 'panic' ? 'Block all traffic' : review?.kind === 'add' ? 'Allow' : review?.kind === 'network' ? 'Change zone' : 'Stop allowing'}
            </Btn>
          </>
        }
      >
        {review?.kind === 'add' && (
          <div className="mb-3 flex flex-col gap-3">
            <Segmented label="Allow" value={kind} onChange={setKind} options={[{ value: 'service', label: 'A service' }, { value: 'port', label: 'A port' }]} />
            {kind === 'service' ? (
              <Field label="Service" hint="The services firewalld defines, each with its own ports.">
                <select className={inputCls} value={service} onChange={(e) => setService(e.target.value)}>
                  <option value="">Choose a service</option>
                  {page?.allServices.map((x) => (
                    <option key={x.name} value={x.name}>
                      {x.label === x.name ? x.name : `${x.label} (${x.name})`}
                    </option>
                  ))}
                </select>
              </Field>
            ) : (
              <div className="flex gap-2">
                <Field label="Port or range" hint={port && !portOk ? 'A number from 1 to 65535, or a range such as 8000-8010.' : 'Such as 8443, or 8000-8010.'}>
                  <input className={inputCls} value={port} onChange={(e) => setPort(e.target.value)} inputMode="numeric" />
                </Field>
                <Field label="Protocol">
                  <select className={inputCls} value={proto} onChange={(e) => setProto(e.target.value)}>
                    {['tcp', 'udp', 'sctp', 'dccp'].map((p) => (
                      <option key={p} value={p}>
                        {p.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
            )}
          </div>
        )}
        {review?.kind === 'network' && d && (
          <div className="mb-3">
            <Field label="Zone" hint="The zones firewalld has, with how much each trusts the network.">
              <select className={inputCls} value={zone} onChange={(e) => setZone(e.target.value)}>
                <option value={NOT_CHOSEN} disabled>
                  Choose a zone
                </option>
                {review.from !== '' && <option value="">The default zone (“{d.defaultZone}”)</option>}
                {Object.keys(allZones)
                  .filter((n) => n !== review.from)
                  .sort((a, b) => a.localeCompare(b))
                  .map((n) => (
                    <option key={n} value={n}>
                      {allZones[n].trust ? `${n}: ${allZones[n].trust}` : n}
                    </option>
                  ))}
              </select>
            </Field>
          </div>
        )}
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-[12.5px]">
          {review?.kind === 'network' && d && (
            <>
              <dt className="text-text-3">Lets in now</dt>
              <dd className="leading-relaxed">
                “{review.from || d.defaultZone}”: {lets(allZones[review.from || d.defaultZone], d)}
              </dd>
              {zone !== NOT_CHOSEN && (
                <>
                  <dt className="text-text-3">Would let in</dt>
                  <dd className="leading-relaxed">
                    “{zone || d.defaultZone}”: {lets(allZones[zone || d.defaultZone], d)}
                    {allZones[zone || d.defaultZone]?.description && <span className="block text-text-2">{allZones[zone || d.defaultZone].description}</span>}
                  </dd>
                </>
              )}
            </>
          )}
          <dt className="text-text-3">What changes</dt>
          <dd className="leading-relaxed">
            {review?.kind === 'network'
              ? `Other computers on “${review.name}” get what the new zone lets in instead, now and whenever this computer joins that network.`
              : review?.kind === 'panic'
              ? 'Every packet in and out is dropped: all connections stop, including downloads, remote sessions and Simple Manager’s update checks.'
              : review?.kind === 'add'
                ? `Other computers on the networks in this zone can start connections to it, now and after restarts.`
                : 'Other computers on the networks in this zone can no longer start connections to it, now and after restarts. Connections this computer starts aren’t affected.'}
          </dd>
          {review?.kind === 'remove' && (
            <>
              <dt className="text-text-3">Affected now</dt>
              <dd className="leading-relaxed">{cut.length ? `Other computers reach ${cut.map((s) => `${s.program ?? 'a program'} (${s.port}/${s.proto})`).join(', ')} this way now.` : 'No program waiting for connections is reached this way right now.'}</dd>
            </>
          )}
          <dt className="text-text-3">Undo</dt>
          <dd className="leading-relaxed">
            {review?.kind === 'network'
              ? 'It goes back by itself after 60 seconds unless you keep it, in case the new zone cuts a connection you’re using. Later, Restore under “Changes made here”.'
              : review?.kind === 'panic'
              ? 'It turns itself off after 60 seconds unless you keep it, in case it cut you off while sharing this screen. Later, turn it off here; it also ends when firewalld or the computer restarts. Not from a remote login session: it would cut you off.'
              : review?.kind === 'remove'
                ? 'It reverts by itself after 60 seconds unless you keep it, in case it cuts a connection you’re using. Later, Restore under “Changes made here”.'
                : 'Restore under “Changes made here”.'}
          </dd>
          <dt className="text-text-3">Password</dt>
          <dd className="leading-relaxed">{review?.kind === 'network' ? NM_ADMIN : ADMIN}</dd>
        </dl>
      </Modal>
    </>
  )
}
