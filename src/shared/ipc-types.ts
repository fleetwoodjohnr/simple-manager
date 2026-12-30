// The one typed API between the sandboxed renderer and the main process (exposed as window.simpleManager).
// Every argument is checked again in the main process: these types are a contract, not a guarantee.

export type Theme = 'system' | 'light' | 'dark'
export type Mode = 'simple' | 'advanced'
export type UpdateChannel = 'stable' | 'beta'

export interface Settings {
  theme: Theme
  /** Simple hides raw evidence and technical detail; both modes apply the same safety rules. */
  mode: Mode
  uiScale: number
  reduceMotion: boolean
  highContrast: boolean
  /** How temperatures are shown: Celsius or Fahrenheit. */
  temperatureUnit: 'C' | 'F'
  updateCheck: boolean
  updateChannel: UpdateChannel
  lastUpdateCheck: number
  onboarded: boolean
  /** Updates the user skipped, as `<update key>@<version>`: offered again when a newer version appears. */
  skippedUpdates: string[]
  /** Automatic app updates (spec §10), while Simple Manager is open: off, tell you, or install verified ones. */
  autoUpdates: 'off' | 'notify' | 'install'
  autoOnBattery: boolean
  autoUnmetered: boolean
  autoIdle: boolean
  /** A maintenance window, in local hours (0–23); -1: any time. */
  autoFrom: number
  autoTo: number
  /** Update keys (UpdateItem.key) never installed automatically. */
  autoExcept: string[]
  lastAutoRun: number
  /** Security findings (SecurityFinding.key) the user chose to ignore. */
  ignoredFindings: string[]
  /** Files and folders cleanup never suggests (absolute paths). Separate from the malware scan's. */
  cleanupExclude: string[]
  /** Automatic safe maintenance: the scheduled cleanup scan also moves caches and Simple Manager's leftovers to the
   * Trash (never what needs your review). Off unless turned on. */
  autoCleanup: boolean
  /** Folders malware scans skip (absolute paths). Every one is a place a threat could hide unseen. */
  malwareExclude: string[]
  /** Malware scans skip files larger than this (MB), and say how many they skipped. */
  malwareMaxFileMB: number
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  mode: 'simple',
  uiScale: 1,
  reduceMotion: false,
  highContrast: false,
  temperatureUnit: 'C',
  updateCheck: true,
  updateChannel: 'stable',
  lastUpdateCheck: 0,
  onboarded: false,
  skippedUpdates: [],
  autoUpdates: 'off',
  autoOnBattery: false,
  autoUnmetered: true,
  autoIdle: false,
  autoFrom: -1,
  autoTo: -1,
  autoExcept: [],
  lastAutoRun: 0,
  ignoredFindings: [],
  cleanupExclude: [],
  autoCleanup: false,
  malwareExclude: [],
  malwareMaxFileMB: 100
}

/** The status vocabulary used everywhere (spec §5). No numeric health scores. */
export type Status = 'protected' | 'healthy' | 'attention' | 'at-risk' | 'unknown' | 'unsupported'

export type OsFamily = 'linux' | 'windows' | 'macos'

export interface ToolInfo {
  id: string
  label: string
  path: string
  /** user: installed in the user's home (pip, cargo…); system: an administrator-controlled location. */
  scope: 'system' | 'user'
}

export type InstallKind = 'development' | 'rpm' | 'deb' | 'pacman' | 'appimage' | 'portable' | 'windows-user' | 'windows-machine' | 'mac-app' | 'unknown'

export interface SystemInfo {
  os: {
    family: OsFamily
    /** e.g. "Fedora Linux 45 (Workstation Edition)", "Windows 11", "macOS 15.2" */
    name: string
    version: string
    kernel: string
    /** os-release ID and ID_LIKE (Linux only). */
    id: string | null
    idLike: string[]
    variant: string | null
    /** rpm-ostree / other image-based systems. */
    immutable: boolean
  }
  arch: string
  desktop: { environment: string | null; session: 'wayland' | 'x11' | null }
  packageManagers: ToolInfo[]
  developerTools: ToolInfo[]
  firewall: { backend: 'firewalld' | 'ufw' | 'nftables' | 'windows' | 'macos' | null; running: boolean | null }
  dns: { backend: 'systemd-resolved' | 'networkmanager' | 'resolv.conf' | 'windows' | 'macos' | null }
  filesystems: { mount: string; type: string }[]
  hardware: { sensors: boolean; battery: boolean; smartctl: boolean; tpm: boolean | null }
  security: {
    selinux: 'enforcing' | 'permissive' | null
    apparmor: boolean | null
    /** null: could not be read; 'unsupported': not booted with UEFI. */
    secureBoot: boolean | 'unsupported' | null
  }
  user: { name: string; admin: boolean | null }
  install: { kind: InstallKind; privileged: boolean; reason: string }
  detectedAt: number
}

export interface LiveStats {
  uptimeSec: number
  cpu: { model: string; cores: number; load: number[] | null }
  memory: { total: number; available: number }
  disks: { mount: string; total: number; free: number }[]
  battery: Battery | null
}

/** A laptop battery, from the kernel's power_supply files. Energies in Wh (null when the driver gives charge and no design
 * voltage), rate in W; null wherever the driver doesn't say. */
export interface Battery {
  percent: number
  status: string
  healthPercent: number | null
  maker: string | null
  model: string | null
  technology: string | null
  cycles: number | null
  nowWh: number | null
  fullWh: number | null
  designWh: number | null
  rateW: number | null
  /** Hours until empty (discharging) or full (charging), from the rate now. */
  hoursLeft: number | null
  /** The driver's charge limit (charge_control_end_threshold), read only. null: the driver offers none. */
  chargeLimit: { start: number | null; end: number } | null
}

export type HealthLevel = 'ok' | 'warn' | 'bad' | 'unknown'

export interface DriveInfo {
  device: string
  model: string
  vendor: string
  size: number
  kind: 'nvme' | 'ata' | null
  /** -1 unknown, 0 solid state, otherwise spinning at this many rpm. */
  rotation: number
  removable: boolean
  bus: string
  /** udisks2's SMART data as it last read it; null when the drive reports none. */
  smart: {
    updated: number
    temperatureC: number | null
    powerOnHours: number
    selftest: string
    /** NVMe */
    percentUsed?: number
    spare?: number
    spareThreshold?: number
    mediaErrors?: number
    unsafeShutdowns?: number
    errorLogEntries?: number
    bytesWritten?: number
    warningC?: number | null
    criticalC?: number | null
    criticalWarnings?: string[]
    /** ATA */
    failing?: boolean
    badSectors?: number
    attributesFailing?: number
    attributesFailedBefore?: number
  } | null
  health: { level: HealthLevel; notes: string[] }
  /** null: couldn't tell. scheduled: fstrim.timer is on; discard: a filesystem on it is mounted with discard. */
  trim: { supported: boolean | null; scheduled: boolean | null; discard: boolean }
  filesystems: { mount: string; total: number; free: number }[]
}

export interface HardwareStatus {
  /** Why most of the page is empty on this system, or null. */
  unavailable: string | null
  system: { vendor: string | null; product: string | null; version: string | null; chassis: string | null; board: string | null; bios: string | null; biosDate: string | null; firmware: 'UEFI' | 'BIOS' | null; secureBoot: boolean | 'unsupported' | null } | null
  cpu: { model: string; logical: number; physical: number | null; maxMHz: number | null; virtualization: string | null; kvm: boolean | null }
  memory: { total: number; swap: number | null }
  gpus: { name: string; driver: string | null; vram: number | null }[]
  drives: DriveInfo[] | null
  drivesError: string | null
  battery: Battery | null
  sensors: { chip: string; label: string; celsius: number; high: number | null; critical: number | null }[]
  displays: { connector: string; name: string | null; mode: string | null }[]
  network: { name: string; kind: 'wired' | 'wireless'; driver: string | null; state: string; speedMbps: number | null }[]
  usb: string[]
  bluetooth: number
  audio: string[]
  tpm: { present: boolean; version: string | null } | null
  notChecked: string[]
}

/** One reading of the live figures. Rates are null on the first reading (they need two). */
export interface PerfSample {
  at: number
  uptimeSec: number
  cpu: { percent: number | null; cores: (number | null)[]; mhz: (number | null)[]; tempC: number | null; throttled: number | null }
  memory: { total: number; available: number; swapTotal: number | null; swapFree: number | null }
  /** The kernel's pressure figures: % of the last 10 s something waited for it. null where there are none. */
  pressure: { cpu: number | null; memory: number | null; io: number | null } | null
  load: number[] | null
  gpu: { busy: number | null; tempC: number | null; vramUsed: number | null; vramTotal: number | null } | null
  disks: { name: string; readBps: number | null; writeBps: number | null; busyPercent: number | null; latencyMs: number | null }[]
  net: { name: string; rxBps: number | null; txBps: number | null }[]
  battery: { percent: number; status: string; rateW: number | null } | null
}

