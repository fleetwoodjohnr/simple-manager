import { chromium, expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import type { ElectronApplication } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { launch, quit, tempDir } from './helpers'

const shots = process.env.SM_SHOTS

/** Answers the app's own requests to GitHub from inside its main process: `releases` per repository (any other: none),
 * and file bytes (base64) per download address, or `redirect:<address>`. http is answered too, so nothing reaches the
 * network; the app's code is unchanged. */
async function fakeGithub(app: ElectronApplication, releases: Record<string, unknown[]>, files: Record<string, string> = {}) {
  await app.evaluate(({ protocol }, d) => {
    const g = globalThis as unknown as { smGithub: typeof d }
    g.smGithub = d
    const answer = (req: Request) => {
      const u = new URL(req.url)
      const m = /^\/repos\/([^/]+\/[^/]+)\/releases$/.exec(u.pathname)
      if (u.hostname === 'api.github.com' && m) return new Response(JSON.stringify(g.smGithub.releases[m[1]] ?? []), { headers: { 'content-type': 'application/json' } })
      const file = g.smGithub.files[req.url]
      if (file?.startsWith('redirect:')) return new Response(null, { status: 302, headers: { Location: file.slice('redirect:'.length) } })
      return file === undefined ? new Response('not in this test', { status: 404 }) : new Response(Buffer.from(file, 'base64'))
    }
    protocol.handle('https', answer)
    protocol.handle('http', answer)
  }, { releases, files })
}

test('updates: checks this computer, on every system', async () => {
  test.setTimeout(420_000)
  const { app, page } = await launch()
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Updates/ }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Updates')
  // Updates, or "no updates from" the sources that were checked (GitHub apps on every system), never a bare "up to date"
  await expect(page.getByText(/available · checked|No updates from .+ · checked/)).toBeVisible({ timeout: 300_000 })
  await expect(page.getByText(/^Not checked yet: /)).toBeVisible()
  if (process.platform === 'win32') {
    // winget found and read: GitHub's runner images always have some of its packages out of date (23 when this was
    // written), so none at all would mean its real output (\r\n, progress spinners and all) wasn't understood
    const l = await page.evaluate(() => window.simpleManager.updatesList(false))
    const seen = JSON.stringify(l.ok ? { checked: l.value.checked, problems: l.value.problems } : l)
    expect(l.ok && l.value.problems, seen).toEqual([])
    expect(l.ok && l.value.checked, seen).toContain('winget')
    expect(l.ok && l.value.items.filter((i) => i.source === 'winget').length, seen).toBeGreaterThan(0)
  }
  if (process.platform === 'linux' && existsSync('/usr/bin/flatpak')) {
    // A Flatpak from a registry (Fedora's own) is offered only when its build differs: Flatpak's commit ids for them
    // never match, so `remote-ls --updates` lists every one of them for ever (0.9.0 did too)
    const l = await page.evaluate(() => window.simpleManager.updatesList(false))
    const sh = (...a: string[]) => execFileSync('flatpak', a, { encoding: 'utf8', timeout: 90_000 })
    const date = (t: string) => /^\s*Date:\s*(.+?)\s*$/m.exec(t)?.[1]
    for (const i of l.ok ? l.value.items.filter((x) => x.source === 'flatpak') : []) {
      const [, scope, ref] = i.key.split(':')
      if (!sh('remotes', `--${scope}`, '--columns=name,options').split('\n').some((r) => r.startsWith(`${i.origin}\t`) && /oci/.test(r))) continue
      expect(date(sh('info', `--${scope}`, '--', ref.replace(/^(app|runtime)\//, ''))), `${i.name} is offered with the build that is installed`).not.toBe(date(sh('remote-info', `--${scope}`, '--', i.origin!, ref)))
    }
  }
  await expect(page.getByRole('alert')).toHaveCount(0)
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id} — ${v.help} (${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')})`)).toEqual([])
  await quit(app)
})

// A Flatpak installation for a throwaway home only: a hand-made runtime and an app with two versions in a local repo
// signed with a throwaway key, plus an app from a remote without signature checks. Nothing reaches the network or
// this computer's own Flatpak installations (compared before and after).
test('flatpak update: review, update, confirm by checking again (throwaway home, local repos)', async () => {
  test.skip(process.platform !== 'linux' || !existsSync('/usr/bin/flatpak') || !existsSync('/usr/bin/gpg'), 'needs flatpak and gpg')
  test.setTimeout(600_000)
  const realList = () => execFileSync('/usr/bin/flatpak', ['list', '--user', '--columns=ref,active'], { encoding: 'utf8' })
  const before = realList()
  const home = tempDir('sm-home-')
  const data = path.join(home, '.local', 'share')
  const gnupg = path.join(home, 'gnupg')
  mkdirSync(gnupg, { mode: 0o700, recursive: true })
  const env = { ...process.env, HOME: home, XDG_DATA_HOME: data, GNUPGHOME: gnupg }
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  const sh = (cmd: string, args: string[]) => execFileSync(cmd, args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const gpg = (...a: string[]) => sh('/usr/bin/gpg', ['--batch', '--quiet', '--pinentry-mode', 'loopback', '--passphrase', '', ...a])
  const flatpak = (...a: string[]) => sh('/usr/bin/flatpak', a)
  try {
    gpg('--quick-gen-key', 'sm-test', 'ed25519', 'sign', 'never')
    const key = gpg('--list-keys', '--with-colons').split('\n').find((l) => l.startsWith('fpr:'))!.split(':')[9]
    writeFileSync(path.join(home, 'key.gpg'), execFileSync('/usr/bin/gpg', ['--export', key], { env }))
    const sign = [`--gpg-sign=${key}`, `--gpg-homedir=${gnupg}`]
    const build = (dir: string, metadata: string) => {
      mkdirSync(path.join(dir, 'files', 'bin'), { recursive: true })
      writeFileSync(path.join(dir, 'metadata'), metadata)
      writeFileSync(path.join(dir, 'files', 'bin', 'app'), '#!/bin/sh\n', { mode: 0o755 })
    }
    const runtime = (repo: string, signed: boolean) => {
      mkdirSync(path.join(home, 'rt', 'usr'), { recursive: true })
      build(path.join(home, 'rt'), `[Runtime]\nname=org.smtest.Platform\nruntime=org.smtest.Platform/${arch}/1\nsdk=org.smtest.Platform/${arch}/1\n`)
      flatpak('build-export', ...(signed ? sign : []), '--runtime', repo, path.join(home, 'rt'), '1')
    }
    const appBuild = (repo: string, id: string, v: number, signed: boolean) => {
      const dir = path.join(home, `${id}-${v}`)
      build(dir, `[Application]\nname=${id}\nruntime=org.smtest.Platform/${arch}/1\nsdk=org.smtest.Platform/${arch}/1\n`)
      writeFileSync(path.join(dir, 'files', 'bin', 'version'), String(v))
      flatpak('build-finish', dir, '--command=app', ...(v === 2 ? ['--share=network'] : [])) // version 2 asks for more
      flatpak('build-export', ...(signed ? sign : []), repo, dir, 'stable')
    }
    const signedRepo = path.join(home, 'signed')
    const plainRepo = path.join(home, 'plain')
    runtime(signedRepo, true)
    appBuild(signedRepo, 'org.smtest.SmUpdateTest', 1, true)
    appBuild(plainRepo, 'org.smtest.SmUnsignedTest', 1, false)
    flatpak('remote-add', '--user', `--gpg-import=${path.join(home, 'key.gpg')}`, 'smsigned', signedRepo)
    flatpak('remote-add', '--user', '--no-gpg-verify', 'smplain', plainRepo)
    flatpak('install', '--user', '-y', '--noninteractive', 'smsigned', 'org.smtest.SmUpdateTest')
    flatpak('install', '--user', '-y', '--noninteractive', 'smplain', 'org.smtest.SmUnsignedTest')
    appBuild(signedRepo, 'org.smtest.SmUpdateTest', 2, true)
    appBuild(plainRepo, 'org.smtest.SmUnsignedTest', 2, false)
    flatpak('build-update-repo', ...sign, signedRepo)

    const { app, page } = await launch({ env: { HOME: home, XDG_DATA_HOME: data } })
    await fakeGithub(app, {}) // this computer's Simple Suite apps are checked too: no releases here
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Updates/ }).click()
    const mine = page.getByRole('checkbox', { name: /^Update (org\.smtest\.)?SmUpdateTest$/ })
    await expect(mine).toBeVisible({ timeout: 300_000 })
    await expect(page.getByRole('checkbox', { name: /^Update (org\.smtest\.)?SmUnsignedTest$/ })).toBeDisabled()
    await page.getByRole('button', { name: /^(org\.smtest\.)?SmUnsignedTest/ }).click()
    await expect(page.getByText(/Signature checking is turned off for the Flatpak remote smplain/)).toBeVisible()
    await mine.check()
    await page.getByRole('button', { name: 'Review 1 update…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Review updates' })
    await expect(dialog.getByRole('region', { name: 'Flatpak' })).toContainText('SmUpdateTest')
    await expect(dialog.getByText(/^(org\.smtest\.)?SmUpdateTest: Internet and local network$/)).toBeVisible() // the new access, shown before it is accepted
    expect(flatpak('remote-ls', '--updates', '--user', '--columns=application')).toContain('org.smtest.SmUpdateTest') // reviewing changes nothing
    if (shots) await page.screenshot({ path: path.join(shots, 'updates-review.png') })
    await dialog.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(dialog.getByRole('status').first()).toHaveText(/^Installed: /, { timeout: 300_000 })
    expect(flatpak('remote-ls', '--updates', '--user', '--columns=application')).not.toContain('org.smtest.SmUpdateTest')
    expect(flatpak('remote-ls', '--updates', '--user', '--columns=application')).toContain('org.smtest.SmUnsignedTest') // never touched
    await dialog.getByRole('button', { name: 'Close' }).last().click()
    await expect(mine).toHaveCount(0, { timeout: 300_000 }) // the full list is checked again after the run, in the background
    const history = await page.evaluate(() => window.simpleManager.activityList())
    expect(history[0]).toMatchObject({ module: 'updates', action: expect.stringMatching(/^Updated Flatpak: (org\.smtest\.)?SmUpdateTest$/), outcome: 'ok' })
    if (shots) await page.screenshot({ path: path.join(shots, 'updates.png') })
    await quit(app)
  } finally {
    try {
      execFileSync('/usr/bin/gpgconf', ['--homedir', gnupg, '--kill', 'gpg-agent'], { env })
    } catch {
      // no agent was started
    }
  }
  expect(realList()).toBe(before)
})

// A GitHub app the user adds: an AppImage in a throwaway home, with releases and files served by fakeGithub. A file that
// doesn't match its published digest is refused; the right one replaces the AppImage and the old one goes to the Trash.
test('github app: add, refuse a file that fails its checksum, update an AppImage', async () => {
  test.skip(process.platform !== 'linux', 'AppImages are Linux-only')
  test.setTimeout(600_000)
  const home = tempDir('sm-home-')
  const data = path.join(home, '.local', 'share')
  const apps = path.join(home, 'Applications')
  mkdirSync(apps, { recursive: true })
  writeFileSync(path.join(apps, 'SmGhTest-1.0.0.AppImage'), '#!/bin/sh\necho 1.0.0\n', { mode: 0o755 })
  // An app menu entry Simple Manager made for it earlier: it must follow the file to its new name
  const entryFor = (f: string) => path.join(data, 'applications', `simple-manager-${createHash('sha256').update(f).digest('hex').slice(0, 12)}.desktop`)
  mkdirSync(path.join(data, 'applications'), { recursive: true })
  writeFileSync(entryFor(path.join(apps, 'SmGhTest-1.0.0.AppImage')), `[Desktop Entry]\nType=Application\nName=SmGhTest\nExec="${path.join(apps, 'SmGhTest-1.0.0.AppImage')}" %U\n`)
  const good = Buffer.from('#!/bin/sh\necho 1.1.0\n' + 'x'.repeat(4096))
  const sha = createHash('sha256').update(good).digest('hex')
  const url = 'https://github.com/smtest/smghtest/releases/download/v1.1.0/SmGhTest-1.1.0.AppImage'
  const release = {
    tag_name: 'v1.1.0', draft: false, prerelease: false, body: 'Fixes the frobnicator.', published_at: '2026-12-01T00:00:00Z', html_url: 'https://github.com/smtest/smghtest/releases/tag/v1.1.0',
    assets: [
      { name: 'SmGhTest-1.1.0.AppImage', size: good.length, digest: `sha256:${sha}`, browser_download_url: url },
      { name: 'SmGhTest-1.1.0-arm64.AppImage', size: 10, digest: `sha256:${'0'.repeat(64)}`, browser_download_url: url + '-arm64' },
      { name: 'smghtest-1.1.0.tar.gz', size: 10, browser_download_url: 'https://github.com/smtest/smghtest/archive/refs/tags/v1.1.0.tar.gz' },
      { name: 'SmGhTest-1.1.0-linux.tar.gz', size: 10, digest: `sha256:${'1'.repeat(64)}`, browser_download_url: url + '.tar.gz' },
      { name: 'SmGhTest-Lite-1.1.0.AppImage', size: 10, digest: `sha256:${'2'.repeat(64)}`, browser_download_url: url + '-lite' } // as good a fit on x86_64
    ]
  }
  if (process.arch === 'arm64') [release.assets[0].name, release.assets[1].name] = [release.assets[1].name, release.assets[0].name]
  const fileName = process.arch === 'arm64' ? 'SmGhTest-1.1.0-arm64.AppImage' : 'SmGhTest-1.1.0.AppImage'
  const fileRow = new RegExp(`^${fileName.replace(/\./g, '\\.')}$`)
  const next = { ...release, tag_name: 'v1.2.0', html_url: release.html_url.replace('1.1.0', '1.2.0'), assets: release.assets.map((a) => ({ ...a, name: a.name.replace('1.1.0', '1.2.0'), browser_download_url: a.browser_download_url.replace(/1\.1\.0/g, '1.2.0') })) }
  const tampered = Buffer.from(good).fill(0x41, 30, 40)

  const userData = tempDir('sm-profile-')
  const { app, page } = await launch({ userData, env: { HOME: home, XDG_DATA_HOME: data } })
  await fakeGithub(app, { 'smtest/smghtest': [release] }, { [url]: tampered.toString('base64') })
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Updates/ }).click()
  await expect(page.getByText(/available · checked|No updates from .+ · checked/)).toBeVisible({ timeout: 300_000 })

  await page.getByRole('button', { name: 'GitHub apps…' }).click()
  const gh = page.getByRole('dialog', { name: 'GitHub apps' })
  await gh.getByRole('textbox', { name: 'GitHub project' }).fill('https://github.com/smtest/smghtest/releases')
  await gh.getByRole('button', { name: 'Look up' }).click()
  await gh.getByRole('combobox', { name: 'Installed app it updates' }).selectOption({ label: 'SmGhTest 1.0.0 (app_image)' })
  const found = gh.getByRole('definition')
  await expect(found.filter({ hasText: 'v1.1.0' })).toBeVisible()
  await expect(found.filter({ hasText: fileRow })).toBeVisible() // not the other processor's file, nor the source archive
  // Two files fit just as well (x86_64: neither names a processor): adding needs a pattern or your word
  const sure = gh.getByRole('checkbox', { name: `${fileName} is the right file` })
  if (process.arch === 'arm64') await expect(sure).toHaveCount(0)
  else {
    await expect(found.filter({ hasText: `SmGhTest-Lite-1.1.0.AppImage fits just as well: Simple Manager chose ${fileName} by its shorter name.` })).toBeVisible()
    await expect(gh.getByRole('button', { name: 'Add' })).toBeDisabled()
  }
  await expect(found.filter({ hasText: /^GitHub’s digest/ })).toBeVisible()
  await expect(found.filter({ hasText: 'replaces the AppImage file' })).toBeVisible()
  // A pattern that picks another kind of file is refused: an AppImage stays an AppImage
  const pattern = gh.getByRole('textbox', { name: /^Only use files matching/ })
  await pattern.fill('*.tar.gz')
  await pattern.blur()
  await expect(found.filter({ hasText: 'SmGhTest-1.1.0-linux.tar.gz isn’t an AppImage, which is how SmGhTest is installed. Change the file pattern.' })).toBeVisible()
  await pattern.fill('')
  await pattern.blur()
  await expect(found.filter({ hasText: fileRow })).toBeVisible()
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id} — ${v.help} (${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')})`)).toEqual([])
  if (shots) await page.screenshot({ path: path.join(shots, 'github-add.png') })
  if (process.arch !== 'arm64') await sure.check()
  await gh.getByRole('button', { name: 'Add' }).click()
  await expect(gh.getByRole('region', { name: 'Your GitHub apps' })).toContainText('github.com/smtest/smghtest')
  await gh.getByRole('button', { name: 'Close' }).last().click()

  const mine = page.getByRole('checkbox', { name: 'Update SmGhTest' })
  await expect(mine).toBeVisible({ timeout: 300_000 })
  await mine.check()
  await page.getByRole('button', { name: 'Review 1 update…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Review updates' })
  await expect(dialog.getByRole('region', { name: 'GitHub' })).toContainText('doesn’t match its published checksum, so it was deleted and not used', { timeout: 120_000 })
  await expect(dialog.getByRole('button', { name: 'Update', exact: true })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  await app.evaluate((_e, d) => Object.assign((globalThis as unknown as { smGithub: { files: Record<string, string> } }).smGithub.files, d), { [url]: good.toString('base64') })
  await page.getByRole('button', { name: 'Review 1 update…' }).click()
  await expect(dialog.getByRole('region', { name: 'GitHub' })).toContainText(/downloaded and checked against GitHub.s digest/, { timeout: 120_000 })
  if (shots) await page.screenshot({ path: path.join(shots, 'github-review.png') })
  // A newer release appears meanwhile: the check after the update must still find the app at its new file name
  await app.evaluate((_e, rel) => ((globalThis as unknown as { smGithub: { releases: Record<string, unknown[]> } }).smGithub.releases['smtest/smghtest'] = rel), [next, release])
  await dialog.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(dialog.getByRole('status').first()).toHaveText(/^Installed: /, { timeout: 300_000 })
  const now = path.join(apps, fileName)
  expect(readFileSync(now).equals(good)).toBe(true)
  expect(statSync(now).mode & 0o111).toBeTruthy()
  expect(existsSync(path.join(apps, 'SmGhTest-1.0.0.AppImage'))).toBe(false)
  expect(existsSync(path.join(data, 'Trash', 'files', 'SmGhTest-1.0.0.AppImage'))).toBe(true) // recoverable
  expect(existsSync(entryFor(path.join(apps, 'SmGhTest-1.0.0.AppImage')))).toBe(false)
  expect(readFileSync(entryFor(now), 'utf8')).toBe(`[Desktop Entry]\nType=Application\nName=SmGhTest\nExec="${now}" %U\n`)
  await dialog.getByRole('button', { name: 'Close' }).last().click()
  await expect(page.getByRole('button', { name: /^SmGhTest/ })).toContainText('1.1.0 → v1.2.0', { timeout: 300_000 }) // still tracked, new version read from the new file
  const history = await page.evaluate(() => window.simpleManager.activityList())
  expect(history[0]).toMatchObject({ module: 'updates', action: 'Updated GitHub: SmGhTest', outcome: 'ok' })
  expect(readdirSync(path.join(userData, 'downloads'))).toEqual([]) // the checked download is gone once installed
  await quit(app)
})

test('github apps: every one is listed with what was found; the API isn’t asked about one that is up to date', async () => {
  test.skip(process.platform !== 'linux', 'AppImages are Linux-only')
  test.setTimeout(600_000)
  const home = tempDir('sm-home-')
  const apps = path.join(home, 'Applications')
  mkdirSync(apps, { recursive: true })
  const file = path.join(apps, 'SmGhTest-1.0.0.AppImage')
  writeFileSync(file, '#!/bin/sh\necho 1.0.0\n', { mode: 0o755 })
  const userData = tempDir('sm-profile-')
  const mine = (repo: string, appId: string, name: string) => ({ repo, appId, name, channel: 'stable', pattern: null, version: null })
  writeFileSync(path.join(userData, 'github-apps.json'), JSON.stringify([mine('smtest/smghtest', `appimage:${file}`, 'SmGhTest'), mine('smtest/gone', 'appimage:/gone.AppImage', 'SmGone')]))
  const { app, page } = await launch({ userData, env: { HOME: home, XDG_DATA_HOME: path.join(home, '.local', 'share') } })
  const latest = 'https://github.com/smtest/smghtest/releases/latest'
  // The API stand-in has no release for it: only github.com's own answer can say it is up to date
  await fakeGithub(app, {}, { [latest]: 'redirect:https://github.com/smtest/smghtest/releases/tag/v1.0.0' })
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Updates/ }).click()
  const list = page.getByRole('list', { name: 'GitHub apps' })
  const row = list.getByRole('listitem').filter({ hasText: 'github.com/smtest/smghtest' })
  await expect(row).toContainText('Up to date', { timeout: 300_000 })
  await expect(list.getByRole('listitem').filter({ hasText: 'SmGone' })).toContainText('It isn’t on this computer any more, or was moved.')
  await expect(page.getByText(/^\d+ GitHub apps?: .*1 up to date/)).toBeVisible()
  await page.getByRole('button', { name: 'GitHub apps…' }).click()
  const gh = page.getByRole('dialog', { name: 'GitHub apps' })
  await expect(gh.getByRole('region', { name: 'Your GitHub apps' }).getByRole('listitem').filter({ hasText: 'SmGhTest' })).toContainText('Up to date')
  if (shots) await page.screenshot({ path: path.join(shots, 'github-apps.png') })
  await gh.getByRole('button', { name: 'Close' }).last().click()
  // A release comes out
  const name = process.arch === 'arm64' ? 'SmGhTest-1.1.0-arm64.AppImage' : 'SmGhTest-1.1.0.AppImage'
  await app.evaluate((_e, d) => {
    const g = (globalThis as unknown as { smGithub: { releases: Record<string, unknown[]>; files: Record<string, string> } }).smGithub
    g.files[d.latest] = 'redirect:https://github.com/smtest/smghtest/releases/tag/v1.1.0'
    g.releases['smtest/smghtest'] = [{ tag_name: 'v1.1.0', draft: false, prerelease: false, body: '', published_at: '2026-12-01T00:00:00Z', html_url: 'https://github.com/smtest/smghtest/releases/tag/v1.1.0', assets: [{ name: d.name, size: 10, digest: `sha256:${'0'.repeat(64)}`, browser_download_url: `https://github.com/smtest/smghtest/releases/download/v1.1.0/${d.name}` }] }]
  }, { latest, name })
  await page.getByRole('button', { name: 'Check again' }).click()
  await expect(row).toContainText('Update available', { timeout: 300_000 })
  await expect(row).toContainText('1.0.0 → v1.1.0')
  await expect(page.getByRole('checkbox', { name: 'Update SmGhTest' })).toBeVisible()
  if (shots) await page.screenshot({ path: path.join(shots, 'updates-github.png') })
  await quit(app)
})

test('simple suite: a release is used only through its signed checksum list', async () => {
  test.skip(process.platform !== 'linux', 'AppImages are Linux-only')
  test.setTimeout(600_000)
  // Simple Vault 1.4.0's real SHA256SUMS and minisign signature; the AppImage itself is a stand-in (its checksum can't match)
  const fixture = (f: string) => readFileSync(path.join(__dirname, '..', 'unit', 'fixtures', 'signatures', f))
  const sums = fixture('vault.sums'), sig = fixture('vault.minisig')
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  const home = tempDir('sm-home-')
  const apps = path.join(home, 'Applications')
  mkdirSync(apps, { recursive: true })
  const old = path.join(apps, `Simple-Vault_1.3.0_linux-${arch}.AppImage`)
  writeFileSync(old, '#!/bin/sh\n', { mode: 0o755 })
  const userData = tempDir('sm-profile-')
  writeFileSync(path.join(userData, 'github-apps.json'), JSON.stringify([{ repo: 'fleetwoodjohnr/simple-vault', appId: `appimage:${old}`, name: 'Simple Vault', channel: 'stable', pattern: null, version: null }]))
  const base = 'https://github.com/fleetwoodjohnr/simple-vault/releases/download'
  const release = (tag: string, file: string) => ({
    tag_name: tag, draft: false, prerelease: false, body: '', published_at: '2026-12-01T00:00:00Z', html_url: `https://github.com/fleetwoodjohnr/simple-vault/releases/tag/${tag}`,
    assets: [
      { name: file.replace('Simple-Vault', 'Simple-Vault-Reader'), size: 4096, digest: null, browser_download_url: `${base}/${tag}/reader` }, // another app in the same release, also signed
      { name: file, size: 4096, digest: null, browser_download_url: `${base}/${tag}/${file}` },
      { name: 'SHA256SUMS', size: sums.length, digest: null, browser_download_url: `${base}/${tag}/SHA256SUMS` },
      { name: 'SHA256SUMS.minisig', size: sig.length, digest: null, browser_download_url: `${base}/${tag}/SHA256SUMS.minisig` }
    ]
  })
  const file = `Simple-Vault_1.4.0_linux-${arch}.AppImage`
  const files = (tag: string, list: Buffer) => ({ [`${base}/${tag}/SHA256SUMS`]: list.toString('base64'), [`${base}/${tag}/SHA256SUMS.minisig`]: sig.toString('base64'), [`${base}/${tag}/${file}`]: Buffer.from('stand-in').toString('base64') })
  const { app, page } = await launch({ userData, env: { HOME: home, XDG_DATA_HOME: path.join(home, '.local', 'share') } })
  const offer = async (rel: unknown, f: Record<string, string>) => {
    await app.evaluate((_e, d) => Object.assign((globalThis as unknown as { smGithub: typeof d }).smGithub, d), { releases: { 'fleetwoodjohnr/simple-vault': [rel] }, files: f })
  }
  await fakeGithub(app, {})
  const review = async (tag: string, expected: string | RegExp) => {
    await page.getByRole('button', { name: 'Check again' }).click()
    await expect(page.getByRole('button', { name: `Simple-Vault GitHub release · 1.3.0 → ${tag}` })).toBeVisible({ timeout: 300_000 }) // the name the AppImage gives
    const mine = page.getByRole('checkbox', { name: 'Update Simple-Vault' })
    await mine.check()
    await page.getByRole('button', { name: 'Review 1 update…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Review updates' })
    await expect(dialog.getByRole('region', { name: 'GitHub' })).toContainText(expected, { timeout: 120_000 })
    await expect(dialog.getByRole('button', { name: 'Update', exact: true })).toBeDisabled()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
  }
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Updates/ }).click()
  await expect(page.getByText(/available · checked|No updates from .+ · checked/)).toBeVisible({ timeout: 300_000 })

  // A changed list: the signature fails, nothing is downloaded
  const changed = Buffer.from(sums.toString('utf8').replace(/^[0-9a-f]{8}/, '00000000'))
  await offer(release('v1.4.0', file), files('v1.4.0', changed))
  await review('v1.4.0', 'The v1.4.0 checksum list isn’t signed with Simple Vault’s key, so the release isn’t used.')
  // The signed 1.4.0 files re-tagged as 1.5.0: refused, the tag isn't signed but the file names are
  await offer(release('v1.5.0', file), files('v1.5.0', sums))
  await review('v1.5.0', `${file} isn’t a file of version 1.5.0, so it isn’t used.`)
  // The real release: the signed list is used, and the stand-in file fails its signed checksum
  await offer(release('v1.4.0', file), files('v1.4.0', sums))
  await review('v1.4.0', 'doesn’t match its published checksum, so it was deleted and not used')
  expect(statSync(old).isFile()).toBe(true)
  await app.close()
})

