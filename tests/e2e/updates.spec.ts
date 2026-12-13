import { expect, test } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { launch, quit, tempDir } from './helpers'

const shots = process.env.SM_SHOTS

test('updates: checks this computer, on every system', async () => {
  const { app, page } = await launch()
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: /^Updates/ }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Updates')
  if (process.platform === 'win32') {
    // Nothing is checked on Windows yet: it must say so, with no button pretending to check
    await expect(page.getByText('Simple Manager can’t check for updates on this system yet.')).toBeVisible({ timeout: 300_000 })
    await expect(page.getByRole('button', { name: 'Check again' })).toHaveCount(0)
  } else {
    // Updates, or "no updates from" the sources that were checked, never a bare "up to date"
    await expect(page.getByText(/available · checked|No updates from .+ · checked|Simple Manager can’t check/)).toBeVisible({ timeout: 300_000 })
    await expect(page.getByText(/^Not (checked|covered) yet: /)).toBeVisible()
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
    await expect(mine).toHaveCount(0)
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
