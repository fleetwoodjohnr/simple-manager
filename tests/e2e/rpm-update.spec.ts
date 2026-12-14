import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash, createPrivateKey, sign } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { launch, quit } from './helpers'

// An installed rpm updating itself: the signed release checks, then PackageKit installs it with its plan checked
// (src/main/updater.ts, installPackage). Run by scripts/test-rpm-update-container.sh in a throwaway Fedora container
// whose packaged build also trusts a throwaway key; never on the host.
test.skip(!process.env.SM_RPM_FEED || !process.env.SM_REHEARSAL_KEY, 'run by scripts/test-rpm-update-container.sh')

test('an rpm install updates itself through PackageKit, after the signed release checks', async () => {
  test.setTimeout(900_000)
  const dir = process.env.SM_RPM_FEED!
  const name = readdirSync(dir).find((n) => n.endsWith('.rpm'))!
  const rpm = readFileSync(path.join(dir, name))
  const sha512 = createHash('sha512').update(rpm).digest('base64')
  const feed = `version: 99.0.0\nfiles:\n  - url: ${name}\n    sha512: ${sha512}\n    size: ${rpm.length}\npath: ${name}\nsha512: ${sha512}\nreleaseDate: '2026-01-01T00:00:00.000Z'\n`
  const meta = JSON.stringify({ app: 'simple-manager', version: '99.0.0', channel: 'stable', issued: new Date().toISOString(), files: { [name]: { sha256: createHash('sha256').update(rpm).digest('hex'), size: rpm.length } } })
  const sig = sign(null, Buffer.from(meta), createPrivateKey(readFileSync(process.env.SM_REHEARSAL_KEY!, 'utf8'))).toString('base64')
  const server = createServer((req, res) => {
    const file = (req.url ?? '').split('?')[0].slice(1)
    if (/^latest(-linux(-arm64)?)?\.yml$/.test(file)) return void res.end(feed)
    if (file === 'release-meta.json') return void res.end(meta)
    if (file === 'release-meta.json.sig') return void res.end(sig)
    if (file === name) return void res.end(rpm)
    res.statusCode = 404
    res.end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const version = () => execFileSync('rpm', ['-q', '--qf', '%{VERSION}', 'simple-manager'], { encoding: 'utf8' })
  const before = version()
  const { app, page } = await launch({ args: ['--no-sandbox'], settings: { updateCheck: false }, env: { SM_UPDATE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } })
  try {
    await app.evaluate(({ dialog }) => {
      const log: string[] = []
      ;(globalThis as { smLog?: string[] }).smLog = log
      dialog.showMessageBox = (async (...args: { message: string; detail?: string; buttons?: string[] }[]) => {
        const o = args[args.length - 1]
        log.push(`${o.message} | ${o.detail ?? ''}`)
        // Install; then Later (no restart in the test); an error: OK, not the download page
        return { response: o.buttons?.[0] === 'Install' ? 0 : 1, checkboxChecked: false }
      }) as never
    })
    await page.evaluate(() => window.simpleManager.checkForUpdates())
    const log = (await app.evaluate(() => (globalThis as { smLog?: string[] }).smLog)) ?? []
    expect(log[0]).toMatch(/^Simple Manager 99\.0\.0 is available \| .*Installing it asks for an administrator password\.$/)
    expect(log.slice(1)).toEqual(['Simple Manager 99.0.0 is installed | Restart Simple Manager to use it.'])
    expect(before).not.toBe('99.0.0')
    expect(version()).toBe('99.0.0')
    const entries = await page.evaluate(() => window.simpleManager.activityList())
    expect(entries.slice(0, 2).map((e) => e.action)).toEqual(['Installed Simple Manager 99.0.0', 'Downloaded and verified Simple Manager 99.0.0'])
  } finally {
    await quit(app)
    server.close()
  }
})