test('github app: a private project, with a token kept only in a keyring and sent only to api.github.com', async () => {
  test.skip(process.platform !== 'linux', 'AppImages are Linux-only')
  test.setTimeout(600_000)
  const home = tempDir('sm-home-')
  const apps = path.join(home, 'Applications')
  mkdirSync(apps, { recursive: true })
  const old = path.join(apps, 'SmSecret-1.0.0.AppImage')
  writeFileSync(old, '#!/bin/sh\necho 1.0.0\n', { mode: 0o755 })
  const userData = tempDir('sm-profile-')
  writeFileSync(path.join(userData, 'github-apps.json'), JSON.stringify([{ repo: 'smtest/secret', appId: `appimage:${old}`, name: 'SmSecret', channel: 'stable', pattern: null, version: null }]))
  const good = Buffer.from('#!/bin/sh\necho 1.1.0\n' + 'y'.repeat(2048))
  const sha = createHash('sha256').update(good).digest('hex')
  const name = process.arch === 'arm64' ? 'SmSecret-1.1.0-arm64.AppImage' : 'SmSecret-1.1.0.AppImage'
  const token = 'github_pat_' + 'T'.repeat(40)
  // No session bus: the real keyring is out of reach, and Chromium falls back to plain-text storage
  const { app, page } = await launch({ userData, env: { HOME: home, XDG_DATA_HOME: path.join(home, '.local', 'share'), DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent' } })
  await app.evaluate(({ protocol }, d) => {
    const seen: string[] = []
    ;(globalThis as unknown as { smSeen: string[] }).smSeen = seen
    protocol.handle('https', (req) => {
      const u = new URL(req.url)
      const auth = req.headers.get('authorization')
      seen.push(`${u.host}${u.pathname} ${auth === `Bearer ${d.token}` ? 'token' : auth ? 'other' : '-'}`)
      if (u.host === 'api.github.com' && u.pathname === '/repos/smtest/secret/releases') {
        if (auth !== `Bearer ${d.token}`) return new Response('{"message":"Not Found"}', { status: 404 })
        const asset = (n: string, id: number, digest: string) => ({ id, name: n, size: 2070, digest: `sha256:${digest}`, browser_download_url: `https://github.com/smtest/secret/releases/download/v1.1.0/${n}` })
        return Response.json([{ tag_name: 'v1.1.0', draft: false, prerelease: false, body: '', published_at: '2026-12-01T00:00:00Z', html_url: 'https://github.com/smtest/secret/releases/tag/v1.1.0', assets: [asset(d.name, 71, d.sha), asset(d.name.includes('arm64') ? 'SmSecret-1.1.0.AppImage' : 'SmSecret-1.1.0-arm64.AppImage', 72, '0'.repeat(64))] }])
      }
      if (u.host === 'api.github.com' && u.pathname === '/repos/smtest/secret/releases/assets/71' && auth === `Bearer ${d.token}`)
        return new Response(null, { status: 302, headers: { Location: 'https://objects.githubusercontent.com/secret/71?signature=abc' } })
      if (u.host === 'objects.githubusercontent.com' && !auth) return new Response(Buffer.from(d.file, 'base64'))
      return new Response('not in this test', { status: 404 })
    })
  }, { token, name, sha, file: good.toString('base64') })
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Updates/ }).click()
  await expect(page.getByText('SmSecret (github.com/smtest/secret): github.com/smtest/secret doesn’t exist, or is private. For a private project, add a GitHub token under GitHub apps.')).toBeVisible({ timeout: 300_000 })

  // No keyring: the token isn't kept
  const gh = page.getByRole('dialog', { name: 'GitHub apps' })
  const priv = gh.getByRole('region', { name: 'Private projects' })
  await page.getByRole('button', { name: 'GitHub apps…' }).click()
  await expect(priv).toContainText('This system has no secret storage Simple Manager can use, so it won’t keep a token.')
  await expect(priv.getByLabel('GitHub token')).toHaveCount(0)
  await gh.getByRole('button', { name: 'Close' }).last().click()
  // Chromium's plain-text fallback, as some apps turn on: "available", but refused all the same
  await app.evaluate(({ safeStorage }) => safeStorage.setUsePlainTextEncryption(true))
  await page.getByRole('button', { name: 'GitHub apps…' }).click()
  await expect(priv).toContainText('No keyring (such as GNOME Keyring or KWallet) is running, so the token would be kept as plain text. Simple Manager won’t keep it.')
  expect(await page.evaluate((t) => window.simpleManager.githubSetToken(t), token)).toMatchObject({ ok: false, message: /plain text/ })
  expect(existsSync(path.join(userData, 'github-token.bin'))).toBe(false)
  await gh.getByRole('button', { name: 'Close' }).last().click()

  // As if saved with a keyring: the token file, encrypted by the app itself
  const sealed = await app.evaluate(({ safeStorage }, t) => safeStorage.encryptString(t).toString('base64'), token)
  writeFileSync(path.join(userData, 'github-token.bin'), Buffer.from(sealed, 'base64'), { mode: 0o600 })
  await page.getByRole('button', { name: 'Check again' }).click()
  const mine = page.getByRole('checkbox', { name: 'Update SmSecret' })
  await expect(mine).toBeVisible({ timeout: 300_000 })
  await mine.check()
  await page.getByRole('button', { name: 'Review 1 update…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Review updates' })
  await expect(dialog.getByRole('region', { name: 'GitHub' })).toContainText(/downloaded and checked against GitHub.s digest/, { timeout: 120_000 })
  await dialog.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(dialog.getByRole('status').first()).toHaveText(/^Installed: /, { timeout: 300_000 })
  expect(readFileSync(path.join(apps, name)).equals(good)).toBe(true)

  // The token went to api.github.com only; the file came from the link GitHub gave, never the public URL
  const seen = await app.evaluate(() => (globalThis as unknown as { smSeen: string[] }).smSeen)
  expect(seen.filter((s) => s.endsWith(' token') && !s.startsWith('api.github.com/'))).toEqual([])
  expect(seen.filter((s) => s.endsWith(' other'))).toEqual([])
  expect(seen).toContain('api.github.com/repos/smtest/secret/releases/assets/71 token')
  expect(seen).toContain('objects.githubusercontent.com/secret/71 -')
  expect(seen.filter((s) => s.startsWith('github.com/smtest/secret/releases/download'))).toEqual([])
  await app.close()
})

// Playwright's Electron launcher always adds --password-store=basic, so this test starts the app with plain Electron
// and drives its window over the DevTools protocol
async function plainLaunch(userData: string): Promise<{ page: Page; quit: () => Promise<void> }> {
  writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ onboarded: true }))
  const port = 9300 + Math.floor(Math.random() * 600)
  const root = path.join(__dirname, '..', '..')
  const p = spawn(path.join(root, 'node_modules', '.bin', 'electron'), ['--no-sandbox', `--remote-debugging-port=${port}`, '.'], { cwd: root, env: { ...process.env, SM_UPDATE_URL: 'http://127.0.0.1:9', SIMPLE_MANAGER_USER_DATA: userData }, stdio: 'ignore' })
  for (let i = 0; i < 150; i++) {
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null)
    const page = browser?.contexts()[0]?.pages().find((x) => !x.url().startsWith('devtools:'))
    if (browser && page) {
      await page.waitForLoadState('domcontentloaded')
      return { page, quit: async () => { await browser.close().catch(() => {}); p.kill(); await new Promise((r) => p.once('exit', r)) } }
    }
    await browser?.close()
    await new Promise((r) => setTimeout(r, 200))
  }
  p.kill()
  throw new Error('the app did not start')
}

