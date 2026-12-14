// Privacy (spec §18): GNOME's own privacy switches, what the desktop portal let apps use, problem reporting, and what
// this computer shows the local network. Switches are reviewed before they change and can be restored.
import { useEffect, useState, type ReactNode } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import type { PortalKind, PrivacyName, PrivacyStatus } from '../../shared/ipc-types'
import { Btn, Card, Modal, PageHeader, StatusChip, cx } from '../ui'
import { useChanges } from './changes'

/** What each switch is, and what turning it off and on changes. */
const SWITCHES: Record<PrivacyName, { name: string; off: string; on: string; offDoes: string; onDoes: string }> = {
  camera: {
    name: 'Camera',
    off: 'Turn off the camera for apps',
    on: 'Let apps ask for the camera',
    offDoes: 'Apps that ask the desktop portal for the camera (most Flatpak apps) are refused. Programs that open the camera directly, as most apps installed from packages do, aren’t stopped.',
    onDoes: 'Apps can ask the desktop portal for the camera again; each one is asked about the first time.'
  },
  microphone: {
    name: 'Microphone',
    off: 'Turn off the microphone for apps',
    on: 'Let apps ask for the microphone',
    offDoes: 'Apps that ask the desktop portal for the microphone are refused. Most apps, Flatpak ones included, reach it through the sound system instead, and keep it.',
    onDoes: 'Apps can ask the desktop portal for the microphone again.'
  },
  location: {
    name: 'Location services',
    off: 'Turn off location services',
    on: 'Turn on location services',
    offDoes: 'GNOME stops telling apps where this computer is. The automatic time zone and Night Light’s sunset schedule can’t use it either.',
    onDoes: 'Apps can ask where this computer is. GNOME works it out from the Wi-Fi networks nearby, which may mean looking them up online.'
  },
  'recent-files': {
    name: 'Recently used files',
    off: 'Stop remembering recently used files',
    on: 'Remember recently used files',
    offDoes: 'GTK apps (most GNOME apps, and the file chooser) stop adding the files you open to the recent files list.',
    onDoes: 'GTK apps list the files you open under Recent again.'
  },
  'app-usage': {
    name: 'App usage',
    off: 'Stop remembering which apps you use',
    on: 'Remember which apps you use',
    offDoes: 'GNOME stops recording which apps you use, which it uses to order apps in search.',
    onDoes: 'GNOME records which apps you use again, to put them first in search.'
  }
}
const KIND: Record<PortalKind, string> = { camera: 'Camera', microphone: 'Microphone', location: 'Location', background: 'Running in the background' }

function Item({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-text-3">{name}</dt>
      <dd className="leading-relaxed">{children}</dd>
    </>
  )
}

