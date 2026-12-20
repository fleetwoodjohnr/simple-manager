// On-demand ClamAV adapter. No commands, path directives, signatures or remediation flags from the renderer.
import { spawn } from 'node:child_process'
import path from 'node:path'
import type { MalwareEngine, MalwareScan, MalwareScope } from '../shared/ipc-types'

export function parseEngine(version: string | null): MalwareEngine {
  const match = version?.trim().match(/^ClamAV ([\d.]+)(?:\/(\d+)\/(.+))?$/)
  const time = Date.parse(match?.[3] ?? '')
  const built = Number.isFinite(time) ? time : null
  return {
    version: match?.[1] ?? null,
    definitions: match?.[2] ?? null,
    built,
    updates: null,
    about: [],
    unavailable:
      version === null
        ? 'ClamAV was not found. Install ClamAV from a trusted package source and initialize its definitions with FreshClam.'
        : !match
          ? 'Could not read the ClamAV version.'
          : !built
            ? 'No dated signature database was reported. Check FreshClam before scanning.'
            : null
  }
}

/** ClamAV's support for a release line, from its end-of-life policy (docs.clamav.net/faq/faq-eol.html, read
 * 2026-12-20). Only what that page says; other lines get nothing. */
export const clamSupport = (version: string | null): string | null =>
  /^1\.4\./.test(version ?? '') ? 'ClamAV’s long-term release: it gets fixes until August 2027, and definitions until August 2028' : null

const literal = (p: string) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** `excluded`: folders skipped, each matched as a whole path (clamscan takes a pattern; the path is escaped). */
export function scanArgs(targets: string[], excluded: string[] = [], maxFileMB = 100): string[] {
  const ok = (t: string) => path.isAbsolute(t) && !/[\x00-\x1f]/.test(t)
  if (!targets.length || targets.length > 32 || !targets.every(ok) || excluded.length > 200 || !excluded.every(ok)) throw new Error('Invalid scan scope')
  return [
    '--stdout',
    '--recursive',
    '--cross-fs=no',
    '--follow-dir-symlinks=0',
    '--follow-file-symlinks=0',
    `--max-filesize=${maxFileMB}M`,
    `--max-scansize=${Math.max(400, maxFileMB * 4)}M`,
    '--max-dir-recursion=64', // clamscan's default of 15 leaves deeper folders unscanned
    '--alert-exceeds-max=yes',
    ...excluded.map((x) => `--exclude-dir=^${literal(x.replace(/\/+$/, ''))}(/|$)`),
    '--',
    ...targets
  ]
}