test('github token: saved in a real keyring, kept across restarts, removed', async () => {
  test.skip(!process.env.SM_KEYRING, 'needs a throwaway keyring: scripts/test-keyring.sh')
  test.setTimeout(180_000)
  const userData = tempDir('sm-profile-')
  const token = 'github_pat_' + 'K'.repeat(40)
  let run = await plainLaunch(userData)
  const open = async () => {
    await run.page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Updates/ }).click()
    await run.page.getByRole('button', { name: 'GitHub apps…' }).click()
    return run.page.getByRole('dialog', { name: 'GitHub apps' }).getByRole('region', { name: 'Private projects' })
  }
  let priv = await open()
  await priv.getByLabel('GitHub token').fill(token)
  await priv.getByRole('button', { name: 'Save token' }).click()
  await expect(priv.getByRole('status')).toHaveText('The token is saved.')
  const file = readFileSync(path.join(userData, 'github-token.bin'))
  expect(file.subarray(0, 3).toString()).toBe('v11') // sealed with the keyring's key (v10 is Chromium's fixed one)
  expect(file.includes(Buffer.from(token))).toBe(false)
  expect(JSON.stringify(await run.page.evaluate(() => window.simpleManager.githubToken()))).not.toContain(token) // write-only
  await run.quit()
  run = await plainLaunch(userData)
  expect(await run.page.evaluate(() => window.simpleManager.githubToken())).toEqual({ saved: true, problem: null })
  priv = await open()
  await priv.getByRole('button', { name: 'Remove token' }).click()
  await expect(priv.getByRole('status')).toHaveText('The token is removed.')
  expect(existsSync(path.join(userData, 'github-token.bin'))).toBe(false)
  const history = await run.page.evaluate(() => window.simpleManager.activityList())
  expect(history.slice(0, 2).map((h) => h.action)).toEqual(['GitHub token removed', 'GitHub token saved'])
  expect(JSON.stringify(history)).not.toContain(token)
  await run.quit()
})

