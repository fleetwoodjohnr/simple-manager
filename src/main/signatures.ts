// Signed checksum lists of Simple Suite releases, checked against signing keys pinned here (never fetched): a release
// of a pinned project is used only through its signed list. Keys copied from each project's repository (CODE_REUSE.md).
import { createHash, createPublicKey, verify } from 'node:crypto'

type Format = 'minisign' | 'ed25519' | 'sshsig' | 'tauri'
export interface Signer {
  name: string
  format: Format
  keys: string[]
  /** The checksum list and its signature in a release; Simple Pod names them after the version. Tauri apps have none:
   * each release file has its own signature (`<file>.sig`), checked by tauriSigned. */
  files: (version: string) => { sums: string; sig: string }
}

const plain = { sums: 'SHA256SUMS', sig: 'SHA256SUMS.minisig' }
export const SIGNERS: Record<string, Signer> = {
  // simple-vault src-tauri/update-keys/{active,spare}.pub (db51398): either key, as Simple Vault's own updater
  'fleetwoodjohnr/simple-vault': { name: 'Simple Vault', format: 'minisign', keys: ['RWTi1FlqNzMueGU1zqgHaLvUU2VqhfwwzH3Q3D/KRU5mUj4NT0uPjhR3', 'RWRy2fo5o03kqJtfQWAGUPta5CJD5eqFdE5ChbqQTSfQ1FOnBguXkGEz'], files: () => plain },
  // simple-files, simple-id and simple-mail src-tauri/update-keys/{active,spare}.pub (2309070, e15c0dd, e6918de)
  'fleetwoodjohnr/simple-files': { name: 'Simple Files', format: 'minisign', keys: ['RWSfcxPNarKiI8DISa3wnLRsDMOcWZpCWPPmXMTTbI87sanBLAVGVRiG', 'RWSs+DbYLO44fYDQwKxrStPsTWYi9ZJaFM1BhT3XIr3TXk3KIRO991MV'], files: () => plain },
  'fleetwoodjohnr/simple-id': { name: 'Simple ID', format: 'minisign', keys: ['RWR6GJu+xJ5e5kT8s8YNao8cCbDGXtJBERgFZTNUDJKl3jnOwBrHb7dm', 'RWSbIwtdchiyWOgseBxRcGHnarCrXQIl89EWVLouvi8FBBy6zy5filDw'], files: () => plain },
  'fleetwoodjohnr/simple-mail': { name: 'Simple Mail', format: 'minisign', keys: ['RWRIo4O90p/CDoX6Q9OQ/GVC/2XdDWSNVIwS/+B3rZ/lzWlPJ6SK4DmK', 'RWRlLvMe76e4MddxMJM/3X8QmE0seOgc81kk3tZuex8uD15kkKtzbY6W'], files: () => plain },
  // simple-budget src-tauri/updater.pub (0b5652d)
  'fleetwoodjohnr/simple-budget': { name: 'Simple Budget', format: 'minisign', keys: ['RWSsP63sUIWAHEiFmvh+kLGP76m7QpseJ77pyDiwj/R6AxauucoG0bsv'], files: () => plain },
  // simple-cad data/update_key.pub (e4dc25d)
  'fleetwoodjohnr/simplecad': { name: 'SimpleCAD', format: 'ed25519', keys: ['856dB7vKJVefOX/KLa+kgDwT+/A/qN17rqH0x2Tm9JY='], files: () => ({ sums: 'SHA256SUMS', sig: 'SHA256SUMS.sig' }) },
  // simple-pod release-signers (3fae815), namespace simple-pod-release
  'fleetwoodjohnr/simple-pod': { name: 'Simple Pod', format: 'sshsig', keys: ['AAAAC3NzaC1lZDI1NTE5AAAAINHf29FJTDdrEb5FWjWd8MNwIbiE8/Gu4vKYDBwPYvAu'], files: (v) => ({ sums: `SHA256SUMS-${v}`, sig: `SHA256SUMS-${v}.sig` }) },
  // Tauri updater keys: simple-connect src-tauri/tauri.conf.json plugins.updater.pubkey (6db847e), simple-share (9e0fb3b)
  'fleetwoodjohnr/simple-connect': { name: 'Simple Connect', format: 'tauri', keys: ['RWRTGQDopazD4vvRHqtt56/3vwdivMYyZzmwVrJB7At/uTO3nnjicCEW'], files: () => ({ sums: '', sig: '' }) },
  'fleetwoodjohnr/simple-share': { name: 'Simple Share', format: 'tauri', keys: ['RWQEnKdhCD2Ydu1oqW8prllcIm7d1DL/JrGHOmdZqS2lL0m3b8BoJOrL'], files: () => ({ sums: '', sig: '' }) },
}