export interface ProcessInfo {
  pid: number
  ppid: number
  name: string
  user: string | null
  mine: boolean
  /** % of the whole processor since the last list (null on the first). */
  cpu: number | null
  /** % of one core, averaged since it started. */
  cpuLifetime: number
  memory: number
  threads: number
  nice: number
  /** Start time in clock ticks since boot: with the pid, names the process even after the pid is reused. */
  start: number
  startedAt: number
  /** Why it can't be ended here, or null. */
  protected: string | null
}

export interface ProcessDetail {
  pid: number
  exe: string | null
  /** The program file was replaced or removed since it started (usually by an update). */
  deleted: boolean
  command: string | null
  parent: string | null
  package: string | null
  connections: { protocol: string; state: string; local: string; remote: string }[]
}

export interface PowerProfiles {
  active: string
  available: ('power-saver' | 'balanced' | 'performance')[]
  /** Why the system is holding performance back ("lap-detected", "high-operating-temperature"), or null. */
  degraded: string | null
}

export interface PerfAdvice {
  items: { key: string; level: 'warn' | 'info'; title: string; evidence: string; recommendation: string }[]
  checked: string[]
  notChecked: string[]
}

/** can-turn-off: offered, reversible, no password. protected: breaks something if off. review: shown, not offered. */
export type StartupVerdict = 'can-turn-off' | 'protected' | 'review'

export interface LoginApp {
  /** The entry's file name, which user and system entries are matched by. */
  id: string
  name: string
  comment: string | null
  command: string | null
  from: string
  file: string
  on: boolean
  verdict: StartupVerdict
  why: string
  /** Turned off from here, so it can be restored under Changes made here. */
  changedHere: boolean
}

export interface UnitInfo {
  unit: string
  description: string
  state: string
  trigger: string
  memory: number | null
  package: string | null
  file: string | null
  verdict: StartupVerdict
  why: string
  changedHere: boolean
  /** systemd-analyze blame: how long it took to start this boot (services start side by side). */
  startSeconds?: number | null
}

export interface StartupStatus {
  unavailable: string | null
  /** systemd-analyze's total, e.g. "48.650s". */
  boot: string | null
  loginApps: LoginApp[]
  userServices: UnitInfo[] | null
  systemServices: UnitInfo[] | null
  timers: { unit: string; activates: string | null; next: number | null; last: number | null }[]
  userTimers: { unit: string; activates: string | null; next: number | null; last: number | null }[]
  notChecked: string[]
}

/** Spec §19's classes; Protected (everything else) is never listed. unused: what development tools left behind, chosen
 * by you item by item. The nightly cleanup and Checkup take only what `automatic` allows. */
export type CleanupClass = 'safe' | 'regenerable' | 'unused' | 'review'
export const automatic = (i: { class: CleanupClass; blockedBy: string | null }) => (i.class === 'safe' || i.class === 'regenerable') && !i.blockedBy

export interface CleanupItem {
  id: string
  class: CleanupClass
  name: string
  path: string
  /** Space it uses on the drive. */
  bytes: number
  found: string
  why: string
  performance: string
  functionality: string
  recovery: string
  /** Why it can't be moved right now (its program is open). */
  blockedBy: string | null
  /** Deleted for good, or moved to the Trash. */
  removal: 'delete' | 'trash'
  /** "Select recommended" takes it. */
  recommended: boolean
  /** When something in it was last read or changed; null: not known. */
  used: number | null
  /** The heading it is listed under, in the unused class. */
  group: string | null
  /** A file's identity as reviewed (device, inode, size, time), sent back so a changed file is refused. null means no verified identity. */
  stamp: string | null
}

/** Something the system left behind, removed by the administrator helper. */
export interface SystemLeftover {
  id: 'logs' | 'crash-dumps' | 'package-downloads' | 'old-snaps'
  name: string
  text: string
  bytes: number
}

export interface CleanupRun {
  at: number
  /** deleted: removed for good (a cache or build folder), not moved to the Trash */
  items: { name: string; path: string; class: CleanupClass; bytes: number; ok: boolean; message: string | null; deleted?: boolean }[]
}

export interface DirView {
  rel: string
  path: string
  size: number
  alloc: number
  files: number
  /** Subfolders (rel set) and the biggest files, then the rest as one "Smaller items" entry. */
  items: { name: string; rel: string | null; size: number; alloc: number; files: number; folder: boolean }[]
}

export interface DupGroupView {
  size: number
  files: { path: string; mtime: number }[]
}

export interface StorageScan {
  root: string
  at: number
  totals: { files: number; dirs: number; size: number; alloc: number; sparse: number; hardLinked: number }
  skipped: { mounts: string[]; unreadable: number; symlinks: number }
  types: { name: string; size: number; files: number }[]
  largest: { path: string; size: number; alloc: number; mtime: number }[]
}

export interface StorageStatus {
  drives: { mount: string; type: string; total: number; free: number }[]
  /** One reading a day: used bytes per mount. */
  history: { day: string; used: Record<string, number> }[]
  home: string
  scan: StorageScan | null
  /** The last scan of another drive (Linux). */
  drive: StorageScan | null
  insights: { name: string; /** Set where unused parts are in the cleanup list. */ note: string | null; bytes: number; where: string[] }[]
  /** Your Trash in your home folder: its top-level items (null if it couldn't be read), and what the last emptying did.
   * null where it isn't checked (Windows, macOS). */
  trash: { items: number | null; result: string | null } | null
  runs: CleanupRun[]
  /** A /.snapshots folder (snapper): space held by snapshots isn't measured. */
  snapshots: boolean
  /** Cleanup suggestions and the duplicate finder: Linux only for now. */
  cleanupHere: boolean
  /** A scan, the duplicate finder, a cleanup or the Trash, still running in main (it carries on when you leave). */
  progress: { kind: 'scan' | 'dups' | 'clean' | 'trash-review' | 'trash-empty'; done: number; of: number; name?: string } | null
}

/** The Trash walked before emptying: what would be deleted, and what stays (name, why). */
export interface TrashReview {
  review: string
  items: number
  bytes: number
  left: [string, string][]
}

export type Outcome = 'ok' | 'failed' | 'cancelled' | 'info'

/** A read that can fail with a reason worth showing. */
export type Checked<T> = { ok: true; value: T } | { ok: false; message: string }

export interface FirewallZone {
  interfaces: string[]
  sources: string[]
  /** 'ACCEPT' lets everything in; 'default', 'REJECT', '%%REJECT%%' and 'DROP' only what is listed. */
  target: string | null
  services: string[]
  ports: string[]
  protocols: string[]
  sourcePorts: string[]
  forwardPorts: string[]
  /** Rich rules are counted, not described (yet). */
  richRules: number
  /** firewalld's own description of the zone. */
  description: string
  /** Fedora Firewall GUI's trust label for the zone's kind ("Restrictive", "Custom zone"…). */
  trust: string
}

/** A firewalld service a zone allows: Fedora Firewall GUI's words for it, and its ports from firewalld's definition. */
export interface FirewallService {
  label: string
  summary: string
  risk: 'low' | 'medium' | 'high'
  /** null: the definition couldn't be read. */
  ports: string[] | null
  /** When it's worth allowing, in plain words. */
  advice: string
  /** One of the services most people meet. */
  common: boolean
}

/** firewalld, read through the sidecar (Linux). */
export interface FirewallDetails {
  defaultZone: string
  panicMode: boolean
  zones: Record<string, FirewallZone>
  /** firewalld's LogDenied: 'off', 'unicast', 'all'…; null if not read. */
  logDenied: string | null
  services: Record<string, FirewallService>
  /** NetworkManager's active connections; null if it couldn't be asked. */
  /** uuid: null when NetworkManager's id didn't look like one. zone: the zone saved with the connection, "" for the
   * default zone, null when it couldn't be read. */
  connections: { name: string; type: string; device: string; uuid: string | null; zone: string | null }[] | null
  /** Zones no network or source uses now, read the same way: what a network moved there would get. */
  otherZones: Record<string, FirewallZone>
  /** Well-known names of ports the zones open by number, such as "445/tcp": "SMB". */
  portNames: Record<string, string>
}

/** A program waiting for connections (ss), and whether other computers can reach it through the firewall. */
export interface ListeningSocket {
  proto: 'tcp' | 'udp'
  address: string
  port: number
  /** Only your own programs are named (ss shows other users' to administrators only). */
  program: string | null
  /** local: only this computer; open: a zone lets it in; closed: no zone does; unknown: can't be judged. */
  reach: 'local' | 'open' | 'closed' | 'unknown'
  why: string
}

/** Refused connections in the last 24 hours (firewalld's log lines; no addresses kept). */
export interface FirewallEvents {
  total: number
  /** Oldest hour first. */
  hourly: number[]
  topPorts: { port: number; count: number; name: string | null }[]
  /** Only the newest 20,000 kernel messages were read: earlier hours weren't counted. */
  limited: boolean
}

/** One service or one port, allowed in a zone or no longer allowed (the Firewall page). */
export interface ZoneChange {
  zone: string
  op: 'add' | 'remove'
  service?: string
  /** "8443/tcp", "990-995/tcp". */
  port?: string
}

