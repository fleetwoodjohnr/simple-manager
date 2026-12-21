import { useEffect, useState } from 'react'
import { Loader2, Search } from 'lucide-react'
import { TooltipProvider, Kbd, cx, formatShortcut } from '../ui'
import { useApp, go, takeOpened, takeShown } from './store'
import { SECTIONS, sectionById } from './sections'
import { Palette } from './Palette'
import { Overview } from '../pages/Overview'
import { ActivityPage } from '../pages/Activity'
import { ApplicationsPage } from '../pages/Applications'
import { UpdatesPage } from '../pages/Updates'
import { MalwarePage } from '../pages/Malware'
import { SecurityPage } from '../pages/Security'
import { FirewallPage } from '../pages/Firewall'
import { NetworkPage } from '../pages/Network'
import { HardwarePage } from '../pages/Hardware'
import { PerformancePage } from '../pages/Performance'
import { StartupPage } from '../pages/Startup'
import { StoragePage } from '../pages/Storage'
import { PrivacyPage } from '../pages/Privacy'
import { AutomationPage } from '../pages/Automation'
import { BackupPage } from '../pages/Backup'
import { TroubleshootingPage } from '../pages/Troubleshooting'
import { CheckupPage } from '../pages/Checkup'
import { DesktopPage } from '../pages/Desktop'
import { DesktopIconsSection } from '../pages/DesktopIcons'
import { SettingsPage } from '../pages/Settings'
import { NotAvailable } from '../pages/NotAvailable'

export function Logo({ size = 22 }: { size?: number }) {
  // resources/icon.svg without its shadow and sheen
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="sm-logo" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="color-mix(in oklab, var(--accent) 70%, #fff)" />
          <stop offset="1" stopColor="color-mix(in oklab, var(--accent) 60%, #1e0a45)" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="30" height="30" rx="7" fill="url(#sm-logo)" />
      <rect x="7" y="7.25" width="18" height="17.5" rx="1.6" fill="#fff" />
      <path d="M10 11.75H22M10 16H22M10 20.25H22" stroke="#e2d6fa" strokeWidth="1.2" strokeLinecap="round" />
      <path d="M10 11.75H18.75M10 16H13.25M10 20.25H17.5" stroke="var(--accent)" strokeWidth="1.2" strokeLinecap="round" />
      <g fill="#fff" stroke="color-mix(in oklab, var(--accent) 70%, #000)" strokeWidth="0.7">
        <circle cx="18.75" cy="11.75" r="1.5" />
        <circle cx="13.25" cy="16" r="1.5" />
        <circle cx="17.5" cy="20.25" r="1.5" />
      </g>
    </svg>
  )
}

/** Width of the window controls Windows/Linux draw over the title bar, so nothing sits under them. */
function useOverlayInset(): number {
  const [inset, setInset] = useState(0)
  useEffect(() => {
    const wco = (navigator as Navigator & { windowControlsOverlay?: { visible: boolean; getTitlebarAreaRect(): DOMRect; addEventListener(t: string, f: () => void): void; removeEventListener(t: string, f: () => void): void } }).windowControlsOverlay
    if (!wco) return
    const update = () => setInset(wco.visible ? Math.max(0, window.innerWidth - wco.getTitlebarAreaRect().right) : 0)
    update()
    wco.addEventListener('geometrychange', update)
    return () => wco.removeEventListener('geometrychange', update)
  }, [])
  return inset
}

function TitleBar() {
  const inset = useOverlayInset()
  const mac = window.simpleManager.platform === 'darwin'
  return (
    <div className="drag flex h-11 shrink-0 items-center gap-3 border-b border-border bg-panel px-3" style={{ paddingLeft: mac ? 84 : 12, paddingRight: inset + 12 }}>
      <div className="flex items-center gap-2">
        <Logo />
        <span className="text-[13px] font-semibold">Simple Manager</span>
      </div>
      <div className="flex flex-1 justify-center">
        <button
          onClick={() => useApp.setState({ paletteOpen: true })}
          className="no-drag flex h-7 w-full max-w-[420px] items-center gap-2 rounded-lg border border-border bg-panel-2 px-2.5 text-[12.5px] text-text-3 hover:bg-hover"
          aria-keyshortcuts="Control+K"
        >
          <Search className="size-3.5" />
          <span className="flex-1 text-left">Search or type what you want to do…</span>
          <Kbd>{formatShortcut('Mod+K')}</Kbd>
        </button>
      </div>
    </div>
  )
}

