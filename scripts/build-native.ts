// Builds sm-native (native/) for Electron architectures into native/dist/<arch>/, where electron-builder's
// extraResources picks it up with ${arch}. Linux builds are static (musl), so they run on any distribution.
//   node scripts/build-native.ts [x64] [arm64]     (default: this machine's architecture)
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'

const TARGETS: Record<string, Record<string, string>> = {
  linux: { x64: 'x86_64-unknown-linux-musl', arm64: 'aarch64-unknown-linux-musl' },
  win32: { x64: 'x86_64-pc-windows-msvc', arm64: 'aarch64-pc-windows-msvc' },
  darwin: { x64: 'x86_64-apple-darwin', arm64: 'aarch64-apple-darwin' }
}
const exe = process.platform === 'win32' ? 'sm-native.exe' : 'sm-native'
const arches = process.argv.length > 2 ? process.argv.slice(2) : [process.arch]

for (const arch of arches) {
  const target = TARGETS[process.platform]?.[arch]
  if (!target) throw new Error(`No Rust target for ${process.platform} ${arch}`)
  execFileSync('rustup', ['target', 'add', target], { stdio: 'inherit' })
  execFileSync('cargo', ['build', '--release', '--locked', '--target', target, '--manifest-path', path.join('native', 'Cargo.toml')], { stdio: 'inherit' })
  const out = path.join('native', 'dist', arch)
  mkdirSync(out, { recursive: true })
  copyFileSync(path.join('native', 'target', target, 'release', exe), path.join(out, exe))
  console.log(`sm-native for ${arch} → ${path.join(out, exe)}`)
}