const SPKI = Buffer.from('302a300506032b6570032100', 'hex') // DER prefix of an Ed25519 public key
const ed = (key: Buffer, data: Buffer, sig: Buffer): boolean =>
  key.length === 32 && sig.length === 64 && verify(null, data, createPublicKey({ key: Buffer.concat([SPKI, key]), format: 'der', type: 'spki' }), sig)
const b64 = (s: string): Buffer => (/^[A-Za-z0-9+/]+={0,2}$/.test(s) ? Buffer.from(s, 'base64') : Buffer.alloc(0))

// BLAKE2b-512 (RFC 7693), which minisign prehashes with: Electron's BoringSSL has none (createHash('blake2b512') throws
// there, though not under Node). Checked against Node's OpenSSL in the unit tests. ponytail: BigInt, ~1 s for 1 MB lists.
const M64 = (1n << 64n) - 1n
const IV = [0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n, 0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n]
const SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4], [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13], [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11], [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5], [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0]
]
export function blake2b512(data: Buffer): Buffer {
  const rotr = (x: bigint, n: bigint) => ((x >> n) | (x << (64n - n))) & M64
  const h = IV.slice()
  h[0] ^= 0x01010040n // no key, 64-byte digest
  const blocks = Math.max(1, Math.ceil(data.length / 128))
  for (let i = 0; i < blocks; i++) {
    const block = Buffer.alloc(128)
    data.copy(block, 0, i * 128, i * 128 + 128)
    const last = i === blocks - 1
    const m = Array.from({ length: 16 }, (_, j) => block.readBigUInt64LE(j * 8))
    const v = [...h, ...IV]
    v[12] ^= BigInt(last ? data.length : (i + 1) * 128)
    if (last) v[14] ^= M64
    const g = (a: number, b: number, c: number, d: number, x: bigint, y: bigint) => {
      v[a] = (v[a] + v[b] + x) & M64
      v[d] = rotr(v[d] ^ v[a], 32n)
      v[c] = (v[c] + v[d]) & M64
      v[b] = rotr(v[b] ^ v[c], 24n)
      v[a] = (v[a] + v[b] + y) & M64
      v[d] = rotr(v[d] ^ v[a], 16n)
      v[c] = (v[c] + v[d]) & M64
      v[b] = rotr(v[b] ^ v[c], 63n)
    }
    for (let r = 0; r < 12; r++) {
      const s = SIGMA[r % 10]
      g(0, 4, 8, 12, m[s[0]], m[s[1]]); g(1, 5, 9, 13, m[s[2]], m[s[3]]); g(2, 6, 10, 14, m[s[4]], m[s[5]]); g(3, 7, 11, 15, m[s[6]], m[s[7]])
      g(0, 5, 10, 15, m[s[8]], m[s[9]]); g(1, 6, 11, 12, m[s[10]], m[s[11]]); g(2, 7, 8, 13, m[s[12]], m[s[13]]); g(3, 4, 9, 14, m[s[14]], m[s[15]])
    }
    for (let j = 0; j < 8; j++) h[j] ^= v[j] ^ v[j + 8]
  }
  const out = Buffer.alloc(64)
  h.forEach((x, j) => out.writeBigUInt64LE(x, j * 8))
  return out
}

