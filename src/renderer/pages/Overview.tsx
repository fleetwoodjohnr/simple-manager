import { useEffect, useState, type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import type { Checked, FirewallDetails, LiveStats, NftState, SystemInfo } from '../../shared/ipc-types'
import { firewalldFinding, macFinding, nftFinding, secureBootFinding, zoneOpenings, type Finding } from '../../shared/status'
import { Btn, Card, PageHeader, StatusChip } from '../ui'
import { go, useApp, updateSettings } from '../app/store'
import { bytes, duration } from './format'
import { LogOutBanner } from './ModernLook'

const INSTALL_LABEL: Record<string, string> = {
  development: 'Development build',
  rpm: 'RPM package',
  deb: 'DEB package',
  pacman: 'Arch package',
  appimage: 'AppImage',
  portable: 'Portable copy',
  'windows-user': 'Installed for this user',
  'windows-machine': 'Installed for all users',
  'mac-app': 'Applications folder',
  unknown: 'Unknown'
}

/** Polls only while the window is visible (adaptive polling, spec §36). */
function useLiveStats(intervalMs = 5000): LiveStats | null {
  const [stats, setStats] = useState<LiveStats | null>(null)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let alive = true
    const tick = async () => {
      if (document.visibilityState === 'visible') {
        const s = await window.simpleManager.liveStats().catch(() => null)
        if (alive && s) setStats(s)
      }
      if (alive) timer = setTimeout(tick, intervalMs)
    }
    void tick()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [intervalMs])
  return stats
}