test('developer tools: a cargo tool updated to exactly the reviewed version, going on while you use other pages', async () => {
  test.skip(process.platform !== 'linux', 'a stand-in cargo, found in the throwaway home (a system cargo would come first)')
  test.setTimeout(600_000)
  const home = tempDir('sm-home-')
  const bin = path.join(home, '.cargo', 'bin')
  mkdirSync(bin, { recursive: true })
  const record = (v: string) => JSON.stringify({ installs: { [`smtool ${v} (registry+https://github.com/rust-lang/crates.io-index)`]: {} } })
  writeFileSync(path.join(home, '.cargo', '.crates2.json'), record('1.0.0'))
  // Answers like cargo: the latest version on search, and an install rewrites cargo's own record of what is installed
  writeFileSync(path.join(bin, 'cargo'), `#!/bin/sh
echo "$*" >> "$HOME/cargo-calls"
case "$1" in
  search) [ "$5" = smtool ] && echo 'smtool = "1.1.0"    # a test tool'; exit 0 ;;
  install) [ "$*" = "install --version 1.1.0 -- smtool" ] || exit 3; sleep 6; printf '%s' '${record('1.1.0')}' > "$HOME/.cargo/.crates2.json"; exit 0 ;;
esac
exit 1
`, { mode: 0o755 })
  const { app, page } = await launch({ env: { HOME: home, XDG_DATA_HOME: path.join(home, '.local', 'share') } })
  await fakeGithub(app, {})
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Updates/ }).click()
  await expect(page.getByRole('button', { name: 'smtool Developer tool · 1.0.0 → 1.1.0' })).toBeVisible({ timeout: 300_000 })
  await expect(page.getByText(/^Not checked yet: /)).not.toContainText('cargo')
  await page.getByRole('radio', { name: 'Developer tools' }).click()
  await page.getByRole('checkbox', { name: 'Update smtool' }).check()
  await page.getByRole('button', { name: 'Review 1 update…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Review updates' })
  const group = dialog.getByRole('region', { name: 'Developer tools' })
  await expect(group).toContainText('the registry’s checksum is the only check')
  await expect(group).toContainText('cargo builds from source')
  await dialog.getByRole('button', { name: 'Update', exact: true }).click()
  // Closed while it runs, and other pages used: it goes on
  await expect(dialog.getByRole('status').last()).toContainText('it keeps going')
  await dialog.getByRole('button', { name: 'Close' }).last().click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Updates being installed' })).toContainText('Developer tools updating smtool…')
  const nav = page.getByRole('navigation', { name: 'Sections' })
  await nav.getByRole('button', { name: /^Overview/ }).click()
  await expect(nav.getByRole('button', { name: /^Updates/ })).toHaveAccessibleName(/updating/)
  await expect(nav.getByRole('button', { name: /^Updates/ })).not.toHaveAccessibleName(/updating/, { timeout: 300_000 })
  expect(readFileSync(path.join(home, 'cargo-calls'), 'utf8')).toContain('install --version 1.1.0 -- smtool\n')
  const history = await page.evaluate(() => window.simpleManager.activityList())
  expect(history[0]).toMatchObject({ module: 'updates', action: 'Updated Developer tools: smtool', outcome: 'ok' })
  // Back on Updates: how it went, until you say you've seen it
  await nav.getByRole('button', { name: /^Updates/ }).click()
  const last = page.getByRole('region', { name: 'Last update run' })
  await expect(last).toContainText('Installed: smtool: installed.')
  await expect(page.getByRole('button', { name: /^smtool / })).toHaveCount(0, { timeout: 300_000 })
  await last.getByRole('button', { name: 'Done' }).click()
  await expect(last).toHaveCount(0)
  expect(await page.evaluate(() => window.simpleManager.updatesRun())).toBeNull()
  await app.close()
})

