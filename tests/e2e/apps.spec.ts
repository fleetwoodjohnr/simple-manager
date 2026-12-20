import { expect, test } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launch, quit, tempDir } from './helpers'

const shots = process.env.SM_SHOTS

test('applications lists what is installed, on every system', async () => {
  const { app, page } = await launch()
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Applications/ }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Applications')
  await page.getByRole('radio', { name: 'Everything' }).click({ timeout: 120_000 }) // shown once the scan is done: slow on Windows runners
  // sm-native ran: a CI runner or a desktop always has something installed
  await expect(page.getByRole('list', { name: 'Installed apps' }).getByRole('button').first()).toBeVisible({ timeout: 120_000 })
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.getByRole('list', { name: 'Installed apps' }).getByRole('button').first().click()
  await expect(page.getByText('Installed by', { exact: true })).toBeVisible()
  // Fedora: the kernels are always listed, read without a password; nothing is offered to remove
  if (existsSync('/usr/bin/dnf5') && existsSync('/usr/bin/rpm')) {
    const card = page.getByRole('region', { name: 'Packages nothing needs' })
    await expect(card).toContainText('(running now)', { timeout: 60_000 })
    await expect(card.getByRole('button')).toHaveCount(0)
  }
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id} — ${v.help} (${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')})`)).toEqual([])
  if (shots) await page.screenshot({ path: path.join(shots, 'applications.png') })
  await quit(app)
})

// Reviewing a real package's removal changes nothing: PackageKit only simulates it
test('removing an app: the review says what it changes on this computer', async () => {
  test.skip(!existsSync('/usr/share/applications/org.gnome.Calculator.desktop') || !existsSync('/usr/bin/rpm'), 'needs GNOME Calculator from an rpm')
  const { app, page } = await launch()
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Applications/ }).click()
  await page.getByLabel('Search apps').fill('Calculator', { timeout: 120_000 })
  await page.getByRole('list', { name: 'Installed apps' }).getByRole('button', { name: /^Calculator/ }).first().click({ timeout: 120_000 })
  await page.getByRole('button', { name: 'Remove…' }).click()
  const impact = page.getByRole('dialog').getByRole('region', { name: 'What this changes' })
  await expect(impact).toContainText(/Frees about [\d.]+ MB of disk space/, { timeout: 120_000 })
  await expect(impact).toContainText(/packages? that stays? installed, because other things need them or you installed them: .*glibc/)
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id} — ${v.help} (${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')})`)).toEqual([])
  if (shots) await page.screenshot({ path: path.join(shots, 'applications-remove-impact.png') })
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  expect(existsSync('/usr/share/applications/org.gnome.Calculator.desktop')).toBe(true)
  await quit(app)
})