/** systemd-resolved's options, as it reports them: "" when a link doesn't set its own. */
export interface DnsSettings {
  /** DNS over TLS: yes, opportunistic, no. */
  dot: string
  /** yes, allow-downgrade, no. */
  dnssec: string
  /** Whether the servers in use answer DNSSEC. */
  dnssecSupported: boolean
  llmnr: string
  mdns: string
}

export interface DnsLink extends DnsSettings {
  name: string
  servers: string[]
  /** The server resolved asks now. */
  current: string | null
  domains: string[]
  /** Whether names outside this link's domains are looked up here. */
  defaultRoute: boolean
}

export interface DnsStatus {
  /** null: systemd-resolved isn't running. mode: how /etc/resolv.conf uses it (stub, uplink, static, foreign, missing). */
  resolved: (DnsSettings & { mode: string; servers: string[]; fallback: string[]; current: string | null; links: DnsLink[] }) | null
  /** Each active NetworkManager connection's own DNS settings (none when they couldn't be read); null without NetworkManager. */
  connections: { name: string; uuid: string | null; device: string; type: string; ipv4?: string[]; ipv6?: string[]; ignoreAuto?: boolean; dot?: string }[] | null
  /** Every saved Wi-Fi, wired and mobile broadband network: where a DNS choice is saved. null: couldn't be read. */
  saved: { name: string; uuid: string; type: string }[] | null
  /** A VPN that is answering lookups now (its name), so a DNS choice waits until it disconnects. */
  vpn: string | null
  /** Files in /etc/systemd/resolved.conf.d. */
  dropins: string[]
  /** The DNS protection level in /etc (Security Center), and whether Fedora Firewall GUI's files still set it. */
  level: { dns: HardeningLevel; localNames: boolean; byFirewallGui: boolean } | null
  /** Fedora Firewall GUI is still installed: it sets networks' DNS again when its own settings change. */
  firewallGuiInstalled: boolean
  /** Fedora Firewall GUI's provider presets. name: the server name DNS over TLS checks; "" for none. */
  providers: { id: string; label: string; detail: string; ipv4: string[]; ipv6: string[]; name: string }[]
  /** Why this copy can't change DNS; null when it can. */
  unavailable: string | null
  /** Changes made from any page, for keep and undo. */
  changes: SecurityChange[]
}

export type HardeningLevel = 'off' | 'basic' | 'balanced' | 'strict'
export interface HardeningLevels {
  dns: HardeningLevel
  localNames: boolean
  crypto: HardeningLevel
  sshPasswordsOff: boolean
  /** Why part of a level wasn't applied (no SSH key, so password logins stayed on). */
  sshNote: string | null
  /** The crypto policy "off" goes back to. */
  previousPolicy: string | null
}
export interface HardeningStatus {
  /** Simple Manager's own levels; null until it has set any or taken over Fedora Firewall GUI's. */
  own: (HardeningLevels & { adopted: boolean }) | null
  /** Fedora Firewall GUI's levels, while its files are here. */
  firewallGui: HardeningLevels | null
  /** Whether Fedora Firewall GUI itself is still installed (it pins networks' DNS again when its levels change). */
  firewallGuiInstalled: boolean
  /** The system's crypto policy now. */
  policy: string | null
  unavailable: string | null
  changes: SecurityChange[]
}
export interface HardeningChange {
  what: 'dns' | 'crypto' | 'local-names'
  level?: HardeningLevel
  on?: boolean
}

export type PrivacyName = 'camera' | 'microphone' | 'location' | 'recent-files' | 'app-usage'
export type PortalKind = 'camera' | 'microphone' | 'location' | 'background'

export interface PrivacyStatus {
  /** GNOME's switches: true = allowed, or remembered; null where unread. Null off GNOME. */
  switches: Record<PrivacyName, boolean | null> | null
  /** What the desktop portal let each app do, or refused; a kind is null where unread. */
  apps: Record<PortalKind, { app: string; allowed: boolean }[] | null> | null
  /** GNOME's "Automatic problem reporting", and ABRT's own automatic reporting (null: ABRT isn't there). Null off Linux. */
  reports: { gnome: boolean | null; abrt: boolean | null } | null
  /** Avahi announcing this computer on the local network; on how many networks GNOME shares files, media, the screen.
   * Null off Linux. */
  discovery: { avahi: boolean | null; sharing: Record<'files' | 'media' | 'screen', number | null> | null } | null
  /** Why the switches can't be changed here; null when they can. */
  unavailable: string | null
  changes: SecurityChange[]
  notChecked: string[]
}

/** One DNS provider for every saved network (never a VPN's connections). always: DNS over TLS required rather than tried. */
export interface DnsChoice {
  provider: string
  always: boolean
}

/** A network (a NetworkManager connection) put in a firewalld zone; "" for the default zone. */
export interface NetworkZone {
  uuid: string
  zone: string
}

export interface FirewallPage {
  /** null: firewalld isn't this computer's running firewall. */
  details: Checked<FirewallDetails> | null
  listening: Checked<ListeningSocket[]>
  /** null: not read (no firewalld details, or logging is off). */
  events: Checked<FirewallEvents> | null
  /** Changes made here and in the Security Center, for keep and undo. */
  changes: SecurityChange[]
  /** Why this copy can't change the firewall; null when it can. */
  unavailable: string | null
  /** Every service firewalld defines, for "Allow a service": name and Fedora Firewall GUI's label. */
  allServices: { name: string; label: string }[]
  /** The shield in GNOME's top bar; null where it isn't offered. */
  shield: FirewallShield | null
}

export interface DesktopSetting {
  defaultValue: DesktopSetting['value']
  profile: boolean
  id: string
  section: string
  group: string
  label: string
  description: string
  kind: 'bool' | 'int' | 'float' | 'enum' | 'color' | 'string' | 'list'
  value: boolean | number | string | string[]
  min: number | null
  max: number | null
  step: number
  unit: string
  choices: [value: string, label: string][]
  /** Only shown while this on/off setting is on. */
  requires: string
  /** Why it can't be changed here; "" when it can. */
  problem: string
  experimental: boolean
}

export interface DesktopProfile {
  values: Record<string, DesktopSetting['value']>
  id: string
  name: string
  description: string
  builtin: boolean
  /** In use: the desktop matches it now, or it was kept last and none matches. */
  active: boolean
  /** For the one in use, how many settings changed since; 0 for the others. */
  changed: number
  /** How many settings trying it would change. */
  differences: number
}

export interface DesktopSettings {
  sections: { id: string; label: string }[]
  settings: DesktopSetting[]
  profiles: DesktopProfile[]
  /** A preset being tried, the seconds left before it is undone, and the settings it changed. */
  pending: { profile: string; seconds: number; changed: string[] } | null
  look: DesktopLook
}

/** Casting to a TV or projector, which GNOME Network Displays does. */
export interface CastState {
  /** 'old': the distribution's version can't be used from the desktop. */
  program: 'ready' | 'missing' | 'old'
  /** Whether the Wi-Fi here can reach Miracast screens (Wi-Fi Direct); null if NetworkManager didn't say. */
  miracast: boolean | null
}
/** What setting it up would install; only if `blocked` is empty. */
export interface CastPlan {
  packages: UpdatePlanPackage[]
  blocked: string[]
}
/** The modern look: one dock and an island in the person's own colors. */
export interface DesktopLook {
  sets: { id: string; name: string; color: string; accent: string }[]
  on: boolean
  /** #rrggbb, or empty where each part has its own */
  color: string
  accent: string
  windows: boolean
  /** The desktop from before it is saved and can be put back. */
  before: boolean
  /** Dash to Dock is there to hold the apps and the clock. */
  dock: boolean
}

/** Which of the two runs widgets, tiling and effects. */
export interface DesktopOwner {
  running: 'manager' | 'studio' | 'none'
  adopted: boolean
  studioInstalled: boolean
  /** Why Simple Manager's extension can't take over yet; null when it can. */
  waiting: string | null
  /** A login is due: GNOME still runs the extension from before the last update. */
  outdated: string | null
}

export type DesktopPage =
  | { supported: false; reason: string }
  /** owner: null where Simple Manager's extension isn't installed. */
  | { supported: true; owner: DesktopOwner | null; settings: Checked<DesktopSettings> }

