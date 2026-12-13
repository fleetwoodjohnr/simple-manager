// Release information signed offline (docs/UPDATE_SECURITY.md). electron-updater checks a download against the sha512
// in the release's own latest*.yml; that file comes from the same place as the download, so it proves integrity, not
// origin. release-meta.json is signed with a key that never leaves the maintainer's computer, and the app checks its
// signature, its version and the downloaded file's SHA-256 against it before installing anything.
// Pure functions (node:crypto only), shared by the updater and scripts/release-meta.ts, and unit-tested.
import { createHash, createPublicKey, verify } from 'node:crypto'

export const APP_ID = 'simple-manager'

export interface ReleaseMeta {
  app: string
  version: string
  channel: 'stable' | 'beta'
  issued: string
  files: Record<string, { sha256: string; size: number }>
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/

/** Semantic version order, prerelease below its release (1.0.0-beta.2 < 1.0.0). */
export function compareVersions(a: string, b: string): number {
  const ma = SEMVER.exec(a)
  const mb = SEMVER.exec(b)
  if (!ma || !mb) throw new Error(`Not a version: ${!ma ? a : b}`)
  for (let i = 1; i <= 3; i++) {
    const d = Number(ma[i]) - Number(mb[i])
    if (d) return Math.sign(d)
  }
  if (ma[4] === mb[4]) return 0
  if (!ma[4]) return 1
  if (!mb[4]) return -1
  const pa = ma[4].split('.')
  const pb = mb[4].split('.')
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if (pa[i] === undefined) return -1
    if (pb[i] === undefined) return 1
    const na = /^\d+$/.test(pa[i])
    const nb = /^\d+$/.test(pb[i])
    if (na && nb && Number(pa[i]) !== Number(pb[i])) return Math.sign(Number(pa[i]) - Number(pb[i]))
    if (na !== nb) return na ? -1 : 1
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1
  }
  return 0
}

/** Checks the detached Ed25519 signature over the exact bytes, then the shape. Throws on anything unexpected. */
export function verifyReleaseMeta(bytes: Uint8Array, signatureB64: string, trustedKeys: string[]): ReleaseMeta {
  const sig = Buffer.from(signatureB64.trim(), 'base64')
  if (sig.length !== 64) throw new Error('Malformed signature')
  const ok = trustedKeys.some((pem) => {
    const key = createPublicKey(pem)
    return key.asymmetricKeyType === 'ed25519' && verify(null, bytes, key, sig)
  })
  if (!ok) throw new Error('The release information is not signed by a trusted Simple Manager key')
  const meta = JSON.parse(Buffer.from(bytes).toString('utf8')) as ReleaseMeta
  if (meta?.app !== APP_ID) throw new Error('The release information is for another app')
  if (typeof meta.version !== 'string' || !SEMVER.test(meta.version)) throw new Error('The release information has no valid version')
  if (meta.channel !== 'stable' && meta.channel !== 'beta') throw new Error('The release information has no valid channel')
  if (!meta.files || typeof meta.files !== 'object') throw new Error('The release information lists no files')
  for (const [name, f] of Object.entries(meta.files)) {
    if (name.includes('/') || name.includes('\\') || !/^[0-9a-f]{64}$/.test(f?.sha256 ?? '') || !Number.isSafeInteger(f?.size)) throw new Error(`Invalid file entry: ${name}`)
  }
  return meta
}

/** The offered version must be the signed one, newer than this copy (no downgrades), and on an allowed channel. */
export function checkOffer(meta: ReleaseMeta, offered: string, current: string, acceptBeta: boolean): void {
  if (meta.version !== offered) throw new Error(`The update offers ${offered} but the signed release information is for ${meta.version}`)
  if (compareVersions(offered, current) <= 0) throw new Error(`Refusing ${offered}: it is not newer than the installed ${current}`)
  if (meta.channel === 'beta' && !acceptBeta) throw new Error(`${offered} is a beta release`)
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** The downloaded installer must be listed under its release name with the same SHA-256 and size. */
export function checkDownload(meta: ReleaseMeta, name: string, digest: string, size: number): void {
  const f = meta.files[name]
  if (!f) throw new Error(`${name} is not part of the signed release`)
  if (f.size !== size || f.sha256 !== digest) throw new Error(`${name} does not match the signed release (it may be damaged or altered)`)
}
