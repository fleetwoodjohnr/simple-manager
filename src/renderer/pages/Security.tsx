import { useEffect, useState } from 'react'
import { AlertTriangle, Lightbulb, Loader2, RefreshCw, ShieldAlert } from 'lucide-react'
import type { HardeningChange, HardeningLevel, HardeningStatus, SecurityFinding, SecurityReport, Severity, SshServer, Vulnerability } from '../../shared/ipc-types'
import { Btn, Card, Modal, PageHeader, Segmented, StatusChip, cx, Switch } from '../ui'
import { VpnPage } from './Vpn'
import { go, updateSettings, useApp } from '../app/store'
import { useChanges } from './changes'

// In words and an icon, never colour alone. A suggestion is a finding too: not the “unable to verify” status.
const SEVERITY: Record<Severity, [string, string, typeof ShieldAlert]> = { critical: ['Critical', 'var(--st-bad)', ShieldAlert], serious: ['High', 'var(--st-bad)', ShieldAlert], warning: ['Medium', 'var(--st-warn)', AlertTriangle], low: ['Suggestion', 'var(--text-2)', Lightbulb] }
const FIELDS: [Exclude<keyof SecurityFinding, 'fix'>, string][] = [
  ['why', 'Why it matters'],
  ['risk', 'What could happen'],
  ['recommended', 'Recommended'],
  ['benefit', 'Security benefit'],
  ['compatibility', 'Compatibility'],
  ['performance', 'Performance'],
  ['admin', 'Administrator rights'],
  ['restart', 'Restart'],
  ['reversible', 'Can it be undone'],
  ['source', 'Recommendation source'],
  ['verified', 'How it was checked']
]
// Findings from firewalld's zones and settings: the Firewall page shows what they're about
const FROM_ZONES = new Set(['open-zone', 'wide-open', 'samba-client', 'high-risk', 'medium-risk', 'sshd-reachable', 'loose-default-zone', 'logging-off'])
const Items = ({ label, items }: { label: string; items: string[] }) => (
  <ul aria-label={label} className="mt-1 list-disc pl-5 text-[12.5px] leading-relaxed text-text-2">
    {items.map((i) => (
      <li key={i}>{i.charAt(0).toUpperCase() + i.slice(1)}</li>
    ))}
  </ul>
)

export function SecurityPage() {
  const [tab, setTab] = useState<'checks' | 'vpn'>('checks')
  return (
    <>
      <div className="mb-4">
        <Segmented
          label="Security Center section"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'checks', label: 'Checks' },
            { value: 'vpn', label: 'VPN' }
          ]}
        />
      </div>
      {tab === 'checks' ? <Checks /> : <VpnPage />}
    </>
  )
}

