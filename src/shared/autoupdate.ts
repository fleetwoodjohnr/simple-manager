// Automatic app updates (spec §10): which updates may install without you, and when. Opt-in, and only what can't
// surprise you: your own Flatpaks (new access is caught when planning) and apps whose downloads their publisher signs,
// within the same major version, needing no password. Everything else waits for you, with the reason.
import type { Settings, UpdateItem } from './ipc-types'

/** The leading number of a version ("v2.1.0" → "2"), or null. */
export const major = (v: string | null): string | null => (v ? (/^v?(\d+)(?:[.\-+~_]|$)/i.exec(v.trim())?.[1] ?? null) : null)

/** Why this update waits for you; null when it may be installed automatically. */
export function waitsBecause(i: UpdateItem, except: readonly string[]): string | null {
  if (i.skipped) return 'You skipped this version.'
  if (except.includes(i.key)) return 'You update it yourself.'
  if (i.blocked) return i.blocked
  if (i.experimental) return 'Automatic updates aren’t available on this system.'
  // A newer build of the same version (Flatpak runtimes) keeps its version; anything else must keep its major version
  if (i.available !== null && i.available !== i.installed && (major(i.installed) === null || major(i.installed) !== major(i.available)))
    return 'It is a new major version, or one Simple Manager can’t compare: approve it yourself.'
  switch (i.source) {
    case 'flatpak': // key: flatpak:<scope>:<ref>
      return i.key.startsWith('flatpak:user:') ? null : 'It is installed for everyone on this computer, which needs an administrator: approve it yourself.'
    case 'github':
    case 'custom':
      return i.trust === 'signed' ? null : 'Its download is checked against a published checksum, not signed by its publisher.'
    case 'packagekit':
      return 'System packages are left to you, or to your system’s own automatic updates.'
    case 'tools':
      return 'Developer tools aren’t signed by their publishers.'
    default:
      return 'Not updated automatically.'
  }
}

/** Why automatic installs wait right now; null when they may run. `idle` is in seconds. */
export function notNowBecause(s: Settings, now: Date, env: { battery: boolean; idle: number; metered: boolean | null }): string | null {
  if (!s.autoOnBattery && env.battery) return 'the computer is on battery'
  if (s.autoFrom >= 0 && s.autoTo >= 0 && s.autoFrom !== s.autoTo) {
    const h = now.getHours()
    const inside = s.autoFrom < s.autoTo ? h >= s.autoFrom && h < s.autoTo : h >= s.autoFrom || h < s.autoTo
    if (!inside) return `it is outside ${s.autoFrom}:00–${s.autoTo}:00`
  }
  if (s.autoIdle && env.idle < 300) return 'the computer is in use'
  if (s.autoUnmetered && env.metered !== false) return env.metered ? 'the network is metered' : 'Simple Manager can’t tell whether the network is metered'
  return null
}
