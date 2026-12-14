import { test, expect } from '@playwright/test'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { launch, quit, tempDir } from './helpers'

// On Linux an unpacked build counts as an AppImage, and electron-updater's AppImage updater stays off unless
// APPIMAGE names the running image: point it at a stand-in file (the test never installs).
const linuxAppImage = (): Record<string, string> => {
  if (process.platform !== 'linux') return {}
  const file = path.join(tempDir(), 'simple-manager.AppImage')
  writeFileSync(file, '')
  return { APPIMAGE: file }
}

/** Update bytes: on Linux a script, so installing (which runs the new AppImage once) leaves a mark beside it. */
const updatePayload = () =>
  Buffer.concat([Buffer.from('#!/bin/sh\ntouch "$(dirname "$0")/installed-copy-ran"\nexit 0\n#'), Buffer.from(randomBytes(2048).toString('hex'))])

// The updater against a local release feed. Packaged builds only: development builds never check.
test.skip(!process.env.SM_PACKAGED, 'set SM_PACKAGED to the packaged executable')

/** A release 99.0.0 with one file per installer type, and release information signed by `metaKey` (if any). */
async function serveRelease(meta: 'missing' | 'untrusted-key') {
  const payload = randomBytes(4096)
  const sha512 = createHash('sha512').update(payload).digest('base64')
  const names = ['AppImage', 'deb', 'rpm', 'exe', 'zip'].map((ext) => `simple-manager-99.0.0.${ext}`)
  const feed = `version: 99.0.0\nfiles:\n${names.map((n) => `  - url: ${n}\n    sha512: ${sha512}\n    size: ${payload.length}`).join('\n')}\npath: ${names[4]}\nsha512: ${sha512}\nreleaseDate: '2026-01-01T00:00:00.000Z'\n`
  const metaJson = JSON.stringify({ app: 'simple-manager', version: '99.0.0', channel: 'stable', issued: '2026-01-01T00:00:00Z', files: Object.fromEntries(names.map((n) => [n, { sha256: createHash('sha256').update(payload).digest('hex'), size: payload.length }])) })
  // Signed correctly, but with a key the app does not trust: exactly what an attacker who controls the feed can make.
  const { privateKey } = generateKeyPairSync('ed25519')
  const sig = sign(null, Buffer.from(metaJson), privateKey).toString('base64')
  const requests: string[] = []
  const server = createServer((req, res) => {
    const name = (req.url ?? '').split('?')[0].slice(1)
    requests.push(name)
    if (/^latest(-linux(-arm64)?|-mac)?\.yml$/.test(name)) return void res.end(feed)
    if (meta === 'untrusted-key' && name === 'release-meta.json') return void res.end(metaJson)
    if (meta === 'untrusted-key' && name === 'release-meta.json.sig') return void res.end(sig)
    if (names.includes(name)) return void res.end(payload)
    res.statusCode = 404
    res.end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { server, requests, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

for (const meta of ['missing', 'untrusted-key'] as const) {
  test(`an update without trusted signed release information is refused before download (${meta})`, async () => {
    const rel = await serveRelease(meta)
    const { app, page } = await launch({ settings: { updateCheck: false }, env: { SM_UPDATE_URL: rel.url, ...linuxAppImage() } })
    try {
      await app.evaluate(({ dialog }) => {
        const log: string[] = []
        ;(globalThis as { smLog?: string[] }).smLog = log
        dialog.showMessageBox = (async (...args: { message: string; detail?: string }[]) => {
          const o = args[args.length - 1]
          log.push(`${o.message} | ${o.detail ?? ''}`)
          return { response: 1, checkboxChecked: false }
        }) as never
      })
      await page.evaluate(() => window.simpleManager.checkForUpdates())
      const log = (await app.evaluate(() => (globalThis as { smLog?: string[] }).smLog)) ?? []
      expect(log).toHaveLength(1)
      expect(log[0]).toMatch(/^Couldn’t update Simple Manager \| .*Nothing was installed\.$/)
      expect(log[0]).toMatch(meta === 'missing' ? /no signed release information/ : /not signed by a trusted Simple Manager key/)
      // The installer itself was never requested.
      expect(rel.requests.filter((r) => r.startsWith('simple-manager-99'))).toEqual([])
      const entries = await page.evaluate(() => window.simpleManager.activityList())
      expect(entries[0]).toMatchObject({ module: 'updates', action: 'Refused Simple Manager 99.0.0', outcome: 'failed' })
    } finally {
      await quit(app)
      rel.server.close()
    }
  })
}

// The full path, verified download included. CI can't run it (the release key is offline by design): build a local
// package that also trusts a throwaway key, then run with SM_REHEARSAL_KEY=<its private key file> (see TESTING.md).
for (const variant of ['good', 'tampered'] as const)
test(`a signed update is downloaded, verified and offered for restart (${variant})`, async () => {
  test.skip(!process.env.SM_REHEARSAL_KEY, 'set SM_REHEARSAL_KEY to a private key the packaged build trusts')
  const key = readFileSync(process.env.SM_REHEARSAL_KEY!, 'utf8')
  const payload = updatePayload()
  const sha512 = createHash('sha512').update(payload).digest('base64')
  const names = ['AppImage', 'deb', 'rpm', 'exe', 'zip'].map((ext) => `simple-manager-99.0.0.${ext}`)
  const feed = `version: 99.0.0\nfiles:\n${names.map((n) => `  - url: ${n}\n    sha512: ${sha512}\n    size: ${payload.length}`).join('\n')}\npath: ${names[4]}\nsha512: ${sha512}\nreleaseDate: '2026-01-01T00:00:00.000Z'\n`
  // tampered: the feed's own sha512 matches what is served, but the signed release says other bytes.
  const signedBytes = variant === 'good' ? payload : randomBytes(4096)
  const metaJson = JSON.stringify({ app: 'simple-manager', version: '99.0.0', channel: 'stable', issued: '2026-01-01T00:00:00Z', files: Object.fromEntries(names.map((n) => [n, { sha256: createHash('sha256').update(signedBytes).digest('hex'), size: payload.length }])) })
  const { createPrivateKey } = await import('node:crypto')
  const sig = sign(null, Buffer.from(metaJson), createPrivateKey(key)).toString('base64')
  const server = createServer((req, res) => {
    const name = (req.url ?? '').split('?')[0].slice(1)
    if (/^latest(-linux(-arm64)?|-mac)?\.yml$/.test(name)) return void res.end(feed)
    if (name === 'release-meta.json') return void res.end(metaJson)
    if (name === 'release-meta.json.sig') return void res.end(sig)
    if (names.includes(name)) return void res.end(payload)
    res.statusCode = 404
    res.end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const appImage = linuxAppImage()
  const { app, page } = await launch({ settings: { updateCheck: false }, env: { SM_UPDATE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, ...appImage } })
  try {
    await app.evaluate(({ dialog }) => {
      const log: string[] = []
      ;(globalThis as { smLog?: string[] }).smLog = log
      dialog.showMessageBox = (async (...args: { message: string; buttons?: string[] }[]) => {
        const o = args[args.length - 1]
        log.push(o.message)
        // Install, then Later: the window stays open and nothing is installed. An error: OK, not the download page.
        return { response: o.buttons?.[0] === 'Restart now' || o.buttons?.includes('OK') ? 1 : 0, checkboxChecked: false }
      }) as never
    })
    await page.evaluate(() => window.simpleManager.checkForUpdates())
    const log = await app.evaluate(() => (globalThis as { smLog?: string[] }).smLog)
    const entries = await page.evaluate(() => window.simpleManager.activityList())
    if (variant === 'good') {
      expect(log).toEqual(['Simple Manager 99.0.0 is available', 'Simple Manager 99.0.0 is ready to install'])
      expect(entries[0]).toMatchObject({ module: 'updates', action: 'Downloaded and verified Simple Manager 99.0.0', outcome: 'ok' })
    } else {
      expect(log).toEqual(['Simple Manager 99.0.0 is available', 'Couldn’t update Simple Manager'])
      expect(entries[0]).toMatchObject({ module: 'updates', action: 'Refused Simple Manager 99.0.0', outcome: 'failed' })
      expect(entries[0].detail).toMatch(/does not match the signed release/)
      expect(await app.evaluate(() => (globalThis as { smOpened?: string[] }).smOpened)).toEqual([])
    }
    if (variant === 'good' && appImage.APPIMAGE) {
      // "Later": closing the window installs the verified update (here: replaces the stand-in AppImage) and quits.
      const closed = app.waitForEvent('close')
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
      await closed
      expect(readFileSync(appImage.APPIMAGE)).toEqual(payload)
      expect(existsSync(path.join(path.dirname(appImage.APPIMAGE), 'installed-copy-ran'))).toBe(true)
    }
  } finally {
    await quit(app)
    server.close()
  }
})