function Meter({ label, used, total }: { label: string; used: number; total: number }) {
  const pct = total > 0 ? Math.round((used / total) * 100) : 0
  return (
    <div>
      <div className="mb-1 flex justify-between text-[12px] text-text-2">
        <span>{label}</span>
        <span className="tabular-nums">{pct}% used</span>
      </div>
      <div role="meter" aria-label={`${label}: ${pct}% used`} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded-full bg-hover">
        <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

function Stat({ title, value, sub, children }: { title: string; value: string; sub?: string; children?: ReactNode }) {
  return (
    <Card title={title}>
      <div className="text-[22px] font-semibold tabular-nums tracking-[-0.01em]">{value}</div>
      {sub && <div className="mt-0.5 text-[12px] text-text-3">{sub}</div>}
      {children && <div className="mt-3">{children}</div>}
    </Card>
  )
}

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

const FindingRow = ({ name, f, children }: { name: string; f: Finding | null; children?: ReactNode }) =>
  f && (
    <Row name={name} detail={f.detail}>
      <StatusChip status={f.status} label={f.label} />
      {children}
    </Row>
  )

/** What each active firewalld zone lets in (read through the sidecar). */
function OpenToNetwork({ fw }: { fw: Checked<FirewallDetails> }) {
  if (!fw.ok)
    return (
      <Row name="Open to the network" detail={fw.message}>
        <StatusChip status="unknown" label="Unable to verify" />
      </Row>
    )
  const zones = Object.entries(fw.value.zones)
  return (
    <>
      {fw.value.panicMode && <Row name="Emergency block" detail="firewalld’s panic mode is on: all network traffic is blocked.">On</Row>}
      {zones.map(([name, z]) => {
        const { everything, items } = zoneOpenings(z)
        const on = [...z.interfaces, ...z.sources]
        return (
          <Row key={name} name={zones.length > 1 ? `Open to the network (${name})` : 'Open to the network'} detail={`firewalld zone “${name}”${on.length ? `, used by ${on.join(', ')}` : ''}. ${everything ? 'This zone lets every incoming connection in.' : 'Other computers on these networks can reach these services.'}`}>
            <span className="inline-block max-w-64 break-words">{everything ? 'Everything' : items.length ? items.join(', ') : 'Nothing'}</span>
          </Row>
        )
      })}
    </>
  )
}

export function Overview() {
  const mode = useApp((s) => s.settings.mode)
  const onboarded = useApp((s) => s.settings.onboarded)
  const [info, setInfo] = useState<SystemInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [fw, setFw] = useState<Checked<FirewallDetails> | null>(null)
  const [nft, setNft] = useState<Checked<NftState> | null>(null)
  const [checkingNft, setCheckingNft] = useState(false)
  const stats = useLiveStats()

  const load = (refresh = false) =>
    window.simpleManager
      .systemInfo(refresh)
      .then((i) => {
        setInfo(i)
        setError(null)
        void window.simpleManager.firewallDetails().then(setFw)
      })
      .catch((e: Error) => setError(e.message))
  useEffect(() => void load(), [])

  const advanced = mode === 'advanced'
  return (
    <>
      <PageHeader
        title="Overview"
        description="What Simple Manager found on this computer. Everything here is read from the system; nothing has been changed."
        actions={
          <Btn onClick={() => void load(true)}>
            <RefreshCw className="size-3.5" />
            Check again
          </Btn>
        }
      />

      <LogOutBanner />
      {!onboarded && (
        <Card className="mb-4 border-accent/40 bg-accent-soft">
          <div className="flex items-start justify-between gap-4">
            <div className="text-[13px] leading-relaxed">
              <p className="font-semibold">Welcome to Simple Manager</p>
              <p className="mt-1 text-text-2">
                Simple Manager shows you what is on your computer and how it is protected. It never changes anything without first showing you what will change and asking you. Sections marked as not available yet arrive in later versions. Turn on <b>Advanced mode</b> in Settings to see the raw evidence behind every result.
              </p>
            </div>
            <Btn variant="primary" onClick={() => void updateSettings({ onboarded: true })}>
              Got it
            </Btn>
          </div>
        </Card>
      )}

      {error && <Card className="mb-4 text-danger">Couldn’t read this computer’s details: {error}</Card>}

      <div className="mb-4 grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-4">
        {stats ? (
          <>
            {stats.disks.map((d) => (
              <Stat key={d.mount} title={stats.disks.length > 1 ? `Storage (${d.mount})` : 'Storage'} value={`${bytes(d.free)} free`} sub={`of ${bytes(d.total)}`}>
                <Meter label="Storage" used={d.total - d.free} total={d.total} />
              </Stat>
            ))}
            <Stat title="Memory" value={`${bytes(stats.memory.available)} available`} sub={`of ${bytes(stats.memory.total)}`}>
              <Meter label="Memory" used={stats.memory.total - stats.memory.available} total={stats.memory.total} />
            </Stat>
            <Stat title="Processor" value={`${stats.cpu.cores} threads`} sub={stats.cpu.model}>
              {stats.cpu.load && <div className="text-[12px] text-text-2">Load (1, 5, 15 min): {stats.cpu.load.map((l) => l.toFixed(2)).join(', ')}</div>}
            </Stat>
            {stats.battery && (
              <Stat title="Battery" value={`${stats.battery.percent}%`} sub={stats.battery.status}>
                {stats.battery.healthPercent !== null && <div className="text-[12px] text-text-2">Holds {stats.battery.healthPercent}% of its original charge</div>}
              </Stat>
            )}
          </>
        ) : (
          <Card>
            <span className="text-text-3">Reading live numbers…</span>
          </Card>
        )}
      </div>

      {info && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="This computer">
            <Row name="System">{info.os.name}</Row>
            {advanced && <Row name="Kernel">{info.os.kernel}</Row>}
            <Row name="Processor type">{info.arch === 'x64' ? 'x86-64 (Intel/AMD)' : info.arch === 'arm64' ? 'ARM64' : info.arch}</Row>
            {info.desktop.environment && <Row name="Desktop">{[info.desktop.environment, info.desktop.session === 'wayland' ? 'Wayland' : info.desktop.session === 'x11' ? 'X11' : null].filter(Boolean).join(' on ')}</Row>}
            {info.os.immutable && <Row name="System type" detail="The system is installed as one image; apps are added with Flatpak or layered packages.">Image-based</Row>}
            {stats && <Row name="Running for">{duration(stats.uptimeSec)}</Row>}
            <Row name="Your account">{info.user.admin === null ? 'Unable to verify' : info.user.admin ? 'Can make administrator changes' : 'Standard account'}</Row>
          </Card>

          <Card title="Protection">
            <FindingRow name="Firewall" f={nft?.ok ? nftFinding(nft.value) : firewalldFinding(info, fw?.ok ? fw.value : null)}>
              {info.firewall.backend === 'nftables' && info.firewall.running === null && info.install.privileged && !nft?.ok && (
                <div className="mt-2">
                  <Btn
                    disabled={checkingNft}
                    onClick={() => {
                      setCheckingNft(true)
                      void window.simpleManager
                        .firewallCheckNft()
                        .then(setNft)
                        .finally(() => setCheckingNft(false))
                    }}
                  >
                    {checkingNft ? 'Waiting for your password…' : 'Check with administrator rights'}
                  </Btn>
                  {nft && !nft.ok && (
                    <p role="status" className="mt-1 max-w-64 text-[12px] text-text-2">
                      {nft.message}
                    </p>
                  )}
                </div>
              )}
            </FindingRow>
            {fw && <OpenToNetwork fw={fw} />}
            <FindingRow name="App confinement" f={macFinding(info)} />
            <FindingRow name="Secure Boot" f={secureBootFinding(info)} />
            <p className="mt-3 text-[12px] leading-relaxed text-text-3">
              These are only the settings Simple Manager could read directly.{' '}
              <button type="button" className="text-accent-ink underline" onClick={() => go('security')}>
                Open the Security Center
              </button>{' '}
              for every check, what it found and why it matters.
            </p>
          </Card>

          <Card title="Where your software comes from">
            {info.packageManagers.length ? (
              <div className="flex flex-wrap gap-1.5">
                {info.packageManagers.map((t) => (
                  <span key={t.id} title={advanced ? t.path : undefined} className="rounded-md bg-hover px-2 py-1 text-[12px]">
                    {t.label}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-[13px] text-text-3">No supported package manager was found.</p>
            )}
            {info.developerTools.length > 0 && (
              <>
                <div className="mb-1.5 mt-3 text-[12px] font-medium text-text-2">Developer tools</div>
                <div className="flex flex-wrap gap-1.5">
                  {info.developerTools.map((t) => (
                    <span key={t.id} title={advanced ? t.path : undefined} className="rounded-md bg-hover px-2 py-1 text-[12px]">
                      {t.label}
                      {t.scope === 'user' && <span className="text-text-2"> · yours</span>}
                    </span>
                  ))}
                </div>
              </>
            )}
          </Card>

          <Card title="What Simple Manager can change">
            <Row name="How it was installed">{INSTALL_LABEL[info.install.kind]}</Row>
            <Row name="System settings" detail={info.install.reason}>
              <StatusChip status={info.install.privileged ? 'healthy' : 'unsupported'} label={info.install.privileged ? 'Can change, with your password' : 'View only'} />
            </Row>
            <Row name="Apps" detail="Removed by the system’s own package manager or the app’s own uninstaller, which asks for a password if it needs one. Simple Manager never runs as administrator for this, so it works in every copy.">
              <span className="text-[12.5px] text-text-2">After you review</span>
            </Row>
          </Card>
        </div>
      )}

      {info && advanced && (
        <Card title="Raw detection data" className="mt-4">
          <p className="mb-2 text-[12px] text-text-3">Detected {new Date(info.detectedAt).toLocaleString()}.</p>
          <pre className="max-h-[360px] overflow-auto rounded-lg bg-panel-2 p-3 font-mono text-[11.5px] leading-relaxed select-text">{JSON.stringify({ ...info, firewallDetails: fw, nftables: nft }, null, 2)}</pre>
        </Card>
      )}
    </>
  )
}