// Command output includes untrusted file names. Treat lines as provisional until the final engine summary and
// exit status agree. Only display text. No path parsed from this output can be submitted as a file operation.
export class ClamReport {
  state: MalwareScan
  private summary = false
  private scanned: number | null = null
  private alerts = 0
  private malformed = false
  private summaryErrors: number | null = null
  private limitReached = false
  constructor(scope: MalwareScope, engine: MalwareEngine, targets: string[], skippedTargets: string[], excluded: string[] = []) {
    this.state = {
      scope,
      engine,
      targets,
      skippedTargets,
      excluded,
      phase: 'running',
      started: Date.now(),
      finished: null,
      current: '',
      files: 0,
      reported: null,
      errors: 0,
      skipped: 0,
      warnings: 0,
      alerts: [],
      message: 'Loading signatures…'
    }
  }
  line(raw: string) {
    if (raw.length > 8192) {
      this.malformed = true
      return
    }
    const value = raw.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '�')
    const s = this.state
    if (/^-+ SCAN SUMMARY -+$/.test(value)) {
      if (this.summary) this.malformed = true
      this.summary = true
      return
    }
    if (this.summary) {
      const count = /^(Scanned files|Infected files|Total errors):\s*(\d+)$/.exec(value)
      if (!count) return
      const n = Number(count[2])
      if (!Number.isSafeInteger(n)) this.malformed = true
      if (count[1] === 'Scanned files') {
        if (this.scanned !== null) this.malformed = true
        this.scanned = n
      } else if (count[1] === 'Infected files') {
        if (s.reported !== null) this.malformed = true
        s.reported = n
      } else {
        if (this.summaryErrors !== null) this.malformed = true
        this.summaryErrors = n
      }
      return
    }
    const found = /^(\/.*): ([^\s:]+) FOUND$/.exec(value)
    if (found) {
      const [, file, name] = found
      const kind = name.startsWith('Heuristics.Limits.Exceeded') ? 'limit' : name.startsWith('Heuristics.') ? 'heuristic' : 'signature'
      this.alerts++
      if (kind === 'limit') this.limitReached = true
      if (s.alerts.length < 100) s.alerts.push({ file, name, kind })
      s.current = file
      s.files++
    } else if (value.startsWith('/') && value.endsWith(': OK')) {
      s.current = value.slice(0, -4)
      s.files++
    } else if (/ ERROR$|^ERROR:|^LibClamAV Error:/i.test(value)) s.errors++
    else if (/skipped|excluded|symbolic link|empty file/i.test(value)) s.skipped++
    else if (/warning:/i.test(value)) s.warnings++
    if (s.current) s.message = 'Scanning accessible files…'
  }
  finish(code: number | null, stopped: boolean, timedOut = false) {
    const s = this.state
    s.finished = Date.now()
    s.current = ''
    s.errors = Math.max(s.errors, this.summaryErrors ?? 0)
    if (this.scanned !== null) s.files = this.scanned
    const consistent =
      !this.malformed &&
      this.summary &&
      this.scanned !== null &&
      this.scanned >= this.alerts &&
      s.reported === this.alerts &&
      ((code === 0 && this.alerts === 0) || (code === 1 && this.alerts > 0))
    if (!consistent || stopped || timedOut) s.reported = null
    if (stopped) {
      s.phase = 'cancelled'
      s.message = 'Scan cancelled. The results are partial.'
    } else if (timedOut || !consistent || !s.files || s.errors || s.skippedTargets.length || this.limitReached) {
      s.phase = 'incomplete'
      s.message = timedOut
        ? 'The scan reached its time limit.'
        : !consistent
          ? 'ClamAV did not return a consistent report. Check the engine, its definitions and access to the selected locations.'
          : !s.files
            ? 'ClamAV reported no files scanned.'
            : 'Some locations could not be scanned or a limit was reached.'
    } else {
      s.phase = 'completed'
      s.message = s.reported ? 'ClamAV returned alerts. Review each one before taking action.' : 'ClamAV reported no detections in the files it scanned.'
    }
    return s
  }
}

export function launchClam(engine: string, env: NodeJS.ProcessEnv, report: ClamReport, maxFileMB = 100) {
  if (!path.isAbsolute(engine)) throw new Error('Invalid scanner')
  const child = spawn(engine, scanArgs(report.state.targets, report.state.excluded, maxFileMB), { env, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
  let stopped = false
  let timedOut = false
  let escalation: NodeJS.Timeout | undefined
  function stop(timeout = false) {
    if (report.state.finished || stopped || timedOut) return
    stopped = !timeout
    timedOut = timeout
    report.state.phase = 'stopping'
    report.state.message = 'Stopping ClamAV…'
    child.kill('SIGTERM')
    escalation = setTimeout(() => child.kill('SIGKILL'), 3000)
  }
  const deadline = setTimeout(() => stop(true), 6 * 3600_000)
  let buffer = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    const lines = (buffer + chunk).split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) report.line(line)
    if (buffer.length > 8192) {
      report.line(buffer)
      buffer = ''
    }
  })
  // stderr is never logged or returned. It may contain paths or data from the engine.
  child.stderr.on('data', () => {
    report.state.warnings = 1
  })
  child.on('error', () => {
    report.state.errors++
  })
  const finished = new Promise<MalwareScan>((resolve) => {
    child.once('close', (code) => {
      clearTimeout(deadline)
      clearTimeout(escalation)
      if (buffer) report.line(buffer)
      resolve(report.finish(code, stopped, timedOut))
    })
  })
  return { finished, cancel: () => stop() }
}
