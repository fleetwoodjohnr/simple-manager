// Simple Manager's GNOME Shell extension (packaging/gnome-extension), as the app sees it: whether it is installed, your
// own lists of enabled extensions, and the two flag files the extension reads.
import { existsSync, lstatSync } from 'node:fs'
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

const base = (kind: 'config' | 'data') =>
  kind === 'config' ? process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config') : process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share')
export const OWN_FOLDER = 'simple-manager-desktop'
export const STUDIO_FOLDER = 'desktop-studio'

/** Where the desktop settings, widgets and their data live: Simple Manager's own folder once Desktop Studio's data was
 * moved there, Desktop Studio's while that holds it (the same rule as vendor/desktop_studio/config.py and store.js). */
export function desktopFolder(kind: 'config' | 'data'): string {
  const own = path.join(base(kind), OWN_FOLDER)
  const shared = path.join(base(kind), STUDIO_FOLDER)
  const isDir = (p: string) => {
    try {
      return lstatSync(p).isDirectory()
    } catch {
      return false
    }
  }
  return isDir(own) || !isDir(shared) ? own : shared
}
export const desktopBase = base

/** Installed by the rpm and deb. */
export function extensionInstalled(): boolean {
  const dirs = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean)
  return dirs.some((d) => existsSync(path.join(d, 'gnome-shell', 'extensions', EXTENSION, 'metadata.json')))
}