export type DesktopEdit = Pick<DesktopSetting, 'id' | 'value'> & { before: DesktopSetting['value'] }
export type DesktopChange =
  | { op: 'draft'; mode: 'apply' | 'try' | 'save'; changes: DesktopEdit[]; name?: string }
  | { op: 'set'; id: string; value: DesktopSetting['value'] }
  | { op: 'reset'; section: string }
  | { op: 'preview'; profile: string }
  | { op: 'keep' }
  | { op: 'look'; color: string; accent: string; wallpaper: boolean; windows: boolean }
  | { op: 'look-undo' }
  | { op: 'revert' }
  | { op: 'save'; name: string }
  | { op: 'delete'; profile: string }
  | { op: 'duplicate'; profile: string; name: string }
  | { op: 'rename'; profile: string; name: string }
  | { op: 'icon-add-app'; app: string }
  | { op: 'icon-add-own'; name: string; program: string; icon: string; terminal: boolean }
  | { op: 'icon-remove'; file: string }
  | { op: 'icon-style'; changes: Partial<IconStyle> & { size?: string; theme?: string } }
  /** Folder colours: `path` is a folder you chose in the folder picker, or one already listed */
  | { op: 'folder-color'; path: string; color: string }
  | { op: 'folder-reset' | 'folder-forget'; uri: string }
  | { op: 'folder-locate'; uri: string; path: string }
  | { op: 'folder-shortcut'; uri: string; on: boolean }
  /** accelerator '' clears it; with replace false a clash comes back in `clashes` and nothing changes. */
  | { op: 'shortcut'; schema: string; key: string; accelerator: string; replace?: boolean }
  | { op: 'shortcut-reset'; schema: string; key: string }
  | { op: 'command'; name: string; command: string; binding: string; path?: string | null; replace?: boolean }
  | { op: 'command-remove'; path: string }
  | { op: 'rules'; rules: WindowRule[] }
  | { op: 'widget-add'; type: string }
  | { op: 'widget-remove'; id: string }
  | { op: 'widget-enable'; id: string; on: boolean }
  | { op: 'widget-monitor'; id: string; value: number | string }
  | { op: 'widget-field'; id: string; scope: 'widget' | 'provider'; key: string; value: unknown }
  | { op: 'widget-style'; key: string; value: string | number | boolean }
  | { op: 'widget-layout'; action: 'save' | 'use' | 'delete'; name: string }
  | { op: 'widget-edit' }
  | { op: 'widget-duplicate'; id: string }
  | { op: 'widget-lock'; id: string; on: boolean }
  | { op: 'widget-order'; id: string; where: 'front' | 'back' }
  | { op: 'widget-geometry'; changes: { id:string; before:WidgetRect; after:WidgetRect }[] }

/** nextLogin: saved, but it shows only after logging out and back in. */
export type DesktopOutcome = { ok: true; problems: string[]; clashes?: string[]; nextLogin?: true } | { ok: false; message: string }

/** Fedora Firewall GUI and Desktop Studio, while anything of theirs is left on this computer (null otherwise). */
/** A Flatpak runtime or extension no installed app uses. */
export interface UnusedRuntime {
  ref: string
  scope: 'user' | 'system'
  name: string
  branch: string
  bytes: number
}

/** Packages the package manager would autoremove, and the kernels installed: read without a password, shown only. */
export interface Leftovers {
  command: string
  /** Marks a package as yours, so autoremove keeps it. */
  mark: string
  packages: { name: string; version: string; bytes: number | null }[]
  kernels: { version: string; running: boolean }[]
  /** How many kernels dnf keeps (installonly_limit); null where it isn't dnf. */
  keep: number | null
}

export interface ReplacedApps {
  firewallGui: {
    /** Its DNS, local-names, crypto and SSH settings are still its own (Security Center can take them over) */
    systemSettings: boolean
    files: string[]
    /** Its package, to remove through Applications' review */
    package: { id: string; name: string } | null
    helperInstalled: boolean
  } | null
  desktopStudio: { files: string[]; services: string[]; package: { id: string; name: string } | null } | null
}

/** Desktop icons: apps that can go on the desktop, and the launchers already there. `picture` is a data: URL or null. */
export interface DesktopIcons {
  desktop: string
  apps: { id: string; name: string; about: string; picture: string | null }[]
  icons: { file: string; name: string; picture: string | null; trusted: boolean }[]
  /** Desktop Icons NG, which shows them on GNOME: running, installed but off, or missing */
  ding: 'on' | 'off' | 'missing'
  /** Folders given a colour (as in Files), and whether a shortcut to each is on the desktop; or why they couldn't be read */
  folders: Checked<{ uri: string; path: string; name: string; color: string; exists: boolean; shortcut: boolean }[]>
  presets: { name: string; color: string }[]
  /** How the icons look, or why that couldn't be read */
  look: Checked<IconLook>
}

/** The glass drawn behind desktop icons (a stylesheet only Desktop Icons NG's window uses), their size and the icon theme. */
export interface IconLook {
  style: IconStyle
  /** Desktop Icons NG's icon size; null when it isn't installed */
  size: string | null
  sizes: string[]
  /** How close the icons are; null when Simple Manager's desktop parts, which do it, are off or Desktop Icons NG is missing */
  spacing: 'normal' | 'closer' | 'much-closer' | null
  /** GNOME's icon theme, for every app */
  theme: string
  defaultTheme: string
  themes: { id: string; name: string }[]
}

export interface IconStyle {
  material: 'system' | 'solid' | 'frosted' | 'liquid'
  tint: string
  opacity: number
  artwork: 'original' | 'monochrome'
  foreground_mode: 'auto' | 'custom'
  foreground: string
}

export interface WidgetField {
  scope: 'widget' | 'provider'
  key: string
  label: string
  about: string
  kind: 'bool' | 'enum' | 'int' | 'text' | 'checks' | 'lines' | 'words' | 'place'
  value: unknown
  choices?: [string, string][]
  min?: number
  max?: number
  unit?: string
  /** The key of a switch that has to be on for this option to matter. */
  requires?: string
}
export interface WidgetRect { x: number; y: number; width:number; height:number; monitor: number | string }
export interface DesktopWidget extends WidgetRect {
  id: string
  type: string
  title: string
  enabled: boolean
  locked: boolean
  fields: WidgetField[]
}
export interface DesktopWidgets {
  widgets: DesktopWidget[]
  types: [string, string][]
  monitors: string[]
  style: Record<string, string | number | boolean>
  styleSpec: Record<string, { kind: 'enum' | 'bool' | 'int' | 'float' | 'color'; range: [number, number] | [string, string][] | null }>
  layouts: { name: string; shown: number }[]
}
/** When a check runs by itself: days 0 (Sunday) to 6 (Saturday), and a local time "HH:MM". */
export interface AutomationSchedule {
  days: number[]
  time: string
}
export interface AutomationTask {
  id: 'checkup' | 'updates' | 'malware' | 'security' | 'cleanup'
  unavailable: string | null
  title: string
  explains: string
  /** null: off */
  schedule: AutomationSchedule | null
  /** When the timer next fires; null when it isn't running. */
  next: number | null
  /** items: what the last run found, each with what to do (the Checkup's findings and fixes). */
  last: { at: number; ok: boolean; summary: string; items: Recommendation[] } | null
  /** Why a saved schedule isn't doing what it says, or null. */
  stale: string | null
}
export interface AutomationStatus {
  /** Why nothing can be scheduled here, or null. */
  unavailable: string | null
  tasks: AutomationTask[]
}
export interface TroubleshootFlow {
  id: 'internet' | 'wifi' | 'sound' | 'slow' | 'hot' | 'dns' | 'disk' | 'services' | 'crashes'
  title: string
  summary: string
  /** What the check sends outside this computer, or null when nothing leaves it. */
  reaches: string | null
}
export interface TroubleshootStep {
  title: string
  state: 'ok' | 'problem' | 'unknown' | 'skipped'
  detail: string
}
export interface TroubleshootVerdict {
  /** found: the likely cause; fine: nothing wrong; unclear: couldn't be told. */
  state: 'found' | 'fine' | 'unclear'
  title: string
  text: string
  goto?: { section: string; label: string }
  /** A fix that is one safe step, done as you, offered in place. */
  fix?: { id: TroubleshootFix; label: string }
}
export type TroubleshootFix = 'sound-restart' | 'unmute' | 'volume' | 'wifi-on'
export interface TroubleshootResult {
  flow: TroubleshootFlow['id']
  steps: TroubleshootStep[]
  verdict: TroubleshootVerdict
  at: number
}
export type MalwareScope = 'quick' | 'file' | 'folder' | 'drive'
export interface MalwareEngine {
  version: string | null
  definitions: string | null
  built: number | null
  unavailable: string | null
  /** Whether FreshClam's service keeps the definitions current (Linux); null when it couldn't be told. */
  updates: 'on' | 'off' | null
  /** Which copy runs and what it is, in plain words: where it came from, who updates it, its settings and
   * definitions folder, and any other copy found (not used). */
  about: string[]
}
export interface MalwareScan {
  scope: MalwareScope
  engine: MalwareEngine
  phase: 'running' | 'stopping' | 'cancelled' | 'incomplete' | 'completed'
  started: number
  finished: number | null
  targets: string[]
  skippedTargets: string[]
  /** Folders this scan skipped because you excluded them. */
  excluded: string[]
  files: number
  current: string
  errors: number
  skipped: number
  warnings: number
  reported: number | null
  alerts: { file: string; name: string; kind: 'limit' | 'heuristic' | 'signature' }[]
  message: string
}

/** A file ClamAV flagged, held where it can't run (~/.local/share/simple-manager/quarantine, owner-only, read-only). */
export interface QuarantineItem {
  id: string
  /** Where it was, and goes back to on restore. */
  original: string
  sha256: string
  size: number
  /** ClamAV's name for what it found. */
  detection: string
  /** The engine and definitions that flagged it. */
  engine: string
  at: number
  /** Its permissions before (setuid bits are never put back). */
  mode: number
}