function Checks() {
  const [report, setReport] = useState<SecurityReport | null>(null)
  const [vulns, setVulns] = useState<{ items: Vulnerability[]; catalog: boolean; checkedAt: number | null } | { error: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const ignored = useApp((s) => s.settings.ignoredFindings)
  const [review, setReview] = useState<SecurityFinding | null>(null)
  const [hardening, setHardening] = useState<HardeningStatus | null>(null)
  const [ssh, setSsh] = useState<SshServer | null>(null)
  const [step, setStep] = useState<HardeningChange | 'adopt' | null>(null)
  const [fetching, setFetching] = useState<string | null>(null)
  async function downloadKev() {
    setFetching('Downloading…')
    const r = await window.simpleManager.securityDownloadKev().catch((e: Error) => ({ ok: false as const, message: e.message }))
    setFetching(r.ok ? null : r.message)
    if (r.ok) await load()
  }
  async function load() {
    setBusy(true)
    setError(null)
    try {
      const [r, h, s] = await Promise.all([window.simpleManager.securityReport(), window.simpleManager.hardeningStatus().catch(() => null), window.simpleManager.sshStatus().catch(() => null)])
      setSsh(s)
      setReport(r)
      setHardening(h)
      void window.simpleManager.securityVulnerabilities().then((v) => setVulns(v.ok ? v.value : { error: v.message }), (e: Error) => setVulns({ error: e.message }))
      return r
    } catch (e) {
      setError(`Couldn’t run the checks: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void load(), [])

  const { working, act, view, list } = useChanges({ changes: report?.changes ?? [], load, busy, settled: () => (setReview(null), setStep(null)) })

  const ignore = (key: string, on: boolean) => void updateSettings({ ignoredFindings: on ? [...ignored.filter((k) => k !== key), key] : ignored.filter((k) => k !== key) })
  const shown = report?.findings.filter((f) => !ignored.includes(f.key)) ?? []
  const hidden = report?.findings.filter((f) => ignored.includes(f.key)) ?? []

  return (
    <>
      <PageHeader
        title="Security Center"
        description="What Simple Manager checked on this computer and what it found. Each finding says what you could do and what that would affect. Nothing changes unless you review a fix and confirm it, and every fix can be undone."
        actions={
          <Btn onClick={() => void load()} disabled={busy}>
            <RefreshCw className={cx('size-3.5', busy && 'animate-spin')} />
            Check again
          </Btn>
        }
      />
      {error && (
        <p role="alert" className="mb-3 rounded-lg border border-border bg-panel p-3 text-[13px] text-[var(--st-bad)]">
          {error}
        </p>
      )}
      {!report && !error && (
        <p role="status" className="flex items-center gap-2 text-[13px] text-text-2">
          <Loader2 className="size-4 animate-spin" /> Checking this computer…
        </p>
      )}
      {report && (
        <>
          <p role="status" className="mb-3 text-[12.5px] text-text-2">
            {shown.length ? `${shown.length} finding${shown.length === 1 ? '' : 's'}` : 'No findings'}
            {hidden.length ? ` (${hidden.length} ignored)` : ''} · checked {new Date(report.checkedAt).toLocaleTimeString()}
          </p>
          {view}
          {report.problems.length > 0 && (
            <ul aria-label="Problems while checking" className="mb-3 list-disc pl-5 text-[12px] text-text-2">
              {report.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          {shown.length > 0 && (
            <ul aria-label="Findings" className="mb-4 flex flex-col gap-2">
              {shown.map((f) => (
                <FindingItem
                  key={f.key}
                  f={f}
                  action={
                    <>
                      {f.fix && !f.fix.unavailable && (
                        <Btn variant="primary" onClick={() => setReview(f)}>
                          {f.fix.label}…
                        </Btn>
                      )}
                      <Btn onClick={() => ignore(f.key, true)}>Ignore</Btn>
                    </>
                  }
                />
              ))}
            </ul>
          )}
          <Card title="What was checked" className="mb-3">
            {report.checked.length ? <Items label="Checked" items={report.checked} /> : <p className="text-[12.5px] text-text-2">Nothing could be checked on this system.</p>}
            <h3 className="mt-3 text-[12.5px] font-semibold text-text-2">Not checked yet</h3>
            <Items label="Not checked yet" items={report.notChecked} />
          </Card>
          {report.exploited && (
            <Card title="Vulnerabilities attackers are using" className="mb-3">
              <p className="mb-2 text-[12.5px] text-text-2">
                CISA, the US cybersecurity agency, lists vulnerabilities it has seen used in attacks. Simple Manager checks the security updates waiting for this computer against it. Downloading the list (about 2 MB from cisa.gov) sends nothing about this computer: the check is made here. It covers only flaws with an update waiting.
              </p>
              <div className="flex flex-wrap items-center gap-3 text-[12.5px]">
                <span>{report.exploited.catalog ? `List of ${new Date(report.exploited.catalog.released).toLocaleDateString(undefined, { timeZone: 'UTC' })} (version ${report.exploited.catalog.version}), downloaded ${new Date(report.exploited.catalog.fetchedAt).toLocaleString()}.` : 'Not downloaded yet.'}</span>
                <Btn size="sm" disabled={fetching === 'Downloading…'} onClick={() => void downloadKev()}>
                  {fetching === 'Downloading…' && <Loader2 className="size-3.5 animate-spin" />}
                  {report.exploited.catalog ? 'Download it again' : 'Download CISA’s list'}
                </Btn>
              </div>
              {fetching && fetching !== 'Downloading…' && (
                <p role="alert" className="mt-2 text-[12.5px]">
                  {fetching}
                </p>
              )}
            </Card>
          )}
          <Card title="Known vulnerabilities" className="mb-3" actions={<Btn size="sm" onClick={() => go('updates')}>Open Updates</Btn>}>
            <p className="mb-2 text-[12.5px] leading-relaxed text-text-2">
              Flaws with a published fix waiting for this computer, as your distribution and app sources describe them. Their advisories account for fixes copied into older versions, so an old-looking version number alone is never counted. Nothing is sent anywhere to check.
            </p>
            {!vulns && <p className="text-[12.5px] text-text-3">Reading the last update check…</p>}
            {vulns && 'error' in vulns && <p className="text-[12.5px]">Couldn’t be read: {vulns.error}</p>}
            {vulns && !('error' in vulns) && (
              <>
                <p className="mb-2 text-[12.5px]">
                  {vulns.items.length ? `${vulns.items.length} waiting update${vulns.items.length === 1 ? ' fixes' : 's fix'} named vulnerabilities.` : 'No waiting update names a vulnerability.'} As of the update check of {vulns.checkedAt ? new Date(vulns.checkedAt).toLocaleString() : 'this session'}.
                  {!vulns.catalog && vulns.items.length > 0 && ' Download CISA’s list above to see which are used in attacks.'}
                </p>
                {vulns.items.length > 0 && (
                  <ul aria-label="Known vulnerabilities" className="divide-y divide-border text-[12.5px]">
                    {vulns.items.map((v) => (
                      <li key={`${v.source}:${v.name}`} className="py-2">
                        <span className="font-medium">{v.name}</span>{' '}
                        <span className="text-text-3">
                          {v.installed ?? '?'} → {v.fixed ?? '?'}
                        </span>
                        {v.exploited.length > 0 && <StatusChip status="at-risk" label="Used in attacks" />}
                        <span className="block text-text-2">
                          {v.cves.slice(0, 8).join(', ')}
                          {v.cves.length > 8 ? ` and ${v.cves.length - 8} more` : ''}
                          {v.exploited.length > 0 && ` (seen exploited: ${v.exploited.join(', ')})`}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </Card>
          {hardening && (hardening.own || hardening.firewallGui || !hardening.unavailable) && <HardeningCard h={hardening} choose={setStep} />}
          {ssh && (
            <Card title="SSH server" className="mb-3">
              <div className="flex items-start justify-between gap-4">
                <p className="text-[12.5px] leading-relaxed text-text-2">
                  Lets other computers sign in to this one.{' '}
                  {ssh.on ? `On: ${ssh.running ? 'running' : 'not running now'}${ssh.atBoot ? ', and starts with the computer' : ', but doesn’t start with the computer'}.` : 'Off: not running, and doesn’t start with the computer.'} {ssh.unavailable ?? 'Turning it off doesn’t end sessions already signed in. Your system asks for an administrator password.'}
                </p>
                {!ssh.unavailable && <Switch checked={ssh.on} label="SSH server" // The switch follows at once: the whole recheck can take a while
                    onChange={(on) => !working && void act(window.simpleManager.sshSet(on).finally(async () => setSsh(await window.simpleManager.sshStatus())), () => (on ? 'The SSH server is on.' : 'The SSH server is off.'))} />}
              </div>
            </Card>
          )}
          {report.drives && report.drives.length > 0 && (
            <Card title="Encryption" className="mb-3">
              <p className="mb-2 text-[12.5px] text-text-2">How each drive’s partitions are protected if the computer is lost or stolen: an encrypted one can’t be read without its passphrase or key.</p>
              {report.drives.map((d) => (
                <div key={d.name} className="mb-2 last:mb-0">
                  <h3 className="text-[12.5px] font-semibold">
                    {d.name} <span className="font-normal text-text-3">({d.size})</span>
                  </h3>
                  <ul aria-label={`Drive ${d.name}`} className="mt-1 flex flex-col gap-1 text-[12.5px]">
                    {d.partitions.map((p) => (
                      <li key={p.name} className="flex flex-wrap items-baseline gap-x-2">
                        <span className="min-w-28 text-text-2">{p.name}</span>
                        <StatusChip status={p.encryption ? 'protected' : p.startup || !p.fs ? 'unsupported' : 'attention'} label={p.encryption ? `Encrypted (${p.encryption})${p.unlocked ? ', unlocked now' : ', locked'}` : 'Not encrypted'} />
                        <span className="text-text-3">
                          {p.size}
                          {p.fs && ` · ${p.fs}`}
                          {p.mounts.length > 0 && ` · ${p.mounts.join(', ')}`}
                          {!p.encryption && p.startup && ' · normally unencrypted: it holds the startup files, not your data'}
                          {!p.encryption && !p.fs && ' · holds no filesystem'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </Card>
          )}
          {list}
          {hidden.length > 0 && (
            <Card title="Ignored">
              <ul aria-label="Ignored findings" className="flex flex-col gap-2">
                {hidden.map((f) => (
                  <FindingItem key={f.key} f={f} action={<Btn onClick={() => ignore(f.key, false)}>Show again</Btn>} />
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
      <Modal
        open={!!review}
        onOpenChange={(o) => !o && !working && setReview(null)}
        title={review?.fix?.label ?? ''}
        description={review?.title}
        footer={
          <>
            <Btn disabled={working} onClick={() => setReview(null)}>
              Cancel
            </Btn>
            <Btn variant="primary" disabled={working} onClick={() => review && void act(window.simpleManager.securityFix(review.key), (c) => (c ? `Done: ${c.label}.${c.note ? ` ${c.note}` : ''}` : 'Nothing needed changing: it was already fixed.'))}>
              {working && <Loader2 className="size-3.5 animate-spin" />}
              {working ? 'Changing…' : 'Fix now'}
            </Btn>
          </>
        }
      >
        {review?.fix && (
          <dl aria-label="What this fix does" className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-[12.5px]">
            <dt className="text-text-3">What changes</dt>
            <dd className="leading-relaxed">{review.fix.does}</dd>
            <dt className="text-text-3">Compatibility</dt>
            <dd className="leading-relaxed">{review.compatibility}</dd>
            <dt className="text-text-3">Undo</dt>
            <dd className="leading-relaxed">From “Changes made here” on this page, at any time.{review.fix.confirmSeconds ? ` It also reverts by itself after ${review.fix.confirmSeconds} seconds unless you keep it.` : ''}</dd>
            <dt className="text-text-3">Password</dt>
            <dd className="leading-relaxed">{review.fix.admin ? 'Needs administrator rights: your system asks for an administrator password, unless it already lets you make this change (Fedora Workstation and KDE let administrators change the firewall without one).' : 'Not needed: this is your own setting.'}</dd>
          </dl>
        )}
      </Modal>
      <HardeningReview step={step} h={hardening} working={working} close={() => setStep(null)} act={act} />
    </>
  )
}

const LEVELS: { value: HardeningLevel; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'basic', label: 'Basic' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'strict', label: 'Strict' }
]
// From Fedora Firewall GUI's level descriptions (data/dns_levels.py, encryption_levels.py), shortened
const DNS: Record<HardeningLevel, [string, string]> = {
  off: ['Fedora’s default: lookups go out unencrypted to the servers each network gives, and nothing checks the answers.', 'Nothing.'],
  basic: ['Lookups are encrypted (DNS over TLS) when the server allows it, answers are checked (DNSSEC) when the domain is signed, and answers are cached.', 'Nothing: where a network can’t do either, lookups work as before.'],
  balanced: ['Basic, plus this computer stops asking for and answering bare names on the local network (LLMNR and multicast DNS), a common way to trick computers on shared Wi-Fi.', 'Reaching other computers by a bare name or a .local name stops working, unless “Local network names” is on.'],
  strict: ['Lookups must be encrypted and answers verified, or there is no answer.', 'Lookups fail on networks whose servers don’t offer DNS over TLS (choose a provider that does on the Network page), and on hotel and café sign-in pages; a few sites with broken DNSSEC fail too.']
}
const CRYPTO: Record<HardeningLevel, [string, string]> = {
  off: ['The system crypto policy goes back to what it was before the first change, and the SSH server settings written for these levels are removed.', 'Nothing.'],
  basic: ['Keeps the DEFAULT crypto policy. The SSH server refuses root logins and empty passwords, turns off X11 forwarding and allows three password tries.', 'Only logging in over SSH as root.'],
  balanced: ['Crypto policy DEFAULT:NO-SHA1: SHA-1 signatures are refused everywhere. SSH as Basic with a 30-second login window, and password logins off if an SSH key is set up here (otherwise they stay on, so you can’t be locked out).', 'Servers still using SHA-1 certificates fail to connect.'],
  strict: ['Crypto policy FUTURE: TLS 1.2 or later with forward-secret ciphers only, and RSA keys of 3072 bits or more. SSH limited to modern ciphers.', 'Older websites, VPN servers, mail servers, printers and SSH to older computers stop connecting.']
}
const NAMES = 'Names ending in .local (printers, other computers) are looked up, on the networks NetworkManager allows it for; this computer’s own name is never announced.'
const label = (l: HardeningLevel) => LEVELS.find((x) => x.value === l)!.label

function HardeningCard({ h, choose }: { h: HardeningStatus; choose: (c: HardeningChange | 'adopt') => void }) {
  const ff = h.firewallGui
  const now = h.own ?? ff ?? { dns: 'off' as const, localNames: false, crypto: 'off' as const, sshNote: null }
  const locked = !!ff || !!h.unavailable
  return (
    <Card title="DNS protection, encryption and SSH" className="mb-3">
      {ff ? (
        <div role="note" className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-[var(--st-warn)] p-2.5 text-[12.5px]">
          <p className="min-w-0 flex-1">
            Fedora Firewall GUI set these. Take them over to change them here: Simple Manager keeps the same settings under its own files, so nothing changes in effect.
            {h.firewallGuiInstalled && ' Its administrator helper is still installed; uninstall Fedora Firewall GUI too.'}
          </p>
          {!h.unavailable && (
            <Btn variant="primary" onClick={() => choose('adopt')}>
              Take them over…
            </Btn>
          )}
        </div>
      ) : (
        h.own?.adopted && <p className="mb-2 text-[12.5px] text-text-2">Taken over from Fedora Firewall GUI.</p>
      )}
      {h.unavailable && <p className="mb-2 text-[12.5px] text-text-2">{h.unavailable}</p>}
      <dl className="grid grid-cols-[max-content_1fr] items-center gap-x-4 gap-y-3 text-[12.5px]">
        <dt className="text-text-3">DNS protection</dt>
        <dd>
          {locked ? label(now.dns) : <Segmented label="DNS protection" value={now.dns} options={LEVELS} onChange={(v) => v !== now.dns && choose({ what: 'dns', level: v })} />}
          <span className="block text-text-2">{DNS[now.dns][0]}</span>
        </dd>
        <dt className="text-text-3">Local network names</dt>
        <dd>
          {locked ? (now.localNames ? 'On' : 'Off') : <Segmented label="Local network names" value={now.localNames ? 'on' : 'off'} options={[{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }]} onChange={(v) => v === 'on' !== now.localNames && choose({ what: 'local-names', on: v === 'on' })} />}
          {now.localNames && <span className="block text-text-2">{NAMES}</span>}
        </dd>
        <dt className="text-text-3">Encryption and SSH</dt>
        <dd>
          {locked || !h.policy ? label(now.crypto) : <Segmented label="Encryption and SSH" value={now.crypto} options={LEVELS} onChange={(v) => v !== now.crypto && choose({ what: 'crypto', level: v })} />}
          <span className="block text-text-2">{h.policy ? `${CRYPTO[now.crypto][0]} Crypto policy now: ${h.policy}.` : 'This system has no crypto policies (update-crypto-policies, on Fedora and RHEL), so this level can’t be set here.'}</span>
          {now.sshNote && <span className="block text-text-3">{now.sshNote}</span>}
        </dd>
      </dl>
    </Card>
  )
}

function HardeningReview({ step, h, working, close, act }: { step: HardeningChange | 'adopt' | null; h: HardeningStatus | null; working: boolean; close: () => void; act: ReturnType<typeof useChanges>['act'] }) {
  const adopt = step === 'adopt'
  const c = adopt ? null : step
  const [does, breaks] = !c ? ['', ''] : c.what === 'dns' ? DNS[c.level!] : c.what === 'crypto' ? CRYPTO[c.level!] : c.on ? [NAMES, 'Nothing.'] : ['Names ending in .local are no longer looked up at the Balanced and Strict levels.', 'Reaching printers and other computers by a .local name.']
  const ff = h?.firewallGui
  const title = adopt ? 'Take over Fedora Firewall GUI’s settings' : c?.what === 'dns' ? `DNS protection: ${label(c.level!)}` : c?.what === 'crypto' ? `Encryption and SSH: ${label(c.level!)}` : `Local network names: ${c?.on ? 'On' : 'Off'}`
  const run = () => (adopt ? act(window.simpleManager.hardeningAdopt(), () => 'Done: Simple Manager has Fedora Firewall GUI’s settings now, unchanged. Its files were removed.') : c && act(window.simpleManager.hardeningSet(c), (r) => (r ? `Done: ${r.label}.${r.note ? ` ${r.note}` : ''}` : 'Nothing needed changing.')))
  return (
    <Modal
      open={!!step}
      onOpenChange={(o) => !o && !working && close()}
      title={title}
      footer={
        <>
          <Btn disabled={working} onClick={close}>
            Cancel
          </Btn>
          <Btn variant="primary" disabled={working} onClick={() => void run()}>
            {working && <Loader2 className="size-3.5 animate-spin" />}
            {working ? 'Changing…' : adopt ? 'Take over' : 'Change'}
          </Btn>
        </>
      }
    >
      <dl aria-label="What this does" className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-[12.5px]">
        {adopt && ff ? (
          <>
            <dt className="text-text-3">What changes</dt>
            <dd className="leading-relaxed">
              Nothing in effect. DNS protection stays {label(ff.dns)}
              {ff.localNames ? ' with local network names on' : ''}, and encryption and SSH stay {label(ff.crypto)}. Simple Manager writes the same settings under its own file names and removes Fedora Firewall GUI’s, then checks that systemd-resolved reports the same settings; if anything differs, it puts everything back.
            </dd>
            <dt className="text-text-3">Refused if</dt>
            <dd className="leading-relaxed">One of its files was edited by hand, or the crypto policy was changed since. Then nothing changes.</dd>
            <dt className="text-text-3">Afterwards</dt>
            <dd className="leading-relaxed">Change the levels here; “Off” puts back the crypto policy from before Fedora Firewall GUI ({ff.previousPolicy ?? 'DEFAULT'}). Networks it set to use a DNS provider keep it: change those on the Network page.</dd>
          </>
        ) : (
          <>
            <dt className="text-text-3">What changes</dt>
            <dd className="leading-relaxed">{does}</dd>
            <dt className="text-text-3">May stop working</dt>
            <dd className="leading-relaxed">{breaks}</dd>
            <dt className="text-text-3">Undo</dt>
            <dd className="leading-relaxed">
              From “Changes made here” on this page.{c?.what === 'dns' && c.level === 'strict' ? ' It also reverts by itself after 60 seconds unless you keep it, in case lookups stop working.' : ''}
              {c?.what === 'crypto' ? ' Programs pick up a new crypto policy when they start, so restart when convenient.' : ''}
            </dd>
          </>
        )}
        <dt className="text-text-3">Password</dt>
        <dd className="leading-relaxed">Needs administrator rights: your system asks for an administrator password. These settings apply to everyone on this computer.</dd>
      </dl>
    </Modal>
  )
}

function FindingItem({ f, action }: { f: SecurityFinding; action: React.ReactNode }) {
  const [label, color, Icon] = SEVERITY[f.severity]
  return (
    <li className="rounded-xl border border-border bg-panel p-3">
      <div className="flex flex-wrap items-start gap-3">
        <span data-severity={f.severity} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-panel px-2 py-0.5 text-[12px] font-medium" style={{ color }}>
          <Icon className="size-3.5" aria-hidden="true" />
          {label}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-semibold">{f.title}</p>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-text-2">{f.detail}</p>
          {f.fix?.unavailable && <p className="mt-1 text-[12px] leading-relaxed text-text-3">Simple Manager can’t fix this from here. {f.fix.unavailable}</p>}
          {FROM_ZONES.has(f.key.split(':')[0]) && (
            <button type="button" className="mt-1 text-[12px] text-accent-ink underline" onClick={() => go('firewall')}>
              Review the firewall’s settings
            </button>
          )}
        </div>
        {action}
      </div>
      <details className="mt-2 text-[12.5px]">
        <summary className="cursor-pointer text-text-2">Learn more</summary>
        <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5">
          {FIELDS.map(([k, name]) => (
            <div key={k} className="contents">
              <dt className="text-text-3">{name}</dt>
              <dd className="leading-relaxed">{f[k]}</dd>
            </div>
          ))}
        </dl>
      </details>
    </li>
  )
}
