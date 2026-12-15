// The firewall's zones as profiles you can read and switch: what each one lets other computers reach, in plain words
// (Fedora Firewall GUI's descriptions). Every switch opens the same review as any firewall change.
import { useState } from 'react'
import type { FirewallDetails, FirewallService, FirewallZone, ListeningSocket, ZoneChange } from '../../shared/ipc-types'
import { Btn, Card, Field, Segmented, StatusChip, Switch, inputCls } from '../ui'

export type ZoneEdit = { kind: 'remove'; change: ZoneChange; what: string } | { kind: 'add'; zone: string; service?: string }

/** What each zone firewalld comes with is for. */
const PURPOSE: Record<string, string> = {
  public: 'For public Wi-Fi (cafés, airports, hotels): treats everyone on the network as a stranger.',
  home: 'For your home network, where you mostly trust the other devices.',
  work: 'For a work network, where you mostly trust the other devices.',
  internal: 'For a private network where you mostly trust the other devices.',
  FedoraWorkstation: 'Fedora Workstation’s starting profile, made to be convenient.',
  FedoraServer: 'Fedora Server’s starting profile.',
  drop: 'Strictest: silently ignores everything that tries to connect. What you start still works.',
  block: 'Very strict: refuses everything that tries to connect. What you start still works.',
  trusted: 'No protection: everything is let in.',
  dmz: 'For a server open to the public, kept apart from your own network.',
  external: 'For a computer that acts as a router.',
  'nm-shared': 'Used when you share this computer’s connection, as a hotspot.',
  libvirt: 'For virtual machines.',
  'libvirt-routed': 'For virtual machines.'
}
const RISK = { low: ['protected', 'Low risk'], medium: ['attention', 'Medium risk'], high: ['at-risk', 'High risk'] } as const

/** "990-995/tcp" → [990, 995, "tcp"] */
const range = (port: string): [number, number, string] => {
  const [p, proto] = port.split('/')
  const [a, b] = p.split('-').map(Number)
  return [a, b ?? a, proto]
}

/** Which programs answer on these ports now, so a switch is about something you recognise. */
function inUse(ports: string[], listening: ListeningSocket[] | null): string | null {
  if (!listening || !ports.length) return null
  const found = listening.filter((s) => s.reach !== 'local' && ports.some((p) => ((r) => s.proto === r[2] && s.port >= r[0] && s.port <= r[1])(range(p))))
  const names = [...new Set(found.map((s) => s.program ?? 'a system program'))]
  return names.length ? `In use now by ${names.slice(0, 4).join(', ')}${names.length > 4 ? ' and others' : ''}.` : 'Nothing on this computer is using it right now.'
}

/** A port opened by number, in words. */
function aboutPort(port: string, d: FirewallDetails): { title: string; text: string } {
  const [a, b, proto] = range(port)
  const known = Object.values(d.services).find((s) => s.common && s.ports?.includes(port))
  const name = d.portNames[port] ?? known?.label
  if (a !== b) return { title: `Ports ${a}–${b} (${proto.toUpperCase()})`, text: `A whole range of ${(b - a + 1).toLocaleString()} ports: other computers can reach almost any program you run that uses one of them.` }
  return { title: `Port ${a} (${proto.toUpperCase()})${name ? ` · ${name}` : ''}`, text: known?.summary ?? `Other computers can reach whichever program on this computer answers on port ${a}.` }
}

