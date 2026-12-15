// Hardware (spec §22): what this computer is made of, and the health its drives and battery report, explained in plain
// words. Read-only: nothing here changes the system or asks for a password.
import { useEffect, useState, type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import type { DriveInfo, HardwareStatus, HealthLevel } from '../../shared/ipc-types'
import { Btn, Card, PageHeader, StatusChip, cx } from '../ui'
import { bytes, useTemp } from './format'

function Item({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-text-3">{name}</dt>
      <dd className="leading-relaxed">{children}</dd>
    </>
  )
}
const Dl = ({ children }: { children: ReactNode }) => <dl className="grid grid-cols-[minmax(9rem,auto)_1fr] gap-x-4 gap-y-1.5 text-[13px]">{children}</dl>

const HEALTH: Record<HealthLevel, { status: 'healthy' | 'attention' | 'at-risk' | 'unknown'; label: string }> = {
  ok: { status: 'healthy', label: 'Healthy' },
  warn: { status: 'attention', label: 'Needs attention' },
  bad: { status: 'at-risk', label: 'Failing' },
  unknown: { status: 'unknown', label: 'Not reported' }
}

const hours = (h: number) => (h >= 48 ? `${h.toLocaleString()} hours (about ${Math.round(h / 24).toLocaleString()} days)` : `${h} hours`)
const ago = (sec: number) => {
  const m = Math.max(0, Math.round((Date.now() / 1000 - sec) / 60))
  return m < 1 ? 'just now' : m < 120 ? `${m} minute${m === 1 ? '' : 's'} ago` : new Date(sec * 1000).toLocaleString()
}
// The kernel's names for temperature sensors, in words.
const CHIP: Record<string, string> = { k10temp: 'Processor', coretemp: 'Processor', zenpower: 'Processor', cpu_thermal: 'Processor', amdgpu: 'Graphics', radeon: 'Graphics', nouveau: 'Graphics', i915: 'Graphics', xe: 'Graphics', nvme: 'NVMe drive', drivetemp: 'Drive', acpitz: 'Motherboard (ACPI)', pch_cannonlake: 'Chipset', iwlwifi: 'Wi-Fi', BAT0: 'Battery' }
const counted = (xs: string[]) => [...new Set(xs)].map((x) => (xs.filter((y) => y === x).length > 1 ? `${x} (${xs.filter((y) => y === x).length})` : x)).join(', ')
const hm = (h: number) => `${Math.floor(h)} h ${Math.round((h % 1) * 60)} min`

function Drive({ d }: { d: DriveInfo }) {
  const temp = useTemp()
  const s = d.smart
  const h = HEALTH[d.health.level]
  const kind = d.rotation === 0 ? (d.kind === 'nvme' ? 'NVMe solid-state drive' : 'Solid-state drive') : d.rotation > 0 ? `Hard disk, ${d.rotation} rpm` : d.removable ? 'Removable drive' : 'Drive'
  return (
    <li className="rounded-lg border border-border p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="font-medium">{[d.vendor, d.model].filter(Boolean).join(' ') || d.device}</span>
        <span className="text-text-3">
          {bytes(d.size)} · {kind} · {d.device}
        </span>
        <span className="ml-auto">
          <StatusChip status={h.status} label={h.label} />
        </span>
      </div>
      <ul className="mb-2 list-disc pl-5 text-[13px] leading-relaxed">
        {d.health.notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
      </ul>
      <Dl>
        {s?.temperatureC != null && (
          <Item name="Temperature">
            {temp(s.temperatureC)}{s.warningC ? ` (the maker warns at ${temp(s.warningC)}${s.criticalC ? `, critical at ${temp(s.criticalC)}` : ''})` : ''}
          </Item>
        )}
        {s && <Item name="Powered on for">{hours(s.powerOnHours)}</Item>}
        {s?.percentUsed !== undefined && <Item name="Life used">{s.percentUsed}%, the maker’s estimate of how much of its rated life is spent</Item>}
        {s?.spare !== undefined && (
          <Item name="Spare blocks">
            {s.spare}% left{s.spareThreshold !== undefined ? ` (a warning below ${s.spareThreshold}%)` : ''}. Worn-out blocks are swapped for these.
          </Item>
        )}
        {s?.bytesWritten !== undefined && <Item name="Data written">{bytes(s.bytesWritten)} in its life. The drive doesn’t report its rated endurance; the maker’s data sheet does.</Item>}
        {s?.mediaErrors !== undefined && <Item name="Data errors">{s.mediaErrors === 0 ? 'None' : s.mediaErrors}</Item>}
        {s?.unsafeShutdowns !== undefined && <Item name="Unsafe power-offs">{s.unsafeShutdowns}, times it lost power without being told first (a crash, or holding the power button). Usually harmless.</Item>}
        {s?.badSectors !== undefined && <Item name="Bad sectors">{s.badSectors === 0 ? 'None' : s.badSectors}</Item>}
        {s?.selftest && <Item name="Last self-test">{s.selftest === 'success' ? 'Passed' : s.selftest.replace(/_/g, ' ')}</Item>}
        <Item name="TRIM">
          {d.trim.supported === null
            ? 'Couldn’t tell'
            : !d.trim.supported
              ? 'Not supported (normal for hard disks)'
              : d.trim.discard || d.trim.scheduled
                ? `Supported and used: ${[d.trim.discard && 'freed space is passed on as it’s freed', d.trim.scheduled && 'and weekly by fstrim.timer'].filter(Boolean).join(' ').replace(/^and /, '')}. This keeps a solid-state drive fast.`
                : 'Supported, but nothing passes freed space on to it (fstrim.timer is off and no filesystem uses discard). It can slow down over time.'}
        </Item>
        {d.filesystems.map((f) => (
          <Item key={f.mount} name={`Space at ${f.mount}`}>
            {bytes(f.total - f.free)} used of {bytes(f.total)}, {bytes(f.free)} free{f.total > d.size ? ' (this filesystem spans more than one drive)' : ''}
          </Item>
        ))}
        {s && <Item name="Health data from">udisks2, {ago(s.updated)}. It reads the drive again every few minutes.</Item>}
      </Dl>
    </li>
  )
}

export function HardwarePage() {
  const temp = useTemp()
  const [data, setData] = useState<HardwareStatus | { error: string } | null>(null)
  const [busy, setBusy] = useState(false)
  async function load() {
    setBusy(true)
    try {
      setData(await window.simpleManager.hardwareStatus())
    } catch (e) {
      setData({ error: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void load(), [])
  const d = data && 'cpu' in data ? data : null
  const b = d?.battery

  return (
    <>
      <PageHeader
        title="Hardware"
        description="What this computer is made of, and how healthy its drives and battery say they are. Reading asks for nothing and changes nothing."
        actions={
          <Btn onClick={() => void load()} disabled={busy}>
            <RefreshCw className={cx('size-3.5', busy && 'animate-spin')} />
            Check again
          </Btn>
        }
      />
      {!data && <p className="text-[13px] text-text-2">Reading the hardware…</p>}
      {data && 'error' in data && (
        <p role="alert" className="text-[13px]">
          The hardware couldn’t be read: {data.error}
        </p>
      )}
      {d && (
        <div className="flex flex-col gap-3">
          {d.unavailable && <p className="text-[12.5px] text-text-3">{d.unavailable}</p>}
          <Card title="Drives">
            {d.drives === null ? (
              <p className="text-[13px] text-text-2">{d.unavailable ? 'Not read on this system yet.' : `Drive health couldn’t be read: ${d.drivesError ?? 'udisks2 didn’t answer'}.`}</p>
            ) : d.drives.length === 0 ? (
              <p className="text-[13px] text-text-2">No drives found.</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {d.drives.map((x) => (
                  <Drive key={x.device || x.model} d={x} />
                ))}
              </ul>
            )}
          </Card>
          {b && (
            <Card title="Battery">
              <Dl>
                <Item name="Charge">
                  {b.percent}%, {b.status.toLowerCase()}
                  {b.hoursLeft !== null ? ` (about ${hm(b.hoursLeft)} ${b.status === 'Charging' ? 'until full' : 'left'} at this rate)` : ''}
                </Item>
                {b.healthPercent !== null && (
                  <Item name="Health">
                    Holds {b.healthPercent}% of what it held new{b.fullWh !== null && b.designWh !== null ? ` (${b.fullWh} Wh of ${b.designWh} Wh)` : ''}.{' '}
                    {b.healthPercent < 80 ? 'Batteries this worn often run out noticeably sooner; a replacement may be worth it.' : 'Batteries lose capacity slowly with age and use; this is normal.'}
                  </Item>
                )}
                {b.rateW !== null && b.status !== 'Full' && <Item name={b.status === 'Charging' ? 'Charging at' : 'Using'}>{b.rateW} W</Item>}
                {b.cycles !== null && <Item name="Charge cycles">{b.cycles === 0 ? '0 (some batteries don’t count them)' : b.cycles}</Item>}
                {(b.maker || b.model || b.technology) && <Item name="Battery">{[b.maker, b.model, b.technology].filter(Boolean).join(' · ')}</Item>}
                <Item name="Charge limit">
                  {b.chargeLimit
                    ? `Charging stops at ${b.chargeLimit.end}%${b.chargeLimit.start !== null ? ` and starts again below ${b.chargeLimit.start}%` : ''}, set by the battery’s driver. Changing it isn’t offered here yet.`
                    : 'This battery’s driver offers no charge limit, so none can be set.'}
                </Item>
              </Dl>
            </Card>
          )}
          <Card title="This computer">
            <Dl>
              {d.system && (d.system.vendor || d.system.product) && <Item name="Model">{[d.system.vendor, d.system.product, d.system.version].filter(Boolean).join(' ')}{d.system.chassis ? ` (${d.system.chassis.toLowerCase()})` : ''}</Item>}
              {d.system?.board && <Item name="Motherboard">{d.system.board}</Item>}
              {d.system?.bios && (
                <Item name="Firmware">
                  {d.system.bios}
                  {d.system.biosDate ? `, dated ${d.system.biosDate}` : ''}. Started in {d.system.firmware === 'UEFI' ? 'UEFI mode' : 'legacy BIOS mode'}. Secure Boot:{' '}
                  {d.system.secureBoot === true ? 'on' : d.system.secureBoot === false ? 'off' : d.system.secureBoot === 'unsupported' ? 'not available in this mode' : 'couldn’t tell'}.
                </Item>
              )}
              <Item name="Processor">
                {d.cpu.model}: {d.cpu.physical ? `${d.cpu.physical} cores, ` : ''}
                {d.cpu.logical} threads{d.cpu.maxMHz ? `, up to ${(d.cpu.maxMHz / 1000).toFixed(1)} GHz` : ''}
              </Item>
              {!d.unavailable && (
                <Item name="Virtualization">
                  {d.cpu.virtualization
                    ? `${d.cpu.virtualization} supported${d.cpu.kvm ? ', and turned on (virtual machines can use it)' : d.cpu.kvm === false ? ', but not available to the system (it may be turned off in the firmware settings)' : ''}`
                    : 'Not supported, or turned off in the firmware settings'}
                </Item>
              )}
              <Item name="Memory">
                {bytes(d.memory.total)}
                {d.memory.swap !== null ? `, and ${bytes(d.memory.swap)} of swap` : ''}
              </Item>
              {d.gpus.map((g, i) => (
                <Item key={i} name={d.gpus.length > 1 ? `Graphics ${i + 1}` : 'Graphics'}>
                  {g.name}
                  {g.vram ? `, ${bytes(g.vram)} of its own memory` : ''}
                  {g.driver ? ` (driver: ${g.driver})` : ''}
                </Item>
              ))}
              {d.tpm && <Item name="Security chip (TPM)">{d.tpm.present ? `Present${d.tpm.version ? `, version ${d.tpm.version}` : ''}` : 'None found (it may be turned off in the firmware settings)'}</Item>}
            </Dl>
          </Card>
          {d.sensors.length > 0 && (
            <Card title="Temperatures">
              <Dl>
                {d.sensors.map((s, i) => (
                  <Item key={i} name={`${CHIP[s.chip.replace(/_\d+$/, '')] ?? s.chip} (${s.label})`}>
                    {temp(s.celsius)}
                    {s.critical ? ` (critical at ${temp(s.critical)})` : s.high ? ` (high at ${temp(s.high)})` : ''}
                    {s.critical && s.celsius >= s.critical - 5 ? ' — close to its limit' : ''}
                  </Item>
                ))}
              </Dl>
            </Card>
          )}
          {(d.displays.length > 0 || d.network.length > 0 || d.usb.length > 0 || d.audio.length > 0 || d.bluetooth > 0) && (
            <Card title="Displays and devices">
              <Dl>
                {d.displays.map((x) => (
                  <Item key={x.connector} name={`Display (${x.connector})`}>
                    {x.name ?? 'Connected'}
                    {x.mode ? `, ${x.mode}` : ''}
                  </Item>
                ))}
                {d.network.map((n) => (
                  <Item key={n.name} name={n.kind === 'wireless' ? 'Wi-Fi' : 'Ethernet'}>
                    {n.name}, {n.state === 'up' ? 'connected' : n.state === 'down' ? 'not connected' : n.state}
                    {n.speedMbps ? `, ${n.speedMbps} Mb/s` : ''}
                    {n.driver ? ` (driver: ${n.driver})` : ''}
                  </Item>
                ))}
                {d.bluetooth > 0 && <Item name="Bluetooth">{d.bluetooth === 1 ? 'One adapter' : `${d.bluetooth} adapters`}</Item>}
                {d.audio.length > 0 && <Item name="Sound">{counted(d.audio)}</Item>}
                {d.usb.length > 0 && <Item name="USB devices">{d.usb.join(', ')}</Item>}
              </Dl>
            </Card>
          )}
          <p className="text-[12.5px] text-text-3">Not checked: {d.notChecked.join('; ')}.</p>
        </div>
      )}
    </>
  )
}
