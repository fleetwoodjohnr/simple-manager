import { Activity, AppWindow, Bot, Cpu, DownloadCloud, Gauge, HardDrive, Home, LayoutGrid, LifeBuoy, Lock, Network, Palette, PlayCircle, Settings, Shield, ScanLine, ShieldCheck, Stethoscope, Wrench, type LucideIcon } from 'lucide-react'

export interface Section {
  id: string
  label: string
  icon: LucideIcon
  /** false until the version that builds it: the page says so and has no controls. */
  available: boolean
  /** What the section will do, shown while it is not available yet. */
  summary: string
  /** Phrases people type into the command palette ("free up storage"). */
  keywords: string[]
}

// The spec's navigation order (§5). `available` flips as each milestone lands; FEATURE_MATRIX.md tracks the detail.
export const SECTIONS: Section[] = [
  { id: 'overview', label: 'Overview', icon: Home, available: true, summary: 'This computer at a glance.', keywords: ['home', 'dashboard', 'system information', 'health'] },
  { id: 'checkup', label: 'System Checkup', icon: Stethoscope, available: true, summary: 'One list of what needs attention, from every part of the app.', keywords: ['checkup', 'check up', 'health', 'recommend', 'fix everything', 'what should i do', 'scan', 'problems'] },
  { id: 'security', label: 'Security Center', icon: ShieldCheck, available: true, summary: 'Evidence-based security audit with fixes you can review and undo, and your VPNs.', keywords: ['scan for security problems', 'security audit', 'encrypt my drive', 'antivirus', 'vulnerabilities', 'is my computer secure', 'vpn', 'proton vpn', 'no internet after vpn', 'ssh', 'turn off ssh server', 'remote login'] },
  { id: 'malware', label: 'Malware Scanner', icon: ScanLine, available: true, summary: 'Scan selected locations with ClamAV.', keywords: ['malware', 'antivirus', 'viruses', 'clamscan', 'ClamAV', 'scan files'] },
  { id: 'firewall', label: 'Firewall', icon: Shield, available: true, summary: 'Firewall status, zones, rules and ports, with automatic rollback for risky changes.', keywords: ['enable my firewall', 'ports', 'rules', 'zones', 'lockdown'] },
  { id: 'network', label: 'Network & Internet', icon: Network, available: true, summary: 'Connections, DNS security, VPN diagnostics and connectivity tests.', keywords: ['change my dns', 'dns', 'wifi', 'vpn', 'internet', 'ping'] },
  { id: 'privacy', label: 'Privacy', icon: Lock, available: true, summary: 'Telemetry, permissions and app sandbox settings, with what each change affects.', keywords: ['telemetry', 'camera', 'microphone', 'location', 'permissions'] },
  { id: 'applications', label: 'Applications', icon: AppWindow, available: true, summary: 'Every installed app, whatever installed it: see where it came from and remove it safely.', keywords: ['install firefox', 'install an application', 'uninstall', 'packages', 'flatpak', 'can i safely uninstall'] },
  { id: 'updates', label: 'Updates', icon: DownloadCloud, available: true, summary: 'Check and install updates from the package manager or store that installed each app.', keywords: ['update all my applications', 'add a github application', 'check for updates', 'simple suite'] },
  { id: 'storage', label: 'Storage & Cleanup', icon: HardDrive, available: true, summary: 'What uses your storage, and only verified-safe cleanup.', keywords: ['free up storage', 'disk space', 'cleanup', 'duplicates', 'large files'] },
  { id: 'performance', label: 'Performance', icon: Gauge, available: true, summary: 'Live CPU, memory, disk and network monitoring, processes and power profiles.', keywords: ['slow computer', 'task manager', 'processes', 'cpu', 'memory'] },
  { id: 'hardware', label: 'Hardware', icon: Cpu, available: true, summary: 'Drive and battery health, sensors and non-destructive diagnostics.', keywords: ['check my battery', 'battery health', 'drive health', 'smart', 'temperature'] },
  { id: 'startup', label: 'Startup & Services', icon: PlayCircle, available: true, summary: 'Startup apps, services and scheduled tasks, with critical items protected.', keywords: ['startup apps', 'services', 'boot time', 'login items'] },
  { id: 'desktop', label: 'Desktop & Customization', icon: Palette, available: true, summary: 'Desktop presets, settings, widgets, keyboard shortcuts and window rules.', keywords: ['wallpaper', 'theme', 'widgets', 'tiling', 'dock', 'top bar', 'animations', 'transparency', 'touchpad', 'presets', 'keyboard shortcuts', 'window rules', 'weather', 'clock'] },
  { id: 'icons', label: 'Desktop Icons', icon: LayoutGrid, available: true, summary: 'Put apps, and programs of your own, on the desktop.', keywords: ['add to desktop', 'desktop icons', 'desktop shortcut', 'shortcut on the desktop', 'launcher', 'app icon', 'put an app on the desktop', 'appimage on desktop'] },
  { id: 'backup', label: 'Backup & Recovery', icon: LifeBuoy, available: true, summary: 'Snapshots and backups that are set up, and the changes made here that can be undone.', keywords: ['backup', 'restore', 'snapshot', 'undo', 'timeshift', 'snapper', 'time machine', 'system restore', 'recover'] },
  { id: 'troubleshooting', label: 'Troubleshooting', icon: Wrench, available: true, summary: 'Guided, read-only checks for no internet, Wi-Fi, no sound, a slow or hot computer.', keywords: ['no internet', 'wifi not working', 'no sound', 'slow computer', 'overheating', 'hot', 'fix', 'wifi problems', 'troubleshoot'] },
  { id: 'automation', label: 'Automation', icon: Bot, available: true, summary: 'Checks that run by themselves and tell you when something new needs attention.', keywords: ['schedule', 'automatic', 'maintenance'] },
  { id: 'activity', label: 'Activity & History', icon: Activity, available: true, summary: 'Everything Simple Manager has done on this computer.', keywords: ['history', 'log', 'what changed'] },
  { id: 'settings', label: 'Settings', icon: Settings, available: true, summary: 'Appearance, mode and updates.', keywords: ['preferences', 'dark mode', 'advanced mode', 'about'] }
]

export const sectionById = (id: string) => SECTIONS.find((s) => s.id === id) ?? SECTIONS[0]