function Sidebar() {
  const section = useApp((s) => s.section)
  const updating = useApp((s) => s.updating)
  // Follows an update run while you're on other pages; Updates itself sets `updating` when one starts
  useEffect(() => {
    if (!updating || section === 'updates') return
    const t = setInterval(() => void window.simpleManager.updatesRun().then((r) => !r || r.done ? useApp.setState({ updating: false }) : null), 3000)
    return () => clearInterval(t)
  }, [updating, section])
  return (
    <nav aria-label="Sections" className="flex w-[232px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border bg-panel-2 p-2">
      {SECTIONS.map((s) => (
        <button
          key={s.id}
          onClick={() => go(s.id)}
          aria-current={section === s.id ? 'page' : undefined}
          className={cx(
            'flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors',
            section === s.id ? 'bg-accent-soft font-medium text-accent-ink' : 'text-text-2 hover:bg-hover hover:text-text',
            !s.available && section !== s.id && 'text-text-3'
          )}
        >
          <s.icon className="size-4 shrink-0" aria-hidden="true" />
          <span className="flex-1 truncate">{s.label}</span>
          {s.id === 'updates' && updating && (
            <>
              <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
              <span className="sr-only">(updating)</span>
            </>
          )}
          {!s.available && <span className="sr-only">(not available yet)</span>}
        </button>
      ))}
    </nav>
  )
}

function Page({ id }: { id: string }) {
  const s = sectionById(id)
  if (!s.available) return <NotAvailable section={s} />
  if (id === 'applications') return <ApplicationsPage />
  if (id === 'updates') return <UpdatesPage />
  if (id === 'malware') return <MalwarePage />
  if (id === 'security') return <SecurityPage />
  if (id === 'firewall') return <FirewallPage />
  if (id === 'network') return <NetworkPage />
  if (id === 'privacy') return <PrivacyPage />
  if (id === 'desktop') return <DesktopPage />
  if (id === 'icons') return <DesktopIconsSection />
  if (id === 'backup') return <BackupPage />
  if (id === 'checkup') return <CheckupPage />
  if (id === 'automation') return <AutomationPage />
  if (id === 'troubleshooting') return <TroubleshootingPage />
  if (id === 'hardware') return <HardwarePage />
  if (id === 'performance') return <PerformancePage />
  if (id === 'startup') return <StartupPage />
  if (id === 'storage') return <StoragePage />
  if (id === 'activity') return <ActivityPage />
  if (id === 'settings') return <SettingsPage />
  return <Overview />
}

export function App() {
  const { section, settings } = useApp()

  useEffect(() => {
    void window.simpleManager.settingsGet().then((s) => useApp.setState({ settings: s }))
  }, [])

  useEffect(() => {
    void takeOpened()
    return window.simpleManager.onInstallOpened(() => void takeOpened())
  }, [])

  useEffect(() => {
    void takeShown()
    return window.simpleManager.onShowSection(() => void takeShown())
  }, [])

  // From Simple Cell: the setting decides; "system" follows the OS live.
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark = settings.theme === 'dark' || (settings.theme === 'system' && mq.matches)
      document.documentElement.classList.toggle('dark', dark)
      window.simpleManager.setTitleBarColors({ color: dark ? '#18181b' : '#ffffff', symbolColor: dark ? '#d4d4d8' : '#3f3f46' })
    }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [settings.theme])

  useEffect(() => {
    document.documentElement.classList.toggle('reduce-motion', settings.reduceMotion)
    document.documentElement.classList.toggle('high-contrast', settings.highContrast)
  }, [settings.reduceMotion, settings.highContrast])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        useApp.setState((s) => ({ paletteOpen: !s.paletteOpen }))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <TooltipProvider>
      <div className="flex h-full flex-col">
        <TitleBar />
        <div className="flex min-h-0 flex-1">
          <Sidebar />
          <main className="min-w-0 flex-1 overflow-y-auto bg-bg" id="main">
            <div className="mx-auto max-w-[1100px] px-8 py-6">
              <Page id={section} />
            </div>
          </main>
        </div>
      </div>
      <Palette />
    </TooltipProvider>
  )
}