test('install wizard: an AppImage from a GitHub project, checked, reviewed, then tracked', async () => {
  test.skip(process.platform !== 'linux', 'AppImages are Linux-only')
  test.setTimeout(600_000)
  const home = tempDir('sm-home-')
  const userData = tempDir('sm-profile-')
  const name = process.arch === 'arm64' ? 'NewApp-2.0.0-arm64.AppImage' : 'NewApp-2.0.0.AppImage'
  const good = Buffer.from('#!/bin/sh\necho 2.0.0\n' + 'z'.repeat(1024))
  const sha = createHash('sha256').update(good).digest('hex')
  const base = 'https://github.com/smtest/newapp/releases/download/v2.0.0/'
  const release = {
    tag_name: 'v2.0.0', draft: false, prerelease: false, body: '', published_at: '2026-12-01T00:00:00Z', html_url: 'https://github.com/smtest/newapp/releases/tag/v2.0.0',
    assets: [name, process.arch === 'arm64' ? 'NewApp-2.0.0.AppImage' : 'NewApp-2.0.0-arm64.AppImage'].map((n, i) => ({ name: n, size: good.length, digest: `sha256:${i ? '0'.repeat(64) : sha}`, browser_download_url: base + n }))
  }
  const { app, page } = await launch({ userData, env: { HOME: home, XDG_DATA_HOME: path.join(home, '.local', 'share') } })
  // A Suite release holding two apps, as Simple Vault's holds the Reader (for a Suite app this computer doesn't have)
  const cat = await page.evaluate(() => window.simpleManager.installCatalog())
  const suite = cat.ok ? cat.value.find((x) => !x.installed) : undefined
  const two = suite && {
    ...release,
    assets: ['Suite-App-2.0.0.AppImage', 'Suite-App-Lite-2.0.0.AppImage'].map((n) => ({ name: n, size: 1, digest: `sha256:${sha}`, browser_download_url: `https://github.com/${suite.repo}/releases/download/v2.0.0/${n}` }))
  }
  await fakeGithub(app, { 'smtest/newapp': [release], ...(suite ? { [suite.repo]: [two] } : {}) }, { [base + name]: Buffer.from(good).fill(0x41, 25, 30).toString('base64') })
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Applications/ }).click()
  await page.getByRole('button', { name: 'Install…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Install an app' })
  await expect(dialog.getByRole('list', { name: 'Simple Suite apps' }).getByRole('listitem')).toHaveCount(10)
  if (suite && process.arch === 'x64') {
    await dialog.getByRole('button', { name: `Look up ${suite.name}` }).click()
    await expect(dialog.getByRole('definition').filter({ hasText: /^Suite-App-2\.0\.0\.AppImage$/ })).toBeVisible()
    await expect(dialog.getByText('Suite-App-Lite-2.0.0.AppImage fits just as well')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Review…' })).toBeDisabled()
    await dialog.getByRole('checkbox', { name: 'Suite-App-2.0.0.AppImage is the right file' }).check()
    await expect(dialog.getByRole('button', { name: 'Review…' })).toBeEnabled()
  }
  await dialog.getByRole('radio', { name: 'A GitHub project' }).click()
  await dialog.getByRole('textbox', { name: 'GitHub project' }).fill('https://github.com/smtest/newapp')
  await dialog.getByRole('button', { name: 'Look up' }).click()
  const found = dialog.getByRole('definition')
  await expect(found.filter({ hasText: new RegExp(`^${name.replace(/\./g, '\\.')}$`) })).toBeVisible()
  await expect(found.filter({ hasText: /^GitHub’s digest$/ })).toBeVisible()
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id} — ${v.help} (${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')})`)).toEqual([])
  // A file that doesn't match its digest: deleted, nothing to review
  await dialog.getByRole('button', { name: 'Review…' }).click()
  await expect(dialog.getByRole('status')).toContainText('doesn’t match its published checksum, so it was deleted and not used', { timeout: 120_000 })
  await expect(dialog.getByRole('region', { name: 'Review the install' })).toHaveCount(0)
  await app.evaluate((_e, d) => Object.assign((globalThis as unknown as { smGithub: { files: Record<string, string> } }).smGithub.files, d), { [base + name]: good.toString('base64') })
  await dialog.getByRole('button', { name: 'Review…' }).click()
  const review = dialog.getByRole('region', { name: 'Review the install' })
  const dest = path.join(home, 'Applications', name)
  await expect(review).toContainText(`Saved as ${dest}, and made executable.`, { timeout: 120_000 })
  await expect(review).toContainText(/checked against GitHub.s digest/)
  if (shots) await page.screenshot({ path: path.join(shots, 'install-review.png') })
  await review.getByRole('button', { name: 'Install' }).click()
  await expect(dialog.getByRole('status')).toHaveText('NewApp is installed, and its updates are checked under Updates.', { timeout: 300_000 })
  expect(readFileSync(dest).equals(good)).toBe(true)
  expect(statSync(dest).mode & 0o111).toBeTruthy()
  const tracked = JSON.parse(readFileSync(path.join(userData, 'github-apps.json'), 'utf8')) as { repo: string; appId: string }[]
  expect(tracked).toEqual([expect.objectContaining({ repo: 'smtest/newapp', appId: `appimage:${dest}` })])
  const history = await page.evaluate(() => window.simpleManager.activityList())
  expect(history[0]).toMatchObject({ module: 'applications', action: 'Installed NewApp', outcome: 'ok' })
  expect(readdirSync(path.join(userData, 'downloads'))).toEqual([])
  // Tracked for real: the next release shows under Updates
  const next = { ...release, tag_name: 'v2.1.0', html_url: release.html_url.replace('2.0.0', '2.1.0'), assets: release.assets.map((a) => ({ ...a, name: a.name.replace('2.0.0', '2.1.0'), browser_download_url: a.browser_download_url.replace(/2\.0\.0/g, '2.1.0') })) }
  await app.evaluate((_e, rel) => ((globalThis as unknown as { smGithub: { releases: Record<string, unknown[]> } }).smGithub.releases['smtest/newapp'] = rel), [next, release])
  await dialog.getByRole('button', { name: 'Close' }).last().click()
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Updates/ }).click()
  await expect(page.getByRole('status').filter({ hasText: /checked/ })).toBeVisible({ timeout: 300_000 })
  await page.getByRole('button', { name: 'Check again' }).click() // the wizard's lookup is still cached (10 minutes)
  await expect(page.getByRole('checkbox', { name: 'Update NewApp' })).toBeVisible({ timeout: 300_000 })
  await expect(page.getByRole('button', { name: /^NewApp/ })).toContainText('2.0.0 → v2.1.0')
  await app.close()
})