// minisign: "Ed"+key id+signature (ED: of the BLAKE2b-512 of the file), then a global signature over the signature and
// the trusted comment, so the comment can't be swapped either. Gives the trusted comment when it holds, else null.
// `hash`: the file's BLAKE2b-512, worked out elsewhere (a whole app is too big for blake2b512 here).
function minisign(keys: string[], data: { file: Buffer } | { hash: Buffer }, text: string): string | null {
  const [untrusted, line, trusted, global] = text.split(/\r?\n/)
  if (!untrusted?.startsWith('untrusted comment:') || !trusted?.startsWith('trusted comment: ')) return null
  const s = b64(line ?? ''), g = b64(global ?? '')
  const alg = s.subarray(0, 2).toString('latin1')
  if (s.length !== 74 || g.length !== 64 || (alg !== 'ED' && alg !== 'Ed') || ('hash' in data && alg !== 'ED')) return null
  const signed = 'hash' in data ? data.hash : alg === 'ED' ? blake2b512(data.file) : data.file
  const sig = s.subarray(10)
  const text2 = trusted.slice('trusted comment: '.length)
  const comment = Buffer.from(text2, 'utf8')
  const ok = keys.some((k) => {
    const p = b64(k)
    return p.length === 42 && p.subarray(2, 10).equals(s.subarray(2, 10)) && ed(p.subarray(10), signed, sig) && ed(p.subarray(10), Buffer.concat([sig, comment]), g)
  })
  return ok ? text2 : null
}

/** A Tauri updater signature (`<file>.sig`: minisign, base64-encoded once more) of the file whose BLAKE2b-512 is
 * `hash`, by one of the signer's keys: the fields of its signed comment ("file", "version"…), or null. */
export function tauriSigned(s: Signer, hash: Buffer, sig: Buffer): Record<string, string> | null {
  if (s.format !== 'tauri' || hash.length !== 64) return null
  const comment = minisign(s.keys, { hash }, b64(sig.toString('latin1').trim()).toString('utf8'))
  return comment === null ? null : Object.fromEntries(comment.split('\t').map((f) => [f.slice(0, f.indexOf(':')), f.slice(f.indexOf(':') + 1)]))
}

// OpenSSH's SSHSIG (ssh-keygen -Y sign): the signature covers the namespace and the file's hash
function sshsig(keys: string[], namespace: string, sums: Buffer, text: string): boolean {
  const m = /-----BEGIN SSH SIGNATURE-----([\s\S]+?)-----END SSH SIGNATURE-----/.exec(text)
  const b = b64(m?.[1].replace(/\s+/g, '') ?? '')
  let at = 10
  const field = (from: Buffer = b): Buffer => {
    const n = from.readUInt32BE(at)
    if (at + 4 + n > from.length) throw new Error('short')
    at += 4 + n
    return from.subarray(at - n, at)
  }
  const lp = (v: Buffer): Buffer => {
    const n = Buffer.alloc(4)
    n.writeUInt32BE(v.length)
    return Buffer.concat([n, v])
  }
  try {
    if (b.subarray(0, 6).toString('latin1') !== 'SSHSIG' || b.readUInt32BE(6) !== 1) return false
    const pub = field(), ns = field(), reserved = field(), hash = field(), blob = field()
    if (ns.toString('latin1') !== namespace || !keys.some((k) => b64(k).equals(pub))) return false
    const algo = { sha512: 'sha512', sha256: 'sha256' }[hash.toString('latin1')]
    at = 0
    if (!algo || field(blob).toString('latin1') !== 'ssh-ed25519') return false
    const sig = field(blob)
    at = 0
    field(pub)
    const key = field(pub)
    const signed = Buffer.concat([Buffer.from('SSHSIG'), lp(ns), lp(reserved), lp(hash), lp(createHash(algo).update(sums).digest())])
    return ed(key, signed, sig)
  } catch {
    return false
  }
}

/** True when `sig` is a signature of `sums` by one of the signer's pinned keys. */
export function signed(s: Signer, sums: Buffer, sig: Buffer): boolean {
  const text = sig.toString('utf8')
  if (s.format === 'tauri') return false // one signature per file: tauriSigned
  if (s.format === 'minisign') return minisign(s.keys, { file: sums }, text) !== null
  if (s.format === 'sshsig') return sshsig(s.keys, 'simple-pod-release', sums, text)
  const raw = sig.length === 64 ? sig : b64(text.trim())
  return s.keys.some((k) => ed(b64(k), sums, raw))
}

/** The SHA-256 a signed list gives for exactly `name` (one line), or null. */
export function listed(sums: Buffer, name: string): string | null {
  const hits = sums.toString('utf8').split(/\r?\n/).map((l) => /^([0-9a-fA-F]{64}) [ *]?(?:\.\/)?(\S+)$/.exec(l.trim())).filter((m) => m?.[2] === name)
  return hits.length === 1 ? hits[0]![1].toLowerCase() : null
}