/** A waiting update whose advisory names CVEs: the distribution's own metadata, so backported fixes are accounted for. */
export interface Vulnerability {
  name: string
  installed: string | null
  fixed: string | null
  source: UpdateSource
  cves: string[]
  /** CVEs CISA has seen exploited (only when its list was downloaded). */
  exploited: string[]
  links: string[]
}

/** One thing the System Checkup suggests, from any part of the app. */
export interface Recommendation {
  /** Stable across checks, for Dismiss. */
  id: string
  area: 'security' | 'updates' | 'storage' | 'hardware' | 'startup' | 'performance' | 'backup'
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info'
  evidence?: Pick<SecurityFinding, 'detail' | 'why' | 'risk' | 'benefit' | 'compatibility' | 'admin' | 'reversible' | 'source' | 'verified'>
  actionRisk?: 'low' | 'medium' | 'high'
  /** How sure the check is: read from the system as it is now, or an estimate or rule of thumb. */
  confidence?: 'measured' | 'estimate'
  title: string
  detail: string
  /** Where to look at it: a section's id and what to call the link. */
  goto: { section: string; label: string }
  /** Space it would give back (cleanup), estimated from the last scan. */
  savings?: number
  /** A fix Simple Manager can make from here, after you have read what it does: a Security Center fix, or
   * "cleanup:recommended" (caches and leftovers to the Trash). */
  fix: { key: string; label: string; does: string; admin: boolean; unavailable: string | null; timed: boolean } | null
}
export interface CheckupResult {
  durationMs: number
  items: Recommendation[]
  /** What was looked at, and what could not be, and why: a clean result never hides a part that was not read. */
  checked: string[]
  couldNot: string[]
  at: number
}
export interface BackupTool {
  id: string
  name: string
  /** configured: set up and doing something; installed: there, but nothing set up; unknown: couldn't be read. */
  state: 'configured' | 'installed' | 'unknown'
  detail: string
  /** When the last snapshot or backup was made; null when it isn't known. */
  last: number | null
  automatic: boolean | null
  /** Read as the system's own tool documents it, not yet run on that system. */
  experimental: boolean
}
export interface RestorePoint {
  number: number
  date: string
  type: string
  description: string
  /** Made by Simple Manager. */
  ours: boolean
}
export interface BackupStatus {
  tools: BackupTool[]
  /** Why restore points (snapper or Timeshift snapshots of the system) can't be listed or made here; null when they can. */
  restorePointsUnavailable: string | null
  /** What makes them: snapper with a configuration for the system, else Timeshift with a backup device. */
  restoreTool: 'snapper' | 'timeshift' | null
  rootFilesystem: string | null
  /** recent: a tool made one in the last two weeks. none: nothing set up. unknown: set up but when isn't known, or couldn't be read. */
  protection: 'recent' | 'old' | 'none' | 'unknown'
  notChecked: string[]
}
export interface DesktopService {
  migration?: 'available' | 'started' | 'active' | 'invalid'
  id: string
  name: string
  about: string
  installed: boolean
  state: 'running' | 'stopped' | 'failed' | 'not-installed' | 'unknown'
  enabled: boolean
  /** When it stopped with an error: the last lines it logged (journald). */
  log?: string[]
}
export interface PlaceResult {
  name: string
  latitude: number
  longitude: number
}

export interface WindowRule {
  name: string
  enabled: boolean
  match: { app: string; wm_class: string; title: string; title_regex: boolean; type: 'any' | 'normal' | 'dialog' }
  actions: {
    mode: 'default' | 'float' | 'tile'
    workspace: number
    monitor: number
    center: boolean
    maximize: boolean
    fullscreen: boolean
    above: boolean
    sticky: boolean
    opacity: number
    no_effects: boolean
    width: number
    height: number
  }
}
export interface DesktopRules {
  rules: (WindowRule & { summary: string })[]
  apps: { id: string; name: string }[]
  max: number
}

export interface ShortcutItem {
  schema: string
  key: string
  label: string
  /** GNOME's notation, such as <Super>Left. */
  keys: string[]
  isDefault: boolean
}
export interface ShortcutCommand {
  path: string
  name: string
  command: string
  binding: string
}
export interface DesktopShortcuts {
  groups: { title: string; about: string; items: ShortcutItem[] }[]
  custom: ShortcutCommand[]
  /** False where GNOME Settings Daemon's schemas aren't installed. */
  customAvailable: boolean
}

export interface FirewallShield {
  on: boolean
  /** Why it isn't shown although on (log in again, GNOME's extensions off, an error); null when nothing to add. */
  note: string | null
}

/** nftables, read by the administrator helper. */
export interface NftState {
  installed: boolean
  error?: string
  tables?: number
  inputChains?: { family: string; table: string; name: string; policy: string }[]
  /** Legacy iptables tables are loaded: rules nft can't see. */
  legacyIptables?: boolean
}

export type UpdateSource = 'packagekit' | 'flatpak' | 'brew' | 'winget' | 'github' | 'custom' | 'tools'
/** An app whose updates come from a GitHub project's releases (added by the user). */
export interface GithubApp {
  repo: string
  /** The installed app it updates (InstalledApp.id). */
  appId: string
  name: string
  channel: 'stable' | 'beta'
  /** A file-name pattern (`*-linux-x64.tar.gz`) when the automatic choice is wrong. */
  pattern: string | null
  /** The installed version, as the user confirmed it, for apps that don't say. */
  version: string | null
}
/** What the last check found for an app on GitHub, whether you added it or it was recognized. */
export interface GithubStatus {
  appId: string
  name: string
  repo: string
  installed: string | null
  /** The newest release's tag. */
  latest: string | null
  /** elsewhere: something else keeps it up to date (its repository, or the app itself). */
  state: 'current' | 'update' | 'failed' | 'elsewhere'
  why: string | null
  /** You added it here, so it can be removed. */
  added: boolean
  /** Its releases are checked against a signing key Simple Manager knows. */
  signed: boolean
}
/** Whether a GitHub token is kept (never the token itself), and why one can't be, if so. */
export interface GithubTokenStatus {
  saved: boolean
  problem: string | null
}

export interface GithubLookup {
  repo: string
  appId: string | null
  /** Installed apps a release could update; `matches` when the app itself names this project. */
  candidates: { id: string; name: string; source: string; version: string | null; matches: boolean }[]
  release: string | null
  prerelease: boolean
  file: string | null
  /** Why that file was chosen, or why none could be. */
  detail: string
  /** Other files that fit just as well (the choice came down to the shortest name): confirm, or set a pattern. */
  alike: string[]
  /** Where its checksum comes from; null: none is published, so it can't be installed. */
  checksum: string | null
  installed: string | null
  order: 'newer' | 'same' | 'older' | null
  how: 'packagekit' | 'appimage' | null
}
/** The install wizard: Simple Suite apps, and whether each is installed already. */
export interface InstallCatalogEntry {
  repo: string
  name: string
  installed: boolean
}
/** What a project's latest release would install here. */
export interface InstallLookup {
  repo: string
  release: string | null
  file: string | null
  /** Why that file, or why none could be used. */
  detail: string
  alike: string[]
  /** Where its checksum comes from (a signed list for signing Simple Suite projects); null: none. */
  checksum: string | null
  how: 'packagekit' | 'appimage' | null
  releaseUrl: string | null
}
/** The reviewed install: the file was downloaded and checked already. */
export interface InstallPlan {
  token: string
  /** null: a file the user chose, dropped, or gave the address of */
  repo: string | null
  file: string
  /** What checked it (GitHub), or where the file came from */
  by: string
  how: 'packagekit' | 'appimage'
  packages: UpdatePlanPackage[]
  blocked: string[]
  notes: string[]
  needsPassword: boolean
}
/** One available update, from the source that installed it. */
export type CustomSourceInput = { appId: string; kind: CustomSource['kind']; url: string; key?: string; pattern?: string; version?: string }
/** An installed app and its publisher's update feed (spec §9): declared, never scripted. */
export interface CustomSource {
  /** The installed app it updates (InstalledApp.id). */
  appId: string
  name: string
  /** electron: electron-builder's latest-linux.yml (SHA-512 checksums); signed: a JSON manifest signed with `key`;
   * page: no feed, only the publisher's page to check by hand. */
  kind: 'electron' | 'signed' | 'page'
  url: string
  /** The publisher's public key (minisign, or raw Ed25519 in base64), for signed manifests. */
  key: string | null
  pattern: string | null
  /** The installed version, as the user confirmed it, for apps that don't say. */
  version: string | null
}
export interface UpdateItem {
  /** Names this exact update; a newer version gets a new id. */
  id: string
  /** The same across versions: what "skip this version" remembers. */
  key: string
  source: UpdateSource
  name: string
  kind: 'app' | 'runtime' | 'system' | 'tool'
  installed: string | null
  available: string | null
  /** The repository or remote it comes from. */
  origin: string
  /** `unknown` when the package manager doesn't say (dnf5 never does without CVEs). */
  security: 'yes' | 'no' | 'unknown'
  restart: 'app' | 'session' | 'system' | null
  notes: string
  issued: string | null
  size: string | null
  /** Advisory, bug and CVE links. */
  links: string[]
  /** How a downloaded file is checked: a signature by its publisher's key, or a checksum published next to it (as
   * trustworthy as the server it comes from). Package managers check their own. */
  trust?: 'signed' | 'digest'
  /** Why it can't be updated from here; null when it can. */
  blocked: string | null
  skipped: boolean
  experimental: boolean
  /** Release notes weren't read while listing (they take long here); updatesDetail reads them. */
  detailsLater?: boolean
}
export interface UpdateList {
  items: UpdateItem[]
  /** Sources that couldn't be checked, or only partly, and why. */
  problems: string[]
  /** What was actually checked (e.g. "system packages", "Flatpak"); empty means nothing could be. */
  checked: string[]
  /** What this version doesn't check for updates yet, so "no updates" is never read as "up to date". */
  notChecked: string[]
  /** Apps whose updates you check yourself (custom sources with only a page), and why. */
  byHand: { name: string; page: string; reason: string }[]
  /** Every app looked at on GitHub, up to date or not. */
  github: GithubStatus[]
  checkedAt: number
}
export interface UpdatePlanPackage {
  name: string
  version: string
  arch: string
  repo: string
  action: 'update' | 'install' | 'remove'
  /** Chosen by the user, or brought along by the package manager. */
  role: 'selected' | 'other'
}
/** What one source would do; runs only if `blocked` is empty. */
export interface UpdatePlanGroup {
  source: UpdateSource
  title: string
  packages: UpdatePlanPackage[]
  blocked: string[]
  notes: string[]
  /** Access an update adds (Flatpak permissions: a category such as `filesystems`, or a D-Bus bus): approved by updating. */
  access: { app: string; category: string; item: string }[]
  needsPassword: boolean
  experimental: boolean
}
export interface UpdatePlan {
  token: string
  groups: UpdatePlanGroup[]
}
export interface UpdateOutcome {
  source: UpdateSource
  title: string
  outcome: 'updated' | 'partly' | 'not-updated' | 'cancelled' | 'failed' | 'blocked'
  message: string
}
export interface UpdateResult {
  outcomes: UpdateOutcome[]
  /** What is still offered afterwards: the check that the updates are installed. */
  list: Checked<UpdateList>
}
/** An update run, kept by the main process: it goes on when you leave Updates, which shows it when you come back. */
export interface UpdateRun {
  started: number
  /** Every source has finished (the full list may still be being checked again). */
  done: boolean
  sources: { source: UpdateSource; title: string; names: string[]; state: 'waiting' | 'running' | 'done'; outcome: UpdateOutcome | null }[]
}