test('install wizard: a dropped AppImage, and one from a download address (https only, also after redirects)', async () => {
  test.skip(process.platform !== 'linux', 'AppImages are Linux-only')
  test.setTimeout(600_000)
  const home = tempDir('sm-home-')
  const userData = tempDir('sm-profile-')
  const src = path.join(home, 'Downloads', 'Dropped-2.0.AppImage')
  mkdirSync(path.dirname(src), { recursive: true })
  const dropped = '#!/bin/sh\nenv > "$HOME/opened-env.tmp" && mv "$HOME/opened-env.tmp" "$HOME/opened-env"\n'
  writeFileSync(src, dropped)
  const fetched = Buffer.from('#!/bin/sh\necho fetched\n')
  const sha = createHash('sha256').update(fetched).digest('hex')
  const { app, page } = await launch({ userData, env: { HOME: home, XDG_DATA_HOME: path.join(home, '.local', 'share') } })
  await fakeGithub(app, {}, { 'https://dl.example.org/apps/Fetched%20App-3.0.AppImage': fetched.toString('base64'), 'https://dl.example.org/apps/moved.AppImage': 'redirect:http://dl.example.org/apps/Fetched%20App-3.0.AppImage' })
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Applications/ }).click()
  await page.getByRole('button', { name: 'Install…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Install an app' })
  await dialog.getByRole('radio', { name: 'A file' }).click()
  const review = dialog.getByRole('region', { name: 'Review the install' })
  // A drop. Playwright can't drag from the desktop: the File comes from a file input, backed by the real file as a
  // dropped one is, so the preload reads its real path
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<input type="file" id="sm-drop-src" hidden>'))
  await page.locator('#sm-drop-src').setInputFiles(src)
  const dt = await page.evaluateHandle(() => {
    const d = new DataTransfer()
    d.items.add((document.getElementById('sm-drop-src') as HTMLInputElement).files![0])
    return d
  })
  await dialog.getByText('or drop it here').dispatchEvent('drop', { dataTransfer: dt })
  await expect(review).toContainText(`You chose ${src}.`)
  await review.getByRole('button', { name: 'Install' }).click()
  await expect(dialog.getByRole('status')).toHaveText(/is installed\.$/, { timeout: 120_000 })
  const installed = path.join(home, 'Applications', 'Dropped-2.0.AppImage')
  expect(readFileSync(installed, 'utf8')).toBe(dropped)
  // Then: an app menu entry of its own, opening it (without Simple Manager's own surroundings), its folder
  const after = dialog.getByRole('group', { name: 'Now that it is installed' })
  await after.getByRole('button', { name: 'Add to the app menu' }).click()
  await expect(dialog.getByRole('status')).toHaveText(/ is in your app menu\.$/)
  const menu = path.join(home, '.local', 'share', 'applications')
  const entry = path.join(menu, `simple-manager-${createHash('sha256').update(installed).digest('hex').slice(0, 12)}.desktop`)
  expect(readdirSync(menu)).toEqual([path.basename(entry)])
  expect(readFileSync(entry, 'utf8')).toContain(`\nExec="${installed}" %U\n`)
  await after.getByRole('button', { name: 'Open' }).click()
  await expect(dialog.getByRole('status')).toHaveText(/ is starting\.$/)
  await expect.poll(() => existsSync(path.join(home, 'opened-env')), { timeout: 30_000 }).toBe(true)
  const env = readFileSync(path.join(home, 'opened-env'), 'utf8')
  expect(env).toContain(`HOME=${home}\n`)
  expect(env).not.toMatch(/^(SIMPLE_MANAGER_USER_DATA|SM_UPDATE_URL|ELECTRON_\w*|APPIMAGE|APPDIR|OWD|ARGV0)=/m)
  // run as an AppImage (SM_PACKAGED=….AppImage), Simple Manager itself has them, so the line above means something.
  // (OWD is set only when the AppImage is mounted, not with APPIMAGE_EXTRACT_AND_RUN=1, used where FUSE 2 is missing.)
  if (process.env.SM_PACKAGED?.endsWith('.AppImage')) expect(await app.evaluate(() => ['APPIMAGE', 'APPDIR', 'ARGV0'].filter((k) => process.env[k]))).toEqual(['APPIMAGE', 'APPDIR', 'ARGV0'])
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { smShown: string[] }
    g.smShown = []
    shell.showItemInFolder = (p: string) => void g.smShown.push(p)
  })
  await after.getByRole('button', { name: 'Show in folder' }).click()
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { smShown: string[] }).smShown)).toEqual([installed])
  // A download address: http, and an https address that redirects to http, are refused before anything is kept
  await dialog.getByRole('radio', { name: 'A file' }).click()
  const address = dialog.getByRole('textbox', { name: 'Or its download address' })
  await address.fill('http://dl.example.org/apps/Fetched%20App-3.0.AppImage')
  await dialog.getByRole('button', { name: 'Download' }).click()
  await expect(dialog.getByRole('status')).toHaveText('Only https addresses are used, so nothing can change the file on its way.')
  await address.fill('https://dl.example.org/apps/moved.AppImage')
  await dialog.getByRole('button', { name: 'Download' }).click()
  await expect(dialog.getByRole('status')).toHaveText('https://dl.example.org/apps/moved.AppImage sent Simple Manager away from https.')
  expect(readdirSync(path.join(userData, 'downloads'))).toEqual([])
  await address.fill('https://dl.example.org/apps/Fetched%20App-3.0.AppImage')
  await address.press('Enter')
  await expect(review).toContainText(`Downloaded from https://dl.example.org/apps/Fetched%20App-3.0.AppImage. Simple Manager can’t check where it came from: if its publisher gives a SHA-256 checksum, compare it with ${sha}.`)
  if (shots) await page.screenshot({ path: path.join(shots, 'install-url.png') })
  await review.getByRole('button', { name: 'Install' }).click()
  await expect(dialog.getByRole('status')).toHaveText(/is installed\.$/, { timeout: 120_000 })
  expect(readFileSync(path.join(home, 'Applications', 'Fetched App-3.0.AppImage')).equals(fetched)).toBe(true)
  expect(existsSync(path.join(userData, 'github-apps.json'))).toBe(false)
  expect(readdirSync(path.join(userData, 'downloads'))).toEqual([])
  const history = await page.evaluate(() => window.simpleManager.activityList())
  expect(history[0].detail).toBe(`Fetched App-3.0.AppImage, downloaded from https://dl.example.org/apps/Fetched%20App-3.0.AppImage (SHA-256 ${sha})`)
  expect(history[1].detail).toContain(`a file you chose (${src})`)
  // Removed (to the Trash): its menu entry goes too
  await dialog.getByRole('button', { name: 'Close' }).last().click()
  await page.getByRole('button', { name: /^Dropped/ }).click({ timeout: 120_000 })
  await page.getByRole('button', { name: 'Remove…' }).click()
  const remove = page.getByRole('dialog', { name: /^Remove / })
  await remove.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(remove.getByRole('status')).toHaveText(/ was removed\.$/, { timeout: 180_000 }) // it scans everything again to be sure
  expect(existsSync(installed)).toBe(false)
  expect(existsSync(entry)).toBe(false)
  await app.close()
})

test('install wizard: an AppImage the user chose, said to be unchecked, and not tracked', async () => {
  test.skip(process.platform !== 'linux', 'AppImages are Linux-only')
  test.setTimeout(300_000)
  const home = tempDir('sm-home-')
  const userData = tempDir('sm-profile-')
  const src = path.join(home, 'Downloads', 'Mine-1.0.AppImage')
  mkdirSync(path.dirname(src), { recursive: true })
  const bytes = Buffer.from('#!/bin/sh\necho mine\n')
  writeFileSync(src, bytes)
  const sha = createHash('sha256').update(bytes).digest('hex')
  const { app, page } = await launch({ userData, env: { HOME: home, XDG_DATA_HOME: path.join(home, '.local', 'share') } })
  const pick = (p: string | null) => app.evaluate(({ dialog }, f) => void (dialog.showOpenDialog = (async () => ({ canceled: !f, filePaths: f ? [f] : [] })) as never), p)
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Applications/ }).click()
  await page.getByRole('button', { name: 'Install…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Install an app' })
  await dialog.getByRole('radio', { name: 'A file' }).click()
  await pick(null) // cancelled: nothing happens
  await dialog.getByRole('button', { name: 'Choose a file…' }).click()
  await expect(dialog.getByRole('status')).toHaveText('')
  await pick(path.join(home, '.bashrc'))
  await dialog.getByRole('button', { name: 'Choose a file…' }).click()
  await expect(dialog.getByRole('status')).toHaveText('.bashrc isn’t an RPM or deb package or an AppImage.')
  await pick(src)
  await dialog.getByRole('button', { name: 'Choose a file…' }).click()
  const review = dialog.getByRole('region', { name: 'Review the install' })
  await expect(review).toContainText('Mine-1.0.AppImage (a file you chose)')
  await expect(review).toContainText(`Simple Manager can’t check where it came from: if its publisher gives a SHA-256 checksum, compare it with ${sha}.`)
  await expect(review).toContainText('Its updates aren’t checked')
  if (shots) await page.screenshot({ path: path.join(shots, 'install-file.png') })
  await review.getByRole('button', { name: 'Install' }).click()
  await expect(dialog.getByRole('status')).toHaveText(/^Mine is installed\.$|^Mine-1\.0\.AppImage is installed\.$/, { timeout: 120_000 })
  const dest = path.join(home, 'Applications', 'Mine-1.0.AppImage')
  expect(readFileSync(dest).equals(bytes)).toBe(true)
  expect(statSync(dest).mode & 0o111).toBeTruthy()
  expect(existsSync(path.join(userData, 'github-apps.json'))).toBe(false)
  expect(readdirSync(path.join(userData, 'downloads'))).toEqual([])
  const history = await page.evaluate(() => window.simpleManager.activityList())
  expect(history[0]).toMatchObject({ module: 'applications', outcome: 'ok', detail: expect.stringContaining(sha) })
  // The same file again: refused, and its copy deleted at once
  await pick(src)
  await dialog.getByRole('button', { name: 'Choose a file…' }).click()
  await expect(review.getByRole('list', { name: 'Why it can’t be installed' })).toContainText(`${dest} already exists.`)
  await expect(review.getByRole('button', { name: 'Install' })).toBeDisabled()
  await expect.poll(() => readdirSync(path.join(userData, 'downloads'))).toEqual([])
  await app.close()
})

