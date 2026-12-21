// The single place the main process starts other programs. Rules (docs/PRIVILEGE_MODEL.md):
//  - argv only, never a shell, so no argument is ever interpreted;
//  - programs come from fixed, administrator-controlled folders (user folders only for per-user tools, never elevated);
//  - a small, fixed environment, so the user's aliases, LD_PRELOAD or PYTHONPATH can't change what runs;
//  - every call has a timeout.
import { execFile } from 'node:child_process'
import { existsSync, lstatSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const isWin = process.platform === 'win32'
const winRoot = process.env.SystemRoot || 'C:\\Windows'

/** Folders only an administrator can write to. */
export const SYSTEM_DIRS = isWin
  ? [path.join(winRoot, 'System32'), path.join(winRoot, 'System32', 'WindowsPowerShell', 'v1.0'), path.join(process.env.ProgramData || 'C:\\ProgramData', 'chocolatey', 'bin')]
  : ['/usr/bin', '/bin', '/usr/sbin', '/sbin', '/usr/libexec', '/usr/local/bin', '/usr/local/sbin', '/opt/homebrew/bin', '/opt/local/bin', '/snap/bin', '/usr/libexec/ApplicationFirewall']

/** Per-user tool folders: run as the user only, never with elevation. */
export function userDirs(): string[] {
  const home = os.homedir()
  if (isWin) {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
    return [path.join(local, 'Microsoft', 'WindowsApps'), path.join(home, 'scoop', 'shims'), path.join(home, '.cargo', 'bin'), path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm')]
  }
  return [path.join(home, '.local', 'bin'), path.join(home, '.cargo', 'bin'), path.join(home, 'bin'), path.join(home, '.npm-global', 'bin')]
}

const exts = isWin ? ['.exe', '.cmd', '.bat', ''] : ['']

function inDirs(name: string, dirs: string[]): string | null {
  for (const d of dirs) {
    for (const e of exts) {
      const p = path.join(d, name + e)
      try {
        if (existsSync(p) && statSync(p).isFile()) return p
      } catch {
        /* unreadable: skip */
      }
      // An app execution alias (WindowsApps\winget.exe) points into a folder only Windows may read, so following it
      // fails: its own entry is the evidence. WindowsApps is the system's per-user folder for these aliases.
      try {
        if (isWin && path.basename(d) === 'WindowsApps' && lstatSync(p, { throwIfNoEntry: false })?.isDirectory() === false) return p
      } catch {
        /* unreadable: skip */
      }
    }
  }
  return null
}

/** A program in an administrator-controlled folder, or null. */
export const systemTool = (name: string) => inDirs(name, SYSTEM_DIRS)

/** ClamAV's own builds (clamav.net's rpm, deb and pkg) install into /usr/local: one there was put there on purpose, so
 * its clamscan runs before the distribution's. */
export const CISCO_CLAMSCAN = '/usr/local/bin/clamscan'
export const scanner = () => (process.platform === 'linux' || process.platform === 'darwin' ? (inDirs('clamscan', ['/usr/local/bin']) ?? systemTool('clamscan')) : null)

/** A program in the system folders first, then the user's own tool folders. */
export function anyTool(name: string): { path: string; scope: 'system' | 'user' } | null {
  const sys = systemTool(name)
  if (sys) return { path: sys, scope: 'system' }
  const user = inDirs(name, userDirs())
  return user ? { path: user, scope: 'user' } : null
}

export function cleanEnv(): NodeJS.ProcessEnv {
  const keep = isWin
    ? ['SystemRoot', 'windir', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE', 'USERNAME', 'TEMP', 'TMP', 'COMPUTERNAME']
    : ['HOME', 'USER', 'LOGNAME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_DATA_DIRS', 'XDG_CURRENT_DESKTOP', 'XDG_SESSION_TYPE', 'WAYLAND_DISPLAY', 'DISPLAY']
  const env: NodeJS.ProcessEnv = {}
  for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k]
  env.PATH = [...SYSTEM_DIRS, ...userDirs()].join(path.delimiter)
  if (!isWin) env.LC_ALL = env.LANG = 'C.UTF-8' // stable, parseable output
  return env
}

let packageDbQueue: Promise<unknown> = Promise.resolve()
/** Package installs, updates and removals, and reads of the package database, one at a time: dnf5 refuses a change
 * outright ("Failed to acquire system repo lock") while another process reads its database, and the app scan's
 * `dnf repoquery` holds that lock for seconds. (Other programs, such as GNOME Software, are waited for by the sidecar.) */
export function packageDb<T>(fn: () => Promise<T>): Promise<T> {
  const r = packageDbQueue.then(fn, fn)
  packageDbQueue = r.catch(() => undefined)
  return r
}

export interface RunResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

export interface RunOptions {
  timeoutMs?: number
  maxBytes?: number
  input?: string
  /** Each line of output as it comes (progress); the whole output is still in `stdout` at the end. */
  onLine?: (line: string) => void
}

/** Runs an absolute program path with fixed arguments. Never throws for a non-zero exit; check `code`. */
export function run(file: string, args: string[], { timeoutMs = 15_000, maxBytes = 16 * 1024 * 1024, input, onLine }: RunOptions = {}): Promise<RunResult> {
  if (!path.isAbsolute(file)) return Promise.reject(new Error(`Refusing to run a program without an absolute path: ${file}`))
  return new Promise((resolve) => {
    const child = execFile(file, args, { env: cleanEnv(), timeout: timeoutMs, maxBuffer: maxBytes, windowsHide: true, shell: false, encoding: 'utf8' }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null
      const code = e ? (typeof e.code === 'number' ? e.code : null) : 0
      resolve({ code, stdout: stdout ?? '', stderr: stderr ?? '', timedOut: !!e?.killed })
    })
    if (onLine) {
      let rest = ''
      child.stdout?.on('data', (d: string) => {
        const lines = (rest + d).split('\n')
        rest = lines.pop() ?? ''
        for (const l of lines) onLine(l)
      })
    }
    child.stdin?.on('error', () => {}) // a program that exits without reading its input
    child.stdin?.end(input ?? '')
  })
}

/** Runs a system tool by name; null when it isn't installed. */
export async function runTool(name: string, args: string[], opts?: RunOptions): Promise<RunResult | null> {
  const p = systemTool(name)
  return p ? run(p, args, opts) : null
}
