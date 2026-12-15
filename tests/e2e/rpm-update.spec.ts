import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash, createPrivateKey, sign } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { launch } from './helpers'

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
        process.stdout.write(`smbox ${o.message} | ${o.detail ?? ''}\n`)
        // Install; then Restart now; an error: OK, not the download page
        return { response: o.buttons?.[0] === 'Install' || o.buttons?.[0] === 'Restart now' ? 0 : 1, checkboxChecked: false }
      }) as never
    })
    // The dialog stub is gone once the app restarts, so what it saw is read through the console as it happens
    const seen: string[] = []
    app.process().stdout!.on('data', (d: Buffer) => seen.push(d.toString()))
    const old = app.process().pid!
    // The new copy can still ask for administrator rights: no "no new privileges" (app.relaunch() would set it)
    const copies = () =>
      readdirSync('/proc').filter((p) => /^\d+$/.test(p) && Number(p) !== old).flatMap((p) => {
        try {
          const cmd = readFileSync(`/proc/${p}/cmdline`, 'utf8') // NUL separated, or one line where Chromium rewrote it
          return /^[^\0]*\/simple-manager(\0| |$)/.test(cmd) && !cmd.includes('--type=') ? [{ pid: Number(p), nnp: /NoNewPrivs:\s*(\d)/.exec(readFileSync(`/proc/${p}/status`, 'utf8'))?.[1] }] : []
        } catch {
          return []
        }
      })
    void page.evaluate(() => window.simpleManager.checkForUpdates()).catch(() => {}) // the app quits under it
    // Not Playwright's 'close' event: it doesn't come while the new copy holds the old one's pipes
    await expect.poll(() => !existsSync(`/proc/${old}`) && copies().length > 0, { timeout: 600_000 }).toBe(true)
    const log = seen.join('').split('\n').filter((l) => l.startsWith('smbox ')).map((l) => l.slice(6))
    expect(log[0]).toMatch(/^Simple Manager 99\.0\.0 is available \| .*Installing it asks for an administrator password\.$/)
    expect(log.slice(1)).toEqual(['Simple Manager 99.0.0 is installed | Restart Simple Manager to use it.'])
    expect(before).not.toBe('99.0.0')
    expect(version()).toBe('99.0.0')
    expect(copies().map((c) => c.nnp)).toEqual(copies().map(() => '0'))
    for (const c of copies()) process.kill(c.pid)
  } finally {
    await app.close().catch(() => {})
    server.close()
  }
})