test('open with: a file Simple Manager is opened with goes to its install review, also when it is already open', async () => {
  test.skip(process.platform !== 'linux', 'installing files is Linux-only')
  test.setTimeout(240_000)
  const home = tempDir('sm-home-')
  const userData = tempDir('sm-profile-')
  const first = path.join(home, 'Downloads', 'First-1.0.AppImage')
  const second = path.join(home, 'Downloads', 'Second 2.0.AppImage')
  mkdirSync(path.dirname(first), { recursive: true })
  writeFileSync(first, '#!/bin/sh\necho first\n')
  writeFileSync(second, '#!/bin/sh\necho second\n')
  const env = { HOME: home, XDG_DATA_HOME: path.join(home, '.local', 'share') }
  const { app, page } = await launch({ userData, env, args: ['--a-chromium-switch', first] })
  const dialog = page.getByRole('dialog', { name: 'Install an app' })
  const review = dialog.getByRole('region', { name: 'Review the install' })
  await expect(review).toContainText('First-1.0.AppImage (a file you chose)')
  await page.waitForTimeout(1000)
  expect(existsSync(path.join(home, 'Applications'))).toBe(false) // nothing is installed before the Install button
  // Opened with another file while open, as the desktop entry's %U does (a file:// address): this window shows it
  const exe = process.env.SM_PACKAGED ?? ((await import('electron')).default as unknown as string)
  const uri = pathToFileURL(second).href
  // --no-sandbox as Playwright gives the first copy (Ubuntu 24.04 runners refuse Chromium's sandbox)
  const other = spawn(exe, [...(process.env.SM_PACKAGED ? [] : ['.']), '--no-sandbox', uri], { env: { ...process.env, ...env, SIMPLE_MANAGER_USER_DATA: userData }, stdio: ['ignore', 'ignore', 'pipe'] })
  let err = ''
  other.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-4000)))
  expect(await new Promise((done) => other.on('exit', done)), err).toBe(0) // it hands the file over and quits
  await expect(review).toContainText('Second 2.0.AppImage (a file you chose)')
  if (shots) await page.screenshot({ path: path.join(shots, 'open-with.png') })
  await review.getByRole('button', { name: 'Install' }).click()
  await expect(dialog.getByRole('status')).toHaveText(/is installed\.$/, { timeout: 120_000 })
  expect(readFileSync(path.join(home, 'Applications', 'Second 2.0.AppImage'), 'utf8')).toContain('echo second')
  await quit(app)
})

test('open with: a package that only installs goes on to the password prompt; a blocked one stops at its review', async () => {
  test.skip(process.platform !== 'linux', 'installing files is Linux-only')
  const { app, page } = await launch({ userData: tempDir('sm-profile-') })
  // Main's answers are stood in: a real install would ask this computer for a password
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { smRuns: string[]; smBlocked: string[] }
    g.smRuns = []
    g.smBlocked = []
    const plan = () => ({ ok: true, value: { token: 't', repo: null, file: 'demo-1.0.rpm', by: 'a file you chose', how: 'packagekit', packages: [{ name: 'demo', version: '1.0', arch: 'noarch', repo: '', action: 'install', role: 'selected' }], blocked: g.smBlocked, notes: [], needsPassword: true } })
    ipcMain.removeHandler('install:opened')
    ipcMain.handle('install:opened', plan)
    ipcMain.removeHandler('install:run')
    ipcMain.handle('install:run', (_e, t: string) => (g.smRuns.push(t), { ok: true, value: { name: 'demo', appImage: null, message: 'demo is installed.' } }))
  })
  const runs = () => app.evaluate(() => (globalThis as unknown as { smRuns: string[] }).smRuns)
  const open = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('install:opened'))
  const dialog = page.getByRole('dialog', { name: 'Install an app' })
  await open()
  await expect(dialog.getByRole('status')).toHaveText('demo is installed.')
  expect(await runs()).toEqual(['t'])
  await app.evaluate(() => void (globalThis as unknown as { smBlocked: string[] }).smBlocked.push('It would remove other packages: sudo.'))
  await open()
  const review = dialog.getByRole('region', { name: 'Review the install' })
  await expect(review.getByRole('list', { name: 'Why it can’t be installed' })).toContainText('sudo')
  await expect(review.getByRole('button', { name: 'Install' })).toBeDisabled()
  expect(await runs()).toEqual(['t'])
  await quit(app)
})

