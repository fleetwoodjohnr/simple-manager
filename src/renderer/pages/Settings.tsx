import { useEffect, useState, type ReactNode } from 'react'
import { Btn, Card, PageHeader, Segmented, Switch } from '../ui'
import { useApp, updateSettings } from '../app/store'

function Row({ name, detail, children }: { name: string; detail?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 border-b border-border py-3 last:border-0">
      <div>
        <div className="text-[13px] font-medium">{name}</div>
        {detail && <div className="mt-0.5 text-[12px] leading-relaxed text-text-3">{detail}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  )
}

const SCALES = [
  { value: '0.9', label: 'Small' },
  { value: '1', label: 'Default' },
  { value: '1.15', label: 'Large' },
  { value: '1.3', label: 'Larger' }
]

export function SettingsPage() {
  const s = useApp((st) => st.settings)
  const [version, setVersion] = useState('')
  useEffect(() => void window.simpleManager.appVersion().then(setVersion), [])

  return (
    <>
      <PageHeader title="Settings" />
      <div className="grid gap-4">
        <Card title="Appearance">
          <Row name="Theme">
            <Segmented
              label="Theme"
              value={s.theme}
              onChange={(theme) => void updateSettings({ theme })}
              options={[
                { value: 'system', label: 'System' },
                { value: 'light', label: 'Light' },
                { value: 'dark', label: 'Dark' }
              ]}
            />
          </Row>
          <Row name="Text size">
            <Segmented label="Text size" value={String(s.uiScale)} onChange={(v) => void updateSettings({ uiScale: Number(v) })} options={SCALES} />
          </Row>
          <Row name="High contrast" detail="Darker text and stronger borders.">
            <Switch label="High contrast" checked={s.highContrast} onChange={(highContrast) => void updateSettings({ highContrast })} />
          </Row>
          <Row name="Reduce motion" detail="Turns off animations. Simple Manager also follows your system’s setting.">
            <Switch label="Reduce motion" checked={s.reduceMotion} onChange={(reduceMotion) => void updateSettings({ reduceMotion })} />
          </Row>
        </Card>

        <Card title="Interface">
          <Row name="Mode" detail="Advanced mode shows raw evidence, file paths and technical detail. Both modes follow exactly the same safety rules.">
            <Segmented
              label="Mode"
              value={s.mode}
              onChange={(mode) => void updateSettings({ mode })}
              options={[
                { value: 'simple', label: 'Simple' },
                { value: 'advanced', label: 'Advanced' }
              ]}
            />
          </Row>
        </Card>

        <Card title="Simple Manager updates">
          <Row name="Check automatically" detail="At most once a day, shortly after Simple Manager starts. Nothing is downloaded until you choose Install, and nothing is installed unless it matches the signed release.">
            <Switch label="Check for updates automatically" checked={s.updateCheck} onChange={(updateCheck) => void updateSettings({ updateCheck })} />
          </Row>
          <Row name="Release channel" detail="Beta releases arrive earlier and may have rough edges. Until version 1.0, every release is a beta.">
            <Segmented
              label="Release channel"
              value={s.updateChannel}
              onChange={(updateChannel) => void updateSettings({ updateChannel })}
              options={[
                { value: 'stable', label: 'Stable' },
                { value: 'beta', label: 'Beta' }
              ]}
            />
          </Row>
          <Row name="Version" detail={version ? `You have Simple Manager ${version}.` : undefined}>
            <Btn onClick={() => void window.simpleManager.checkForUpdates()}>Check now</Btn>
          </Row>
        </Card>

        <Card title="About">
          <p className="text-[13px] leading-relaxed text-text-2">
            Simple Manager {version} is free software under the GNU General Public License, version 3 or later. It works offline, has no account and sends no telemetry.{' '}
            <button className="text-accent-ink underline" onClick={() => void window.simpleManager.openExternal('https://github.com/fleetwoodjohnr/simple-manager')}>
              Source code and issue tracker
            </button>
          </p>
        </Card>
      </div>
    </>
  )
}
