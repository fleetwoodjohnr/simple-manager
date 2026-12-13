import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

export interface Launched {
  app: ElectronApplication
  page: Page
  userData: string
}

export const tempDir = (prefix = 'sm-e2e-') => mkdtempSync(path.join(tmpdir(), prefix))

const cspViolations = new WeakMap<ElectronApplication, string[]>()
const errors = new WeakMap<ElectronApplication, string[]>()

export async function launch(opts: { userData?: string; settings?: Record<string, unknown>; env?: Record<string, string> } = {}): Promise<Launched> {
  const userData = opts.userData ?? tempDir('sm-profile-')
  mkdirSync(userData, { recursive: true })
  writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ onboarded: true, ...opts.settings }))
  // SM_PACKAGED=path/to/binary runs the suite against an electron-builder output instead of the dev build.
  const packaged = process.env.SM_PACKAGED
  // Update checks go to a closed local port: tests never contact GitHub.
  const app = await electron.launch({
    ...(packaged ? { executablePath: packaged, args: [] } : { args: ['.'] }),
    env: { ...process.env, SM_UPDATE_URL: 'http://127.0.0.1:9', ...opts.env, SIMPLE_MANAGER_USER_DATA: userData }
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
