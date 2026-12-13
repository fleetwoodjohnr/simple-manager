import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { launch, quit, tempDir } from './helpers'

// The real thing, against GitHub with the offline key: a published AppImage updates itself to the newest release.
// Opt-in (downloads ~130 MB; Linux):
//   SM_REAL_UPDATE_APPIMAGE=/path/Simple-Manager-0.1.0.AppImage SM_REAL_UPDATE_EXPECT=0.2.0 xvfb-run -a npx playwright test real-update
// The AppImage is replaced in place (in its own folder); nothing else on the system changes.
const from = process.env.SM_REAL_UPDATE_APPIMAGE
const expected = process.env.SM_REAL_UPDATE_EXPECT
test.skip(!from || !expected || process.platform !== 'linux', 'set SM_REAL_UPDATE_APPIMAGE and SM_REAL_UPDATE_EXPECT')
test.setTimeout(10 * 60_000)

test('a published AppImage updates itself from GitHub through the signed release', async () => {
  const extracted = tempDir('sm-real-update-')
  execFileSync(from!, ['--appimage-extract'], { cwd: extracted, stdio: 'ignore' })
  process.env.SM_PACKAGED = path.join(extracted, 'squashfs-root', 'simple-manager')
  // An empty SM_UPDATE_URL is not a loopback feed: the updater uses GitHub, as in a real install.
  const { app, page } = await launch({ settings: { updateCheck: false }, env: { SM_UPDATE_URL: '', APPIMAGE: from! } })
  try {
    await app.evaluate(({ dialog }) => {
      const log: string[] = []
      ;(globalThis as { smLog?: string[] }).smLog = log
      dialog.showMessageBox = (async (...args: { message: string; detail?: string; buttons?: string[] }[]) => {
        const o = args[args.length - 1]
        log.push(`${o.message} | ${o.detail ?? ''}`)
        // Install, then Later: it installs when the window closes.
        return { response: o.buttons?.[0] === 'Restart now' ? 1 : 0, checkboxChecked: false }
      }) as never
    })
    await page.evaluate(() => window.simpleManager.checkForUpdates())
    const log = (await app.evaluate(() => (globalThis as { smLog?: string[] }).smLog)) ?? []
    expect(log[0]).toContain(`Simple Manager ${expected} is available`)
    expect(log[1]).toContain(`Simple Manager ${expected} is ready to install`)
    const entries = await page.evaluate(() => window.simpleManager.activityList())
    expect(entries[0]).toMatchObject({ module: 'updates', action: `Downloaded and verified Simple Manager ${expected}`, outcome: 'ok' })
    const closed = app.waitForEvent('close')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    await closed
  } finally {
    await quit(app)
  }
  // electron-updater names the new file after the release asset when the old name carried a version.
  const name = `Simple-Manager-${expected}.AppImage`
  const installed = path.join(path.dirname(from!), name)
  expect(existsSync(installed)).toBe(true)
  expect(existsSync(from!)).toBe(false)
  const sums = await (await fetch(`https://github.com/fleetwoodjohnr/simple-manager/releases/download/v${expected}/SHA256SUMS`)).text()
  const digest = createHash('sha256').update(readFileSync(installed)).digest('hex')
  expect(sums).toContain(`${digest}  ${name}`)
})
