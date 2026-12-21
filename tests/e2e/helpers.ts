import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

export interface Launched {
  app: ElectronApplication
  page: Page
  userData: string
}

const made: string[] = []
/** A throwaway folder, deleted when this test worker exits (/tmp is a size-limited tmpfs here, with a quota per user). */
export const tempDir = (prefix = 'sm-e2e-') => {
  const d = mkdtempSync(path.join(tmpdir(), prefix))
  made.push(d)
  return d
}
function writable(d: string): void {
  // Flatpak's and ostree's files are read-only, and so are some of their folders
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (!e.isDirectory() || e.isSymbolicLink()) continue
    const p = path.join(d, e.name)
    chmodSync(p, 0o700)
    writable(p)
  }
}
process.on('exit', () => {
  for (const d of made) {
    try {
      chmodSync(d, 0o700)
      writable(d)
      rmSync(d, { recursive: true, force: true })
    } catch {
      // left for the system's own /tmp cleanup
    }
  }
})

const cspViolations = new WeakMap<ElectronApplication, string[]>()
const errors = new WeakMap<ElectronApplication, string[]>()

export async function launch(opts: { userData?: string; settings?: Record<string, unknown>; env?: Record<string, string>; args?: string[] } = {}): Promise<Launched> {
  const userData = opts.userData ?? tempDir('sm-profile-')
  mkdirSync(userData, { recursive: true })
  writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ onboarded: true, ...opts.settings }))
  // SM_PACKAGED=path/to/binary runs the suite against an electron-builder output instead of the dev build.
  const packaged = process.env.SM_PACKAGED
  // Update checks go to a closed local port: tests never contact GitHub. Playwright adds --password-store=basic only to
  // the dev build; the packaged one gets it here, or it would use the logged-in keyring.
  const app = await electron.launch({
    ...(packaged ? { executablePath: packaged, args: ['--password-store=basic', ...(opts.args ?? [])] } : { args: ['.', ...(opts.args ?? [])] }),
    env: { ...process.env, SM_UPDATE_URL: 'http://127.0.0.1:9', ...opts.env, SIMPLE_MANAGER_USER_DATA: userData }
  })
  // Links are recorded, never opened: the test desktop's portal would start the real browser (a rehearsal did)
  await app.evaluate(({ shell }) => {
    const g = globalThis as { smOpened?: string[] }
    g.smOpened = []
    shell.openExternal = (async (url: string) => void g.smOpened!.push(url)) as never
  })
  const page = await app.firstWindow()
  const violations: string[] = []
  page.on('console', (m) => {
    if (/Content.Security.Policy/i.test(m.text())) violations.push(m.text())
  })
  page.on('pageerror', (e) => errors.get(app)?.push(e.message))
  cspViolations.set(app, violations)
  errors.set(app, [])
  await page.waitForSelector('main h1')
  return { app, page, userData }
}

export async function stubSaveDialog(app: ElectronApplication, filePath: string) {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath })) as never
  }, filePath)
}

/** Every test fails on a Content-Security-Policy violation or an uncaught renderer error. */
export async function quit(app: ElectronApplication) {
  await app.evaluate(({ app }) => app.exit(0)).catch(() => {})
  const v = cspViolations.get(app)
  if (v?.length) throw new Error(`CSP violations:\n${v.join('\n')}`)
  const e = errors.get(app)
  if (e?.length) throw new Error(`Renderer errors:\n${e.join('\n')}`)
}