export function ZoneEditor({ d, listening, allServices, edit }: { d: FirewallDetails; listening: ListeningSocket[] | null; allServices: { name: string; label: string }[]; edit: ((r: ZoneEdit) => void) | null }) {
  const all: Record<string, FirewallZone> = { ...d.otherZones, ...d.zones }
  const [picked, setPicked] = useState<string | null>(null)
  const [show, setShow] = useState<'allowed' | 'common' | 'all'>('common')
  const [query, setQuery] = useState('')
  // Starts on the zone of the network in use
  const name = picked && all[picked] ? picked : (Object.keys(d.zones).find((n) => d.zones[n].interfaces.length) ?? d.defaultZone)
  const z = all[name]
  if (!z) return null

  const usedBy = (n: string) => [...all[n].interfaces.map((i) => d.connections?.find((c) => c.device === i)?.name ?? i), ...all[n].sources.map((s) => `connections from ${s}`)]
  const option = (n: string) => [n, usedBy(n).length ? `used by ${usedBy(n).join(', ')}` : '', n === d.defaultZone ? 'default' : ''].filter(Boolean).join(' · ')
  const names = Object.keys(all).sort((a, b) => Number(!d.zones[a]) - Number(!d.zones[b]) || a.localeCompare(b))

  const service = (n: string): Partial<FirewallService> & { label: string } => d.services[n] ?? { label: allServices.find((s) => s.name === n)?.label ?? n }
  const q = query.trim().toLowerCase()
  const offered = allServices.map((s) => s.name)
  const rows = [...new Set([...z.services, ...offered])]
    .filter((n) => {
      const s = service(n)
      if (q) return `${n} ${s.label} ${s.summary ?? ''}`.toLowerCase().includes(q)
      return z.services.includes(n) || (show === 'all' ? true : show === 'common' && !!s.common)
    })
    .sort((a, b) => Number(z.services.includes(b)) - Number(z.services.includes(a)) || service(a).label.localeCompare(service(b).label))

  const other = [...z.protocols.map((p) => `All of protocol ${p}`), ...z.sourcePorts.map((p) => `Connections from port ${p}`), ...z.forwardPorts.map((p) => `Port ${p}, forwarded elsewhere`)]

  return (
    <>
      <Card title={`Zone “${name}”`} className="mb-3">
        <Field label="Firewall profile (zone)" hint="Pick one to see and change what it lets in. Which network uses which is set under Networks.">
          <select className={inputCls} value={name} onChange={(e) => (setPicked(e.target.value), setQuery(''))}>
            {names.map((n) => (
              <option key={n} value={n}>
                {option(n)}
              </option>
            ))}
          </select>
        </Field>
        <p className="mt-2 text-[12.5px] leading-relaxed text-text-2">
          {z.trust && <b className="font-medium text-text">{z.trust}. </b>}
          {PURPOSE[name] ?? z.description}
        </p>
        <p className="mt-1 text-[12.5px]">
          <span className="text-text-3">Used by: </span>
          {usedBy(name).join(', ') || 'nothing right now'}
          {name === d.defaultZone && ' · the default zone for networks without one of their own'}
        </p>

        {z.target === 'ACCEPT' ? (
          <p className="mt-3 text-[13px]">Everything is let in: other computers on these networks can reach any program on this computer that answers.</p>
        ) : (
          <>
            <p className="mt-3 text-[12.5px] leading-relaxed text-text-2">
              On means other computers on these networks can connect to it. Off means they can’t. What this computer connects to is never affected.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Segmented label="Services shown" value={show} onChange={(v) => (setShow(v), setQuery(''))} options={[{ value: 'allowed', label: 'On' }, { value: 'common', label: 'Common' }, { value: 'all', label: 'All' }]} />
              <input className={`${inputCls} min-w-40 flex-1`} aria-label="Search services" placeholder="Search, such as printer or remote desktop" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            <ul aria-label={`What zone “${name}” lets in`} className="mt-2 flex flex-col">
              {rows.map((n) => {
                const s = service(n)
                const on = z.services.includes(n)
                const ports = s.ports?.join(', ')
                return (
                  <li key={n} className="flex items-start gap-3 border-b border-border py-2.5 last:border-0">
                    <div className="min-w-0 flex-1 text-[12.5px]">
                      <div className="flex flex-wrap items-center gap-2">
                        <b className="text-[13px] font-medium">{s.label}</b>
                        {s.risk && <StatusChip status={RISK[s.risk][0]} label={RISK[s.risk][1]} />}
                      </div>
                      <p className="mt-0.5 leading-relaxed text-text-2">{s.summary ?? 'No description for this one yet: turn it on only if you know you need it.'}</p>
                      {on && <p className="mt-0.5 text-text-3">{inUse(s.ports ?? [], listening)}</p>}
                      {(s.advice || ports) && (
                        <details className="mt-1">
                          <summary className="cursor-pointer text-text-3">Should I turn this on?</summary>
                          <p className="mt-1 leading-relaxed text-text-2">{s.advice}</p>
                          {ports && <p className="mt-1 text-text-3">Ports: {ports}</p>}
                        </details>
                      )}
                    </div>
                    {edit ? (
                      <Switch
                        checked={on}
                        label={`Allow ${s.label} in “${name}”`}
                        onChange={(v) => edit(v ? { kind: 'add', zone: name, service: n } : { kind: 'remove', change: { zone: name, op: 'remove', service: n }, what: s.label })}
                      />
                    ) : (
                      <span className="text-[12.5px] text-text-2">{on ? 'On' : 'Off'}</span>
                    )}
                  </li>
                )
              })}
              {!rows.length && <li className="py-2 text-[12.5px] text-text-2">{q ? 'No service matches that.' : 'No service is turned on in this zone.'}</li>}
            </ul>

            <h3 className="mt-4 text-[13px] font-medium">Ports opened by number</h3>
            <ul aria-label={`Ports zone “${name}” opens`} className="mt-1 flex flex-col">
              {z.ports.map((p) => {
                const a = aboutPort(p, d)
                return (
                  <li key={p} className="flex items-start gap-3 border-b border-border py-2.5 text-[12.5px] last:border-0">
                    <div className="min-w-0 flex-1">
                      <b className="text-[13px] font-medium">{a.title}</b>
                      <p className="mt-0.5 leading-relaxed text-text-2">{a.text}</p>
                      <p className="mt-0.5 text-text-3">{inUse([p], listening)}</p>
                    </div>
                    {edit && (
                      <Btn size="sm" aria-label={`Stop allowing port ${p} in “${name}”…`} onClick={() => edit({ kind: 'remove', change: { zone: name, op: 'remove', port: p }, what: `port ${p}` })}>
                        Stop allowing…
                      </Btn>
                    )}
                  </li>
                )
              })}
              {!z.ports.length && <li className="py-1 text-[12.5px] text-text-2">None.</li>}
            </ul>
            {edit && (
              <Btn size="sm" className="mt-2" onClick={() => edit({ kind: 'add', zone: name })}>
                Open a port…
              </Btn>
            )}
          </>
        )}
        {other.length > 0 && <p className="mt-3 text-[12.5px]">Also let in: {other.join('; ')}.</p>}
        {z.richRules > 0 && (
          <p className="mt-2 text-[12px] text-text-3">
            Also {z.richRules} rich {z.richRules === 1 ? 'rule' : 'rules'}, which Simple Manager doesn’t describe yet: what they let in isn’t counted above.
          </p>
        )}
      </Card>
    </>
  )
}
