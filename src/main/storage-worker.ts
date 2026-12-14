// Runs the scanner or the duplicate finder off the main process's thread (storage.ts starts it through electron-vite's
// ?nodeWorker import, which bundles this file for the packaged app). It only reads files.
import { parentPort, workerData } from 'node:worker_threads'
import { duplicates, scan, type ScanResult } from './storage-scan'

const signal = { stop: false }
parentPort?.on('message', (m) => {
  if (m === 'stop') signal.stop = true
})
const job = workerData as { job: 'scan'; root: string } | { job: 'dups'; files: ScanResult['dupCandidates'] }
const progress = (done: number, of: number) => parentPort?.postMessage({ type: 'progress', done, of })
;(job.job === 'scan' ? scan(job.root, { onProgress: progress, signal }) : duplicates(job.files, { onProgress: progress, signal })).then(
  (result) => parentPort?.postMessage({ type: 'done', result }),
  (e: Error) => parentPort?.postMessage({ type: 'error', message: e.message })
)
