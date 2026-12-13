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
  updateCheck: boolean
  updateChannel: UpdateChannel
  lastUpdateCheck: number
  onboarded: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  mode: 'simple',
  uiScale: 1,
  reduceMotion: false,
  highContrast: false,
  updateCheck: true,
  updateChannel: 'stable',
  lastUpdateCheck: 0,
  onboarded: false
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
  battery: { percent: number; status: string; healthPercent: number | null } | null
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
}

/** firewalld, read through the sidecar (Linux). */
export interface FirewallDetails {
  defaultZone: string
  panicMode: boolean
  zones: Record<string, FirewallZone>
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

/** What a removal would do, reviewed before it runs. Only main keeps what is needed to run it (by token). */
export interface RemovalPlan {
  token: string
  appId: string
  appName: string
  how: RemovalHow
  packages: PlanPackage[]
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

export interface SimpleManagerApi {
  platform: NodeJS.Platform
  settingsGet(): Promise<Settings>
  settingsSet(patch: Partial<Settings>): Promise<Settings>
  systemInfo(refresh?: boolean): Promise<SystemInfo>
  liveStats(): Promise<LiveStats>
  /** firewalld's zones and what they let in; null unless firewalld is running (Linux). */
  firewallDetails(): Promise<Checked<FirewallDetails> | null>
  /** Asks for the administrator password, then reads the nftables ruleset (installed rpm/deb only). */
  firewallCheckNft(): Promise<Checked<NftState>>
  /** Every installed app; `refresh` scans again (a few seconds). */
  appsInventory(refresh?: boolean): Promise<Checked<Inventory>>
  /** Finds out what removing an app would do, without changing anything. */
  appsPlanRemoval(appId: string): Promise<Checked<RemovalPlan>>
  /** Runs a reviewed plan (it may ask for an administrator password), then scans again to confirm. */
  appsRemove(token: string): Promise<RemovalResult>
  /** A Flatpak's sandbox permissions, after applying `change` to your own overrides if given. */
  appsFlatpakPermissions(appId: string, change?: PermChange): Promise<Checked<FlatpakPermissions>>
  activityList(): Promise<ActivityEntry[]>
  /** Asks where to save, then writes the activity history as JSON or CSV. Null when cancelled. */
  activityExport(format: 'json' | 'csv'): Promise<string | null>
  openExternal(url: string): Promise<void>
  checkForUpdates(): Promise<void>
  appVersion(): Promise<string>
  setTitleBarColors(c: { color: string; symbolColor: string }): void
}