export function PrivacyPage() {
  const [data, setData] = useState<PrivacyStatus | { error: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState<{ name: PrivacyName; on: boolean } | null>(null)
  async function load() {
    setBusy(true)
    try {
      const s = await window.simpleManager.privacyStatus()
      setData(s)
      return s
    } catch (e) {
      setData({ error: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void load(), [])
  const d = data && 'switches' in data ? data : null
  const { working, act, view, list } = useChanges({ changes: d?.changes ?? [], load, busy, settled: () => setReview(null) })
  const sw = review && SWITCHES[review.name]

  function Switch({ name }: { name: PrivacyName }) {
    const s = SWITCHES[name]
    const on = d?.switches?.[name] ?? null
    return (
      <li className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-40 font-medium">{s.name}</span>
        {on === null ? <StatusChip status="unknown" label="Couldn’t be read" /> : <span className="text-text-2">{on ? 'On' : 'Off'}</span>}
        {on !== null && !d?.unavailable && (
          <Btn size="sm" className="ml-auto" onClick={() => setReview({ name, on: !on })}>
            {on ? 'Turn off…' : 'Turn on…'}
          </Btn>
        )}
      </li>
    )
  }

  return (
    <>
      <PageHeader
        title="Privacy"
        description="What apps may use and what this computer keeps or shares about you. Reading asks for nothing; each change is shown to you before it’s made."
        actions={
          <Btn onClick={() => void load()} disabled={busy}>
            <RefreshCw className={cx('size-3.5', busy && 'animate-spin')} />
            Check again
          </Btn>
        }
      />
      {!data && <p className="text-[13px] text-text-2">Reading privacy settings…</p>}
      {data && 'error' in data && (
        <p role="alert" className="text-[13px]">
          Privacy settings couldn’t be read: {data.error}
        </p>
      )}
      {d && (
        <>
          {view}
          {d.unavailable && <p className="mb-3 text-[12.5px] text-text-3">{d.unavailable}</p>}
          {d.switches && (
            <>
              <Card title="Camera, microphone and location" className="mb-3">
                <ul className="flex flex-col gap-2 text-[13px]">
                  <Switch name="camera" />
                  <Switch name="microphone" />
                  <Switch name="location" />
                </ul>
              </Card>
              <Card title="History" className="mb-3">
                <ul className="flex flex-col gap-2 text-[13px]">
                  <Switch name="recent-files" />
                  <Switch name="app-usage" />
                </ul>
              </Card>
            </>
          )}
          {d.apps && (
            <Card title="What apps asked for" className="mb-3">
              <p className="mb-2 text-[12.5px] text-text-2">Answers given when an app asked through the desktop portal (Flatpak apps, mostly). Apps that don’t ask aren’t listed. Each Flatpak app’s own permissions are under Applications.</p>
              <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-[12.5px]">
                {(Object.keys(KIND) as PortalKind[]).map((k) => {
                  const apps = d.apps![k]
                  const name = (a: string) => a || 'programs outside a sandbox'
                  const yes = apps?.filter((a) => a.allowed).map((a) => name(a.app))
                  const no = apps?.filter((a) => !a.allowed).map((a) => name(a.app))
                  return (
                    <Item key={k} name={KIND[k]}>
                      {!apps ? 'Couldn’t be read.' : !apps.length ? 'No app has asked.' : [yes?.length ? `Allowed: ${yes.join(', ')}.` : '', no?.length ? `Refused: ${no.join(', ')}.` : ''].filter(Boolean).join(' ')}
                    </Item>
                  )
                })}
              </dl>
            </Card>
          )}
          {d.reports && d.discovery && <PrivacyLinux reports={d.reports} discovery={d.discovery} />}
          {list}
          <Card title="Not checked yet" className="mb-3">
            <ul aria-label="Not checked yet" className="list-disc pl-5 text-[12.5px] text-text-2">
              {d.notChecked.map((n) => (
                <li key={n}>{n[0].toUpperCase() + n.slice(1)}</li>
              ))}
            </ul>
          </Card>
        </>
      )}
      <Modal
        open={!!review}
        onOpenChange={(o) => !o && !working && setReview(null)}
        title={review && sw ? (review.on ? sw.on : sw.off) : ''}
        description="Shown before it’s made"
        width={520}
        footer={
          <>
            <Btn disabled={working} onClick={() => setReview(null)}>
              Cancel
            </Btn>
            <Btn variant="primary" disabled={working} onClick={() => review && void act(window.simpleManager.privacySet(review), (c) => (c ? `Done: ${c.label}.` : 'Nothing needed changing: it already was.'))}>
              {working && <Loader2 className="size-3.5 animate-spin" />}
              {working ? 'Changing…' : review?.on ? 'Turn on' : 'Turn off'}
            </Btn>
          </>
        }
      >
        {review && sw && (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-[12.5px]">
            <Item name="What changes">{review.on ? sw.onDoes : sw.offDoes}</Item>
            <Item name="Undo">Restore under “Changes made here”, or change it back in GNOME Settings → Privacy.</Item>
            <Item name="Password">Not needed: this is your own setting.</Item>
          </dl>
        )}
      </Modal>
    </>
  )
}

/** Crash reporting and the local network: Linux only. */
function PrivacyLinux({ reports, discovery }: { reports: NonNullable<PrivacyStatus['reports']>; discovery: NonNullable<PrivacyStatus['discovery']> }) {
  return (
    <>
      <Card title="Problem reports" className="mb-3">
        <p className="text-[12.5px] leading-relaxed">
          {reports.abrt === true
            ? 'ABRT sends a short report of each crash to your distribution automatically: what crashed and where, without its memory or your files.'
            : reports.abrt === false
              ? `Crashes are recorded on this computer (ABRT) and sent only if you report them yourself.${reports.gnome ? ' GNOME’s “Automatic problem reporting” is on, but ABRT’s own automatic reporting is off, and that is what decides.' : ''}`
              : 'ABRT, the crash reporter, isn’t installed or couldn’t be asked.'}
        </p>
        {reports.abrt !== null && <p className="mt-1 text-[12px] text-text-3">Only an administrator can change ABRT’s automatic reporting: abrt-auto-reporting enabled or disabled, in a terminal.</p>}
      </Card>
      <Card title="On the local network" className="mb-3">
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-[12.5px]">
          <Item name="Found by name">
            {discovery.avahi === null ? 'Couldn’t be read.' : discovery.avahi ? 'Yes: Avahi is running, so devices on the same network can find this computer by name and see the services it announces.' : 'No: Avahi isn’t running.'}
          </Item>
          {discovery.sharing && (
            <Item name="GNOME Sharing">
              {(['files', 'media', 'screen'] as const).every((k) => discovery.sharing![k] === 0)
                ? 'Off on every network.'
                : (['files', 'media', 'screen'] as const)
                    .map((k) => {
                      const n = discovery.sharing![k]
                      const what = { files: 'Files', media: 'Media', screen: 'Screen' }[k]
                      return `${what}: ${n === null ? 'couldn’t be read' : n === 0 ? 'off' : `on ${n === 1 ? 'one network' : `${n} networks`}`}`
                    })
                    .join('; ') + '. Change these in GNOME Settings → Sharing.'}
            </Item>
          )}
        </dl>
      </Card>
    </>
  )
}
