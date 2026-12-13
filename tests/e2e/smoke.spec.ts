import { expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { launch, quit, stubSaveDialog, tempDir } from './helpers'

const shots = process.env.SM_SHOTS
// A sidebar entry by its visible label (unavailable ones add "(not available yet)" for screen readers).
const nav = (page: Page, label: string) => page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: new RegExp(`^${label.replace(/[&()]/g, '\\$&')}`) })

test('overview shows detected facts and every section is listed', async () => {
  const { app, page } = await launch()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Overview')
  await expect(page.getByRole('navigation', { name: 'Sections' }).getByRole('button')).toHaveCount(17)
  // The system's own name for itself (Ubuntu's doesn't contain "Linux").
  const osName = process.platform === 'linux' ? /^PRETTY_NAME="?([^"\n]+)/m.exec(readFileSync('/etc/os-release', 'utf8'))![1] : process.platform === 'win32' ? 'Windows' : 'macOS'
  await expect(page.getByRole('region', { name: 'This computer' })).toContainText(osName)
  await expect(page.getByRole('region', { name: 'Protection' }).getByText('Firewall', { exact: true })).toBeVisible()
  await expect(page.getByRole('meter').first()).toBeVisible()
  // firewalld (read through the Python sidecar): what each active zone lets in.
  const info = await page.evaluate(() => window.simpleManager.systemInfo())
  if (info.firewall.backend === 'firewalld' && info.firewall.running) {
    const details = await page.evaluate(() => window.simpleManager.firewallDetails())
    expect(details).toMatchObject({ ok: true })
    await expect(page.getByRole('region', { name: 'Protection' })).toContainText('Open to the network')
  }
  if (shots) await page.screenshot({ path: path.join(shots, 'overview-light.png') })
  await quit(app)
})

test('sections that are not built say so and have no controls', async () => {
  const { app, page } = await launch()
  await page.getByRole('button', { name: /Storage & Cleanup/ }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Storage & Cleanup')
  await expect(page.getByText('Not available yet.')).toBeVisible()
  await expect(page.locator('main').getByRole('button')).toHaveCount(0)
  await quit(app)
})

test('command palette understands plain phrases', async () => {
  const { app, page } = await launch()
  await page.keyboard.press('Control+K')
  await page.getByRole('combobox').fill('check my battery')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Hardware')
  await page.keyboard.press('Control+K')
  await page.getByRole('combobox').fill('activity')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Activity & History')
  await quit(app)
})

test('advanced mode shows raw evidence; settings changes are recorded and exportable', async () => {
  const { app, page, userData } = await launch()
  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('radio', { name: 'Advanced' }).click()
  await page.getByRole('button', { name: 'Overview' }).click()
  await expect(page.getByRole('region', { name: 'Raw detection data' })).toBeVisible()
  await page.getByRole('button', { name: /Activity & History/ }).click()
  await expect(page.getByRole('cell', { name: 'Changed mode' })).toBeVisible()
  const out = path.join(tempDir(), 'activity.csv')
  await stubSaveDialog(app, out)
  await page.getByRole('button', { name: 'Export' }).click()
  await page.getByRole('menuitem', { name: /CSV/ }).click()
  await expect(page.getByRole('status')).toContainText(out)
  const csv = readFileSync(out, 'utf8')
  expect(csv.split('\r\n')[0]).toBe('time,module,action,outcome,detail')
  expect(csv).toContain('Changed mode')
  // Survives a restart.
  await quit(app)
  const again = await launch({ userData, settings: { mode: 'advanced' } })
  await again.page.getByRole('button', { name: /Activity & History/ }).click()
  await expect(again.page.getByRole('cell', { name: 'Changed mode' })).toBeVisible()
  await quit(again.app)
})

for (const theme of ['light', 'dark'] as const) {
  test(`no accessibility violations (${theme})`, async () => {
    const { app, page } = await launch({ settings: { theme } })
    for (const name of ['Overview', 'Applications', 'Settings', 'Activity & History', 'Firewall']) {
      await nav(page, name).click()
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(name)
      if (name === 'Overview') await expect(page.getByRole('meter').first()).toBeVisible()
      if (name === 'Applications') await page.getByRole('list', { name: 'Installed apps' }).getByRole('button').first().click({ timeout: 120_000 })
      const r = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
      expect(r.violations.map((v) => `${name}: ${v.id} — ${v.help} (${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')})`)).toEqual([])
    }
    if (shots && theme === 'dark') {
      await nav(page, 'Overview').click()
      await expect(nav(page, 'Overview')).toHaveAttribute('aria-current', 'page')
      await expect(page.getByRole('meter').first()).toBeVisible()
      await page.screenshot({ path: path.join(shots, 'overview-dark.png') })
    }
    await quit(app)
  })
}