// A throwaway home folder with a cargo-installed tool and a stand-in `cargo` that records how it was called: the whole
// path (scan → review → remove → scan again to confirm → history) runs without touching this computer's software.
test('removing a per-user tool: review, remove, confirm with a fresh scan', async () => {
  test.skip(process.platform !== 'linux', 'stand-in cargo is a shell script')
  test.skip(['/usr/bin', '/bin', '/usr/sbin', '/sbin', '/usr/local/bin', '/usr/local/sbin'].some((d) => existsSync(path.join(d, 'cargo'))), 'a system-wide cargo would run instead of the stand-in')
  const home = tempDir('sm-home-')
  const cargoHome = path.join(home, '.cargo')
  mkdirSync(path.join(cargoHome, 'bin'), { recursive: true })
  writeFileSync(path.join(cargoHome, '.crates2.json'), JSON.stringify({ installs: { 'sm-e2e-tool 1.2.3 (registry+https://github.com/rust-lang/crates.io-index)': { bins: ['sm-e2e-tool'] } } }))
  const fake = path.join(cargoHome, 'bin', 'cargo')
  writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$@" > "$HOME/cargo-args"\necho '{"installs":{}}' > "$HOME/.cargo/.crates2.json"\n`)
  chmodSync(fake, 0o755)

  const { app, page } = await launch({ env: { HOME: home } })
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Applications/ }).click()
  await page.getByRole('radio', { name: 'Command-line tools' }).click()
  await page.getByRole('button', { name: /^sm-e2e-tool/ }).click({ timeout: 120_000 })
  await expect(page.getByText('Cargo (Rust)').first()).toBeVisible()
  await page.getByRole('button', { name: 'Remove…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Remove sm-e2e-tool?' })
  await expect(dialog.getByText('What you chose (1)')).toBeVisible()
  expect(existsSync(path.join(home, 'cargo-args'))).toBe(false) // reviewing changes nothing
  if (shots) await page.screenshot({ path: path.join(shots, 'applications-remove.png') })
  await dialog.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(dialog.getByRole('status')).toHaveText('sm-e2e-tool was removed.', { timeout: 60_000 })
  expect(readFileSync(path.join(home, 'cargo-args'), 'utf8')).toBe('uninstall\n--\nsm-e2e-tool\n')
  await dialog.getByRole('button', { name: 'Close' }).last().click()
  await expect(page.getByRole('button', { name: /^sm-e2e-tool/ })).toHaveCount(0)
  const history = await page.evaluate(() => window.simpleManager.activityList())
  expect(history[0]).toMatchObject({ module: 'applications', action: 'Removed sm-e2e-tool', outcome: 'ok' })
  await quit(app)
})

// A real system-wide Flatpak, with overrides written only into a throwaway home: take a permission away, give it back,
// undo. This computer's own overrides are compared before and after.
test('flatpak permissions: take away, give back, undo, in a throwaway home', async () => {
  const system = '/var/lib/flatpak/app'
  const appIds = existsSync(system) ? readdirSync(system) : []
  test.skip(process.platform !== 'linux' || appIds.length === 0, 'needs a system-wide Flatpak app')
  const realOverrides = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'flatpak', 'overrides')
  const snapshot = () => (existsSync(realOverrides) ? readdirSync(realOverrides).map((f) => f + '\n' + readFileSync(path.join(realOverrides, f), 'utf8')).join('\n') : '')
  const before = snapshot()
  const home = tempDir('sm-home-')
  const data = path.join(home, '.local', 'share')
  const appId = appIds[0]
  const override = path.join(data, 'flatpak', 'overrides', appId)

  const { app, page } = await launch({ env: { HOME: home, XDG_DATA_HOME: data } })
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Applications/ }).click()
  await page.getByRole('radio', { name: 'Everything' }).click()
  await page.getByRole('textbox', { name: 'Search apps' }).fill(appId)
  await page.getByRole('list', { name: 'Installed apps' }).getByRole('button').first().click({ timeout: 120_000 })
  const panel = page.getByRole('region', { name: 'Sandbox permissions' })
  const takeAway = panel.getByRole('button', { name: /^Take away: / }).first()
  const label = ((await takeAway.getAttribute('aria-label')) ?? '').replace(/^Take away: /, '')
  await takeAway.click()
  await expect(panel.getByRole('button', { name: `Give back: ${label}` })).toBeVisible()
  expect(readFileSync(override, 'utf8')).toMatch(/=.*!/)
  if (shots) await page.screenshot({ path: path.join(shots, 'applications-flatpak.png') })
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id} — ${v.help}`)).toEqual([])
  await panel.getByRole('button', { name: `Give back: ${label}` }).click()
  await expect(panel.getByRole('button', { name: `Take away: ${label}` })).toBeVisible()
  await panel.getByRole('button', { name: 'Undo all my changes' }).click()
  await expect(panel.getByRole('button', { name: 'Undo all my changes' })).toHaveCount(0)
  expect(existsSync(override)).toBe(false)
  const history = await page.evaluate(() => window.simpleManager.activityList())
  expect(history.map((h) => h.action).slice(0, 3)).toEqual([expect.stringMatching(/^Reset /), expect.stringMatching(/^Gave back /), expect.stringMatching(/^Took away /)])
  await quit(app)
  expect(snapshot()).toBe(before)
})
