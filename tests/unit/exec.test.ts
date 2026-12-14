import { expect, test } from 'vitest'
import { packageDb } from '../../src/main/exec'

test('package installs and database reads run one at a time, also after one fails', async () => {
  const log: string[] = []
  const job = (name: string, ms: number, fail = false) => () =>
    new Promise<string>((ok, no) => {
      log.push(`${name} start`)
      setTimeout(() => (log.push(`${name} end`), fail ? no(new Error(name)) : ok(name)), ms)
    })
  const scan = packageDb(job('scan', 30))
  const install = packageDb(job('install', 10, true))
  const rescan = packageDb(job('rescan', 1))
  await expect(install).rejects.toThrow('install')
  expect(await Promise.all([scan, rescan])).toEqual(['scan', 'rescan'])
  expect(log).toEqual(['scan start', 'scan end', 'install start', 'install end', 'rescan start', 'rescan end'])
})
