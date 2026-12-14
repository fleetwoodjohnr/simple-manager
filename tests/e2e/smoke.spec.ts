import { expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { execFileSync } from 'node:child_process'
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

test('firewall: what each zone lets in and which programs other computers can reach, read-only, on every system', async () => {
  const { app, page } = await launch()
  await nav(page, 'Firewall').click()
  const programs = page.getByRole('region', { name: 'Programs waiting for connections' })
  await expect(programs).toBeVisible({ timeout: 60_000 })
  const data = await page.evaluate(() => window.simpleManager.firewallPage())
  const seen = JSON.stringify({ platform: process.platform, details: data.details, listening: data.listening.ok ? data.listening.value.length : data.listening, events: data.events })
  if (data.details?.ok) {
    for (const zone of Object.keys(data.details.value.zones)) await expect(page.getByRole('region', { name: `Zone “${zone}”` }), seen).toBeVisible()
    await expect(page.getByRole('region', { name: 'Status' })).toContainText(data.details.value.defaultZone)
  } else await expect(page.getByRole('region', { name: 'firewalld' }), seen).toBeVisible()
  if (process.platform === 'linux') {
    expect(data.listening.ok, seen).toBe(true)
    // one row per socket, each saying who can connect and why
    if (data.listening.ok) {
      const local = data.listening.value.filter((s) => s.reach === 'local').length
      const others = data.listening.value.length - local
      await expect(programs.getByRole('table', { name: 'Programs other computers might reach' }).getByRole('row')).toHaveCount(others ? others + 1 : 0)
      if (local) {
        await programs.getByText(`Listening only for this computer (${local})`).click()
        await expect(programs.getByRole('table', { name: 'Programs only this computer can reach' }).getByRole('row')).toHaveCount(local + 1)
      }
      for (const s of data.listening.value) expect(s.why.length, JSON.stringify(s)).toBeGreaterThan(10)
      // nothing bound to loopback is called reachable
      expect(data.listening.value.filter((s) => /^(127\.|::1$)/.test(s.address) && s.reach !== 'local'), seen).toEqual([])
    }
  } else await expect(programs).toContainText('available on Linux only')
  // reading changes nothing and asks for nothing: no controls besides Check again
  await expect(page.locator('main').getByRole('button')).toHaveText(['Check again'])
  if (shots) {
    await page.screenshot({ path: path.join(shots, 'firewall.png') })
    await programs.screenshot({ path: path.join(shots, 'firewall-programs.png') })
    if (data.details?.ok) await page.getByRole('region', { name: 'Refused connections' }).screenshot({ path: path.join(shots, 'firewall-refused.png') })
  }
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

test('security center: read-only checks with every finding explained, ignore and show again, on every system', async () => {
  const { app, page, userData } = await launch()
  await nav(page, 'Security Center').click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Security Center')
  const checked = page.getByRole('region', { name: 'What was checked' })
  await expect(checked).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('alert')).toHaveCount(0)
  const r = await page.evaluate(() => window.simpleManager.securityReport())
  const seen = JSON.stringify({ ...r, findings: r.findings.map((f) => f.key), firewall: (await page.evaluate(() => window.simpleManager.systemInfo())).firewall })
  // something was checked, and what wasn't is said, so "no findings" is never read as "secure"
  expect(r.checked.length, seen).toBeGreaterThan(0)
  await expect(checked.getByRole('list', { name: 'Not checked yet' })).toContainText('Accounts (administrators, guest, automatic login)')
  expect(r.notChecked).toContain('known vulnerable software (security updates for system packages are marked in Updates)')
  if (process.platform === 'linux') {
    const info = await page.evaluate(() => window.simpleManager.systemInfo())
    if (info.firewall.backend === 'firewalld' && info.firewall.running) expect(r.checked).toContain('firewall zones, open services and SSH (Fedora Firewall GUI’s rules)')
    // this machine's real disks, through /proc and /sys
    expect([...r.checked, ...r.notChecked].some((c) => c.startsWith('disk encryption')) || r.findings.some((f) => f.key.startsWith('disk-unencrypted'))).toBe(true)
  }
  if (process.platform === 'win32') expect(r.notChecked, seen).toContain('BitLocker')
  if (process.platform === 'darwin') expect(r.notChecked, seen).toContain('FileVault')
  for (const f of r.findings) for (const v of Object.values(f)) expect(String(v).length, `${f.key}`).toBeGreaterThan(2)
  const list = page.getByRole('list', { name: 'Findings' })
  if (r.findings.length) {
    await expect(list.getByRole('listitem')).toHaveCount(r.findings.length)
    const first = list.getByRole('listitem').first()
    await expect(first).toContainText(r.findings[0].title)
    await first.getByText('Learn more').click()
    for (const label of ['Why it matters', 'What could happen', 'Recommended', 'Security benefit', 'Compatibility', 'Performance', 'Administrator rights', 'Restart', 'Can it be undone', 'Recommendation source', 'How it was checked']) await expect(first.getByText(label, { exact: true })).toBeVisible()
    await first.getByRole('button', { name: 'Ignore' }).click()
    await expect(page.getByRole('list', { name: 'Ignored findings' })).toContainText(r.findings[0].title)
    await expect(page.getByRole('status')).toContainText('(1 ignored)')
    expect(JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8')).ignoredFindings).toEqual([r.findings[0].key])
    await page.getByRole('list', { name: 'Ignored findings' }).getByRole('button', { name: 'Show again' }).click()
    await expect(page.getByRole('list', { name: 'Ignored findings' })).toHaveCount(0)
    await expect(list.getByRole('listitem')).toHaveCount(r.findings.length)
  } else await expect(page.getByRole('status')).toContainText('No findings')
  if (shots) await page.screenshot({ path: path.join(shots, 'security.png') })
  await quit(app)
})

test('security center: a fix to your own desktop setting, reviewed, done, then restored', async () => {
  test.skip(!process.env.SM_PRIVATE_DESKTOP, 'changes GNOME settings: scripts/test-desktop-settings.sh runs it on a private session bus with a throwaway home')
  const gs = (...a: string[]) => execFileSync('gsettings', a, { encoding: 'utf8' }).trim()
  gs('set', 'org.gnome.desktop.screensaver', 'lock-enabled', 'true')
  gs('set', 'org.gnome.desktop.session', 'idle-delay', '0')
  const { app, page } = await launch()
  await nav(page, 'Security Center').click()
  const item = page.getByRole('list', { name: 'Findings' }).getByRole('listitem').filter({ hasText: 'The screen never locks by itself' })
  await item.getByRole('button', { name: 'Blank after 5 minutes…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Blank after 5 minutes' })
  await expect(dialog).toContainText('Sets GNOME’s “Blank screen” to 5 minutes.')
  await expect(dialog).toContainText('Not needed: this is your own setting.')
  expect(gs('get', 'org.gnome.desktop.session', 'idle-delay')).toBe('uint32 0') // reviewing changes nothing
  await dialog.getByRole('button', { name: 'Fix now' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Done: Blank after 5 minutes.')
  expect(gs('get', 'org.gnome.desktop.session', 'idle-delay')).toBe('uint32 300')
  await expect(item).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'What was checked' })).toContainText('Screen lock (after 5 min idle)')
  const changes = page.getByRole('list', { name: 'Changes made here' })
  await expect(changes).toContainText('Blank after 5 minutes · The screen never locks by itself')
  await changes.getByRole('button', { name: 'Restore: Blank after 5 minutes' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Restored what “Blank after 5 minutes” changed.')
  expect(gs('get', 'org.gnome.desktop.session', 'idle-delay')).toBe('uint32 0')
  await expect(changes).toHaveCount(0)
  await expect(item).toHaveCount(1)
  const history = (await page.evaluate(() => window.simpleManager.activityList())).map((e) => `${e.action} | ${e.outcome}`)
  expect(history).toEqual(expect.arrayContaining(['Blank after 5 minutes | ok', 'Undo: Blank after 5 minutes | ok']))
  await quit(app)
})

test('security center: a fix that could cut a connection is reviewed, then kept or undone (stand-in handlers: the firewall is never touched)', async () => {
  const { app, page } = await launch()
  // Main's handlers replaced, test-only: the real ones are covered by scripts/test-firewall-container.sh and the unit tests
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { sm: { calls: string[]; change: Record<string, unknown> | null; seconds: number; reports: number } }
    g.sm = { calls: [], change: null, seconds: 60, reports: 0 }
    const fix = { label: 'Close ports 1025–65535', does: 'Removes the 1025–65535 TCP and UDP ranges from this zone.', admin: true, confirmSeconds: 60, unavailable: null }
    const finding = { key: 'wide-open:public', severity: 'serious', title: 'Ports 1025–65535 are open in “public”', detail: 'Every unprivileged port accepts incoming connections on wlp3s0.', why: 'w', risk: 'r', recommended: 'r', benefit: 'b', compatibility: 'Apps that relied on the open range need their own service allowed.', performance: 'p', admin: 'a', restart: 'r', reversible: 'v', source: 's', verified: 'v', fix }
    for (const c of ['security:report', 'security:fix', 'security:keep', 'security:undo']) ipcMain.removeHandler(c)
    ipcMain.handle('security:report', () => {
      g.sm.reports++
      // As main does when a change isn't kept in time
      if (g.sm.change?.revertAt && Date.now() > (g.sm.change.revertAt as number)) (g.sm.calls.push('reverted'), (g.sm.change = null))
      return { findings: g.sm.change ? [] : [finding], checked: ['firewall zones'], notChecked: ['accounts'], problems: [], changes: g.sm.change ? [g.sm.change] : [], checkedAt: Date.now() }
    })
    ipcMain.handle('security:fix', (_e, key) => {
      g.sm.calls.push(`fix ${key}`)
      g.sm.change = { id: 'c1', key, title: finding.title, label: fix.label, at: Date.now(), revertAt: Date.now() + g.sm.seconds * 1000 }
      return { ok: true, value: g.sm.change }
    })
    ipcMain.handle('security:keep', (_e, id) => void (g.sm.calls.push(`keep ${id}`), (g.sm.change!.revertAt = null)))
    ipcMain.handle('security:undo', (_e, id) => (g.sm.calls.push(`undo ${id}`), (g.sm.change = null), { ok: true, value: null }))
  })
  const calls = () => app.evaluate(() => (globalThis as unknown as { sm: { calls: string[] } }).sm.calls)
  const axe = async (what: string) => {
    const r = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
    expect(r.violations.map((v) => `${what}: ${v.id} — ${v.help}`)).toEqual([])
  }
  await nav(page, 'Security Center').click()
  const fixIt = page.getByRole('button', { name: 'Close ports 1025–65535…' })
  for (const ending of ['keep', 'undo', 'wait']) {
    // Waited out: a short countdown in the stand-in
    if (ending === 'wait') await app.evaluate(() => void ((globalThis as unknown as { sm: { seconds: number } }).sm.seconds = 2))
    const before = (await calls()).length
    await fixIt.click()
    const dialog = page.getByRole('dialog', { name: 'Close ports 1025–65535' })
    await expect(dialog).toContainText('Needs administrator rights: your system asks for an administrator password, unless it already lets you make this change')
    await expect(dialog).toContainText('It also reverts by itself after 60 seconds unless you keep it.')
    await expect(dialog).toContainText('Apps that relied on the open range need their own service allowed.')
    if (ending === 'keep') await axe('review')
    expect(await calls()).toHaveLength(before) // reviewing changes nothing
    await dialog.getByRole('button', { name: 'Fix now' }).click()
    const banner = page.getByRole('group', { name: 'Keep this change?' })
    await expect(banner).toContainText(ending === 'wait' ? /It reverts by itself in [0-2] s/ : /Close ports 1025–65535 is done\. It reverts by itself in (59|60) s unless you keep it/)
    await expect(page.getByRole('list', { name: 'Changes made here' })).toContainText('Close ports 1025–65535 · Ports 1025–65535 are open in “public”')
    if (ending === 'keep') {
      await axe('keep this change')
      await banner.getByRole('button', { name: 'Keep' }).click()
      await expect(banner).toHaveCount(0)
      await page.getByRole('button', { name: 'Restore: Close ports 1025–65535' }).click()
      await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Restored what “Close ports 1025–65535” changed.')
    } else if (ending === 'undo') {
      await banner.getByRole('button', { name: 'Undo now' }).click()
      await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Undone: Close ports 1025–65535.')
    } else {
      const reports = await app.evaluate(() => (globalThis as unknown as { sm: { reports: number } }).sm.reports)
      await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Reverted: Close ports 1025–65535 (not kept in time).', { timeout: 15_000 })
      // Checked again once it was due, not over and over
      expect(await app.evaluate(() => (globalThis as unknown as { sm: { reports: number } }).sm.reports)).toBeLessThanOrEqual(reports + 2)
    }
    await expect(banner).toHaveCount(0)
    await expect(fixIt).toBeVisible()
  }
  expect(await calls()).toEqual(['fix wide-open:public', 'keep c1', 'undo c1', 'fix wide-open:public', 'undo c1', 'fix wide-open:public', 'reverted'])
  // a firewall finding leads to the zone it's about
  await page.getByRole('button', { name: 'Review the firewall’s settings' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Firewall')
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
    for (const name of ['Overview', 'Applications', 'Security Center', 'Settings', 'Activity & History', 'Firewall']) {
      await nav(page, name).click()
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(name)
      if (name === 'Overview') await expect(page.getByRole('meter').first()).toBeVisible()
      if (name === 'Security Center') {
        await expect(page.getByRole('region', { name: 'What was checked' })).toBeVisible({ timeout: 60_000 })
        for (const more of await page.getByText('Learn more').all()) await more.click()
      }
      if (name === 'Applications') await page.getByRole('list', { name: 'Installed apps' }).getByRole('button').first().click({ timeout: 120_000 })
      if (name === 'Firewall') {
        await expect(page.getByRole('region', { name: 'Programs waiting for connections' })).toBeVisible({ timeout: 60_000 })
        for (const more of await page.locator('main details > summary').all()) await more.click()
      }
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
