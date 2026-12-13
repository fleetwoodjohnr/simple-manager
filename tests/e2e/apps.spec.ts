import { expect, test } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { launch, quit, tempDir } from './helpers'

const shots = process.env.SM_SHOTS

test('applications lists what is installed, on every system', async () => {
  const { app, page } = await launch()
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Applications/ }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Applications')
  await page.getByRole('radio', { name: 'Everything' }).click()
  // sm-native ran: a CI runner or a desktop always has something installed
  await expect(page.getByRole('list', { name: 'Installed apps' }).getByRole('button').first()).toBeVisible({ timeout: 120_000 })
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.getByRole('list', { name: 'Installed apps' }).getByRole('button').first().click()
  await expect(page.getByText('Installed by', { exact: true })).toBeVisible()
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id} — ${v.help} (${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')})`)).toEqual([])
  if (shots) await page.screenshot({ path: path.join(shots, 'applications.png') })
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
