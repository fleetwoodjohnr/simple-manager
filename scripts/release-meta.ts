// Offline release signing (docs/BUILD_AND_RELEASE.md). Node 24 runs this TypeScript directly; it needs no packages.
//   node scripts/release-meta.ts keygen <key-dir>                    new Ed25519 key pair (private key mode 0600)
//   node scripts/release-meta.ts build <dir> <tag>                   release-meta.json + SHA256SUMS for the files in <dir>
//   node scripts/release-meta.ts sign <file> <private-key>           <file>.sig (base64 Ed25519 over the exact bytes)
// The app verifies with src/main/release-meta.ts; tests/unit/release-meta.test.ts checks the two agree.
import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const SKIP = new Set(['release-meta.json', 'release-meta.json.sig', 'SHA256SUMS'])

async function hashFile(file: string): Promise<string> {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer)
  return h.digest('hex')
}

/** Pre-1.0 releases are betas (published as GitHub pre-releases); a -prerelease suffix is always beta. */
export const channelFor = (version: string) => (version.startsWith('0.') || version.includes('-') ? 'beta' : 'stable')

export async function buildMeta(dir: string, tag: string, now = new Date()): Promise<{ meta: string; sums: string }> {
  if (!/^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(tag)) throw new Error('Expected a vMAJOR.MINOR.PATCH tag')
  const version = tag.slice(1)
  const files: Record<string, { sha256: string; size: number }> = {}
  for (const name of (await readdir(dir)).sort()) {
    const p = path.join(dir, name)
    if (SKIP.has(name) || !(await stat(p)).isFile()) continue
    files[name] = { sha256: await hashFile(p), size: (await stat(p)).size }
  }
  if (!Object.keys(files).length) throw new Error(`No release files in ${dir}`)
  const meta = JSON.stringify({ app: 'simple-manager', version, channel: channelFor(version), issued: now.toISOString(), files }, null, 2) + '\n'
  const sums = Object.entries(files).map(([n, f]) => `${f.sha256}  ${n}`).join('\n') + '\n'
  return { meta, sums }
}

export function signBytes(bytes: Uint8Array, privateKeyPem: string): string {
  return sign(null, bytes, createPrivateKey(privateKeyPem)).toString('base64')
}

export function newKeyPair(): { privateKey: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return { privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, publicKey: publicKey.export({ type: 'spki', format: 'pem' }) as string }
}

async function main() {
  const [cmd, a, b] = process.argv.slice(2)
  if (cmd === 'keygen' && a) {
    await mkdir(a, { recursive: true, mode: 0o700 })
    const { privateKey, publicKey } = newKeyPair()
    await writeFile(path.join(a, 'release.key'), privateKey, { mode: 0o600, flag: 'wx' }) // never overwrite a key
    await chmod(path.join(a, 'release.key'), 0o600)
    await writeFile(path.join(a, 'release.pub'), publicKey, { flag: 'wx' })
    console.log(`Wrote ${path.join(a, 'release.pub')}`)
  } else if (cmd === 'build' && a && b) {
    const { meta, sums } = await buildMeta(a, b)
    await writeFile(path.join(a, 'release-meta.json'), meta)
    await writeFile(path.join(a, 'SHA256SUMS'), sums)
    console.log(`Wrote release-meta.json and SHA256SUMS for ${Object.keys(JSON.parse(meta).files).length} files`)
  } else if (cmd === 'sign' && a && b) {
    await writeFile(`${a}.sig`, signBytes(await readFile(a), await readFile(b, 'utf8')) + '\n')
  } else {
    throw new Error('Usage: node scripts/release-meta.ts keygen <dir> | build <dir> <tag> | sign <file> <private-key>')
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e)
    process.exitCode = 1
  })
}
