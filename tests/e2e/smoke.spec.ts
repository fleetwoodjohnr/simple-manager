import { expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { launch, quit, stubSaveDialog, tempDir } from './helpers'

const shots = process.env.SM_SHOTS
// A sidebar entry by its visible label (unavailable ones add "(not available yet)" for screen readers).
const nav = (page: Page, label: string) => page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: new RegExp(`^${label.replace(/[&()]/g, '\\$&')}`) })

test('overview shows detected facts and every section is listed', async () => {
  const { app, page } = await launch()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Overview')
  await expect(page.getByRole('navigation', { name: 'Sections' }).getByRole('button')).toHaveCount(20)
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
    // one editor, any zone picked in it
    for (const zone of [...Object.keys(data.details.value.zones), ...Object.keys(data.details.value.otherZones)]) {
      await page.getByLabel('Firewall profile (zone)').selectOption(zone)
      await expect(page.getByRole('region', { name: `Zone “${zone}”` }), seen).toBeVisible()
    }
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
  // reading changes nothing and asks for nothing. A development copy can't change the firewall: no controls besides Check again
  expect(data.unavailable !== null || !data.details?.ok, seen).toBe(true)
  await expect(page.locator('main').getByRole('button')).toHaveText(['Check again'])
  if (shots) {
    await page.screenshot({ path: path.join(shots, 'firewall.png') })
    await programs.screenshot({ path: path.join(shots, 'firewall-programs.png') })
    if (data.details?.ok) await page.getByRole('region', { name: 'Refused connections' }).screenshot({ path: path.join(shots, 'firewall-refused.png') })
  }
  await quit(app)
})

test('network: DNS as systemd-resolved and NetworkManager report it, read-only, on every system', async () => {
  const { app, page } = await launch()
  await nav(page, 'Network & Internet').click()
  const dns = page.getByRole('region', { name: 'DNS' })
  await expect(dns).toBeVisible({ timeout: 30_000 })
  const data = await page.evaluate(() => window.simpleManager.dnsStatus())
  const seen = JSON.stringify(data).replace(/\d+\.\d+\.\d+\.\d+/g, 'v4')
  if (data.ok && data.value.resolved) {
    for (const l of data.value.resolved.links) await expect(page.getByRole('region', { name: `On ${l.name}` }), seen).toBeVisible()
    await expect(dns).toContainText('systemd-resolved')
  } else if (data.ok) await expect(dns).toContainText('systemd-resolved isn’t running')
  else await expect(dns).toContainText(data.message)
  if (process.platform !== 'linux') expect(data, seen).toMatchObject({ ok: false })
  // reading changes nothing, and a development copy can't change DNS: no controls besides Check again
  if (data.ok) expect(data.value.unavailable, seen).not.toBeNull()
  await expect(page.locator('main').getByRole('button')).toHaveText(['Check again'])
  if (shots) await page.screenshot({ path: path.join(shots, 'network-dns.png') })
  await quit(app)
})

test('network: one DNS preset for every saved network, reviewed, kept and restored (stand-in handlers: the system is never touched)', async () => {
  const { app, page } = await launch()
  await app.evaluate(({ ipcMain }) => {
    type Change = { id: string; key: string; title: string; label: string; at: number; revertAt: number | null }
    const g = globalThis as unknown as { sm: { calls: string[]; changes: Change[] } }
    g.sm = { calls: [], changes: [] }
    const link = { name: 'wlp3s0', servers: ['192.168.1.1'], current: '192.168.1.1', domains: [], defaultRoute: true, dot: '', dnssec: '', dnssecSupported: false, llmnr: '', mdns: '' }
    for (const c of ['dns:status', 'dns:setProvider', 'changes:keep', 'changes:undo']) ipcMain.removeHandler(c)
    ipcMain.handle('dns:status', () => ({
      ok: true,
      value: {
        resolved: { mode: 'stub', servers: [], fallback: [], current: null, links: [link], dot: 'no', dnssec: 'allow-downgrade', dnssecSupported: false, llmnr: 'yes', mdns: 'no' },
        connections: [
          { name: 'Home Wi-Fi', uuid: '1733dc8a-d35e-4fd6-95e4-c5d9a8c36348', device: 'wlp3s0', type: '802-11-wireless', ipv4: [], ipv6: [], ignoreAuto: false, dot: '' },
          { name: 'Work VPN', uuid: '2733dc8a-d35e-4fd6-95e4-c5d9a8c36348', device: 'tun0', type: 'vpn', ipv4: [], ipv6: [], ignoreAuto: false, dot: '' }
        ],
        saved: [
          { name: 'Cafe', uuid: '3733dc8a-d35e-4fd6-95e4-c5d9a8c36348', type: '802-11-wireless' },
          { name: 'Home Wi-Fi', uuid: '1733dc8a-d35e-4fd6-95e4-c5d9a8c36348', type: '802-11-wireless' }
        ],
        vpn: 'Work VPN',
        dropins: [],
        level: null,
        firewallGuiInstalled: false,
        providers: [
          { id: 'automatic', label: 'Automatic — whatever the network gives you', detail: 'Keep using the network’s own.', ipv4: [], ipv6: [], name: '' },
          { id: 'quad9', label: 'Quad9 — blocks known-malicious domains', detail: 'Run by a Swiss non-profit.', ipv4: ['9.9.9.9'], ipv6: ['2620:fe::fe'], name: 'dns.quad9.net' }
        ],
        unavailable: null,
        changes: g.sm.changes
      }
    }))
    ipcMain.handle('dns:setProvider', (_e, c: { provider: string; always: boolean }) => {
      g.sm.calls.push(`${c.provider} ${c.always}`)
      const change = { id: 'd', key: 'dns:all', title: 'DNS on 2 networks', label: 'Use Quad9 for DNS on every saved network (2), always encrypted', at: Date.now(), revertAt: Date.now() + 60_000 }
      g.sm.changes.unshift(change)
      return { ok: true, value: change }
    })
    ipcMain.handle('changes:keep', (_e, id) => void (g.sm.calls.push(`keep ${id}`), g.sm.changes.forEach((c) => c.id === id && (c.revertAt = null))))
    ipcMain.handle('changes:undo', (_e, id) => (g.sm.calls.push(`undo ${id}`), (g.sm.changes = g.sm.changes.filter((c) => c.id !== id)), { ok: true, value: null }))
  })
  await nav(page, 'Network & Internet').click()
  await expect(page.getByRole('region', { name: 'On wlp3s0' })).toContainText('No')
  // the VPN answers lookups while connected, and is never changed
  await expect(page.getByRole('note').filter({ hasText: 'is answering lookups now' })).toContainText('“Work VPN” is answering lookups now')
  await expect(page.getByRole('list', { name: 'DNS set for each network' })).toContainText('A VPN: it sets its own DNS while connected')
  await expect(page.getByText('A DNS choice is saved with all 2 of your saved Wi-Fi and wired networks')).toContainText('“Cafe”, “Home Wi-Fi”')
  await page.getByRole('button', { name: 'Choose DNS for all networks…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Choose DNS for all networks' })
  await expect(dialog.getByRole('button', { name: 'Use it' })).toBeDisabled()
  await dialog.getByLabel('Quad9 — blocks known-malicious domains').check()
  await expect(dialog).toContainText('Run by a Swiss non-profit.')
  await expect(dialog.getByRole('note')).toContainText('“Work VPN” is connected and keeps answering lookups until it disconnects')
  await dialog.getByRole('radio', { name: 'Always' }).click()
  await expect(dialog).toContainText('Lookups fail rather than go out unencrypted')
  await expect(dialog).toContainText('It goes back by itself after 60 seconds unless you keep it')
  const r = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(r.violations.map((v) => `choose DNS: ${v.id} — ${v.help}`)).toEqual([])
  await dialog.getByRole('button', { name: 'Use it' }).click()
  const banner = page.getByRole('group', { name: 'Keep this change?' })
  await expect(banner).toContainText(/Use Quad9 for DNS on every saved network \(2\), always encrypted is done\. It reverts by itself in (59|60) s/)
  await banner.getByRole('button', { name: 'Keep' }).click()
  await expect(banner).toHaveCount(0)
  await page.getByRole('button', { name: 'Restore: Use Quad9 for DNS on every saved network (2), always encrypted' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toContainText('Restored what')
  expect(await app.evaluate(() => (globalThis as unknown as { sm: { calls: string[] } }).sm.calls)).toEqual(['quad9 true', 'keep d', 'undo d'])
  await quit(app)
})

test('ssh: the server’s switch in the Security Center (stand-in handlers: the service is never touched)', async () => {
  const { app, page } = await launch()
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { sm: { on: boolean; calls: boolean[] } }
    g.sm = { on: true, calls: [] }
    for (const c of ['ssh:status', 'ssh:set']) ipcMain.removeHandler(c)
    ipcMain.handle('ssh:status', () => ({ on: g.sm.on, running: g.sm.on, atBoot: g.sm.on, unavailable: null }))
    ipcMain.handle('ssh:set', (_e, on: boolean) => (g.sm.calls.push(on), (g.sm.on = on), { ok: true, value: null }))
  })
  await nav(page, 'Security Center').click()
  const card = page.getByRole('region', { name: 'SSH server' })
  await expect(card).toContainText('On: running, and starts with the computer.', { timeout: 60_000 })
  await card.getByRole('switch', { name: 'SSH server' }).click()
  await expect(card).toContainText('Off: not running')
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('The SSH server is off.')
  expect(await app.evaluate(() => (globalThis as unknown as { sm: { calls: boolean[] } }).sm.calls)).toEqual([false])
  await quit(app)
})