/** A Flatpak sandbox permission list; `revoked` entries are `!`-negated in the keyfile. */
export interface PermList {
  granted: string[]
  revoked: string[]
}
export type PermCategory = 'shared' | 'sockets' | 'devices' | 'features' | 'filesystems'
export type PermSet = Record<PermCategory, PermList> & { session_bus: Record<string, string>; system_bus: Record<string, string>; environment: Record<string, string> }
/** What a Flatpak came with (`baseline`), your own overrides (`yours`) and the result (`effective`). */
export interface FlatpakPermissions {
  effective: PermSet
  baseline: PermSet
  yours: PermSet
  has_yours: boolean
}
/** Take one permission away (`allow: false`), give back one you took away, or remove all your overrides. */
export type PermChange = { category: PermCategory; item: string; allow: boolean } | 'reset'

/** How an app can be removed here; `none` says why not. */
export type RemovalHow = 'packagekit' | 'flatpak' | 'snap' | 'cargo' | 'pipx' | 'npm' | 'winget' | 'brew' | 'trash'
export type RemovalSupport = { how: RemovalHow; experimental?: boolean } | { how: 'none'; reason: string }

/** One installed app, from sm-native's inventory (Simple Setup's discovery engine). */
export interface InstalledApp {
  /** `<source>:<native id>`, unique on this computer. */
  id: string
  name: string
  version: string | null
  /** Discovery's source: rpm, dpkg, flatpak, snap, app_image, cargo, arp, brew_cask, app_bundle… */
  source: string
  /** Package name, Flatpak ID, registry key or path. */
  nativeId: string
  kind: 'desktop' | 'command_line' | 'source_build'
  /** Came with the operating system. */
  system: boolean
  repository: string | null
  size: number | null
  path: string | null
  publisher: string | null
  category: string | null
  /** `owner/name` when it comes from a GitHub project. */
  github: string | null
  confidence: 'unknown' | 'probable' | 'confirmed'
  /** Why it was identified this way, in plain language. */
  evidence: string[]
  /** Settings and data folders found for it. */
  dataFolders: string[]
  removal: RemovalSupport
}

export interface Inventory {
  scannedAt: string
  apps: InstalledApp[]
  /** Libraries and other packages that aren't shown as apps. */
  hiddenPackages: number
  /** Parts of the scan that were unavailable or failed. */
  notes: string[]
}

export interface PlanPackage {
  name: string
  version: string
  arch: string
  repo: string
  summary: string
  /** selected: what you chose; dependent: needs it, so goes too; unused: nothing else needs it any more. */
  role: 'selected' | 'dependent' | 'unused' | 'other'
}

/** What a removal changes on this computer besides the packages listed, read from the system. */
export interface RemovalImpact {
  /** Disk space the removed files take now, in bytes; null when unknown. */
  freed: number | null
  /** Your apps (with a menu entry) removed with it. */
  apps: string[]
  /** What it uses that stays installed: other things need it, or you installed it. */
  stays: string[]
  /** What it uses that nothing needs afterwards; stays installed (Packages nothing needs can remove it). */
  unused: string[]
  /** Its programs running now. */
  running: string[]
  /** Its services and timers that are on or running: "name (on at startup, running now)". */
  services: string[]
  /** What it starts when you log in. */
  login: string[]
  /** Your settings and data it leaves behind (kept). */
  data: { path: string; size: number | null }[]
}

/** What a removal would do, reviewed before it runs. Only main keeps what is needed to run it (by token). */
export interface RemovalPlan {
  token: string
  appId: string
  appName: string
  how: RemovalHow
  packages: PlanPackage[]
  impact: RemovalImpact
  /** Reasons it must not run; it can't while any are listed. */
  blocked: string[]
  notes: string[]
  needsPassword: boolean
  experimental: boolean
}

export interface RemovalResult {
  outcome: 'removed' | 'not-removed' | 'cancelled' | 'failed'
  message: string
  /** The plan changed since it was reviewed: this is the new one. */
  plan?: RemovalPlan
}

export interface ActivityEntry {
  id: string
  time: number
  module: string
  action: string
  outcome: Outcome
  detail?: string
}

/** critical, then serious (shown as High), warning (Medium), low (Suggestion): Fedora Firewall GUI's scale. */
export type Severity = 'critical' | 'serious' | 'warning' | 'low'

/** One security finding, with everything spec §13 asks a finding to explain. */
export interface SecurityFinding {
  /** Stable across checks, for Ignore. */
  key: string
  severity: Severity
  /** What was detected. */
  title: string
  detail: string
  why: string
  /** Potential consequences. */
  risk: string
  recommended: string
  benefit: string
  compatibility: string
  performance: string
  /** Administrative requirements. */
  admin: string
  restart: string
  reversible: string
  /** Where the recommendation comes from. Only sources actually read are named. */
  source: string
  /** Verification status: how and when it was read. */
  verified: string
  /** Fix Now, where Simple Manager can make the recommended change itself. */
  fix: SecurityFix | null
}

export interface SecurityFix {
  /** The button, e.g. "Close ports 1025–65535". */
  label: string
  /** Exactly what changes, shown before anything does. */
  does: string
  /** The system's own password prompt will ask. */
  admin: boolean
  /** Changes that could cut a connection into this computer revert by themselves unless kept within this many seconds. */
  confirmSeconds: number | null
  /** Why this copy can't make the change, when it can't (no button then). */
  unavailable: string | null
}

/** A change made from the Security Center, kept so it can be undone (spec §13's Restore). */
export interface SecurityChange {
  id: string
  key: string
  title: string
  label: string
  at: number
  /** Reverts by itself at this time unless kept. */
  revertAt: number | null
  /** Set when only part of it was done. */
  note?: string
}

export interface SecurityReport {
  /** Most severe first. */
  findings: SecurityFinding[]
  /** What was checked, so an empty list of findings is read against it. */
  checked: string[]
  /** What this version doesn't check (here) yet, so no findings is never read as secure. */
  notChecked: string[]
  /** Checks that failed or were only partly done, and why. */
  problems: string[]
  /** Changes made here that can be undone, newest first. */
  changes: SecurityChange[]
  /** Every drive and how its partitions are protected (lsblk); null where that isn't read. */
  drives: Drive[] | null
  /** CISA's list of exploited vulnerabilities, where updates can be matched against it (dnf5): the copy downloaded, or
   * null for none yet. Null altogether where it isn't used. */
  exploited: { catalog: KevStatus | null } | null
  checkedAt: number
}

