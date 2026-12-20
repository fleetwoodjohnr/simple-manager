import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { launch, quit } from './helpers'

// Idle cost of the open window, measured from /proc over the whole process tree (main, renderer, GPU, utility,
// sidecar): CPU time per wall second and PSS. Opt-in, Linux; printed, and held to the budgets below (CI's Linux x64 job
// runs it against the packaged app for 20 s a page):
//   SM_MEASURE=60 [SM_PACKAGED=release/linux-unpacked/simple-manager] xvfb-run -a npx playwright test measure
// Budgets: about three times what a Ryzen 3 3200U measured (docs/DEVELOPMENT_PLAN.md M9.4), so a runner's slower
// software rendering passes and a page that starts polling or leaking fails. Performance redraws live figures.
const CPU = { Overview: 0.1, Performance: 0.15, Applications: 0.1, 'Storage & Cleanup': 0.1 } as const
const PSS_MB = 700
const seconds = Number(process.env.SM_MEASURE)
test.skip(!seconds || process.platform !== 'linux', 'set SM_MEASURE to the seconds to sample per page')
test.setTimeout(((seconds + 30) * 4 + 120) * 1000)

const stat = (pid: number) => {
  const s = readFileSync(`/proc/${pid}/stat`, 'utf8')
  return s.slice(s.lastIndexOf(')') + 2).split(' ') // fields from state on: [1] ppid, [11] utime, [12] stime
}
function tree(root: number): number[] {
  const parent = new Map<number, number>()
  for (const d of readdirSync('/proc')) if (/^\d+$/.test(d)) try { parent.set(Number(d), Number(stat(Number(d))[1])) } catch { /* gone */ }
  const out = [root]
  for (let i = 0; i < out.length; i++) for (const [p, pp] of parent) if (pp === out[i]) out.push(p)
  return out
}
const cpu = (pids: number[]) => pids.reduce((n, p) => { try { const s = stat(p); return n + Number(s[11]) + Number(s[12]) } catch { return n } }, 0)
const pss = (pids: number[]) => pids.reduce((n, p) => { try { return n + Number(/^Pss:\s+(\d+) kB/m.exec(readFileSync(`/proc/${p}/smaps_rollup`, 'utf8'))![1]) } catch { return n } }, 0)

test('idle cost of the open window', async () => {
  const tick = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }))
  const { app, page } = await launch()
  const root = app.process().pid!
  const over: string[] = []
  for (const name of Object.keys(CPU) as (keyof typeof CPU)[]) {
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: new RegExp(`^${name}`) }).click()
    await page.waitForTimeout(30_000) // first scans settle
    const pids = tree(root)
    const t0 = cpu(pids), w0 = Date.now()
    await page.waitForTimeout(seconds * 1000)
    const used = (cpu(pids) - t0) / tick / ((Date.now() - w0) / 1000)
    const mb = pss(tree(root)) / 1024
    console.log(`${name}: ${(used * 100).toFixed(1)}% of one core, ${mb.toFixed(0)} MB PSS, ${pids.length} processes`)
    if (used > CPU[name]) over.push(`${name}: ${(used * 100).toFixed(1)}% of one core, budget ${CPU[name] * 100}%`)
    if (mb > PSS_MB) over.push(`${name}: ${mb.toFixed(0)} MB PSS, budget ${PSS_MB} MB`)
  }
  await quit(app)
  expect(over).toEqual([])
})