test('vpn: the Security Center tab reads this system, read-only', async () => {
  const { app, page } = await launch()
  await nav(page, 'Security Center').click()
  await page.getByRole('radio', { name: 'VPN' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('VPN')
  // Elsewhere than Linux it says it isn't available
  if (process.platform === 'linux') await expect(page.getByRole('region', { name: 'Other VPNs' })).toBeVisible({ timeout: 60_000 })
  else await expect(page.getByText('VPN status is available on Linux only')).toBeVisible()
  const r = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(r.violations.map((v) => `VPN: ${v.id} — ${v.help}`)).toEqual([])
  if (shots) await page.screenshot({ path: path.join(shots, 'vpn.png') })
  await quit(app)
})

test('vpn: Proton leftovers are listed, confirmed and removed, then lookups are tested (stand-in handlers)', async () => {
  const { app, page } = await launch()
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { sm: { calls: string[] } }
    g.sm = { calls: [] }
    const status = () => ({
      ok: true,
      value: {
        connections: [
          ...(g.sm.calls.includes('restore') ? [] : [{ name: 'pvpn-killswitch', uuid: '1733dc8a-d35e-4fd6-95e4-c5d9a8c36348', device: 'pvpnksintrf0', kind: 'leftover', active: true }]),
          { name: 'Work', uuid: '2733dc8a-d35e-4fd6-95e4-c5d9a8c36348', device: '', kind: 'vpn', active: false }
        ],
        proton: { title: 'Proton VPN is disconnected', detail: 'No tunnel.', credential: 'A sign-in is stored.', lastProblem: '', lastProblemAt: '' },
        killSwitch: 1,
        findings: g.sm.calls.includes('restore') ? [] : [{ id: 'leftover', status: 'at-risk', title: 'Proton VPN left its blocking connections behind', detail: 'No Proton tunnel is up.', fix: 'restore' }]
      }
    })
    for (const c of ['vpn:status', 'vpn:lookup', 'vpn:act']) ipcMain.removeHandler(c)
    ipcMain.handle('vpn:status', status)
    ipcMain.handle('vpn:lookup', () => ({ ok: true, value: { ok: true, name: 'fedoraproject.org', interface: 'wlan0', message: null } }))
    ipcMain.handle('vpn:act', (_e, r: { do: string; uuid?: string }) => (g.sm.calls.push(r.uuid ? `${r.do} ${r.uuid}` : r.do), { ok: true, value: r.do === 'restore' ? 'Removed “pvpn-killswitch”.' : 'Connected: Work.' }))
  })
  await nav(page, 'Security Center').click()
  await page.getByRole('radio', { name: 'VPN' }).click()
  await page.getByRole('button', { name: 'Restore internet…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Restore internet?' })
  await expect(dialog.getByRole('list', { name: 'What is removed' })).toHaveText('pvpn-killswitch')
  const r = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(r.violations.map((v) => `restore: ${v.id} — ${v.help}`)).toEqual([])
  await dialog.getByRole('button', { name: 'Remove them' }).click()
  await expect(page.getByRole('status', { name: 'Name lookup test' })).toContainText('Name lookups work: fedoraproject.org was answered over wlan0.')
  await expect(page.getByRole('button', { name: 'Restore internet…' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Connect “Work”' }).click()
  await expect(page.getByText('Connected: Work.')).toBeVisible()
  expect(await app.evaluate(() => (globalThis as unknown as { sm: { calls: string[] } }).sm.calls)).toEqual(['restore', 'up 2733dc8a-d35e-4fd6-95e4-c5d9a8c36348'])
  await quit(app)
})

test('desktop: says where it works, on every system', async () => {
  const { app, page } = await launch()
  await nav(page, 'Desktop & Customization').click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Desktop & Customization')
  const data = await page.evaluate(() => window.simpleManager.desktopPage())
  if (data.supported) await expect(page.getByRole('region', { name: 'Widgets, tiling and effects' })).toBeVisible({ timeout: 60_000 })
  else await expect(page.getByRole('region', { name: 'Not available here' })).toContainText('GNOME')
  await quit(app)
})

test('desktop: studio keeps edits local until reviewed and applied', async () => {
  test.skip(!process.env.SM_PRIVATE_DESKTOP, 'needs the throwaway desktop')
  const { app, page } = await launch()
  try {
    await nav(page, 'Desktop & Customization').click()
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(1280, 840))
    const studio = page.getByRole('region', { name: 'Desktop studio' })
    const button = (name: string) => studio.getByRole('button', { name, exact: true })
    await button('Edit sample window').click()
    const slider = studio.getByRole('slider', { name: 'Rounded corners' })
    const read = () => page.evaluate(async () => {
      const state = await window.simpleManager.desktopPage()
      return state.supported && state.settings.ok && state.settings.value.settings.find(x => x.id === 'windows.corner_radius')?.value
    })
    const before = await read()
    await slider.press(before === 32 ? 'Home' : 'End')
    const expected = before === 32 ? 0 : 32
    expect(await read()).toBe(before)
    await button('Undo draft edit').click()
    await expect(button('Review changes')).toBeDisabled()
    await button('Redo draft edit').click()
    if (shots) await page.screenshot({ path: path.join(shots, 'studio.png') })
    await button('Review changes').click()
    await page.getByRole('button', { name: 'Apply changes' }).click()
    await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Desktop changes verified.')
    expect(await read()).toBe(expected)
    await button('Edit top bar').click()
    await button('Bottom').click()
    await button('Discard').click()
    await expect(button('Review changes')).toBeDisabled()
    // Simple Manager's own wallpaper: copied to the user's backgrounds, put in the draft for both styles
    await button('Edit wallpaper').click({ position: { x: 8, y: 80 } }) // beside the sample windows
    await button('Island hills').click()
    await expect(studio.getByRole('button', { name: 'Island hills, dark' })).toBeVisible()
    const walls = path.join(process.env.XDG_DATA_HOME!, 'backgrounds')
    expect(readdirSync(walls).sort()).toEqual(['simple-manager-island-dark.svg', 'simple-manager-island-light.svg'])
    if (shots) await page.screenshot({ path: path.join(shots, 'studio-wallpaper.png') })
    await button('Discard').click()
    // The Island preset's parts, drawn in the preview
    await button('Edit top bar').click()
    await studio.getByRole('switch', { name: 'Dynamic island' }).click()
    await expect(studio.getByRole('switch', { name: 'File shelf' })).toBeChecked()
    await studio.getByRole('switch', { name: 'Show what is playing' }).click()
    await expect(button('Edit top bar')).toContainText('Song')
    if (shots) await page.screenshot({ path: path.join(shots, 'studio-island.png') })
    await button('Discard').click()
  } finally {
    await quit(app)
  }
})

/** What GNOME Shell answers about Simple Manager's extension, on the private bus: `gnome-extensions info` asks it. */
const SHELL = `
import sys
from gi.repository import Gio, GLib
xml = "<node><interface name='org.gnome.Shell.Extensions'><method name='GetExtensionInfo'><arg type='s' direction='in'/><arg type='a{sv}' direction='out'/></method></interface></node>"
def call(_c, _s, _p, _i, _m, args, inv):
    inv.return_value(GLib.Variant('(a{sv})', ({'uuid': GLib.Variant('s', args.unpack()[0]), 'name': GLib.Variant('s', 'Simple Manager'), 'path': GLib.Variant('s', '/x'),
        'version': GLib.Variant('d', float(sys.argv[1])), 'state': GLib.Variant('d', 1.0), 'enabled': GLib.Variant('b', True)},)))
def got(conn, _n):
    conn.register_object('/org/gnome/Shell/Extensions', Gio.DBusNodeInfo.new_for_xml(xml).interfaces[0], call, None, None)
Gio.bus_own_name(Gio.BusType.SESSION, 'org.gnome.Shell.Extensions', 0, got, lambda *_: print('ready', flush=True), None)
GLib.MainLoop().run()
`

test('desktop: the modern look, with colors of one’s own, and back; the log-out notice after an update', async () => {
  test.skip(!process.env.SM_PRIVATE_DESKTOP, 'changes GNOME settings: scripts/test-desktop-settings.sh runs it on a private session bus with a throwaway home')
  const config = process.env.XDG_CONFIG_HOME!
  const stored = () => JSON.parse(readFileSync(path.join(config, 'simple-manager-desktop', 'desktop.json'), 'utf8'))
  const uuid = 'simple-manager@fleetwoodjohnr.github.io'
  const version = JSON.parse(readFileSync('packaging/gnome-extension/metadata.json', 'utf8')).version as number
  const shell = async (v: number) => {
    const p = spawn('python3', ['-c', SHELL, String(v)], { stdio: ['ignore', 'pipe', 'inherit'] })
    await new Promise((ready) => p.stdout.once('data', ready))
    return p
  }
  execFileSync('gsettings', ['set', 'org.gnome.shell', 'enabled-extensions', `['${uuid}']`])
  mkdirSync(path.join(config, 'simple-manager-shell'), { recursive: true })
  writeFileSync(path.join(config, 'simple-manager-shell', 'desktop'), '')
  let gnome = await shell(version - 1)
  const { app, page } = await launch()
  try {
    // never the real dialog, whatever bus this runs on
    await app.evaluate(({ ipcMain }) => {
      const g = globalThis as { loggedOut?: number }
      g.loggedOut = 0
      ipcMain.removeHandler('desktop:log-out')
      ipcMain.handle('desktop:log-out', () => (g.loggedOut!++, { ok: true, value: null }))
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 860))
    const banner = page.getByRole('region', { name: 'Log out to finish the update' })
    await nav(page, 'Overview').click()
    await expect(banner).toContainText('Log out and back in to finish the update', { timeout: 60_000 })
    await nav(page, 'Desktop & Customization').click()
    await banner.getByRole('button', { name: 'Log out…' }).click()
    await expect.poll(() => app.evaluate(() => (globalThis as { loggedOut?: number }).loggedOut)).toBe(1)
    const card = page.getByRole('region', { name: 'Modern look' })
    const result = page.getByRole('status', { name: 'Result' })
    await expect(card.getByRole('button', { name: 'Put my old desktop back' })).toHaveCount(0)
    const before = stored()
    // while a login is due a preset is kept, not tried for 20 seconds
    await page.getByRole('region', { name: 'Presets and your profiles' }).getByRole('button', { name: 'Try Compact' }).click()
    await expect(result).toHaveText('Saved. You’ll see it after you log out and back in.')
    await expect(page.getByRole('group', { name: 'Preset being tried' })).toHaveCount(0)
    const kept = stored()
    expect(kept).not.toEqual(before)

    gnome.kill()
    gnome = await shell(version)
    await nav(page, 'Overview').click()
    await nav(page, 'Desktop & Customization').click()
    await expect(card).toBeVisible()
    await expect(banner).toHaveCount(0)
    await card.getByRole('button', { name: 'Forest' }).click()
    await expect(card.getByLabel('Glass color')).toHaveValue('#17372b')
    if (shots) await page.screenshot({ path: path.join(shots, 'modern-look.png') })
    const axe = await new AxeBuilder({ page }).include('[aria-label="Modern look"]').withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).setLegacyMode().analyze()
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
    await card.getByLabel('Highlight color').fill('#ffcc00')
    await card.getByRole('button', { name: 'Use this look' }).click()
    await expect(result).toContainText('Your new look is on.')
    expect(stored().look).toMatchObject({ color: '#17372b', accent: '#ffcc00', app_windows: true })
    expect(stored().dock.status).toBe(true)
    const css = path.join(config, 'gtk-4.0', 'gtk.css')
    expect(readFileSync(css, 'utf8')).toContain('--accent-bg-color: #ffcc00')
    expect(readdirSync(path.join(process.env.XDG_DATA_HOME!, 'backgrounds'))).toContain('simple-manager-hills-17372b-dark.svg')
    // the wallpaper's colors go into the pickers: these hills are green
    await card.getByRole('button', { name: 'Take colors from my wallpaper' }).click()
    await expect.poll(async () => { const c = await card.getByLabel('Glass color').inputValue(); return parseInt(c.slice(3, 5), 16) > parseInt(c.slice(1, 3), 16) && c !== '#17372b' }).toBe(true)
    await card.getByRole('button', { name: 'Put my old desktop back' }).click()
    await expect(result).toHaveText('Your old desktop is back.')
    expect(stored()).toEqual(kept)
    expect(existsSync(css) ? readFileSync(css, 'utf8') : '').not.toContain('--accent')
    await expect(card.getByRole('button', { name: 'Use this look' })).toBeEnabled()
  } finally {
    gnome.kill()
    rmSync(path.join(config, 'simple-manager-shell', 'desktop'), { force: true })
    await quit(app)
  }
})

test('desktop: a setting, a preset tried, undone and kept, a saved profile', async () => {
  test.skip(!process.env.SM_PRIVATE_DESKTOP, 'changes GNOME settings: scripts/test-desktop-settings.sh runs it on a private session bus with a throwaway home')
  const gs = (...a: string[]) => execFileSync('gsettings', a, { encoding: 'utf8' }).trim()
  const stored = () => JSON.parse(readFileSync(path.join(process.env.XDG_CONFIG_HOME!, 'simple-manager-desktop', 'desktop.json'), 'utf8'))
  gs('set', 'org.gnome.shell', 'enabled-extensions', "['desktop-studio@jrf.local']")
  const { app, page } = await launch()
  await nav(page, 'Desktop & Customization').click()
  const result = page.getByRole('status', { name: 'Result' })
  // no GNOME Shell on this bus: Simple Manager's extension isn't loaded, so Desktop Studio is not to be turned off
  const owner = page.getByRole('region', { name: 'Widgets, tiling and effects' })
  await expect(owner).toContainText('Log out and back in first', { timeout: 60_000 })
  await expect(owner.getByRole('button', { name: /Turn on|instead/ })).toBeDisabled()

  const presets = page.getByRole('region', { name: 'Presets and your profiles' })
  await presets.getByRole('button', { name: 'Try Hyprland-inspired' }).click()
  const trying = page.getByRole('group', { name: 'Preset being tried' })
  await expect(trying).toContainText('Hyprland-inspired')
  await expect(trying).toContainText(/Changed: Rounded corners, .* and \d+ more\./)
  // pinned: still in sight with the end of the profile list scrolled into view
  await presets.getByRole('button', { name: 'Try Gaming' }).scrollIntoViewIfNeeded()
  await expect(trying).toBeInViewport()
  expect(stored().tiling.enabled).toBe(true)
  await trying.getByRole('button', { name: 'Undo now' }).click()
  await expect(result).toHaveText('Put back as it was.')
  expect(stored().tiling.enabled).toBe(false)
  await presets.getByRole('button', { name: 'Try Hyprland-inspired' }).click()
  await trying.getByRole('button', { name: 'Keep it' }).click()
  await expect(result).toHaveText('Hyprland-inspired kept.')
  expect(stored().tiling.enabled).toBe(true)
  // the desktop matches it now: in use, and trying it again would change nothing
  await expect(presets.getByRole('listitem').filter({ hasText: 'Hyprland-inspired' })).toContainText('In use')
  await expect(presets.getByRole('button', { name: 'Try Hyprland-inspired' })).toHaveText('Already like this')
  await expect(presets.getByRole('button', { name: 'Try Hyprland-inspired' })).toBeDisabled()
  await expect(presets.getByRole('button', { name: 'Try Gaming' })).toHaveText(/^Try \(\d+ changes\)$/)

  await page.getByLabel('Profile name').fill('Work')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(presets.getByRole('button', { name: 'Delete Work' })).toBeVisible()
  await presets.getByRole('button', { name: 'Delete Work' }).click()
  await expect(presets.getByRole('button', { name: 'Delete Work' })).toHaveCount(0)

  await page.getByLabel('Show settings for').selectOption({ label: 'Tiling & Snapping' })
  // kept above, so on; turning it off hides what only applies while tiling
  await page.getByRole('switch', { name: 'Tile windows automatically' }).click()
  await expect.poll(() => stored().tiling.enabled).toBe(false)
  await expect(page.getByLabel('Layout', { exact: true })).toHaveCount(0)
  if (shots) await page.screenshot({ path: path.join(shots, 'desktop.png') })
  await page.getByLabel('Show settings for').selectOption({ label: 'Animations' })
  if (shots) await page.screenshot({ path: path.join(shots, 'desktop-animations.png') })
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).setLegacyMode().analyze()
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  await quit(app)
})