export interface KevStatus {
  version: string
  /** ISO date CISA released it. */
  released: string
  fetchedAt: number
}

export interface Drive {
  name: string
  size: string
  partitions: {
    name: string
    size: string
    /** e.g. "LUKS 2"; null: not encrypted. */
    encryption: string | null
    /** For an encrypted partition: whether it is open (unlocked) now. */
    unlocked: boolean
    /** Where it, or what it holds, is mounted; "swap" for swap. */
    mounts: string[]
    /** Filesystem inside (or of the partition itself). */
    fs: string | null
    /** Mounted only at /boot, /boot/efi or /efi: the startup files, normally unencrypted. */
    startup: boolean
  }[]
}

export type SecurityOutcome = { ok: true; value: SecurityChange | null } | { ok: false; cancelled: boolean; message: string }

/** vpn: one to connect and disconnect here; proton: Proton VPN's own; leftover: its kill switch or leak blocking;
 * tunnel: another program's */
export interface VpnConnection {
  name: string
  uuid: string
  device: string
  kind: 'vpn' | 'proton' | 'leftover' | 'tunnel'
  active: boolean
}

export interface VpnFinding {
  id: 'leftover' | 'around' | 'strict' | 'killswitch-off'
  status: 'at-risk' | 'attention' | 'unknown'
  title: string
  detail: string
  fix?: 'restore' | 'dns-level'
}

export interface VpnStatus {
  /** null: NetworkManager couldn't be read */
  connections: VpnConnection[] | null
  /** null: Proton VPN's command line isn't installed */
  proton: { title: string; detail: string; credential: string; lastProblem: string; lastProblemAt: string } | null
  /** 0 off, 1 standard, 2 permanent; null: unknown */
  killSwitch: 0 | 1 | 2 | null
  findings: VpnFinding[]
}

export interface LookupResult {
  ok: boolean
  name: string
  /** The network interface the answer came over */
  interface: string | null
  message: string | null
}

/** The SSH server, when one is installed. on: it runs or starts with the computer. */
export interface SshServer {
  on: boolean
  running: boolean
  atBoot: boolean
  /** why this install can't change it */
  unavailable: string | null
}

export type VpnRequest = { do: 'up' | 'down'; uuid: string } | { do: 'restore' | 'retry' | 'disconnect' | 'signout' | 'open' }