test('other sources: a page to check by hand, a signed manifest, and an electron-builder feed that updates an AppImage', async () => {
  test.skip(process.platform !== 'linux', 'AppImages are Linux-only')
  test.setTimeout(900_000)
  const home = tempDir('sm-home-')
  const data = path.join(home, '.local', 'share')
  const apps = path.join(home, 'Applications')
  mkdirSync(apps, { recursive: true })
  writeFileSync(path.join(apps, 'SmFeed-1.0.0.AppImage'), '#!/bin/sh\necho 1.0.0\n', { mode: 0o755 })
  const fileName = process.arch === 'arm64' ? 'SmFeed-1.1.0-arm64.AppImage' : 'SmFeed-1.1.0.AppImage'
  const good = Buffer.from('#!/bin/sh\necho 1.1.0\n' + 'f'.repeat(2048))
  const feedUrl = 'https://dl.example.org/smfeed/latest-linux.yml'
  const fileUrl = `https://dl.example.org/smfeed/${fileName}`
  const yml = `version: 1.1.0\nfiles:\n  - url: ${fileName}\n    sha512: ${createHash('sha512').update(good).digest('base64')}\n    size: ${good.length}\nreleaseDate: '2026-12-01T00:00:00.000Z'\nreleaseNotes: Faster frobnication.\n`
  // A signed manifest of an older version (as an old one replayed would be), and a key that didn't sign it
  const signer = generateKeyPairSync('ed25519')
  const raw = (k: KeyObject) => k.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
  const manifestUrl = 'https://example.org/smfeed/manifest.json'
  const manifest = Buffer.from(JSON.stringify({ version: '0.9.0', files: [{ url: fileUrl.replace('1.1.0', '0.9.0'), sha256: '0'.repeat(64) }] }))
  const files = { 'https://dl.example.org/smfeed/moved.yml': 'redirect:http://dl.example.org/smfeed/latest-linux.yml', 'https://dl.example.org/smfeed/latest': `redirect:${feedUrl}`, 'http://dl.example.org/smfeed/latest-linux.yml': Buffer.from(yml).toString('base64'), [feedUrl]: Buffer.from(yml).toString('base64'), [fileUrl]: Buffer.from(good).fill(0x41, 25, 30).toString('base64'), [manifestUrl]: manifest.toString('base64'), [`${manifestUrl}.sig`]: sign(null, manifest, signer.privateKey).toString('base64') }

  const userData = tempDir('sm-profile-')
  const { app, page } = await launch({ userData, env: { HOME: home, XDG_DATA_HOME: data } })
  await fakeGithub(app, {}, files)
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Updates/ }).click()
  await expect(page.getByText(/available · checked|No updates from .+ · checked/)).toBeVisible({ timeout: 300_000 })
  const open = async () => {
    await page.getByRole('button', { name: 'Other sources…' }).click()
    const d = page.getByRole('dialog', { name: 'Other update sources' })
    await d.getByRole('combobox', { name: 'Installed app' }).selectOption({ label: 'SmFeed 1.0.0' })
    return d
  }

  // Only a page: listed to check by hand, and an http address is refused
  let d = await open()
  await d.getByRole('radio', { name: 'Only a web page' }).click()
  await d.getByRole('textbox', { name: 'Page address' }).fill('http://example.org/smfeed')
  await d.getByRole('button', { name: 'Look up' }).click()
  await expect(d.getByRole('status')).toHaveText('Enter the https address its publisher gives.')
  await d.getByRole('textbox', { name: 'Page address' }).fill('https://example.org/smfeed')
  await d.getByRole('button', { name: 'Look up' }).click()
  await d.getByRole('button', { name: 'Add' }).click()
  await expect(d.getByRole('region', { name: 'Your other sources' })).toContainText('Only a web page · https://example.org/smfeed')
  await d.getByRole('button', { name: 'Close' }).last().click()
  const byHand = page.getByRole('region', { name: 'Check these yourself' })
  await expect(byHand).toContainText('SmFeed — Its publisher has no update feed that Simple Manager can read', { timeout: 300_000 })
  await expect(byHand.getByRole('button', { name: 'Open SmFeed’s update page' })).toBeVisible()

  // A signed manifest: refused with another key; with the right one, an older version isn't offered
  d = await open()
  await d.getByRole('radio', { name: 'Signed manifest' }).click()
  await d.getByRole('textbox', { name: 'Manifest address' }).fill(manifestUrl)
  await d.getByRole('textbox', { name: /^Publisher’s public key/ }).fill(raw(generateKeyPairSync('ed25519').publicKey))
  await d.getByRole('button', { name: 'Look up' }).click()
  await expect(d.getByRole('status')).toHaveText(`The manifest’s signature (${manifestUrl}.sig) isn’t by the key you entered, so it isn’t used.`, { timeout: 60_000 })
  await d.getByRole('textbox', { name: /^Publisher’s public key/ }).fill(raw(signer.publicKey))
  await d.getByRole('button', { name: 'Look up' }).click()
  await expect(d.getByRole('definition').filter({ hasText: /^Version 0\.9\.0 is older than yours, so it isn’t offered\.$/ })).toBeVisible({ timeout: 60_000 })
  await expect(d.getByRole('definition').filter({ hasText: /^the manifest signed by the key you entered$/ })).toBeVisible()

  // A feed that redirects to http: refused, though what it sends would be fine
  await d.getByRole('radio', { name: 'Update feed (latest-linux.yml)' }).click()
  await d.getByRole('textbox', { name: 'Feed address' }).fill('https://dl.example.org/smfeed/moved.yml')
  await d.getByRole('button', { name: 'Look up' }).click()
  await expect(d.getByRole('status')).toHaveText('https://dl.example.org/smfeed/moved.yml sent Simple Manager away from https.', { timeout: 60_000 })

  // The feed (through an https redirect, which is fine): newer, checked against its SHA-512
  await d.getByRole('textbox', { name: 'Feed address' }).fill('https://dl.example.org/smfeed/latest')
  await d.getByRole('button', { name: 'Look up' }).click()
  await expect(d.getByRole('definition').filter({ hasText: /^Version 1\.1\.0 is newer than yours\.$/ })).toBeVisible({ timeout: 60_000 })
  await expect(d.getByRole('definition').filter({ hasText: 'the update feed’s SHA-512 checksum, from dl.example.org (as trustworthy as that server)' })).toBeVisible()
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id} — ${v.help} (${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')})`)).toEqual([])
  if (shots) await page.screenshot({ path: path.join(shots, 'other-sources.png') })
  await d.getByRole('button', { name: 'Add' }).click()
  await expect(d.getByRole('region', { name: 'Your other sources' }).getByRole('listitem')).toHaveCount(1) // one source per app
  await d.getByRole('button', { name: 'Close' }).last().click()

  const mine = page.getByRole('checkbox', { name: 'Update SmFeed' })
  await expect(mine).toBeVisible({ timeout: 300_000 })
  await expect(byHand).toHaveCount(0)
  await mine.check()
  await page.getByRole('button', { name: 'Review 1 update…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Review updates' })
  await expect(dialog.getByRole('region', { name: 'Other sources' })).toContainText('doesn’t match its published checksum, so it was deleted and not used', { timeout: 120_000 })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await app.evaluate((_e, f) => Object.assign((globalThis as unknown as { smGithub: { files: Record<string, string> } }).smGithub.files, f), { [fileUrl]: good.toString('base64') })
  await page.getByRole('button', { name: 'Review 1 update…' }).click()
  await expect(dialog.getByRole('region', { name: 'Other sources' })).toContainText(`${fileName}, downloaded and checked against the update feed’s SHA-512 checksum`, { timeout: 120_000 })
  await dialog.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(dialog.getByRole('status').first()).toHaveText(/^Installed: /, { timeout: 300_000 })
  expect(readFileSync(path.join(apps, fileName)).equals(good)).toBe(true)
  expect(existsSync(path.join(apps, 'SmFeed-1.0.0.AppImage'))).toBe(false)
  const saved = JSON.parse(readFileSync(path.join(userData, 'custom-sources.json'), 'utf8')) as { appId: string }[]
  expect(saved.map((s) => s.appId)).toEqual([expect.stringMatching(new RegExp(`${fileName.replace(/\./g, '\\.')}$`))]) // still followed
  await dialog.getByRole('button', { name: 'Close' }).last().click()
  await expect(page.getByText(/available · checked|No updates from .+ · checked/)).toBeVisible({ timeout: 300_000 })
  await expect(mine).toHaveCount(0, { timeout: 300_000 })
  await expect(page.getByText(/SmFeed \(https:\/\/dl\.example\.org/)).toHaveCount(0) // not "isn't on this computer any more"
  await app.close()
})

test('automatic updates: a signed AppImage update installs by itself; a new major version and an unsigned one wait', async () => {
  test.skip(process.platform !== 'linux', 'AppImages are Linux-only')
  test.setTimeout(600_000)
  const home = tempDir('sm-home-')
  const apps = path.join(home, 'Applications')
  mkdirSync(apps, { recursive: true })
  const arch = process.arch === 'arm64' ? '-arm64' : ''
  const signer = generateKeyPairSync('ed25519')
  const key = signer.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
  const files: Record<string, string> = {}
  const sources: unknown[] = []
  const bytes = (n: string, v: string) => Buffer.from(`#!/bin/sh\necho ${n} ${v}\n`)
  for (const [n, to, kind] of [['SmAuto', '1.1.0', 'signed'], ['SmMajor', '2.0.0', 'signed'], ['SmSum', '1.1.0', 'electron']] as const) {
    const old = path.join(apps, `${n}-1.0.0.AppImage`)
    writeFileSync(old, bytes(n, '1.0.0'), { mode: 0o755 })
    const file = `${n}-${to}${arch}.AppImage`
    const url = `https://dl.example.org/${n}/${file}`
    files[url] = bytes(n, to).toString('base64')
    const feed = `https://dl.example.org/${n}/${kind === 'signed' ? 'manifest.json' : 'latest-linux.yml'}`
    if (kind === 'signed') {
      const m = Buffer.from(JSON.stringify({ version: to, files: [{ url, sha256: createHash('sha256').update(bytes(n, to)).digest('hex') }] }))
      files[feed] = m.toString('base64')
      files[`${feed}.sig`] = sign(null, m, signer.privateKey).toString('base64')
    } else files[feed] = Buffer.from(`version: ${to}\nfiles:\n  - url: ${file}\n    sha512: ${createHash('sha512').update(bytes(n, to)).digest('base64')}\n`).toString('base64')
    sources.push({ appId: `appimage:${old}`, name: n, kind, url: feed, key: kind === 'signed' ? key : null, pattern: null, version: null })
  }
  const userData = tempDir('sm-profile-')
  writeFileSync(path.join(userData, 'custom-sources.json'), JSON.stringify(sources))
  const { app, page } = await launch({ userData, env: { HOME: home, XDG_DATA_HOME: path.join(home, '.local', 'share'), SM_AUTO_DELAY_MS: '2000' } })
  await fakeGithub(app, {}, files)
  // Conditions first (CI has no NetworkManager to say the network is unmetered), then the mode, turned on only now so
  // the runner (checking every 6 s here) neither reaches the network before the stand-in nor sees half the settings
  await page.evaluate(() => window.simpleManager.settingsSet({ autoOnBattery: true, autoUnmetered: false }))
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Settings/ }).click()
  await page.getByRole('radio', { name: 'Install verified ones' }).click()
  await expect(page.getByRole('switch', { name: 'Install automatic updates on battery' })).toBeChecked()
  await expect(page.getByRole('switch', { name: 'Install automatic updates only on unmetered networks' })).not.toBeChecked()
  const axe = await new AxeBuilder({ page }).setLegacyMode(true).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  expect(axe.violations.map((v) => `${v.id} — ${v.help} (${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')})`)).toEqual([])
  if (shots) await page.getByText('Only between').scrollIntoViewIfNeeded().then(() => page.screenshot({ path: path.join(shots, 'auto-updates.png') }))
  const history = () => page.evaluate(() => window.simpleManager.activityList())
  await expect.poll(async () => (await history()).find((h) => h.action === 'Automatic updates')?.detail ?? '', { timeout: 480_000, intervals: [3000] }).toMatch(/^Installed: SmAuto\. Waiting for you\. /)
  const detail = (await history()).find((h) => h.action === 'Automatic updates')!.detail!
  // Grouped by reason, apps first (CI runners also have dozens of system package updates waiting)
  expect(detail).toContain('It is a new major version, or one Simple Manager can’t compare: approve it yourself: SmMajor')
  expect(detail).toContain('Its download is checked against a published checksum, not signed by its publisher: SmSum')
  expect(readFileSync(path.join(apps, `SmAuto-1.1.0${arch}.AppImage`), 'utf8')).toBe('#!/bin/sh\necho SmAuto 1.1.0\n')
  expect(existsSync(path.join(apps, 'SmAuto-1.0.0.AppImage'))).toBe(false)
  expect(readdirSync(apps).sort()).toEqual([`SmAuto-1.1.0${arch}.AppImage`, 'SmMajor-1.0.0.AppImage', 'SmSum-1.0.0.AppImage'])
  expect((await history()).some((h) => h.action === 'Updated Other sources: SmAuto' && h.outcome === 'ok')).toBe(true)
  // The details say why the others wait, and an app can be kept for yourself
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Updates/ }).click()
  await page.getByRole('button', { name: /^SmMajor/ }).click({ timeout: 300_000 })
  await expect(page.getByText('It is a new major version, or one Simple Manager can’t compare: approve it yourself.')).toBeVisible()
  // A slow save (on CI main was still busy with the runner) mustn't make the box spring back: settings are shown at
  // once. Wraps the app's own handler (sender check included) through Electron's internal map, test-only.
  await app.evaluate(({ ipcMain }) => {
    const h = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers.get('settings:set')!
    ipcMain.removeHandler('settings:set')
    ipcMain.handle('settings:set', async (...a) => { await new Promise((r) => setTimeout(r, 1500)); return h(...a) })
  })
  await page.getByRole('checkbox', { name: 'I’ll update SmMajor myself' }).check()
  await expect.poll(async () => (await page.evaluate(() => window.simpleManager.settingsGet())).autoExcept).toEqual([expect.stringMatching(/SmMajor|appimage:/)])
  await app.close()
})