test('desktop: icons for an app put on the desktop and taken off; a folder coloured and put on the desktop; a profile copied, renamed and compared', async () => {
  test.skip(!process.env.SM_PRIVATE_DESKTOP, 'changes GNOME settings: scripts/test-desktop-settings.sh runs it on a private session bus with a throwaway home')
  const apps = path.join(process.env.XDG_DATA_HOME!, 'applications')
  mkdirSync(apps, { recursive: true })
  writeFileSync(path.join(apps, 'sm-e2e-app.desktop'), '[Desktop Entry]\nType=Application\nName=Pebble Notes\nExec=/usr/bin/true\n')
  const desk = path.join(process.env.HOME!, 'Desktop')
  const { app, page } = await launch()
  // Desktop & Customization's list leads to the page of its own
  await nav(page, 'Desktop & Customization').click()
  await page.getByLabel('Show settings for').selectOption({ label: 'Desktop icons (own page)' })
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Desktop Icons')
  await expect(page.getByRole('region', { name: 'Icons don’t show on the desktop yet' })).toContainText('Desktop Icons NG')
  await page.getByLabel('Find an app').fill('pebble')
  await page.getByRole('button', { name: 'Add Pebble Notes to the desktop' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Pebble Notes is on the desktop.')
  expect(readFileSync(path.join(desk, 'sm-e2e-app.desktop'), 'utf8')).toContain('Exec=/usr/bin/true')
  const there = page.getByRole('region', { name: 'On your desktop' })
  await expect(there).toContainText('Pebble Notes')
  await expect(page.getByRole('button', { name: 'Add Pebble Notes to the desktop' })).toBeDisabled()
  if (shots) await page.screenshot({ path: path.join(shots, 'desktop-icons.png') })
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).setLegacyMode().analyze()
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  await there.getByRole('button', { name: 'Remove Pebble Notes from the desktop' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Pebble Notes is in the Trash.')
  expect(existsSync(path.join(desk, 'sm-e2e-app.desktop'))).toBe(false)

  // How icons look: liquid glass with a yellow tint, saved and drawn (in the throwaway home), then nothing again
  const look = page.getByRole('region', { name: 'How icons look' })
  const own = path.join(process.env.XDG_CONFIG_HOME!, 'simple-manager-desktop')
  await look.getByRole('radio', { name: 'Liquid glass' }).click()
  await look.getByLabel('Tint').fill('#f9f06b')
  // no GNOME Shell on this private bus to restart Desktop Icons NG
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Desktop icons look different now. Desktop Icons NG couldn’t be restarted: the new look shows after you log in again.')
  expect(JSON.parse(readFileSync(path.join(own, 'config.json'), 'utf8')).desktop_icons).toMatchObject({ material: 'liquid', tint: '#f9f06b' })
  expect(readFileSync(path.join(own, 'desktop-icons.css'), 'utf8')).toContain('249,240,107')
  expect(readFileSync(path.join(process.env.XDG_CONFIG_HOME!, 'gtk-4.0', 'gtk.css'), 'utf8')).toContain('simple-manager-desktop/desktop-icons.css')
  await expect(look.getByRole('radio', { name: 'Liquid glass' })).toHaveAttribute('aria-checked', 'true')
  // Their spacing is offered only with Desktop Icons NG (its settings stand in here) and Simple Manager's desktop parts
  await expect(look.getByRole('radiogroup', { name: 'Space between icons' })).toHaveCount(0)
  const schemas = path.join(process.env.XDG_DATA_HOME!, 'gnome-shell', 'extensions', 'ding@rastersoft.com', 'schemas')
  const parts = path.join(process.env.XDG_CONFIG_HOME!, 'simple-manager-shell', 'desktop')
  mkdirSync(schemas, { recursive: true })
  mkdirSync(path.dirname(parts), { recursive: true })
  writeFileSync(path.join(schemas, 'ding.gschema.xml'), `<schemalist><schema id="org.gnome.shell.extensions.ding" path="/org/gnome/shell/extensions/ding/"><key name="icon-size" type="s"><default>'small'</default></key></schema></schemalist>`)
  execFileSync('glib-compile-schemas', [schemas])
  const had = existsSync(parts)
  writeFileSync(parts, '')
  await look.getByRole('radio', { name: 'Nothing' }).click()
  await expect.poll(() => existsSync(path.join(own, 'desktop-icons.css'))).toBe(false)
  await look.getByRole('radio', { name: 'Much closer' }).click()
  await expect.poll(() => existsSync(path.join(own, 'desktop.json')) && JSON.parse(readFileSync(path.join(own, 'desktop.json'), 'utf8')).desktop.icon_spacing).toBe('much-closer')
  await expect(look.getByRole('radio', { name: 'Much closer' })).toHaveAttribute('aria-checked', 'true')
  if (shots) await look.screenshot({ path: path.join(shots, 'desktop-icons-look.png') })
  const lookAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).setLegacyMode().analyze()
  expect(lookAxe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  if (!had) rmSync(parts)
  rmSync(path.dirname(schemas), { recursive: true })

  // A folder coloured as Files shows it (GNOME's metadata, on this private session), put on the desktop, taken off, reset
  const photos = path.join(process.env.HOME!, 'Photos')
  mkdirSync(photos, { recursive: true })
  const icon = (p: string, link = false) => /metadata::custom-icon: (\S+)/.exec(execFileSync('gio', ['info', ...(link ? ['-n'] : []), '-a', 'metadata::custom-icon', p], { encoding: 'utf8' }))?.[1] ?? null
  await app.evaluate(({ dialog }, f) => void (dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as never), photos)
  const folders = page.getByRole('region', { name: 'Folder colours' })
  await folders.getByRole('button', { name: 'Add a folder…' }).click()
  const chooser = page.getByRole('dialog', { name: 'A colour for Photos' })
  await chooser.getByRole('radio', { name: 'Green' }).click()
  await chooser.getByRole('button', { name: 'Use this colour' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Photos is coloured.')
  expect(icon(photos)).toMatch(/\/folder-icons\/folder-33a65c\.svg$/)
  await folders.getByRole('button', { name: 'Put on the desktop' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Photos is on the desktop.')
  expect(readlinkSync(path.join(desk, 'Photos'))).toBe(photos)
  expect(icon(path.join(desk, 'Photos'), true)).toBe(icon(photos))
  if (shots) await page.screenshot({ path: path.join(shots, 'desktop-folders.png') })
  await folders.getByRole('button', { name: 'Take off the desktop' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Photos is off the desktop.')
  expect(readdirSync(desk)).not.toContain('Photos')
  await folders.getByRole('button', { name: 'Reset Photos' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Photos has its usual icon again.')
  expect(icon(photos)).toBeNull()
  await expect(folders).toContainText('No coloured folders yet')
  expect(existsSync(photos)).toBe(true)

  // Applications: an installed package with a desktop entry (GNOME Calculator here) offers Add to desktop
  if (existsSync('/usr/share/applications/org.gnome.Calculator.desktop')) {
    await nav(page, 'Applications').click()
    await page.getByLabel('Search apps').fill('Calculator', { timeout: 120_000 })
    await page.getByRole('list', { name: 'Installed apps' }).getByRole('button', { name: /^Calculator/ }).first().click({ timeout: 120_000 })
    await page.getByRole('button', { name: 'Add to desktop' }).click({ timeout: 60_000 })
    await expect(page.getByRole('status', { name: 'Desktop icon' })).toHaveText('Calculator is on the desktop.')
    expect(readFileSync(path.join(desk, 'org.gnome.Calculator.desktop'), 'utf8')).toContain('[Desktop Entry]')
  }

  await nav(page, 'Desktop & Customization').click()
  await page.getByLabel('Show settings for').selectOption({ label: 'Presets and your profiles' })
  const presets = page.getByRole('region', { name: 'Presets and your profiles' })
  await presets.getByRole('button', { name: 'Copy Minimal' }).click()
  await page.getByLabel('New name').fill('Calm')
  await page.getByRole('button', { name: 'Copy', exact: true }).click()
  await presets.getByRole('button', { name: 'Rename Calm' }).click()
  await page.getByLabel('New name').fill('Calmer')
  await page.getByRole('button', { name: 'Rename', exact: true }).click()
  await expect(presets.getByRole('button', { name: 'Compare Calmer' })).toBeVisible()
  await presets.getByRole('button', { name: 'Compare Calmer' }).click()
  await expect(page.getByRole('dialog')).toContainText('compared with your desktop now')
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click()
  await presets.getByRole('button', { name: 'Delete Calmer' }).click()
  await expect(presets.getByRole('button', { name: 'Delete Calmer' })).toHaveCount(0)
  await quit(app)
})

test('desktop: keyboard shortcuts set, in clash with another, reset; a command of your own', async () => {
  test.skip(!process.env.SM_PRIVATE_DESKTOP, 'changes GNOME settings: scripts/test-desktop-settings.sh runs it on a private session bus with a throwaway home')
  const schemas = path.join(process.env.XDG_DATA_DIRS!.split(':')[0], 'gnome-shell/extensions/simple-manager@fleetwoodjohnr.github.io/schemas')
  const key = (k: string) => execFileSync('gsettings', ['--schemadir', schemas, 'get', 'org.gnome.shell.extensions.desktop-studio', k], { encoding: 'utf8' }).trim()
  const { app, page } = await launch()
  await nav(page, 'Desktop & Customization').click()
  await page.getByLabel('Show settings for').selectOption({ label: 'Keyboard shortcuts' })
  const group = page.getByRole('region', { name: 'Tiling and the desktop' })
  await expect(group).toContainText('Turn tiling on or off', { timeout: 60_000 })
  await expect(group).not.toContainText('CLIVE')

  const dialog = page.getByRole('dialog')
  const choose = async (label: string, mods: string[], letter: string) => {
    await group.getByRole('button', { name: `Change ${label}` }).click()
    for (const m of mods) await dialog.getByRole('switch', { name: m }).click()
    await dialog.getByLabel('Key', { exact: true }).selectOption(letter)
  }
  await choose('Turn tiling on or off', ['Super', 'Alt'], 't')
  await dialog.getByRole('button', { name: 'Use this shortcut' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(group.getByRole('listitem').filter({ hasText: 'Turn tiling on or off' })).toContainText('Super + Alt + T')
  expect(key('toggle-tiling')).toBe("['<Super><Alt>t']")

  // the same combination for another asks first, and nothing changes until it is allowed
  await choose('Next tiling layout', ['Super', 'Alt'], 't')
  await dialog.getByRole('button', { name: 'Use this shortcut' }).click()
  await expect(dialog.getByRole('alert')).toContainText('already used by “Turn tiling on or off”')
  expect(key('next-layout')).toBe('@as []')
  await dialog.getByRole('button', { name: /^Use it for/ }).click()
  await expect(dialog).toHaveCount(0)
  expect(key('next-layout')).toBe("['<Super><Alt>t']")
  expect(key('toggle-tiling')).toBe('@as []')

  // a combination that would break typing is explained, not set
  await group.getByRole('button', { name: 'Change Turn tiling on or off' }).click()
  await dialog.getByLabel('Key', { exact: true }).selectOption('a')
  await dialog.getByRole('button', { name: 'Use this shortcut' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Include Super, Ctrl or Alt')
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  await group.getByRole('button', { name: 'Reset Next tiling layout' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Next tiling layout is back to how it was.')
  expect(key('next-layout')).toBe('@as []')

  const own = page.getByRole('region', { name: 'Your own shortcuts' })
  await own.getByRole('button', { name: 'Add a shortcut…' }).click()
  await dialog.getByLabel('Name', { exact: true }).fill('Files')
  await dialog.getByLabel('Command', { exact: true }).fill('nautilus')
  await dialog.getByRole('switch', { name: 'Super' }).click()
  await dialog.getByLabel('Key', { exact: true }).selectOption('e')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(own.getByRole('listitem')).toContainText('Super + E')
  if (shots) await page.screenshot({ path: path.join(shots, 'desktop-shortcuts.png') })
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).setLegacyMode().analyze()
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  await own.getByRole('button', { name: 'Remove Files' }).click()
  await expect(own).toContainText('None yet')
  await quit(app)
})

test('desktop: window rules added, refused when wrong, switched off, reordered and removed', async () => {
  test.skip(!process.env.SM_PRIVATE_DESKTOP, 'changes GNOME settings: scripts/test-desktop-settings.sh runs it on a private session bus with a throwaway home')
  const stored = () => JSON.parse(readFileSync(path.join(process.env.XDG_CONFIG_HOME!, 'simple-manager-desktop', 'desktop.json'), 'utf8')).rules.list
  const { app, page } = await launch()
  await nav(page, 'Desktop & Customization').click()
  await page.getByLabel('Show settings for').selectOption({ label: 'Window rules' })
  const card = page.getByRole('region', { name: 'Window rules' })
  await expect(card).toContainText('No rules yet', { timeout: 60_000 })
  const dialog = page.getByRole('dialog')
  const add = async (title: string, mode: string, workspace: string) => {
    await card.getByRole('button', { name: 'Add a rule…' }).click()
    await dialog.getByLabel('Title contains').fill(title)
    await dialog.getByLabel('Tiling', { exact: true }).selectOption(mode)
    await dialog.getByLabel('Workspace', { exact: true }).fill(workspace)
    await dialog.getByRole('button', { name: 'Save the rule' }).click()
  }
  // a rule with nothing to match can't be saved, and a broken pattern is explained
  await card.getByRole('button', { name: 'Add a rule…' }).click()
  await expect(dialog.getByRole('button', { name: 'Save the rule' })).toBeDisabled()
  await dialog.getByLabel('Title contains').fill('(')
  await dialog.getByRole('switch', { name: 'Read the title as a pattern' }).click()
  await dialog.getByRole('button', { name: 'Save the rule' }).click()
  await expect(dialog.getByRole('alert')).toContainText('pattern is not valid')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  expect(stored()).toEqual([])

  await add('Calculator', 'float', '2')
  await expect(dialog).toHaveCount(0)
  await expect(card.getByRole('listitem')).toContainText('title "Calculator" · floating, workspace 2')
  expect(stored()[0].actions).toMatchObject({ mode: 'float', workspace: 2 })
  await add('Terminal', 'tile', '0')
  await expect(card.getByRole('listitem')).toHaveCount(2)
  await card.getByRole('button', { name: 'Move rule 2 up' }).click()
  await expect.poll(() => stored()[0].match.title).toBe('Terminal')
  await card.getByRole('switch', { name: /^Use / }).first().click()
  await expect.poll(() => stored()[0].enabled).toBe(false)
  if (shots) await page.screenshot({ path: path.join(shots, 'desktop-rules.png') })
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).setLegacyMode().analyze()
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  await card.getByRole('button', { name: 'Remove rule 1' }).click()
  await card.getByRole('button', { name: 'Remove rule 1' }).click()
  await expect(card).toContainText('No rules yet')
  expect(stored()).toEqual([])
  await quit(app)
})

test('desktop: Desktop Studio removed from Settings; the desktop data kept in Simple Manager’s folders, its files in the Trash', async () => {
  test.skip(!process.env.SM_PRIVATE_DESKTOP, 'moves files to the Trash: scripts/test-desktop-settings.sh runs it with a throwaway home and no user service manager')
  // a home of its own, so what other tests left (and what this one leaves) doesn't matter
  const home = tempDir('sm-ds-home-')
  const config = path.join(home, '.config')
  const data = path.join(home, '.local', 'share')
  const env = { HOME: home, XDG_CONFIG_HOME: config, XDG_DATA_HOME: data, XDG_CACHE_HOME: path.join(home, '.cache') }
  const put = (file: string, text: string) => (mkdirSync(path.dirname(file), { recursive: true }), writeFileSync(file, text))
  // a stand-in Desktop Studio install: its data, a CLIVE model, its extension copy, launcher, unit and links
  put(path.join(config, 'desktop-studio', 'config.json'), JSON.stringify({ version: 5, widgets: [{ type: 'clock', id: 'kept-clock', x: 12, y: 34 }] }))
  put(path.join(config, 'desktop-studio', 'desktop-icons.css'), '/* icon look */\n')
  put(path.join(config, 'desktop-studio', 'profiles', 'mine.json'), '{}')
  put(path.join(data, 'desktop-studio', 'todos.json'), '[{"text":"keep me"}]')
  // a folder Desktop Studio coloured: its icon file, its record, and the folder's icon (GNOME's metadata) pointing at it
  const music = path.join(home, 'Music')
  mkdirSync(music, { recursive: true })
  // named as on a real laptop, through desktop-forge (Desktop Studio's old name: a folder of links into its folder)
  const studioIcon = `file://${path.join(data, 'desktop-forge', 'folder-icons', 'folder-df69a0.svg')}`
  mkdirSync(path.join(data, 'desktop-forge'), { recursive: true })
  symlinkSync(path.join(data, 'desktop-studio', 'folder-icons'), path.join(data, 'desktop-forge', 'folder-icons'))
  mkdirSync(config, { recursive: true })
  symlinkSync('desktop-studio', path.join(config, 'desktop-forge'))
  put(path.join(data, 'desktop-studio', 'folder-icons', 'folder-df69a0.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  put(path.join(data, 'desktop-studio', 'folder-colors.json'), JSON.stringify({ version: 1, folders: [{ uri: `file://${music}`, color: '#df69a0', icon_uri: studioIcon, previous_icon: null }] }))
  execFileSync('gio', ['set', music, 'metadata::custom-icon', studioIcon], { env: { ...process.env, ...env } })
  const musicIcon = () => /metadata::custom-icon: (\S+)/.exec(execFileSync('gio', ['info', '-a', 'metadata::custom-icon', music], { encoding: 'utf8', env: { ...process.env, ...env } }))?.[1]
  put(path.join(data, 'desktop-studio', 'state', 'weather.json'), '{}')
  put(path.join(data, 'desktop-studio', 'clive-venv', 'model.bin'), 'big')
  put(path.join(data, 'desktop-studio', 'bin', 'desktop-studio'), '#!/bin/sh\n')
  put(path.join(data, 'gnome-shell', 'extensions', 'desktop-studio@jrf.local', 'metadata.json'), '{}')
  put(path.join(data, 'applications', 'org.jrf.DesktopStudio.desktop'), '[Desktop Entry]\nType=Application\nName=Desktop Studio\nExec=/usr/bin/true\n')
  put(path.join(config, 'systemd', 'user', 'desktop-studiod.service'), '[Service]\nExecStart=/usr/bin/true\n')
  const bin = path.join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  rmSync(path.join(bin, 'desktop-studio'), { force: true })
  rmSync(path.join(bin, 'desktop-studio-mine'), { force: true })
  symlinkSync(path.join(data, 'desktop-studio', 'bin', 'desktop-studio'), path.join(bin, 'desktop-studio'))
  symlinkSync('/usr/bin/true', path.join(bin, 'desktop-studio-mine')) // not Desktop Studio's: stays
  const css = path.join(config, 'gtk-4.0', 'gtk.css')
  put(css, `/* Desktop Forge desktop-icon styles: begin */\n@import url("file://${config}/desktop-studio/desktop-icons.css");\n/* Desktop Forge desktop-icon styles: end */\n`)

  // Simple Manager runs the desktop, but GNOME isn't running its extension version 3 yet (no login since installing): refused
  const adopted = path.join(config, 'simple-manager-shell', 'desktop')
  put(adopted, '')
  let { app, page } = await launch({ env })
  await nav(page, 'Settings').click()
  let card = page.getByRole('region', { name: 'Apps Simple Manager replaced' })
  await card.getByRole('button', { name: 'Remove Desktop Studio’s files…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
  await expect(card.getByRole('status', { name: 'Result' })).toContainText('Log out and back in first', { timeout: 30_000 })
  expect(existsSync(path.join(data, 'desktop-studio', 'todos.json'))).toBe(true)
  expect(existsSync(path.join(config, 'simple-manager-desktop'))).toBe(false)
  await quit(app)
  // nothing of either app runs the desktop: nothing waits for a login
  rmSync(adopted)
  ;({ app, page } = await launch({ env }))
  await nav(page, 'Settings').click()
  card = page.getByRole('region', { name: 'Apps Simple Manager replaced' })
  await card.getByText('What goes to the Trash').click()
  await expect(card).toContainText(path.join(bin, 'desktop-studio'))
  await expect(card).not.toContainText('desktop-studio-mine')
  await card.getByRole('button', { name: 'Remove Desktop Studio’s files…' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByText('its files are in the Trash')).toBeVisible({ timeout: 30_000 })
  // kept: only the named files, in Simple Manager's folders
  expect(JSON.parse(readFileSync(path.join(config, 'simple-manager-desktop', 'config.json'), 'utf8')).widgets[0].id).toBe('kept-clock')
  expect(readFileSync(path.join(data, 'simple-manager-desktop', 'todos.json'), 'utf8')).toContain('keep me')
  expect(existsSync(path.join(config, 'simple-manager-desktop', 'profiles', 'mine.json'))).toBe(true)
  expect(existsSync(path.join(data, 'simple-manager-desktop', 'state', 'weather.json'))).toBe(true)
  expect(existsSync(path.join(data, 'simple-manager-desktop', 'clive-venv'))).toBe(false)
  // the coloured folder shows the copied icon, and its record says so
  const ownIcon = `file://${path.join(data, 'simple-manager-desktop', 'folder-icons', 'folder-df69a0.svg')}`
  expect(musicIcon()).toBe(ownIcon)
  expect(JSON.parse(readFileSync(path.join(data, 'simple-manager-desktop', 'folder-colors.json'), 'utf8')).folders).toEqual([{ uri: `file://${music}`, color: '#df69a0', icon_uri: ownIcon, previous_icon: null }])
  expect(readFileSync(css, 'utf8')).toContain(`file://${config}/simple-manager-desktop/desktop-icons.css`)
  // gone to the Trash, not deleted
  for (const f of [path.join(data, 'desktop-studio'), path.join(config, 'desktop-studio'), path.join(data, 'desktop-forge'), path.join(config, 'desktop-forge'), path.join(data, 'gnome-shell', 'extensions', 'desktop-studio@jrf.local'), path.join(config, 'systemd', 'user', 'desktop-studiod.service'), path.join(bin, 'desktop-studio')])
    expect(existsSync(f), f).toBe(false)
  expect(readlinkSync(path.join(bin, 'desktop-studio-mine'))).toBe('/usr/bin/true')
  expect(readdirSync(path.join(data, 'Trash', 'files'))).toEqual(expect.arrayContaining(['desktop-studio', 'desktop-studiod.service', 'desktop-studio@jrf.local']))
  // nothing of it is offered any more
  await expect(card.getByRole('button', { name: 'Remove Desktop Studio’s files…' })).toHaveCount(0)
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).setLegacyMode().analyze()
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  await quit(app)
})

test('desktop: a profile switched to by its daily timer, started the way systemd starts it (--task profile:<id>)', async () => {
  test.skip(!process.env.SM_PRIVATE_DESKTOP, 'changes GNOME settings: scripts/test-desktop-settings.sh runs it on a private session bus with a throwaway home')
  const userData = tempDir('sm-profile-')
  const profiles = async () => {
    const { app, page } = await launch({ userData })
    const d = await page.evaluate(() => window.simpleManager.desktopPage())
    await quit(app)
    if (!d.supported || !d.settings.ok) throw new Error('the private desktop should be supported')
    return d.settings.value.profiles
  }
  const target = (await profiles()).find((p) => p.builtin && !p.active)!
  const task = (arg: string) =>
    spawnSync(process.env.SM_PACKAGED ?? path.join('node_modules', 'electron', 'dist', 'electron'), [...(process.env.SM_PACKAGED ? [] : ['.']), '--task', arg], {
      env: { ...process.env, SM_UPDATE_URL: 'http://127.0.0.1:9', SIMPLE_MANAGER_USER_DATA: userData },
      timeout: 120_000
    }).status
  expect(task(`profile:${target.id}`)).toBe(0)
  expect((await profiles()).find((p) => p.id === target.id)!.active).toBe(true)
  expect(task('profile:not-a-profile')).toBe(1)
  expect(task('profile:../x')).toBe(2) // refused before anything runs
  // The page: a development build has no installed program for a timer to start, so it says so and writes nothing
  if (process.env.SM_PACKAGED) return
  const { app, page } = await launch({ userData })
  await nav(page, 'Desktop & Customization').click()
  await page.getByLabel('Show settings for').selectOption({ label: 'Presets and your profiles' }, { timeout: 60_000 })
  await page.getByRole('button', { name: `Schedule ${target.name}` }).click()
  const dialog = page.getByRole('dialog', { name: `Switch to ${target.name} every day?` })
  await dialog.getByLabel('At').fill('07:30')
  await dialog.getByRole('button', { name: 'Switch every day' }).click()
  await expect(dialog.getByRole('alert')).toContainText('development build')
  expect(existsSync(path.join(process.env.XDG_CONFIG_HOME!, 'systemd', 'user', `simple-manager-profile-${target.id}.timer`))).toBe(false)
  await quit(app)
})

test('desktop: casting to a TV set up from its card, once, after a look at what is installed (stand-in handlers)', async () => {
  test.skip(!process.env.SM_PRIVATE_DESKTOP, 'needs the throwaway desktop')
  const { app, page } = await launch()
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { sm: { plans: number; installs: number } }
    g.sm = { plans: 0, installs: 0 }
    for (const c of ['desktop:cast', 'desktop:cast-plan', 'desktop:cast-install']) ipcMain.removeHandler(c)
    ipcMain.handle('desktop:cast', () => ({ program: g.sm.installs ? 'ready' : 'missing', miracast: false }))
    ipcMain.handle('desktop:cast-plan', () => ({ ok: true, value: g.sm.plans++ ? { blocked: [], packages: [{ name: 'gnome-network-displays', version: '0.99.0', arch: 'x86_64', repo: 'fedora', action: 'install', role: 'selected' }] } : { blocked: ['It would remove other packages: vlc.'], packages: [] } }))
    ipcMain.handle('desktop:cast-install', () => (g.sm.installs++, { ok: true, value: null }))
  })
  await nav(page, 'Desktop & Customization').click()
  const card = page.getByRole('region', { name: 'Cast to a TV or projector' })
  await expect(card).toContainText('Not set up', { timeout: 60_000 })
  await expect(card).toContainText('AirPlay')
  await expect(card).toContainText('no Wi-Fi Direct')
  const axe = async (where: string) => {
    const r = await new AxeBuilder({ page }).include(where).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).setLegacyMode().analyze()
    expect(r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  }
  await axe('[aria-label="Cast to a TV or projector"]')
  // what can't be installed says why and has nothing to press
  await card.getByRole('button', { name: 'Set up casting…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('It would remove other packages: vlc.')
  await expect(dialog.getByRole('button', { name: 'Install' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Close' }).first().click()
  await card.getByRole('button', { name: 'Set up casting…' }).click()
  await expect(dialog).toContainText('gnome-network-displays 0.99.0')
  await expect(dialog).toContainText('Your firewall is loaded again')
  await axe('[role="dialog"]')
  if (shots) await page.screenshot({ path: path.join(shots, 'cast-review.png') })
  await dialog.getByRole('button', { name: 'Install' }).click()
  await expect(card.getByRole('status')).toHaveText('Casting is set up.')
  await expect(card).not.toContainText('Not set up')
  await expect(card.getByRole('button', { name: 'Set up casting…' })).toHaveCount(0)
  await axe('[aria-label="Cast to a TV or projector"]')
  if (shots) await card.screenshot({ path: path.join(shots, 'cast.png') })
  // the button in quick settings is a setting like any other
  const button = card.getByRole('switch', { name: 'Cast button in quick settings' })
  await expect(button).toBeChecked()
  await button.click()
  await expect(button).not.toBeChecked()
  expect(JSON.parse(readFileSync(path.join(process.env.XDG_CONFIG_HOME!, 'simple-manager-desktop', 'desktop.json'), 'utf8')).cast).toEqual({ button: false })
  await quit(app)
})

test('desktop: the widget service stopped with an error is noticed, with what it logged, and restarted (stand-in handlers)', async () => {
  test.skip(!process.env.SM_PRIVATE_DESKTOP, 'needs the throwaway desktop')
  const { app, page } = await launch()
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { sm: { acts: unknown[] } }
    g.sm = { acts: [] }
    const service = () => ({ id: 'simple-manager-widgets', name: 'Simple Manager widget data', about: 'Runs widgets.', installed: true, enabled: true, migration: 'available',
      ...(g.sm.acts.length ? { state: 'running' } : { state: 'failed', log: ['Traceback (most recent call last):', 'OSError: [Errno 28] No space left on device'] }) })
    for (const c of ['desktop:services', 'desktop:service-act']) ipcMain.removeHandler(c)
    ipcMain.handle('desktop:services', () => [service()])
    ipcMain.handle('desktop:service-act', (_e, id: string, action: string) => (g.sm.acts.push([id, action]), { ok: true }))
  })
  await nav(page, 'Desktop & Customization').click()
  await page.getByLabel('Show settings for').selectOption({ label: 'Widgets' }, { timeout: 60_000 })
  const card = page.getByRole('region', { name: 'Background services' })
  await expect(card.getByRole('alert')).toContainText('It stopped with an error')
  await expect(card.getByLabel('What Simple Manager widget data logged last')).toContainText('No space left on device')
  await card.getByRole('button', { name: 'Restart Simple Manager widget data' }).click()
  await expect(card.getByRole('alert')).toHaveCount(0)
  await expect(card).toContainText('Running')
  expect(await app.evaluate(() => (globalThis as unknown as { sm: { acts: unknown[] } }).sm.acts)).toEqual([['simple-manager-widgets', 'restart']])
  await quit(app)
})

test('desktop: widgets added, set up, given a place, restyled, arranged and removed', async () => {
  test.skip(!process.env.SM_PRIVATE_DESKTOP, 'changes GNOME settings: scripts/test-desktop-settings.sh runs it on a private session bus with a throwaway home')
  const stored = () => JSON.parse(readFileSync(path.join(process.env.XDG_CONFIG_HOME!, 'simple-manager-desktop', 'config.json'), 'utf8'))
  const { app, page } = await launch()
  // the place search never reaches the web in a test
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('desktop:places')
    ipcMain.handle('desktop:places', () => ({ ok: true, value: [{ name: 'Paris, Île-de-France, France', latitude: 48.85, longitude: 2.35 }] }))
  })
  await nav(page, 'Desktop & Customization').click()
  await page.getByLabel('Show settings for').selectOption({ label: 'Widgets' })
  const card = page.getByRole('region', { name: 'Widgets on your desktop' })
  await expect(card).toContainText('Clock', { timeout: 60_000 })
  await expect(card).toContainText('System Monitor')

  // a clock option, written where Desktop Studio keeps it
  const summary = (title: string) => card.getByRole('button', { name: title, exact: true })
  await summary('Clock').click()
  await card.getByRole('switch', { name: 'Show seconds (Clock)' }).click()
  await expect.poll(() => stored().widgets[0].options.show_seconds).toBe(true)

  const canvas = page.getByRole('region', { name: 'Arrange widgets' })
  const clock = canvas.getByRole('button', { name: 'Position Clock 1' })
  const initial = stored().widgets[0]
  await clock.press('ArrowRight')
  await clock.press('Shift+ArrowRight')
  expect(stored().widgets[0]).toEqual(initial)
  await canvas.getByRole('button', { name: 'Undo' }).click()
  await canvas.getByRole('button', { name: 'Redo' }).click()
  if (shots) {
    const prior = page.viewportSize()
    await page.setViewportSize({ width: 1100, height: 1200 })
    await canvas.screenshot({ path: path.join(shots, 'widget-layout.png') })
    if (prior) await page.setViewportSize(prior)
  }
  await canvas.getByRole('button', { name: 'Apply layout (1)' }).click()
  await expect.poll(() => stored().widgets[0].x).toBeGreaterThan(initial.x)
  expect(stored().widgets[0].width).toBeGreaterThan(initial.width)
  await expect(canvas.getByRole('button', { name: 'Apply layout (0)' })).toBeDisabled()

  // a weather widget, a place found and chosen, minutes shown and seconds stored
  await card.getByLabel('Add a widget').selectOption({ label: 'Weather' })
  await expect(summary('Weather')).toBeVisible()
  await summary('Weather').click()
  await card.getByLabel('Place for Weather').fill('Paris')
  await card.getByRole('button', { name: 'Search' }).click()
  await card.getByRole('button', { name: 'Paris, Île-de-France, France' }).click()
  await expect.poll(() => stored().providers.weather.latitude).toBe(48.85)
  await card.getByLabel('Update every (Weather)').fill('10')
  await card.getByLabel('Update every (Weather)').press('Enter')
  await expect.poll(() => stored().providers.weather.interval).toBe(600)

  // a news feed that is not https is refused in words, and nothing is saved
  await card.getByLabel('Add a widget').selectOption({ label: 'News' })
  await summary('News').click()
  await card.getByLabel('News feeds (News)').fill('http://example.org/feed.xml')
  await card.getByLabel('News feeds (News)').blur()
  await expect(page.getByRole('status', { name: 'Result' })).toContainText('only https addresses')
  expect(stored().providers.news?.feeds).toBeUndefined()

  // how they look, and an arrangement saved, changed, used again and deleted
  const look = page.getByRole('region', { name: 'How widgets look' })
  await look.getByLabel('Corner roundness').fill('10')
  await look.getByLabel('Corner roundness').press('ArrowRight')
  await expect.poll(() => stored().style.corner_radius).toBe(11)
  const layouts = page.getByRole('region', { name: 'Saved arrangements' })
  await layouts.getByLabel('Arrangement name').fill('Work')
  await layouts.getByRole('button', { name: 'Save how it is now' }).click()
  await card.getByRole('switch', { name: 'Show Clock' }).click()
  await expect.poll(() => stored().widgets[0].enabled).toBe(false)
  await layouts.getByRole('button', { name: 'Use Work' }).click()
  await expect.poll(() => stored().widgets[0].enabled).toBe(true)
  await layouts.getByRole('button', { name: 'Delete Work' }).click()
  await expect(layouts).not.toContainText('Work')
  if (shots) await page.screenshot({ path: path.join(shots, 'desktop-widgets.png') })
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).setLegacyMode().analyze()
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])

  await card.getByRole('button', { name: 'Remove Weather' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
  await expect.poll(() => stored().widgets.map((w: { type: string }) => w.type)).not.toContain('weather')
  await quit(app)
})

test('every section of the spec is built: none says it is not available yet', async () => {
  const { app, page } = await launch()
  await expect(page.getByRole('navigation', { name: 'Sections' }).getByRole('button')).toHaveCount(20)
  await expect(page.getByText('(not available yet)')).toHaveCount(0)
  await quit(app)
})

test('privacy: read-only on every system, each switch as GNOME has it', async () => {
  const { app, page } = await launch()
  await nav(page, 'Privacy').click()
  await expect(page.getByRole('region', { name: 'Not checked yet' })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('alert')).toHaveCount(0)
  const s = await page.evaluate(() => window.simpleManager.privacyStatus())
  const seen = JSON.stringify({ ...s, apps: s.apps && Object.fromEntries(Object.entries(s.apps).map(([k, v]) => [k, v?.length])) })
  expect(s.notChecked.length, seen).toBeGreaterThan(0)
  if (process.platform !== 'linux') {
    expect(s.switches, seen).toBeNull()
    await expect(page.locator('main').getByRole('button')).toHaveText(['Check again'])
  }
  // a GNOME desktop: one button per switch read, nothing changed by reading
  if (s.switches) {
    const read = Object.values(s.switches).filter((v) => v !== null).length
    await expect(page.locator('main').getByRole('button', { name: /^Turn (off|on)…$/ })).toHaveCount(read)
    expect(await page.evaluate(() => window.simpleManager.privacyStatus().then((x) => x.switches))).toEqual(s.switches)
  }
  if (shots) await page.screenshot({ path: path.join(shots, 'privacy.png') })
  await quit(app)
})

test('hardware: read-only on every system; each drive udisks2 reports has a health verdict in words', async () => {
  const { app, page } = await launch()
  await nav(page, 'Hardware').click()
  const computer = page.getByRole('region', { name: 'This computer' })
  await expect(computer).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('alert')).toHaveCount(0)
  const h = await page.evaluate(() => window.simpleManager.hardwareStatus())
  const seen = JSON.stringify({ ...h, usb: h.usb.length, system: !!h.system })
  await expect(computer).toContainText(h.cpu.model)
  await expect(page.locator('main').getByRole('button')).toHaveText(['Check again']) // nothing here changes anything
  if (process.platform !== 'linux') expect(h.unavailable, seen).not.toBeNull()
  else {
    expect(h.system?.firmware, seen).toMatch(/UEFI|BIOS/)
    const drives = page.getByRole('region', { name: 'Drives' })
    if (h.drives === null) await expect(drives, seen).toContainText('couldn’t be read')
    else
      for (const d of h.drives) {
        expect(d.health.notes.length, seen).toBeGreaterThan(0)
        if (d.smart) expect(d.health.level, seen).not.toBe('unknown')
      }
    if (h.drives?.length) await expect(drives.getByRole('listitem').filter({ has: page.locator('[data-status]') })).toHaveCount(h.drives.length)
    if (h.battery) await expect(page.getByRole('region', { name: 'Battery' })).toContainText(`${h.battery.percent}%`)
  }
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  if (shots) {
    await page.screenshot({ path: path.join(shots, 'hardware.png') })
    await page.locator('main').evaluate((m) => m.scrollTo(0, m.scrollHeight))
    await page.screenshot({ path: path.join(shots, 'hardware-end.png') })
  }
  await quit(app)
})

test('settings: temperatures in Fahrenheit, on Hardware, and saved', async () => {
  test.skip(process.platform !== 'linux', 'temperature sensors are read on Linux')
  const { app, page, userData } = await launch()
  await nav(page, 'Settings').click()
  await page.getByRole('radiogroup', { name: 'Temperatures' }).getByRole('radio', { name: 'Fahrenheit (°F)' }).click()
  const h = await page.evaluate(() => window.simpleManager.hardwareStatus())
  test.skip(!h.sensors.length, 'no temperature sensors here')
  await nav(page, 'Hardware').click()
  const temps = page.getByRole('region', { name: 'Temperatures' })
  await expect(temps).toContainText('°F')
  await expect(temps).not.toContainText('°C')
  // a sensor's limit, which doesn't change while the test reads it
  const limit = h.sensors.find((x) => x.critical)?.critical
  if (limit) await expect(temps).toContainText(`critical at ${Math.round((limit * 9) / 5 + 32)} °F`)
  await quit(app)
  expect(JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8')).temperatureUnit).toBe('F') // kept for next time
})

test('performance: live figures, advice with its evidence, processes; Simple Manager itself can’t be ended (read-only)', async () => {
  const { app, page } = await launch()
  await nav(page, 'Performance').click()
  const cpu = page.getByRole('region', { name: 'Processor' })
  await expect(cpu.getByRole('img', { name: /^Processor use: now \d+%/ })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('region', { name: 'Memory' })).toContainText(/of \d/)
  await expect(page.getByRole('region', { name: 'Worth looking at' })).toContainText(/Checked: /, { timeout: 30_000 })
  const s = await page.evaluate(() => window.simpleManager.perfSample())
  expect(s.cpu.cores.length).toBeGreaterThan(0)
  const procs = page.getByRole('table', { name: 'Processes' })
  if (process.platform === 'linux') {
    await expect(procs.getByRole('row').nth(1)).toBeVisible()
    // The app's own main process: details, and no way to end it
    await page.getByRole('radio', { name: 'Everyone’s' }).click()
    const pid = await app.evaluate(() => process.pid)
    await page.getByRole('textbox', { name: 'Find a process' }).fill(String(pid))
    await procs.getByRole('button').first().click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toContainText('This is Simple Manager itself.')
    await expect(dialog.getByRole('button', { name: /End process|Lower priority/ })).toHaveCount(0)
    await expect(dialog).toContainText('Program file')
    await dialog.getByRole('button', { name: 'Close' }).last().click()
  } else await expect(page.getByRole('region', { name: 'Processes' })).toContainText('Linux only')
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  if (shots) await page.screenshot({ path: path.join(shots, 'performance.png') })
  await quit(app)
})

test('performance: a process of yours ended after review; the power profile switched (stand-in profiles: the system’s is never touched)', async () => {
  test.skip(process.platform !== 'linux', 'processes are read on Linux only')
  // A sleep this test starts, whose shell exits at once: an ordinary program of yours, not Simple Manager's child.
  const pid = Number(execFileSync('/bin/sh', ['-c', 'sleep 300 >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).trim())
  const { app, page } = await launch()
  try {
    await app.evaluate(({ ipcMain }) => {
      const state = { active: 'balanced', sets: [] as string[] }
      ;(globalThis as Record<string, unknown>).smPower = state
      for (const c of ['power:profiles', 'power:set']) ipcMain.removeHandler(c)
      ipcMain.handle('power:profiles', () => ({ active: state.active, available: ['power-saver', 'balanced', 'performance'], degraded: null }))
      ipcMain.handle('power:set', (_e, p: string) => (state.sets.push(p), (state.active = p), { ok: true, value: null }))
    })
    await nav(page, 'Performance').click()
    const power = page.getByRole('radiogroup', { name: 'Power profile' })
    await expect(power.getByRole('radio', { name: 'Balanced' })).toHaveAttribute('aria-checked', 'true')
    await power.getByRole('radio', { name: 'Power saver' }).click()
    await expect(power.getByRole('radio', { name: 'Power saver' })).toHaveAttribute('aria-checked', 'true')
    await power.getByRole('radio', { name: 'Power saver' }).click() // already on: nothing sent
    expect(await app.evaluate(() => ((globalThis as Record<string, unknown>).smPower as { sets: string[] }).sets)).toEqual(['power-saver'])

    await page.getByRole('textbox', { name: 'Find a process' }).fill(String(pid))
    const procs = page.getByRole('table', { name: 'Processes' })
    await procs.getByRole('button', { name: 'sleep' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'End process…' }).click()
    await expect(dialog).toContainText('work you haven’t saved may be lost')
    expect(readFileSync(`/proc/${pid}/stat`, 'utf8')).toContain('(sleep)') // reviewing ends nothing
    await dialog.getByRole('button', { name: 'Ask it to close' }).click()
    await expect(dialog.getByRole('status')).toHaveText('sleep has closed.', { timeout: 10_000 })
    if (shots) await page.screenshot({ path: path.join(shots, 'performance-end.png') })
    await dialog.getByRole('button', { name: 'Close' }).last().click()
    const log = await page.evaluate(() => window.simpleManager.activityList())
    expect(log.some((e) => e.action === 'End a process' && e.outcome === 'ok' && e.detail?.includes(`(${pid})`))).toBe(true)
  } finally {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      /* already ended */
    }
    await quit(app)
  }
})

test('startup: read-only on every system; each item says whether turning it off is appropriate', async () => {
  const { app, page } = await launch()
  await nav(page, 'Startup & Services').click()
  const s = await page.evaluate(() => window.simpleManager.startupStatus())
  const seen = JSON.stringify({ unavailable: s.unavailable, apps: s.loginApps.length, user: s.userServices?.length, system: s.systemServices?.length })
  if (process.platform !== 'linux') expect(s.unavailable, seen).not.toBeNull()
  else {
    const apps = page.getByRole('list', { name: 'Login apps' })
    if (s.loginApps.length) await expect(apps.getByRole('listitem')).toHaveCount(s.loginApps.length)
    for (const a of s.loginApps) expect(a.why.length, a.id).toBeGreaterThan(20)
    // Only what can be turned off has a button; the desktop's own parts and unknown items have none
    await expect(page.getByRole('button', { name: 'Turn off…' })).toHaveCount(s.loginApps.filter((a) => a.on && a.verdict === 'can-turn-off').length)
    expect(s.systemServices?.every((u) => u.verdict !== 'can-turn-off'), seen).toBe(true)
    if (s.systemServices?.length) {
      await page.getByRole('button', { name: /^Show all/ }).click()
      await expect(page.getByRole('list', { name: 'System services' }).getByRole('button')).toHaveCount(0)
    }
  }
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  await quit(app)
})

test('startup: a login app of yours turned off after review, then restored (throwaway home)', async () => {
  test.skip(process.platform !== 'linux', 'startup items are read on Linux only')
  const home = tempDir('sm-home-')
  const config = path.join(home, '.config')
  mkdirSync(path.join(config, 'autostart'), { recursive: true })
  const entry = path.join(config, 'autostart', 'sm-test-notes.desktop')
  const text = '[Desktop Entry]\nType=Application\nName=Test notes\nComment=Opens a notes window\nExec=/bin/true\n'
  writeFileSync(entry, text)
  const { app, page } = await launch({ env: { HOME: home, XDG_CONFIG_HOME: config } })
  await nav(page, 'Startup & Services').click()
  const item = page.getByRole('list', { name: 'Login apps' }).getByRole('listitem').filter({ hasText: 'Test notes' })
  await expect(item).toContainText('Your autostart folder', { timeout: 30_000 })
  await item.getByRole('button', { name: 'Turn off…' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Hidden=true')
  expect(readFileSync(entry, 'utf8')).toBe(text) // reviewing changes nothing
  await dialog.getByRole('button', { name: 'Turn off' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toContainText('won’t start at your next sign-in', { timeout: 30_000 })
  expect(readFileSync(entry, 'utf8')).toContain('Hidden=true')
  await expect(item).not.toContainText('starts at sign-in', { timeout: 30_000 })
  await expect(item.getByRole('button')).toHaveCount(0)
  if (shots) await page.screenshot({ path: path.join(shots, 'startup.png') })
  await page.getByRole('button', { name: 'Restore: Turn off a login app: Test notes' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toContainText('Restored', { timeout: 30_000 })
  expect(readFileSync(entry, 'utf8')).toBe(text)
  await quit(app)
})

test('storage: home scanned, a cache deleted and an installer moved to the Trash after review, the Trash emptied (throwaway home)', async () => {
  test.skip(process.platform !== 'linux', 'cleanup suggestions are made on Linux only')
  const home = tempDir('sm-home-')
  const put = (rel: string, mb: number) => {
    mkdirSync(path.dirname(path.join(home, rel)), { recursive: true })
    writeFileSync(path.join(home, rel), Buffer.alloc(mb * 1_000_000, 1))
  }
  put('Documents/thesis.pdf', 3)
  put('.cache/thumbnails/large/a.png', 2)
  put('Downloads/setup.rpm', 4)
  put('Downloads/notes.txt', 1)
  // Left by development tools: a Rust toolchain that isn't the default, and a project's packages. rustup is a stand-in
  const script = (rel: string, body: string, mode = 0o644) => (mkdirSync(path.dirname(path.join(home, rel)), { recursive: true }), writeFileSync(path.join(home, rel), body, { mode }))
  script('.cargo/bin/rustup', '#!/bin/sh\n[ "$1 $2" = "toolchain uninstall" ] && [ -n "$3" ] && rm -r "$HOME/.rustup/toolchains/$3"\n', 0o755)
  script('.rustup/settings.toml', 'default_toolchain = "stable-x86_64"\n')
  put('.rustup/toolchains/stable-x86_64/lib/a', 11)
  put('.rustup/toolchains/nightly-x86_64/lib/a', 11)
  script('web/package.json', '{}')
  script('web/package-lock.json', '{}')
  put('web/node_modules/dep/a.node', 11)
  const old = new Date(Date.now() - 4 * 365 * 86400000)
  utimesSync(path.join(home, 'Documents/thesis.pdf'), old, old)
  mkdirSync(path.join(home, '.config'), { recursive: true })
  writeFileSync(path.join(home, '.config', 'user-dirs.dirs'), 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n')
  const env = { HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'), XDG_CACHE_HOME: path.join(home, '.cache') }
  const { app, page } = await launch({ env })
  await nav(page, 'Storage & Cleanup').click()
  const homeCard = page.getByRole('region', { name: 'What uses the space' })
  await homeCard.getByRole('button', { name: 'Scan' }).click()
  await expect(page.getByRole('img', { name: /What uses the space in/ })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('list', { name: `In ${home}` })).toContainText('Documents/')
  const cleanup = page.getByRole('region', { name: 'Cleanup' })
  await expect(cleanup.getByRole('region', { name: 'Regenerable' })).toContainText('Thumbnails')
  await expect(cleanup.getByRole('region', { name: 'Requires your review' })).toContainText('setup.rpm')
  await expect(cleanup).not.toContainText('thesis.pdf')
  await expect(cleanup.getByRole('region', { name: 'Rust toolchains' })).toContainText('Rust nightly-x86_64')
  await expect(cleanup).not.toContainText('Rust stable')
  await expect(cleanup.getByRole('region', { name: 'Project folders' })).toContainText('Used in the last day.')
  await page.getByRole('button', { name: 'Choose what to remove: Development tools' }).click()
  await expect(cleanup).not.toContainText('notes.txt') // new, not an installer
  const largest = page.getByRole('list', { name: 'Largest files' })
  await expect(largest).toContainText('Downloads/setup.rpm')
  await page.getByLabel('Not changed for').selectOption({ label: 'Not changed for 3 years' })
  await expect(largest.getByRole('listitem')).toHaveText([/Documents\/thesis\.pdf/])
  await page.getByLabel('Larger than').selectOption({ label: 'Over 1 GB' })
  await expect(page.getByText('None of the largest files fits.')).toBeVisible()
  await page.getByLabel('Larger than').selectOption({ label: 'Any size' })
  await page.getByLabel('Not changed for').selectOption({ label: 'Changed any time' })
  // one of the largest files, to the Trash after a review (checked unchanged first)
  await largest.getByRole('button', { name: 'Move Downloads/notes.txt to the Trash' }).click()
  await page.getByRole('dialog', { name: 'Move this file to the Trash?' }).getByRole('button', { name: 'Move to the Trash' }).click()
  await expect(page.getByText('Downloads/notes.txt is in the Trash')).toBeVisible()
  expect(existsSync(path.join(home, 'Downloads/notes.txt'))).toBe(false)
  expect(readdirSync(path.join(home, '.local/share/Trash/files'))).toContain('notes.txt')
  await expect(largest).not.toContainText('notes.txt')
  // another drive, kept apart from the home scan: cleanup still speaks of home
  const show = homeCard.getByLabel('Show')
  if (await show.locator('option[value="/boot"]').count()) {
    await show.selectOption('/boot')
    await expect(homeCard).toContainText('Scan /boot to see')
    await homeCard.getByRole('button', { name: 'Scan' }).click()
    await expect(homeCard.getByRole('navigation', { name: 'Folder' })).toContainText('/boot', { timeout: 60_000 })
    await expect(cleanup.getByRole('region', { name: 'Requires your review' })).toContainText('setup.rpm')
    await show.selectOption('home')
    await expect(page.getByRole('list', { name: `In ${home}` })).toContainText('Documents/')
  }
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
  if (shots) {
    await page.screenshot({ path: path.join(shots, 'storage.png') })
    await page.locator('main').evaluate((m) => m.scrollTo(0, m.scrollHeight))
    await page.screenshot({ path: path.join(shots, 'storage-end.png') })
  }
  // Recommended leaves out what needs your review; Select all takes everything that isn't blocked
  await cleanup.getByRole('button', { name: 'Select recommended' }).click()
  await expect(cleanup.getByRole('checkbox', { name: /Thumbnails/ })).toBeChecked()
  await expect(cleanup.getByRole('checkbox', { name: /setup\.rpm/ })).not.toBeChecked()
  await expect(cleanup.getByRole('checkbox', { name: /^Rust nightly/ })).not.toBeChecked() // used a moment ago
  await cleanup.getByRole('button', { name: 'Clear', exact: true }).click()
  await expect(cleanup.getByRole('checkbox', { name: /Thumbnails/ })).not.toBeChecked()
  await cleanup.getByRole('checkbox', { name: 'Select all: Requires your review' }).check()
  await expect(cleanup.getByRole('checkbox', { name: /setup\.rpm/ })).toBeChecked()
  await cleanup.getByRole('button', { name: 'Clear', exact: true }).click()
  await cleanup.getByRole('button', { name: 'Select all', exact: true }).click()
  await expect(cleanup.getByRole('checkbox', { name: /Thumbnails/ })).toBeChecked()
  await expect(cleanup.getByRole('checkbox', { name: /setup\.rpm/ })).toBeChecked()
  // (Electron itself may leave a shader cache in the throwaway home: move only the two made here)
  await cleanup.getByRole('button', { name: 'Clear', exact: true }).click()
  await cleanup.getByRole('checkbox', { name: /Thumbnails/ }).check()
  await cleanup.getByRole('checkbox', { name: /setup\.rpm/ }).check()
  // What you used in the last week would only be downloaded again: the review says so and can leave it out
  await cleanup.getByRole('checkbox', { name: /^Rust nightly/ }).check()
  await cleanup.getByRole('button', { name: 'Clean up 3…' }).click()
  const note = page.getByRole('note', { name: 'Used in the last week' })
  await expect(note).toContainText('One of these was used in the last week (11 MB).')
  if (shots) await page.screenshot({ path: path.join(shots, 'storage-used-lately.png') })
  await note.getByRole('button', { name: 'Leave it out' }).click()
  await expect(note).toHaveCount(0)
  // A cache is deleted for good (its program makes it again); the installer goes to the Trash
  const dialog = page.getByRole('dialog', { name: 'Clean up 2?' })
  await expect(dialog.getByRole('list', { name: 'Chosen' })).toContainText('setup.rpm')
  await expect(dialog.getByRole('list', { name: 'Chosen' }).getByRole('listitem').filter({ hasText: 'Thumbnails' })).toContainText('deleted')
  expect(existsSync(path.join(home, 'Downloads/setup.rpm'))).toBe(true) // reviewing changes nothing
  await dialog.getByRole('button', { name: 'Clean up' }).click()
  const said = page.getByRole('status').filter({ hasText: 'moved to the Trash' })
  await expect(said).toContainText('1 moved to the Trash', { timeout: 30_000 })
  await expect(said).toContainText('1 deleted for good')
  expect(existsSync(path.join(home, 'Downloads/setup.rpm'))).toBe(false)
  expect(existsSync(path.join(home, '.cache/thumbnails'))).toBe(false)
  expect(readdirSync(path.join(home, '.local/share/Trash/files')).sort()).toEqual(['notes.txt', 'setup.rpm'])
  await expect(page.getByRole('list', { name: 'Cleanup history' })).toContainText('1 of 2 moved to the Trash, 1 of 2 deleted for good')
  // What tools left behind goes for good: the toolchain through rustup itself
  await cleanup.getByRole('checkbox', { name: /^Rust nightly/ }).check()
  await cleanup.getByRole('checkbox', { name: 'Select all: Project folders' }).check()
  await cleanup.getByRole('button', { name: 'Clean up 2…' }).click()
  await page.getByRole('dialog', { name: 'Clean up 2?' }).getByRole('button', { name: 'Clean up' }).click()
  await expect(page.getByRole('status').filter({ hasText: '2 deleted for good' })).toBeVisible({ timeout: 30_000 })
  expect(['.rustup/toolchains/nightly-x86_64', 'web/node_modules', '.rustup/toolchains/stable-x86_64', 'web/package.json'].map((p) => existsSync(path.join(home, p)))).toEqual([false, false, true, true])
  // The Trash: every file checked first, then emptied
  const trash = page.getByRole('region', { name: 'Trash' })
  await expect(trash).toContainText('2 items')
  await trash.getByRole('button', { name: 'Empty the Trash…' }).click()
  const empty = page.getByRole('dialog', { name: 'Empty the Trash?' })
  await expect(empty).toContainText('2 items')
  await empty.getByRole('button', { name: 'Empty the Trash' }).click()
  await expect(trash).toContainText('is empty', { timeout: 30_000 })
  await expect(trash).toContainText('All 2 items deleted')
  expect(readdirSync(path.join(home, '.local/share/Trash/files'))).toEqual([])
  expect(existsSync(path.join(home, 'Documents/thesis.pdf'))).toBe(true)
  // A long list in a small window: the dialog scrolls and its buttons stay in reach
  for (let n = 0; n < 40; n++) put(`Downloads/package-${n}.rpm`, 1)
  await homeCard.getByRole('button', { name: 'Scan again' }).click()
  await expect(cleanup.getByRole('checkbox', { name: /package-39\.rpm/ })).toBeVisible({ timeout: 30_000 })
  await cleanup.getByRole('checkbox', { name: 'Select all: Requires your review' }).check()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 480))
  await cleanup.getByRole('button', { name: /^Move \d+ to the Trash…$/ }).click()
  const long = page.getByRole('dialog', { name: /^Move \d+ to the Trash\?$/ })
  await expect(long.getByRole('button', { name: 'Move to the Trash' })).toBeInViewport()
  await expect(long.getByRole('button', { name: 'Cancel' })).toBeInViewport()
  await long.getByRole('button', { name: 'Cancel' }).click()
  expect(existsSync(path.join(home, 'Downloads/package-0.rpm'))).toBe(true)
  await quit(app)
})

test('privacy: a switch turned off after review, then restored', async () => {
  test.skip(!process.env.SM_PRIVATE_DESKTOP, 'changes GNOME settings: scripts/test-desktop-settings.sh runs it on a private session bus with a throwaway home')
  const gs = (...a: string[]) => execFileSync('gsettings', a, { encoding: 'utf8' }).trim()
  gs('set', 'org.gnome.desktop.privacy', 'disable-camera', 'false')
  const { app, page } = await launch()
  await nav(page, 'Privacy').click()
  const card = page.getByRole('region', { name: 'Camera, microphone and location' })
  await card.getByRole('listitem').filter({ hasText: 'Camera' }).getByRole('button', { name: 'Turn off…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Turn off the camera for apps' })
  await expect(dialog).toContainText('Programs that open the camera directly')
  await expect(dialog).toContainText('Not needed: this is your own setting.')
  expect(gs('get', 'org.gnome.desktop.privacy', 'disable-camera')).toBe('false') // reviewing changes nothing
  await dialog.getByRole('button', { name: 'Turn off' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Done: Turn off the camera for apps.')
  expect(gs('get', 'org.gnome.desktop.privacy', 'disable-camera')).toBe('true')
  await expect(card.getByRole('listitem').filter({ hasText: 'Camera' })).toContainText('Off')
  await page.getByRole('list', { name: 'Changes made here' }).getByRole('button', { name: 'Restore: Turn off the camera for apps' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Restored what “Turn off the camera for apps” changed.')
  expect(gs('get', 'org.gnome.desktop.privacy', 'disable-camera')).toBe('false')
  await quit(app)
})

test('firewall: the shield in the top bar, turned on and off, other extensions kept', async () => {
  test.skip(!process.env.SM_PRIVATE_DESKTOP, 'changes GNOME settings: scripts/test-desktop-settings.sh runs it on a private session bus with a throwaway home')
  const gs = (...a: string[]) => execFileSync('gsettings', a, { encoding: 'utf8' }).trim()
  gs('set', 'org.gnome.shell', 'enabled-extensions', "['other@example.org']")
  gs('set', 'org.gnome.shell', 'disabled-extensions', "['simple-manager@fleetwoodjohnr.github.io']")
  const { app, page } = await launch()
  await nav(page, 'Firewall').click()
  const shield = page.getByRole('switch', { name: 'Shield in the top bar' })
  await expect(shield).not.toBeChecked({ timeout: 60_000 })
  await shield.click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('The shield is on.')
  expect(gs('get', 'org.gnome.shell', 'enabled-extensions')).toBe("['other@example.org', 'simple-manager@fleetwoodjohnr.github.io']")
  expect(gs('get', 'org.gnome.shell', 'disabled-extensions')).toBe('@as []')
  await expect(shield).toBeChecked({ timeout: 60_000 })
  // no GNOME Shell on this bus: as right after installing, before logging in again
  await expect(page.getByRole('region', { name: 'Status' })).toContainText('It appears after you log out and back in.')
  await shield.click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('The shield is off.')
  expect(gs('get', 'org.gnome.shell', 'enabled-extensions')).toBe("['other@example.org']")
  await expect(shield).not.toBeChecked({ timeout: 60_000 })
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
  expect(r.notChecked.some((c) => c.startsWith('known vulnerable software that has no update waiting')), seen).toBe(true)
  if (process.platform === 'linux') {
    const info = await page.evaluate(() => window.simpleManager.systemInfo())
    if (info.firewall.backend === 'firewalld' && info.firewall.running) expect(r.checked).toContain('firewall zones, open services and SSH (Fedora Firewall GUI’s rules)')
    // this machine's real disks, through /proc and /sys
    expect([...r.checked, ...r.notChecked].some((c) => c.startsWith('disk encryption')) || r.findings.some((f) => f.key.startsWith('disk-unencrypted'))).toBe(true)
    // every drive, read with lsblk: each partition is shown with how it's protected
    if (r.drives?.length) {
      const card = page.getByRole('region', { name: 'Encryption' })
      for (const d of r.drives) await expect(card.getByRole('list', { name: `Drive ${d.name}` }).getByRole('listitem')).toHaveCount(d.partitions.length)
    }
  } else expect(r.drives, seen).toBeNull()
  // antivirus and the system's own protections, read with each system's tools
  const all = [...r.checked, ...r.notChecked]
  if (process.platform === 'win32') {
    expect(r.notChecked, seen).toContain('BitLocker')
    expect(all.some((c) => /^(Microsoft Defender|antivirus: )/.test(c)), seen).toBe(true)
  }
  if (process.platform === 'darwin') {
    expect(r.notChecked, seen).toContain('FileVault')
    for (const what of ['Gatekeeper (', 'System Integrity Protection (', 'XProtect (']) expect(r.checked.some((c) => c.startsWith(what)), `${what} ${seen}`).toBe(true)
  }
  if (process.platform === 'linux') expect(all.some((c) => /^(ClamAV|files for malware)/.test(c)), seen).toBe(true)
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

test('security center: updates waiting checked against a downloaded copy of CISA’s list (no download here)', async () => {
  const userData = tempDir('sm-profile-')
  mkdirSync(userData, { recursive: true })
  writeFileSync(path.join(userData, 'kev.json'), JSON.stringify({ version: '2026.12.11', released: '2026-12-11T20:18:40.565Z', fetchedAt: Date.now(), entries: { 'CVE-2026-53655': { name: 'node-tar File Smuggling', added: '2026-12-10' } } }))
  const { app, page } = await launch({ userData })
  await nav(page, 'Security Center').click()
  await expect(page.getByRole('region', { name: 'What was checked' })).toBeVisible({ timeout: 60_000 })
  const r = await page.evaluate(() => window.simpleManager.securityReport())
  const info = await page.evaluate(() => window.simpleManager.systemInfo())
  const seen = JSON.stringify({ exploited: r.exploited, checked: r.checked, problems: r.problems })
  if (info.packageManagers.some((t) => t.id === 'dnf5')) {
    expect(r.exploited, seen).toEqual({ catalog: { version: '2026.12.11', released: '2026-12-11T20:18:40.565Z', fetchedAt: expect.any(Number) } })
    // this machine's real dnf5 lists, read from its cache: checked, or why not
    expect(r.checked.some((c) => c.startsWith('Updates waiting against CISA’s list of exploited vulnerabilities (Dec 11, 2026)')) || r.problems.some((p) => p.includes('dnf5')), seen).toBe(true)
    const card = page.getByRole('region', { name: 'Vulnerabilities attackers are using' })
    await expect(card).toContainText('version 2026.12.11')
    await expect(card.getByRole('button', { name: 'Download it again' })).toBeVisible()
  } else {
    expect(r.exploited, seen).toBeNull()
    await expect(page.getByRole('region', { name: 'Vulnerabilities attackers are using' })).toHaveCount(0)
  }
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
    for (const c of ['security:report', 'security:fix', 'changes:keep', 'changes:undo']) ipcMain.removeHandler(c)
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
    ipcMain.handle('changes:keep', (_e, id) => void (g.sm.calls.push(`keep ${id}`), (g.sm.change!.revertAt = null)))
    ipcMain.handle('changes:undo', (_e, id) => (g.sm.calls.push(`undo ${id}`), (g.sm.change = null), { ok: true, value: null }))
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

test('security center: Fedora Firewall GUI’s settings taken over, then a level changed and restored (stand-in handlers: /etc is never touched)', async () => {
  const { app, page } = await launch()
  // Real ones: scripts/test-hardening-container.sh (the helper) and tests/unit/hardening.test.ts
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { sm: { calls: string[]; h: Record<string, unknown>; change: Record<string, unknown> | null } }
    const levels = { dns: 'balanced', localNames: true, crypto: 'balanced', sshPasswordsOff: false, sshNote: 'No SSH key is set up here, so password logins stay on.', previousPolicy: 'DEFAULT' }
    g.sm = { calls: [], change: null, h: { own: null, firewallGui: levels, firewallGuiInstalled: false, policy: 'DEFAULT:NO-SHA1', unavailable: null, changes: [] } }
    for (const c of ['security:report', 'hardening:status', 'hardening:adopt', 'hardening:set', 'changes:undo']) ipcMain.removeHandler(c)
    ipcMain.handle('security:report', () => ({ findings: [], checked: ['firewall zones'], notChecked: [], problems: [], changes: g.sm.change ? [g.sm.change] : [], drives: null, exploited: null, checkedAt: Date.now() }))
    ipcMain.handle('hardening:status', () => g.sm.h)
    ipcMain.handle('hardening:adopt', () => {
      g.sm.calls.push('adopt')
      g.sm.h = { ...g.sm.h, own: { ...levels, adopted: true }, firewallGui: null }
      return { ok: true, value: null }
    })
    ipcMain.handle('hardening:set', (_e, c) => {
      g.sm.calls.push(`${c.what} ${c.level ?? c.on}`)
      g.sm.change = { id: 'h1', key: 'hardening:dns-level', title: 'System hardening', label: c.what === 'dns' ? 'DNS protection: Strict' : 'Encryption and SSH: Off', at: Date.now(), revertAt: c.level === 'strict' ? Date.now() + 60_000 : null, note: c.what === 'crypto' ? 'Programs pick up a crypto policy when they start: restart when convenient.' : undefined }
      return { ok: true, value: g.sm.change }
    })
    ipcMain.handle('changes:undo', (_e, id) => (g.sm.calls.push(`undo ${id}`), (g.sm.change = null), { ok: true, value: null }))
  })
  const calls = () => app.evaluate(() => (globalThis as unknown as { sm: { calls: string[] } }).sm.calls)
  await nav(page, 'Security Center').click()
  const card = page.getByText('Fedora Firewall GUI set these.')
  await expect(card).toBeVisible()
  await expect(page.getByRole('radiogroup', { name: 'DNS protection' })).toHaveCount(0) // not changeable until taken over
  await page.getByRole('button', { name: 'Take them over…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Take over Fedora Firewall GUI’s settings' })
  await expect(dialog).toContainText('Nothing in effect. DNS protection stays Balanced with local network names on, and encryption and SSH stay Balanced.')
  await expect(dialog).toContainText('“Off” puts back the crypto policy from before Fedora Firewall GUI (DEFAULT)')
  const r = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(r.violations.map((v) => `${v.id} — ${v.help}`)).toEqual([])
  expect(await calls()).toEqual([])
  await dialog.getByRole('button', { name: 'Take over' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Done: Simple Manager has Fedora Firewall GUI’s settings now, unchanged. Its files were removed.')
  await expect(page.getByText('Taken over from Fedora Firewall GUI.')).toBeVisible()
  if (shots) {
    await page.getByText('Taken over from Fedora Firewall GUI.').scrollIntoViewIfNeeded()
    await page.screenshot({ path: path.join(shots, 'hardening.png') })
  }
  const dns = page.getByRole('radiogroup', { name: 'DNS protection' })
  await expect(dns.getByRole('radio', { name: 'Balanced' })).toHaveAttribute('aria-checked', 'true')
  await dns.getByRole('radio', { name: 'Balanced' }).click() // already so: nothing to review
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await dns.getByRole('radio', { name: 'Strict' }).click()
  const strict = page.getByRole('dialog', { name: 'DNS protection: Strict' })
  await expect(strict).toContainText('It also reverts by itself after 60 seconds unless you keep it')
  await strict.getByRole('button', { name: 'Change' }).click()
  const banner = page.getByRole('group', { name: 'Keep this change?' })
  await expect(banner).toContainText('DNS protection: Strict is done.')
  await banner.getByRole('button', { name: 'Undo now' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Undone: DNS protection: Strict.')
  await page.getByRole('radiogroup', { name: 'Encryption and SSH' }).getByRole('radio', { name: 'Off' }).click()
  await page.getByRole('dialog', { name: 'Encryption and SSH: Off' }).getByRole('button', { name: 'Change' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Done: Encryption and SSH: Off. Programs pick up a crypto policy when they start: restart when convenient.')
  expect(await calls()).toEqual(['adopt', 'dns strict', 'undo h1', 'crypto off'])
  await quit(app)
})

test('firewall: stop allowing a service, allow a port, panic mode, each reviewed first (stand-in handlers: the firewall is never touched)', async () => {
  const { app, page } = await launch()
  // Main's handlers replaced, test-only: the real ones are covered by scripts/test-firewall-container.sh and the unit tests
  await app.evaluate(({ ipcMain }) => {
    type Change = { id: string; key: string; title: string; label: string; at: number; revertAt: number | null }
    const g = globalThis as unknown as { sm: { calls: string[]; changes: Change[]; panic: boolean; services: string[]; ports: string[]; zone: string } }
    g.sm = { calls: [], changes: [], panic: false, services: ['ssh', 'mdns'], ports: [], zone: '' }
    const svc = (label: string, ports: string[], common = true) => ({ label, summary: `${label} summary`, risk: 'medium', ports, advice: `${label} advice`, common })
    const page = () => ({
      details: {
        ok: true,
        value: {
          defaultZone: 'public',
          panicMode: g.sm.panic,
          logDenied: 'off',
          connections: [{ name: 'Home Wi-Fi', type: '802-11-wireless', device: 'wlp3s0', uuid: '1733dc8a-d35e-4fd6-95e4-c5d9a8c36348', zone: g.sm.zone }],
          services: { ssh: svc('SSH', ['22/tcp']), mdns: svc('mDNS', ['5353/udp']), 'samba-client': svc('Samba client', ['137/udp', '138/udp']), rdp: svc('Remote Desktop', ['3389/tcp'], false) },
          portNames: { '8443/tcp': 'HTTPS alt' },
          otherZones: { home: { interfaces: [], sources: [], target: 'default', services: ['samba-client', 'ssh'], ports: [], protocols: [], sourcePorts: [], forwardPorts: [], richRules: 0, description: 'For use in home areas.', trust: 'Trusting' } },
          zones: { public: { interfaces: ['wlp3s0'], sources: [], target: 'default', services: [...g.sm.services], ports: [...g.sm.ports], protocols: [], sourcePorts: [], forwardPorts: [], richRules: 0, description: 'For use in public areas.', trust: 'Low trust' } }
        }
      },
      listening: { ok: true, value: g.sm.services.includes('ssh') ? [{ proto: 'tcp', address: '*', port: 22, program: 'sshd', reach: 'open', why: 'Other computers can connect: zone “public” allows SSH.' }] : [] },
      events: null,
      changes: g.sm.changes,
      unavailable: null,
      allServices: [{ name: 'http', label: 'Web server (HTTP)' }, { name: 'ssh', label: 'SSH' }, { name: 'mdns', label: 'mDNS' }, { name: 'samba-client', label: 'Samba client' }, { name: 'rdp', label: 'Remote Desktop' }]
    })
    for (const c of ['firewall:page', 'firewall:change', 'firewall:panic', 'firewall:networkZone', 'firewall:defaultZone', 'changes:keep', 'changes:undo']) ipcMain.removeHandler(c)
    ipcMain.handle('firewall:defaultZone', (_e, z: string) => (g.sm.calls.push(`default ${z}`), { ok: true, value: { id: 'z', key: 'default-zone', title: 'Default zone', label: `Make “${z}” the default zone`, at: Date.now(), revertAt: null } }))
    ipcMain.handle('firewall:networkZone', (_e, c: { uuid: string; zone: string }) => {
      g.sm.calls.push(`network ${c.zone}`)
      const change = { id: 'n', key: `network:${c.uuid}`, title: 'Home Wi-Fi (wlp3s0)', label: `Put “Home Wi-Fi” in zone “${c.zone}”`, at: Date.now(), revertAt: Date.now() + 60_000 }
      g.sm.zone = c.zone
      g.sm.changes.unshift(change)
      return { ok: true, value: change }
    })
    ipcMain.handle('firewall:page', () => page())
    ipcMain.handle('firewall:change', (_e, c: { zone: string; op: string; service?: string; port?: string }) => {
      g.sm.calls.push(`${c.op} ${c.zone} ${c.service ?? c.port}`)
      const list = c.service ? g.sm.services : g.sm.ports
      const item = (c.service ?? c.port)!
      if (c.op === 'add') list.push(item)
      else list.splice(list.indexOf(item), 1)
      const change = { id: `c${g.sm.calls.length}`, key: item, title: `Zone “${c.zone}”`, label: `${c.op === 'add' ? 'Allow' : 'Stop allowing'} ${c.service ? `service “${item}”` : `port ${item}`} in “${c.zone}”`, at: Date.now(), revertAt: c.op === 'remove' ? Date.now() + 60_000 : null }
      g.sm.changes.unshift(change)
      return { ok: true, value: change }
    })
    ipcMain.handle('firewall:panic', (_e, on: boolean) => {
      g.sm.calls.push(`panic ${on}`)
      g.sm.panic = on
      if (!on) return (g.sm.changes = g.sm.changes.filter((c) => c.key !== 'panic')), { ok: true, value: null }
      const change = { id: 'p', key: 'panic', title: 'All network traffic blocked', label: 'Turn on panic mode', at: Date.now(), revertAt: Date.now() + 60_000 }
      g.sm.changes.unshift(change)
      return { ok: true, value: change }
    })
    ipcMain.handle('changes:keep', (_e, id) => void (g.sm.calls.push(`keep ${id}`), g.sm.changes.forEach((c) => c.id === id && (c.revertAt = null))))
    ipcMain.handle('changes:undo', (_e, id) => (g.sm.calls.push(`undo ${id}`), id === 'n' && (g.sm.zone = ''), (g.sm.changes = g.sm.changes.filter((c) => c.id !== id)), { ok: true, value: null }))
  })
  const calls = () => app.evaluate(() => (globalThis as unknown as { sm: { calls: string[] } }).sm.calls)
  const axe = async (what: string) => {
    const r = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
    expect(r.violations.map((v) => `${what}: ${v.id} — ${v.help}`)).toEqual([])
  }
  await nav(page, 'Firewall').click()
  const zone = page.getByRole('region', { name: 'Zone “public”' })

  // Plain words: what each thing is, its risk, whether something here uses it; services that are off are offered
  const ssh = zone.getByRole('listitem').filter({ has: page.getByRole('switch', { name: 'Allow SSH in “public”' }) })
  await expect(ssh).toContainText('SSH summary')
  await expect(ssh).toContainText('Medium risk')
  await expect(ssh).toContainText('In use now by sshd.')
  await expect(zone.getByRole('switch', { name: 'Allow Samba client in “public”' })).not.toBeChecked()
  await expect(zone.getByRole('switch', { name: 'Allow Remote Desktop in “public”' })).toHaveCount(0) // not a common one
  await zone.getByLabel('Search services').fill('remote desktop')
  await expect(zone.getByRole('switch', { name: 'Allow Remote Desktop in “public”' })).toBeVisible()
  await zone.getByLabel('Search services').fill('')
  if (shots) await page.screenshot({ path: path.join(shots, 'firewall-zones.png'), fullPage: true })
  await axe('zone editor')

  // Stopping: reviewed, names what it cuts, counts down, kept
  await zone.getByRole('switch', { name: 'Allow SSH in “public”' }).click()
  let dialog = page.getByRole('dialog', { name: 'Stop allowing SSH in “public”' })
  await expect(dialog).toContainText('Other computers reach sshd (22/tcp) this way now.')
  await expect(dialog).toContainText('It reverts by itself after 60 seconds unless you keep it')
  await expect(dialog).toContainText('Needs administrator rights')
  await axe('stop allowing')
  expect(await calls()).toEqual([]) // reviewing changes nothing
  await dialog.getByRole('button', { name: 'Stop allowing' }).click()
  const banner = page.getByRole('group', { name: 'Keep this change?' })
  await expect(banner).toContainText(/Stop allowing service “ssh” in “public” is done\. It reverts by itself in (59|60) s/)
  await expect(zone.getByRole('switch', { name: 'Allow SSH in “public”' })).not.toBeChecked()

  // Turning one on: the review says what it is
  await zone.getByRole('switch', { name: 'Allow Samba client in “public”' }).click()
  dialog = page.getByRole('dialog', { name: 'Allow Samba client in “public”' })
  await expect(dialog).toContainText('Samba client advice')
  await dialog.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(zone.getByRole('switch', { name: 'Allow Samba client in “public”' })).toBeChecked()
  await banner.getByRole('button', { name: 'Keep' }).click()
  await expect(banner).toHaveCount(0)

  // Allowing: a port, checked as it's typed, then restored
  await zone.getByRole('button', { name: 'Open a port…' }).click()
  dialog = page.getByRole('dialog', { name: 'Open a port in “public”' })
  const allow = dialog.getByRole('button', { name: 'Allow', exact: true })
  await expect(allow).toBeDisabled()
  await dialog.getByLabel('Port or range').fill('70000')
  await expect(dialog).toContainText('A number from 1 to 65535')
  await expect(allow).toBeDisabled()
  await dialog.getByLabel('Port or range').fill('8443')
  await axe('allow')
  await allow.click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Done: Allow port 8443/tcp in “public”.')
  await expect(zone).toContainText('Port 8443 (TCP) · HTTPS alt')
  await expect(banner).toHaveCount(0) // allowing doesn't count down
  await page.getByRole('button', { name: 'Restore: Allow port 8443/tcp in “public”' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Restored what “Allow port 8443/tcp in “public”” changed.')

  // Panic mode: reviewed, on, then off
  await page.getByRole('button', { name: 'Block all traffic…' }).click()
  dialog = page.getByRole('dialog', { name: 'Block all network traffic' })
  await expect(dialog).toContainText('It turns itself off after 60 seconds unless you keep it')
  await dialog.getByRole('button', { name: 'Block all traffic' }).click()
  await expect(page.getByRole('region', { name: 'Status' })).toContainText('On: all traffic blocked')
  await expect(banner).toContainText('Turn on panic mode is done.')
  if (shots) await page.screenshot({ path: path.join(shots, 'firewall-changes.png') })
  await page.getByRole('button', { name: 'Turn off' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Panic mode is off: network traffic flows again.')
  await expect(banner).toHaveCount(0)

  // A network to another zone: what each lets in, side by side; then undone
  const nets = page.getByRole('region', { name: 'Networks' })
  await expect(nets).toContainText('The default zone (“public”)')
  await nets.getByRole('button', { name: 'Change zone of “Home Wi-Fi”…' }).click()
  dialog = page.getByRole('dialog', { name: 'Change the zone of “Home Wi-Fi”' })
  await expect(dialog.getByRole('button', { name: 'Change zone' })).toBeDisabled()
  await expect(dialog).toContainText('“public”: mDNS')
  await dialog.getByLabel('Zone').selectOption('home')
  await expect(dialog).toContainText('“home”: Samba client, SSH')
  await expect(dialog).toContainText('It goes back by itself after 60 seconds unless you keep it')
  await axe('network zone')
  await dialog.getByRole('button', { name: 'Change zone' }).click()
  await expect(banner).toContainText(/Put “Home Wi-Fi” in zone “home” is done\. It reverts by itself in (59|60) s/)
  await expect(nets).toContainText('Zone “home”')
  await banner.getByRole('button', { name: 'Undo now' }).click()
  await expect(nets).toContainText('The default zone (“public”)')
  // A zone no network uses is shown, and can be changed too
  await page.getByLabel('Firewall profile (zone)').selectOption('home')
  await expect(page.getByRole('region', { name: 'Zone “home”' }).getByRole('switch', { name: 'Allow SSH in “home”' })).toBeChecked()
  // The default zone: reviewed, then changed
  await page.getByRole('button', { name: 'Change the default zone…' }).click()
  dialog = page.getByRole('dialog', { name: 'Change the default zone' })
  await expect(dialog.getByRole('button', { name: 'Make default' })).toBeDisabled()
  await dialog.getByLabel('Zone').selectOption('home')
  await expect(dialog).toContainText('“home”: Samba client, SSH')
  await axe('default zone')
  await dialog.getByRole('button', { name: 'Make default' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Done: Make “home” the default zone.')
  expect(await calls()).toEqual(['remove public ssh', 'add public samba-client', 'keep c1', 'add public 8443/tcp', 'undo c4', 'panic true', 'panic false', 'network home', 'undo n', 'default home'])
  await quit(app)
})

test('backup & recovery: what is set up and how old, read on this system (read-only), and the undo list', async () => {
  const { app, page } = await launch()
  await nav(page, 'Backup & Recovery').click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Backup & Recovery')
  await expect(page.getByRole('region', { name: 'Protection' })).toBeVisible({ timeout: 60_000 })
  await expect(page.getByRole('region', { name: 'Not checked' })).toContainText('Whether a backup can actually be restored')
  await expect(page.getByRole('region', { name: 'Changes made here' })).toBeVisible()
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id} — ${v.help}`)).toEqual([])
  await quit(app)
})

test('system checkup: Fix recommended turns on your own screen lock after review, and it can be restored (private session)', async () => {
  test.skip(!process.env.SM_PRIVATE_DESKTOP, 'changes GNOME settings: scripts/test-desktop-settings.sh runs it on a private session bus with a throwaway home')
  const gs = (...a: string[]) => execFileSync('gsettings', a, { encoding: 'utf8' }).trim()
  gs('set', 'org.gnome.desktop.screensaver', 'lock-enabled', 'false')
  gs('set', 'org.gnome.desktop.session', 'idle-delay', '300')
  const { app, page } = await launch()
  await nav(page, 'System Checkup').click()
  const item = page.getByRole('list', { name: 'Recommendations' }).getByRole('listitem').filter({ hasText: 'screen' }).first()
  await expect(item).toBeVisible({ timeout: 120_000 })
  await expect(item.getByRole('checkbox')).toBeChecked()
  await page.getByRole('button', { name: /^Fix recommended/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Fix recommended' })
  await expect(dialog).toContainText('Turn on screen lock')
  expect(gs('get', 'org.gnome.desktop.screensaver', 'lock-enabled')).toBe('false') // reviewing changes nothing
  await dialog.getByRole('button', { name: 'Make these changes' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toContainText('Turn on screen lock: done.', { timeout: 120_000 })
  expect(gs('get', 'org.gnome.desktop.screensaver', 'lock-enabled')).toBe('true')
  await nav(page, 'Backup & Recovery').click()
  const changes = page.getByRole('list', { name: 'Changes made here' })
  await changes.getByRole('button', { name: 'Restore: Turn on screen lock' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toContainText('Restored')
  expect(gs('get', 'org.gnome.desktop.screensaver', 'lock-enabled')).toBe('false')
  await quit(app)
})

test('system checkup: a list from every part, Fix recommended reviewed first, then done (stand-in handlers: nothing on this computer changes)', async () => {
  const { app, page } = await launch()
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { sm: { fixed: string[][]; done: boolean } }
    g.sm = { fixed: [], done: false }
    const fix = { key: 'screen-lock-off', label: 'Turn on screen lock', does: 'Turns on GNOME’s automatic screen lock.', admin: false, unavailable: null, timed: false }
    const open = { key: 'wide-open:public', label: 'Close ports 1025–65535', does: 'Removes the ranges.', admin: true, unavailable: null, timed: true }
    const items = [
      { id: 'security:wide-open:public', area: 'security', severity: 'high', title: 'Ports 1025–65535 are open in “public”', detail: 'Close them.', goto: { section: 'security', label: 'Open the Security Center' }, fix: open },
      { id: 'storage:/', area: 'storage', severity: 'medium', title: '/ is nearly full', detail: '2.0 GB free (4%).', goto: { section: 'storage', label: 'Open Storage & Cleanup' }, fix: null },
      { id: 'security:screen-lock-off', area: 'security', severity: 'low', title: 'The screen never locks by itself', detail: 'Turn it on.', goto: { section: 'security', label: 'Open the Security Center' }, fix }
    ]
    for (const c of ['checkup:run', 'checkup:fix']) ipcMain.removeHandler(c)
    ipcMain.handle('checkup:run', () => ({ items: g.sm.done ? items.slice(0, 2) : items, checked: ['Security', 'Disk space'], couldNot: ['Services: took too long'], at: Date.now() }))
    ipcMain.handle('checkup:fix', (_e, keys: string[]) => {
      g.sm.fixed.push(keys)
      g.sm.done = true
      return keys.map((key) => ({ key, label: 'Turn on screen lock', ok: true, message: 'Turn on screen lock: done. It is listed under Backup & Recovery, where it can be undone.' }))
    })
  })
  await nav(page, 'System Checkup').click()
  const list = page.getByRole('list', { name: 'Recommendations' })
  await expect(list.getByRole('listitem')).toHaveText([/Ports 1025–65535 are open/, /\/ is nearly full/, /The screen never locks/])
  await expect(page.getByRole('region', { name: 'What was checked' })).toContainText('Services: took too long')
  // The one that reverts by itself is not in the bundle
  await expect(list.getByRole('checkbox')).toHaveCount(1)
  await expect(list.getByText('reverts by itself unless you keep it')).toBeVisible()
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id} — ${v.help}`)).toEqual([])
  await page.getByRole('button', { name: 'Fix recommended (1)' }).click()
  const dialog = page.getByRole('dialog', { name: 'Fix recommended' })
  await expect(dialog).toContainText('Turns on GNOME’s automatic screen lock.')
  expect(await app.evaluate(() => (globalThis as unknown as { sm: { fixed: string[][] } }).sm.fixed)).toEqual([]) // reviewing changes nothing
  await dialog.getByRole('button', { name: 'Make these changes' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toContainText('Turn on screen lock: done.')
  expect(await app.evaluate(() => (globalThis as unknown as { sm: { fixed: string[][] } }).sm.fixed)).toEqual([['screen-lock-off']])
  await expect(list.getByRole('listitem')).toHaveCount(2)
  await expect(page.getByRole('button', { name: /^Fix recommended/ })).toHaveCount(0)
  await quit(app)
})

test('system checkup: a restore point before a system fix; when it can’t be made nothing changes (stand-in handlers)', async () => {
  const { app, page } = await launch()
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { sm: { log: string[] } }
    g.sm = { log: [] }
    const fix = { key: 'dns-level', label: 'Protect name lookups', does: 'Turns on DNS over TLS where the server offers it.', admin: true, unavailable: null, timed: false }
    const items = [{ id: 'security:dns-level', area: 'security', severity: 'medium', title: 'Name lookups aren’t protected', detail: 'Turn it on.', goto: { section: 'security', label: 'Open the Security Center' }, fix }]
    for (const c of ['checkup:run', 'checkup:fix', 'backup:restore-points-unavailable', 'backup:make-restore-point']) ipcMain.removeHandler(c)
    ipcMain.handle('checkup:run', () => ({ items, checked: ['Security'], couldNot: [], at: Date.now() }))
    ipcMain.handle('checkup:fix', (_e, keys: string[]) => (g.sm.log.push(`fix ${keys.join(',')}`), keys.map((key) => ({ key, label: 'Protect name lookups', ok: true, message: 'Protect name lookups: done.' }))))
    ipcMain.handle('backup:restore-points-unavailable', () => null)
    ipcMain.handle('backup:make-restore-point', () => {
      g.sm.log.push('point')
      return g.sm.log.length === 1 ? { ok: false, message: 'snapper said no' } : { ok: true, value: 5 }
    })
  })
  const log = () => app.evaluate(() => (globalThis as unknown as { sm: { log: string[] } }).sm.log)
  await nav(page, 'System Checkup').click()
  const list = page.getByRole('list', { name: 'Recommendations' })
  await list.getByRole('checkbox').check() // a system change is never ticked for you
  await page.getByRole('button', { name: 'Fix recommended (1)' }).click()
  const dialog = page.getByRole('dialog', { name: 'Fix recommended' })
  await expect(dialog.getByRole('switch', { name: 'Make a restore point first' })).toBeChecked()
  await dialog.getByRole('button', { name: 'Make these changes' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toContainText('No restore point was made, so nothing was changed: snapper said no')
  expect(await log()).toEqual(['point'])
  await list.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Fix recommended (1)' }).click()
  await dialog.getByRole('button', { name: 'Make these changes' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toContainText('Protect name lookups: done.')
  expect(await log()).toEqual(['point', 'point', 'fix dns-level'])
  await quit(app)
})

test('troubleshooting: the problems listed, a read-only check run on this system, steps and a plain verdict (no internet check: it reaches outside)', async () => {
  const { app, page } = await launch()
  await nav(page, 'Troubleshooting').click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Troubleshooting')
  const list = page.getByRole('list', { name: 'Problems' })
  await expect(list.getByRole('listitem')).toHaveCount(9)
  await expect(list.getByRole('listitem').filter({ hasText: 'No internet' })).toContainText('Reaches outside')
  await page.getByRole('button', { name: 'Check: Overheating' }).click()
  const found = page.getByRole('status', { name: 'What was found' })
  await expect(found).toBeVisible({ timeout: 60_000 })
  expect((await found.innerText()).length).toBeGreaterThan(20)
  await expect(list.getByRole('listitem').filter({ hasText: 'Websites won’t load by name' })).toContainText('Reaches outside')
  if (process.platform === 'linux') {
    await page.getByRole('button', { name: 'Check: No sound' }).click()
    await expect(page.getByRole('list', { name: 'Steps' })).toContainText('The sound system is running', { timeout: 30_000 })
    // The newer read-only flows on this system (systemd, coredumpctl, the drives)
    await page.getByRole('button', { name: 'Check: Something failed to start' }).click()
    await expect(page.getByRole('list', { name: 'Steps' })).toContainText('System services', { timeout: 30_000 })
    await page.getByRole('button', { name: 'Check: Running out of space' }).click()
    await expect(page.getByRole('list', { name: 'Steps' })).toContainText('Caches and leftovers that can go', { timeout: 30_000 })
  } else {
    // PipeWire and systemd are Linux only: said so, never a check that looks as if it ran
    await page.getByRole('button', { name: 'Check: Something failed to start' }).click()
    await expect(found).toContainText('Linux only', { timeout: 30_000 })
  }
  await page.getByRole('button', { name: 'Check: An app keeps crashing' }).click()
  await expect(found).toBeVisible({ timeout: 30_000 })
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id} — ${v.help}`)).toEqual([])
  await quit(app)
})

test('troubleshooting: a one-step fix offered in place, done, and the check run again (stand-in handlers)', async () => {
  const { app, page } = await launch()
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { sm: { fixes: string[] } }
    g.sm = { fixes: [] }
    for (const c of ['troubleshoot:run', 'troubleshoot:fix']) ipcMain.removeHandler(c)
    ipcMain.handle('troubleshoot:run', () => ({
      flow: 'sound',
      steps: [{ title: 'The chosen output', state: g.sm.fixes.length ? 'ok' : 'problem', detail: g.sm.fixes.length ? '45%' : 'Muted' }],
      verdict: g.sm.fixes.length
        ? { state: 'fine', title: 'The sound settings look fine', text: 'The output isn’t muted and the volume is 45%.' }
        : { state: 'found', title: 'The output is muted', text: 'Sound is turned off (muted) on the chosen output.', fix: { id: 'unmute', label: 'Unmute' } }
    }))
    ipcMain.handle('troubleshoot:fix', (_e, id: string) => (g.sm.fixes.push(id), { ok: true, message: 'Unmuted the sound output.' }))
  })
  await nav(page, 'Troubleshooting').click()
  await page.getByRole('button', { name: 'Check: No sound' }).click()
  const found = page.getByRole('status', { name: 'What was found' })
  await expect(found).toContainText('The output is muted')
  await found.getByRole('button', { name: 'Unmute' }).click()
  await expect(page.getByRole('status', { name: 'Fix' })).toHaveText('Unmuted the sound output. Checked again below.')
  await expect(found).toContainText('The sound settings look fine')
  await expect(found.getByRole('button')).toHaveCount(0)
  expect(await app.evaluate(() => (globalThis as unknown as { sm: { fixes: string[] } }).sm.fixes)).toEqual(['unmute'])
  await quit(app)
})

test('automation: the checks listed with their schedule off, run now from the page, the answer and last run shown (a development build schedules nothing)', async () => {
  const { app, page } = await launch()
  await app.evaluate(({ ipcMain }) => {
    // The private session bus has no user systemd. Keep this UI fixture independent of the host.
    ipcMain.removeHandler('automation:status')
    ipcMain.handle('automation:status', () => ({
      unavailable: 'This is a development build, so there is no installed program for a timer to start.',
      tasks: ['System Checkup', 'Look for updates', 'Quick malware scan'].map((title, i) => ({
        title, id: ['checkup', 'updates', 'malware'][i], schedule: null, last: null,
        explains: i === 2 ? 'AC power only' : '', unavailable: i === 2 ? 'No ClamAV' : null
      }))
    }))
    ipcMain.removeHandler('automation:run')
    ipcMain.handle('automation:run', () => ({ ok: true, summary: 'Nothing needs attention' }))
  })
  await nav(page, 'Automation').click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Automation')
  await expect(page.getByRole('region', { name: 'System Checkup' })).toContainText('Never run yet')
  await expect(page.getByRole('region', { name: 'Look for updates' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Quick malware scan' })).toContainText('AC power only')
  await expect(page.getByRole('button', {name: 'Run now: Quick malware scan'})).toBeDisabled()
  await expect(page.getByText('Off', {exact: true})).toHaveCount(3)
  await expect(page.getByText('development build, so there is no installed program')).toBeVisible()
  await page.getByRole('button', { name: 'Run now: System Checkup' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('System Checkup: Nothing needs attention.')
  await expect(page.getByRole('radio', { name: 'Every day' })).toHaveCount(0)
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id} — ${v.help}`)).toEqual([])
  await quit(app)
})

test('automation: days and a time chosen and saved; what the last run found listed with its fix, which runs only when pressed', async () => {
  const { app, page } = await launch()
  await app.evaluate(({ ipcMain }) => {
    // Stand-ins for systemd and the Checkup's fixes: what the page sends is recorded, nothing is scheduled or changed
    const sm: { set: unknown[]; fixed: unknown[] } = { set: [], fixed: [] }
    ;(globalThis as unknown as { sm: typeof sm }).sm = sm
    const finding = { id: 'security:fw', area: 'security', severity: 'high', title: 'The firewall is off', detail: 'Turn it on to block incoming connections.', goto: { section: 'security', label: 'Open the Security Center' }, fix: { key: 'fw', label: 'Turn the firewall on', does: 'Starts the firewall with the default zone.', admin: true, unavailable: null, timed: false } }
    const timed = { ...finding, id: 'security:ssh', title: 'SSH accepts passwords', fix: { ...finding.fix, key: 'ssh', timed: true } }
    let schedule: unknown = null
    const status = () => ({
      unavailable: null,
      tasks: [
        { id: 'checkup', title: 'System Checkup', explains: '', unavailable: null, schedule: { days: [0, 1, 2, 3, 4, 5, 6], time: '00:00' }, next: Date.now() + 3600_000, stale: null, last: { at: Date.now(), ok: true, summary: '2 things need attention', items: [finding, timed] } },
        { id: 'updates', title: 'Look for updates', explains: '', unavailable: null, schedule, next: schedule ? Date.now() + 7200_000 : null, stale: null, last: null }
      ]
    })
    ipcMain.removeHandler('automation:status')
    ipcMain.handle('automation:status', () => status())
    ipcMain.removeHandler('automation:set')
    ipcMain.handle('automation:set', (_e, id, s) => (sm.set.push([id, s]), (schedule = s), status()))
    ipcMain.removeHandler('checkup:fix')
    ipcMain.handle('checkup:fix', (_e, keys) => (sm.fixed.push(keys), [{ key: 'fw', label: 'Turn the firewall on', ok: true, message: 'Turn the firewall on: done. Verified the active setting.' }]))
  })
  const recorded = () => app.evaluate(() => (globalThis as unknown as { sm: { set: unknown[]; fixed: unknown[] } }).sm)
  await nav(page, 'Automation').click()
  const updates = page.getByRole('region', { name: 'Look for updates' })
  await expect(updates.getByRole('group', { name: 'Days: Look for updates' })).toHaveCount(0)
  await updates.getByRole('switch', { name: 'Run by itself: Look for updates' }).click()
  // every day at 09:00 to begin with; weekdays at 07:30 chosen
  await expect(updates.getByRole('button', { name: 'Sun', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await updates.getByRole('button', { name: 'Sun', exact: true }).click()
  await updates.getByRole('button', { name: 'Sat', exact: true }).click()
  await expect(updates.getByRole('button', { name: 'Sat', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await updates.getByLabel('Time: Look for updates').fill('07:30')
  await updates.getByRole('button', { name: 'Save schedule' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Look for updates: mon, tue, wed, thu, fri at 07:30.')
  expect((await recorded()).set).toEqual([['updates', { days: [1, 2, 3, 4, 5], time: '07:30' }]])
  await expect(updates.getByRole('button', { name: 'Save schedule' })).toBeDisabled() // saved: nothing to save
  await expect(updates).toContainText('Next run:')
  // no day: can't be saved
  for (const d of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']) await updates.getByRole('button', { name: d, exact: true }).click()
  await expect(updates.getByRole('button', { name: 'Save schedule' })).toBeDisabled()
  await expect(updates).toContainText('Choose at least one day.')
  // off: saved at once
  await updates.getByRole('switch', { name: 'Run by itself: Look for updates' }).click()
  expect((await recorded()).set.at(-1)).toEqual(['updates', null])

  // 1.0.0's daily timer reads as every day at midnight
  const checkup = page.getByRole('region', { name: 'System Checkup' })
  await expect(checkup.getByLabel('Time: System Checkup')).toHaveValue('00:00')
  const found = checkup.getByRole('list', { name: 'Found by the last run: System Checkup' })
  await expect(found.getByRole('listitem')).toHaveCount(2)
  await expect(found.getByRole('listitem').nth(0)).toContainText('Turn it on to block incoming connections.')
  await expect(found.getByRole('listitem').nth(0)).toContainText('Fix: Turn the firewall on. Starts the firewall with the default zone. Asks for an administrator password.')
  await expect(found.getByRole('listitem').nth(1)).toContainText('done from the Security Center') // reverts unless kept: not from here
  await expect(found.getByRole('listitem').nth(1).getByRole('button', { name: 'Fix…' })).toHaveCount(0)
  await found.getByRole('listitem').nth(0).getByRole('button', { name: 'Fix…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Turn the firewall on' })
  await expect(dialog).toContainText('administrator password')
  expect((await recorded()).fixed).toEqual([]) // nothing until pressed
  await dialog.getByRole('button', { name: 'Make this change' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Turn the firewall on: done. Verified the active setting.')
  expect((await recorded()).fixed).toEqual([['fw']])
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id} — ${v.help}`)).toEqual([])
  await found.getByRole('listitem').nth(0).getByRole('button', { name: 'Open the Security Center' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Security Center')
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
    for (const name of ['Overview', 'Applications', 'Security Center', 'Settings', 'Activity & History', 'Firewall', 'Network & Internet', 'Privacy']) {
      await nav(page, name).click()
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(name)
      if (name === 'Overview') await expect(page.getByRole('meter').first()).toBeVisible()
      if (name === 'Security Center') {
        await expect(page.getByRole('region', { name: 'What was checked' })).toBeVisible({ timeout: 60_000 })
        for (const more of await page.getByText('Learn more').all()) await more.click()
      }
      if (name === 'Applications') await page.getByRole('list', { name: 'Installed apps' }).getByRole('button').first().click({ timeout: 120_000 })
      if (name === 'Network & Internet') await expect(page.getByRole('region', { name: 'DNS' })).toBeVisible({ timeout: 30_000 })
      if (name === 'Privacy') await expect(page.getByRole('region', { name: 'Not checked yet' })).toBeVisible({ timeout: 30_000 })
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

test('malware scanner: reads engine capability and offers no action when missing', async () => {
  const { app, page } = await launch()
  await nav(page,'Malware Scanner').click()
  await expect(page.getByRole('heading',{level:1})).toHaveText('Malware Scanner')
  const engine = await page.evaluate(() => window.simpleManager.malwareEngine())
  const card = page.getByRole('region',{name:'Scanning engine'})
  await expect(card).toContainText(engine.unavailable || 'ClamAV ' + engine.version, {timeout:40000})
  await expect(page.getByRole('button',{name:/Quick scan/})).toHaveCount(engine.unavailable ? 0 : 1)
  // Which copy runs, said plainly: Fedora's 1.4 is ClamAV's long-term release; a clamav.net build in /usr/local is used first
  if (existsSync('/usr/local/bin/clamscan')) await expect(card.getByRole('list',{name:'Which ClamAV'})).toContainText('/usr/local/bin/clamscan: ClamAV’s own build')
  else if (engine.version?.startsWith('1.4.') && existsSync('/usr/bin/rpm')) await expect(card.getByRole('list',{name:'Which ClamAV'})).toContainText(/\/usr\/bin\/clamscan: from your system’s package clamav-1\.4.*long-term release: it gets fixes until August 2027/s)
  expect(await page.evaluate(() => window.simpleManager.malwareStatus())).toBeNull()
  const axe = await new AxeBuilder({page}).setLegacyMode(true).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze()
  expect(axe.violations.map(v=>v.id)).toEqual([])
  await quit(app)
})

test('malware scanner: scope and cancellation with stand-in IPC, no disk scan', async () => {
  const { app, page } = await launch()
  await app.evaluate(({ipcMain})=>{
    for(const channel of ['engine','status','start','cancel'])ipcMain.removeHandler('malware:'+channel)
    const engine = { version:'test fixture',definitions:'fixture',built:Date.now(),unavailable:null,updates:null,about:[] }
    let phase='idle'
    const state=()=>phase==='idle' ? null : {phase,engine,scope:'quick',message:phase==='running'?'Scanning fixture':'Scan cancelled.',targets:['/fixture'],skippedTargets:[],excluded:[],started:Date.now(),finished:null,alerts:[],files:0,reported:null,skipped:0,errors:0,warnings:0}
    ipcMain.handle('malware:engine',()=>engine)
    ipcMain.handle('malware:status',state)
    ipcMain.handle('malware:start',(_e,scope)=>{
      if(scope!=='quick')throw new Error('Wrong scope')
      phase='running'
      return {ok:true,value:state()}
    })
    ipcMain.handle('malware:cancel',()=>{phase='cancelled'})
  })
  await nav(page,'Malware Scanner').click()
  const quick = page.getByRole('button',{name:/Quick scan/})
  await quick.click()
  await expect(quick).toBeDisabled()
  await page.getByRole('button',{name:'Cancel scan'}).click()
  await expect(page.getByRole('status').filter({hasText:'Scan cancelled.'})).toBeVisible()
  await expect(quick).toBeEnabled()
  await quit(app)
})

test('malware scanner: a flagged file quarantined after review, then restored with a warning (stand-in IPC, no file moves)', async () => {
  const { app, page } = await launch()
  await app.evaluate(({ ipcMain }) => {
    for (const c of ['malware:engine', 'malware:status', 'quarantine:list', 'quarantine:add', 'quarantine:restore', 'quarantine:remove']) ipcMain.removeHandler(c)
    const g = globalThis as unknown as { sm: { calls: string[]; held: unknown[]; alerts: unknown[] } }
    const file = '/home/test/Downloads/flagged.exe'
    g.sm = { calls: [], held: [], alerts: [{ file, name: 'Test.Harmless', kind: 'signature' }] }
    const engine = { version: '1.4.7', definitions: '28189', built: Date.now(), unavailable: null, updates: 'off', about: [] }
    ipcMain.handle('malware:engine', () => engine)
    ipcMain.handle('malware:status', () => ({ phase: 'completed', engine, scope: 'folder', message: 'ClamAV returned alerts.', targets: ['/home/test/Downloads'], skippedTargets: [], excluded: [], started: Date.now() - 5000, finished: Date.now(), alerts: g.sm.alerts, files: 3, reported: 1, skipped: 0, errors: 0, warnings: 0 }))
    ipcMain.handle('quarantine:list', () => g.sm.held)
    ipcMain.handle('quarantine:add', (_e, f: string) => {
      g.sm.calls.push(`add ${f}`)
      g.sm.alerts = []
      g.sm.held = [{ id: '00000000-0000-4000-8000-000000000001', original: f, sha256: 'a'.repeat(64), size: 11, detection: 'Test.Harmless', engine: 'ClamAV 1.4.7 (definitions 28189)', at: Date.now(), mode: 0o644 }]
      return { ok: true, value: g.sm.held[0] }
    })
    ipcMain.handle('quarantine:restore', (_e, id: string) => (g.sm.calls.push(`restore ${id}`), (g.sm.held = []), { ok: true, value: null }))
  })
  await nav(page, 'Malware Scanner').click()
  await expect(page.getByRole('region', { name: 'Scanning engine' })).toContainText('isn’t set to run by itself')
  await page.getByRole('button', { name: 'Quarantine…: /home/test/Downloads/flagged.exe' }).click()
  const dialog = page.getByRole('dialog', { name: 'Move this file to quarantine?' })
  await expect(dialog).toContainText('ClamAV checks this one file again first')
  await dialog.getByRole('button', { name: 'Quarantine' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Moved to quarantine. It can’t run there.')
  const held = page.getByRole('list', { name: 'Quarantined files' })
  await expect(held).toContainText('Test.Harmless')
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id} — ${v.help}`)).toEqual([])
  await held.getByRole('button', { name: 'Restore…: /home/test/Downloads/flagged.exe' }).click()
  const restore = page.getByRole('dialog', { name: 'Restore a file ClamAV flagged?' })
  await expect(restore).toContainText('only if you’re sure it’s a false alarm')
  await restore.getByRole('button', { name: 'Restore anyway' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Restored to where it was.')
  await expect(held).toHaveCount(0)
  expect(await app.evaluate(() => (globalThis as unknown as { sm: { calls: string[] } }).sm.calls)).toEqual(['add /home/test/Downloads/flagged.exe', 'restore 00000000-0000-4000-8000-000000000001'])
  await quit(app)
})

test('history: a day-by-day timeline, filtered by area, with Undo where the change can be undone (stand-in handlers)', async () => {
  const { app, page } = await launch()
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { sm: { undone: string[]; changes: unknown[] } }
    const at = Date.now() - 60_000
    g.sm = { undone: [], changes: [{ id: 'c1', key: 'dns:all', title: 'DNS on 2 networks', label: 'Use Quad9 for DNS on every saved network (2)', at, revertAt: null }] }
    for (const c of ['activity:list', 'changes:list', 'changes:undo']) ipcMain.removeHandler(c)
    ipcMain.handle('activity:list', () => [
      { id: 'a1', time: at, module: 'network', action: 'Use Quad9 for DNS on every saved network (2)', outcome: 'ok' },
      { id: 'a2', time: at - 86_400_000 * 2, module: 'updates', action: 'Updated GitHub: Simple Cell', outcome: 'ok' }
    ])
    ipcMain.handle('changes:list', () => g.sm.changes)
    ipcMain.handle('changes:undo', (_e, id: string) => (g.sm.undone.push(id), (g.sm.changes = []), { ok: true, value: null }))
  })
  await nav(page, 'Activity & History').click()
  const timeline = page.getByRole('list', { name: 'Timeline' })
  await expect(timeline.getByRole('heading', { level: 3 })).toHaveCount(2)
  await page.getByLabel('Area').selectOption('updates')
  await expect(timeline).toContainText('Simple Cell')
  await expect(timeline).not.toContainText('Quad9')
  await page.getByLabel('Area').selectOption('')
  await timeline.getByRole('button', { name: 'Undo: Use Quad9 for DNS on every saved network (2)' }).click()
  await expect(page.getByRole('status', { name: 'Result' })).toHaveText('Undone: Use Quad9 for DNS on every saved network (2).')
  await expect(timeline.getByRole('button', { name: /^Undo/ })).toHaveCount(0)
  expect(await app.evaluate(() => (globalThis as unknown as { sm: { undone: string[] } }).sm.undone)).toEqual(['c1'])
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id} — ${v.help}`)).toEqual([])
  await quit(app)
})