export interface SimpleManagerApi {
  platform: NodeJS.Platform
  settingsGet(): Promise<Settings>
  settingsSet(patch: Partial<Settings>): Promise<Settings>
  systemInfo(refresh?: boolean): Promise<SystemInfo>
  liveStats(): Promise<LiveStats>
  /** firewalld's zones and what they let in; null unless firewalld is running (Linux). */
  firewallDetails(): Promise<Checked<FirewallDetails> | null>
  firewallPage(): Promise<FirewallPage>
  firewallChange(change: ZoneChange): Promise<SecurityOutcome>
  firewallPanic(on: boolean): Promise<SecurityOutcome>
  firewallShield(on: boolean): Promise<SecurityOutcome>
  desktopSlideshowFolder(): Promise<string | null>
  desktopPictures(): Promise<{ uri: string; label: string; thumbnail: string }[]>
  /** Copies Simple Manager's own wallpaper to your backgrounds: light first, then dark. */
  desktopOwnWallpaper(): Promise<{ uri: string; label: string; thumbnail: string }[]>
  desktopPage(): Promise<DesktopPage>
  /** Why logging out and back in is due after an update, or null */
  desktopLoginDue(): Promise<string | null>
  /** Opens GNOME's own dialog, which asks first */
  desktopLogOut(): Promise<Checked<null>>
  desktopWallpaperColors(): Promise<Checked<{ color: string; accent: string }>>
  desktopCast(): Promise<CastState>
  desktopCastPlan(): Promise<Checked<CastPlan>>
  desktopCastInstall(): Promise<Checked<null>>
  desktopAdopt(on: boolean): Promise<DesktopOutcome>
  desktopChange(change: DesktopChange): Promise<DesktopOutcome>
  desktopShortcuts(): Promise<Checked<DesktopShortcuts>>
  desktopRules(): Promise<Checked<DesktopRules>>
  desktopWidgets(): Promise<Checked<DesktopWidgets>>
  desktopServices(): Promise<DesktopService[]>
  backupStatus(): Promise<BackupStatus>
  backupRestorePoints(): Promise<Checked<{ count: number; points: RestorePoint[] }>>
  backupMakeRestorePoint(): Promise<Checked<number>>
  backupRestorePointsUnavailable(): Promise<string | null>
  automationStatus(): Promise<AutomationStatus>
  automationSet(id: AutomationTask['id'], schedule: AutomationSchedule | null): Promise<AutomationStatus>
  /** The page Simple Manager was asked to open (`--show automation`, from a scheduled run's notification), once. */
  shownSection(): Promise<string | null>
  /** Called when Simple Manager, already open, is asked to open a page: then ask shownSection() */
  onShowSection(f: () => void): () => void
  automationRun(id: AutomationTask['id']): Promise<{ ok: boolean; summary: string }>
  troubleshootFlows(): Promise<TroubleshootFlow[]>
  troubleshootRun(id: TroubleshootFlow['id']): Promise<TroubleshootResult>
  /** One of the fixes a result offers; then check again. */
  troubleshootFix(id: TroubleshootFix): Promise<{ ok: boolean; message: string }>
  checkupRun(): Promise<CheckupResult>
  checkupFix(keys: string[]): Promise<{ key: string; label: string; ok: boolean; message: string }[]>
  changesList(): Promise<SecurityChange[]>
  desktopServiceAct(id: string, action: 'start' | 'stop' | 'restart' | 'adopt' | 'restore'): Promise<{ ok: true } | { ok: false; message: string }>
  desktopPlaces(query: string): Promise<Checked<PlaceResult[]>>
  desktopIcons(): Promise<Checked<DesktopIcons>>
  replacedStatus(): Promise<ReplacedApps>
  replacedRemoveStudio(): Promise<Checked<string>>
  replacedRemoveFirewallFiles(): Promise<Checked<string>>
  /** The system's file dialog: a program for a launcher, or its picture. Null when cancelled. */
  desktopPick(kind: 'program' | 'picture' | 'folder'): Promise<string | null>
  desktopDingOn(): Promise<DesktopOutcome>
  desktopProfileExport(profile: string): Promise<DesktopOutcome>
  desktopProfileImport(): Promise<DesktopOutcome & { name?: string; dropped?: string[]; clamped?: string[] }>
  /** Profile id → the time it's switched to every day ("HH:MM"). */
  desktopProfileSchedules(): Promise<Record<string, string>>
  /** Switch to a profile every day at a time ("HH:MM"), or stop (null). Throws when it can't be scheduled. */
  desktopProfileSchedule(profile: string, time: string | null): Promise<Record<string, string>>
  desktopWidgetsExport(): Promise<DesktopOutcome>
  appsUnusedRuntimes(): Promise<Checked<UnusedRuntime[]>>
  appsLeftovers(): Promise<Checked<Leftovers | null>>
  /** Reviews removing the chosen Packages nothing needs, in one transaction: remove with appsRemove(token). */
  appsPlanLeftovers(names: string[]): Promise<Checked<RemovalPlan>>
  /** The desktop entries an app brings that GNOME shows, or an AppImage's file, to put it on the desktop. */
  desktopEntriesFor(appId: string): Promise<{ apps: string[]; program: string | null }>
  appsRemoveUnusedRuntimes(refs: Pick<UnusedRuntime, 'ref' | 'scope'>[]): Promise<Checked<{ removed: string[]; skipped: string[] }>>
  desktopWidgetsImport(): Promise<DesktopOutcome & { added?: number; dropped?: string[] }>
  firewallNetworkZone(change: NetworkZone): Promise<SecurityOutcome>
  firewallDefaultZone(zone: string): Promise<SecurityOutcome>
  dnsStatus(): Promise<Checked<DnsStatus>>
  dnsSetProvider(choice: DnsChoice): Promise<SecurityOutcome>
  /** null: no SSH server installed (or not Linux) */
  sshStatus(): Promise<SshServer | null>
  sshSet(on: boolean): Promise<SecurityOutcome>
  vpnStatus(): Promise<Checked<VpnStatus>>
  vpnLookup(): Promise<Checked<LookupResult>>
  vpnAct(request: VpnRequest): Promise<Checked<string>>
  securityDownloadKev(): Promise<Checked<KevStatus>>
  hardeningStatus(): Promise<HardeningStatus>
  hardeningSet(change: HardeningChange): Promise<SecurityOutcome>
  hardeningAdopt(): Promise<SecurityOutcome>
  privacyStatus(): Promise<PrivacyStatus>
  /** Hardware details and drive and battery health: read-only, no password. */
  hardwareStatus(): Promise<HardwareStatus>
  perfSample(): Promise<PerfSample>
  perfProcesses(): Promise<{ list: ProcessInfo[]; unavailable: string | null }>
  perfProcessDetail(pid: number, start: number): Promise<ProcessDetail | { error: string }>
  /** Asks one of your own processes to close (SIGTERM), after checking it's still the same process. */
  perfEndProcess(pid: number, start: number): Promise<SecurityOutcome>
  perfLowerPriority(pid: number, start: number): Promise<SecurityOutcome>
  perfAdvice(): Promise<PerfAdvice>
  powerProfiles(): Promise<PowerProfiles | null>
  powerSetProfile(profile: string): Promise<SecurityOutcome>
  startupStatus(): Promise<StartupStatus & { changes: SecurityChange[] }>
  /** Turns off a login app (Hidden=true in your autostart folder) or disables a service of yours (systemctl --user). */
  startupTurnOff(item: { kind: 'login' | 'user-unit'; id: string }): Promise<SecurityOutcome>
  privacySet(change: { name: PrivacyName; on: boolean }): Promise<SecurityOutcome>
  storageStatus(): Promise<StorageStatus>
  /** Scans your home folder in a worker thread (read-only); resolves when done. */
  storageScan(): Promise<{ ok: true } | { ok: false; message: string }>
  storageStop(): Promise<void>
  storageDir(rel: string, which?: 'home' | 'drive'): Promise<DirView | null>
  storageScanDrive(mount: string): Promise<{ ok: true } | { ok: false; message: string }>
  storageItems(): Promise<CleanupItem[]>
  /** Moves the chosen items to the Trash, each checked again first. */
  storageClean(items: { id: string; stamp: string | null }[]): Promise<{ ok: true; run: CleanupRun } | { ok: false; message: string }>
  /** Stops a running cleanup before its next item. */
  storageCleanStop(): Promise<void>
  /** One of the last scan's largest files: open it, show it in its folder, or move it to the Trash. */
  storageLargest(op: 'open' | 'show' | 'trash', path: string): Promise<{ ok: true } | { ok: false; message: string }>
  /** Permanent: expectItems is the count you reviewed, refused if the Trash changed. */
  storageReviewTrash(): Promise<Checked<TrashReview>>
  storageEmptyTrash(review: string): Promise<{ ok: true; message: string } | { ok: false; message: string }>
  /** The running job's progress and the Trash's state: light, for following a job. */
  storageProgress(): Promise<{ progress: StorageStatus['progress'] }>
  storageDuplicates(): Promise<{ ok: true; groups: DupGroupView[] } | { ok: false; message: string }>
  /** Moves one copy to the Trash after a byte-for-byte check against the copy you keep. */
  storageTrashCopy(req: { path: string; keep: string }): Promise<{ ok: true } | { ok: false; message: string }>
  /** Old logs, crash dumps and package downloads; empty where the administrator helper isn't installed. */
  storageSystemLeftovers(): Promise<SystemLeftover[]>
  /** Asks for the administrator password, then removes one of them. */
  storageCleanSystem(which: SystemLeftover['id']): Promise<Checked<{ freed: number }>>
  /** Asks for the administrator password, then reads the nftables ruleset (installed rpm/deb only). */
  firewallCheckNft(): Promise<Checked<NftState>>
  /** ClamAV's version and definitions; unavailable says why there is no scanner. */
  malwareEngine(): Promise<MalwareEngine>
  /** Starts a scan of the chosen kind (the file dialog picks the places); null when the dialog was cancelled. */
  malwareStart(scope: MalwareScope): Promise<Checked<MalwareScan | null>>
  /** The scan running or last run this session. */
  malwareStatus(): Promise<MalwareScan | null>
  malwareCancel(): Promise<void>
  /** Picks a folder scans skip from now on (the system's folder dialog); the new list, or null if cancelled. */
  malwareExclude(): Promise<string[] | null>
  /** Files in quarantine, newest first. */
  quarantineList(): Promise<QuarantineItem[]>
  /** One of the last scan's flagged files: ClamAV checks it again, then it's moved into quarantine. */
  quarantineAdd(file: string): Promise<Checked<QuarantineItem>>
  /** Back where it was (only if nothing else is there now). */
  quarantineRestore(id: string): Promise<Checked<null>>
  /** Deleted for good. */
  quarantineRemove(id: string): Promise<Checked<null>>
  /** The Security Center's checks: read-only, a few seconds. */
  securityReport(): Promise<SecurityReport>
  /** Waiting updates that fix named CVEs, from the last update check (nothing is downloaded). */
  securityVulnerabilities(): Promise<Checked<{ items: Vulnerability[]; catalog: boolean; checkedAt: number | null }>>
  /** Fix Now for one finding (its key), checked again in main and in the sidecar. value: null when nothing needed changing. */
  securityFix(key: string): Promise<SecurityOutcome>
  /** Keeps a change that would otherwise revert by itself. */
  keepChange(id: string): Promise<void>
  /** Undoes a change made here (Restore). */
  undoChange(id: string): Promise<SecurityOutcome>
  /** Every installed app; `refresh` scans again (a few seconds). */
  appsInventory(refresh?: boolean): Promise<Checked<Inventory>>
  /** Finds out what removing an app would do, without changing anything. */
  appsPlanRemoval(appId: string): Promise<Checked<RemovalPlan>>
  /** Runs a reviewed plan (it may ask for an administrator password), then scans again to confirm. */
  appsRemove(token: string): Promise<RemovalResult>
  /** Every available update; `refresh` checks again (it can take a minute). */
  /** `refresh` checks again; `force` (default: refresh) also downloads fresh package lists. */
  updatesList(refresh?: boolean, force?: boolean): Promise<Checked<UpdateList>>
  /** What updating these would do, per source, without changing anything. */
  updatesPlan(ids: string[]): Promise<Checked<UpdatePlan>>
  /** Runs a reviewed plan, one source at a time; a failure in one doesn't stop the others. Then checks again. */
  updatesApply(token: string): Promise<UpdateResult>
  /** The update run going now, or the last one until `seen` (you've seen how it went). */
  updatesRun(seen?: boolean): Promise<UpdateRun | null>
  /** Skips this version of an update (`skip: false` offers it again). */
  updatesSkip(id: string, skip: boolean): Promise<Checked<UpdateList>>
  updatesDetail(id: string): Promise<Checked<UpdateItem>>
  /** A Flatpak's sandbox permissions, after applying `change` to your own overrides if given. */
  appsFlatpakPermissions(appId: string, change?: PermChange): Promise<Checked<FlatpakPermissions>>
  githubTracked(): Promise<GithubApp[]>
  githubLookup(q: { repo: string; appId?: string; channel?: 'stable' | 'beta'; pattern?: string; version?: string }): Promise<Checked<GithubLookup>>
  githubAdd(q: { repo: string; appId: string; channel: 'stable' | 'beta'; pattern?: string; version?: string }): Promise<Checked<GithubApp[]>>
  githubRemove(appId: string): Promise<Checked<GithubApp[]>>
  githubToken(): Promise<GithubTokenStatus>
  customSources(): Promise<CustomSource[]>
  customLookup(q: CustomSourceInput): Promise<Checked<{ version: string | null; file: string | null; by: string | null; detail: string }>>
  customAdd(q: CustomSourceInput): Promise<Checked<CustomSource[]>>
  customRemove(appId: string): Promise<Checked<CustomSource[]>>
  installCatalog(): Promise<Checked<InstallCatalogEntry[]>>
  installLookup(q: { repo: string; channel?: 'stable' | 'beta'; pattern?: string }): Promise<Checked<InstallLookup>>
  installPlan(q: { repo: string; channel?: 'stable' | 'beta'; pattern?: string; sure?: boolean; tag?: string; file?: string }): Promise<Checked<InstallPlan>>
  installChooseFile(): Promise<Checked<InstallPlan | null>>
  /** A file dropped on the dialog (its path is read in the preload) */
  installDropFile(file: File): Promise<Checked<InstallPlan>>
  /** The file Simple Manager was opened with (Files' "Open With"), reviewed like a dropped one; null if none */
  installOpened(): Promise<Checked<InstallPlan> | null>
  /** Called when Simple Manager, already open, is opened with a file: then ask installOpened() */
  onInstallOpened(f: () => void): () => void
  /** An https address of an RPM, deb or AppImage */
  installFromUrl(url: string): Promise<Checked<InstallPlan>>
  /** appImage: the installed AppImage's id, for appImage() */
  installRun(token: string): Promise<Checked<{ name: string; message: string; appImage: string | null }>>
  /** For an AppImage Simple Manager lists */
  appImage(id: string, what: 'open' | 'menu' | 'show'): Promise<Checked<string>>
  /** Keeps a token for private projects (null removes it); write-only: it is never sent back. */
  githubSetToken(token: string | null): Promise<Checked<GithubTokenStatus>>
  activityList(): Promise<ActivityEntry[]>
  /** Asks where to save, then writes the activity history as JSON or CSV. Null when cancelled. */
  activityExport(format: 'json' | 'csv'): Promise<string | null>
  openExternal(url: string): Promise<void>
  checkForUpdates(): Promise<void>
  appVersion(): Promise<string>
  setTitleBarColors(c: { color: string; symbolColor: string }): void
}
