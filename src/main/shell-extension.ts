// Simple Manager's GNOME Shell extension (packaging/gnome-extension), as the app sees it: whether it is installed, your
// own lists of enabled extensions, and the two flag files the extension reads.
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runTool } from './exec'

export const EXTENSION = 'simple-manager@fleetwoodjohnr.github.io'

/** A string array as gsettings prints it: ['a', "it's"] or @as []. */
export const parseStrv = (text: string): string[] => [...text.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g)].map((m) => (m[1] ?? m[2]).replace(/\\(.)/g, '$1'))
export const formatStrv = (list: string[]): string => `[${list.map((s) => `'${s.replace(/[\\']/g, '\\$&')}'`).join(', ')}]`

export const shellSetting = (key: string) => runTool('gsettings', ['get', 'org.gnome.shell', key], { timeoutMs: 5000 }).then((r) => (r?.code === 0 ? r.stdout.trim() : null))

/** `desktop`: run Desktop Studio's parts. `no-shield`: keep the firewall shield off while the extension is on for them. */
export const shellFlag = (name: 'desktop' | 'no-shield') => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'simple-manager-shell', name)

/** Installed by the rpm and deb. */
export function extensionInstalled(): boolean {
  const dirs = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean)
  return dirs.some((d) => existsSync(path.join(d, 'gnome-shell', 'extensions', EXTENSION, 'metadata.json')))
}
