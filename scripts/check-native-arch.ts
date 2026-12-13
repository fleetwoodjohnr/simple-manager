// Every packaged app in release/ carries sm-native built for its own architecture. Cross-built ones (Windows arm64,
// macOS x64) can't be run on the CI machine, so the binary's header is read instead.   node scripts/check-native-arch.ts
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/** The CPU a Linux (ELF), Windows (PE) or macOS (Mach-O) binary is built for. */
export function binaryArch(b: Buffer): 'x64' | 'arm64' | null {
  if (b.readUInt32BE(0) === 0x7f454c46) return ({ 0x3e: 'x64', 0xb7: 'arm64' } as const)[b.readUInt16LE(18) as 0x3e | 0xb7] ?? null
  if (b.toString('latin1', 0, 2) === 'MZ') {
    const pe = b.readUInt32LE(0x3c)
    return ({ 0x8664: 'x64', 0xaa64: 'arm64' } as const)[b.readUInt16LE(pe + 4) as 0x8664 | 0xaa64] ?? null
  }
  if (b.readUInt32LE(0) === 0xfeedfacf) return ({ 0x01000007: 'x64', 0x0100000c: 'arm64' } as const)[b.readUInt32LE(4) as 0x01000007 | 0x0100000c] ?? null
  return null
}

function main() {
  const found: string[] = []
  for (const dir of readdirSync('release', { withFileTypes: true })) {
    if (!dir.isDirectory()) continue
    const m = /^(linux|win|mac)(?:-(arm64|universal))?(?:-unpacked)?$/.exec(dir.name)
    if (!m) continue
    const want = m[2] === 'arm64' ? 'arm64' : 'x64'
    const base = path.join('release', dir.name)
    const app = m[1] === 'mac' ? readdirSync(base).find((f) => f.endsWith('.app')) : undefined
    const res = app ? path.join(base, app, 'Contents', 'Resources') : path.join(base, 'resources')
    const bin = path.join(res, 'native', m[1] === 'win' ? 'sm-native.exe' : 'sm-native')
    if (!existsSync(bin)) throw new Error(`${dir.name}: no sm-native at ${bin}`)
    const got = binaryArch(readFileSync(bin))
    if (got !== want) throw new Error(`${dir.name}: sm-native is built for ${got ?? 'an unknown CPU'}, the app for ${want}`)
    found.push(`${dir.name}: ${got}`)
  }
  if (!found.length) throw new Error('No packaged apps in release/')
  console.log(`sm-native matches its app: ${found.join(', ')}`)
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) main()
