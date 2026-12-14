import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildMeta, channelFor, newKeyPair, signBytes } from '../../scripts/release-meta'
import { checkDownload, checkOffer, compareVersions, sha256, verifyReleaseMeta } from '../../src/main/release-meta'
import { RELEASE_KEYS } from '../../src/main/update-keys'

const dirs: string[] = []
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

async function signedRelease(tag: string, key = newKeyPair()) {
  const dir = mkdtempSync(path.join(tmpdir(), 'sm-meta-'))
  dirs.push(dir)
  writeFileSync(path.join(dir, 'Simple-Manager-1.2.0.AppImage'), 'appimage bytes')
  writeFileSync(path.join(dir, 'simple-manager-1.2.0.x86_64.rpm'), 'rpm bytes')
  const { meta, sums } = await buildMeta(dir, tag, new Date('2026-12-13T00:00:00Z'))
  const bytes = new TextEncoder().encode(meta)
  return { key, bytes, sig: signBytes(bytes, key.privateKey), sums }
}

describe('signed release information', () => {
  it('round-trips between the signing script and the app', async () => {
    const r = await signedRelease('v1.2.0')
    const meta = verifyReleaseMeta(r.bytes, r.sig, [r.key.publicKey])
    expect(meta).toMatchObject({ app: 'simple-manager', version: '1.2.0', channel: 'stable' })
    expect(meta.files['Simple-Manager-1.2.0.AppImage']).toEqual({ sha256: sha256(new TextEncoder().encode('appimage bytes')), size: 14 })
    expect(r.sums).toContain(`${sha256(new TextEncoder().encode('rpm bytes'))}  simple-manager-1.2.0.x86_64.rpm`)
  })
  it('rejects another key, a changed byte, and a malformed signature', async () => {
    const r = await signedRelease('v1.2.0')
    expect(() => verifyReleaseMeta(r.bytes, r.sig, [newKeyPair().publicKey])).toThrow(/not signed by a trusted/)
    const tampered = r.bytes.slice()
    tampered[tampered.indexOf('1'.charCodeAt(0))] = '9'.charCodeAt(0)
    expect(() => verifyReleaseMeta(tampered, r.sig, [r.key.publicKey])).toThrow(/not signed by a trusted/)
    expect(() => verifyReleaseMeta(r.bytes, 'AAAA', [r.key.publicKey])).toThrow(/Malformed/)
  })
  it('rejects signed information for another app or with path-like file names', () => {
    const key = newKeyPair()
    const sign = (o: unknown) => {
      const b = new TextEncoder().encode(JSON.stringify(o))
      return () => verifyReleaseMeta(b, signBytes(b, key.privateKey), [key.publicKey])
    }
    expect(sign({ app: 'simple-cell', version: '1.0.0', channel: 'stable', files: {} })).toThrow(/another app/)
    expect(sign({ app: 'simple-manager', version: '1.0.0', channel: 'stable', files: { '../x': { sha256: 'a'.repeat(64), size: 1 } } })).toThrow(/Invalid file entry/)
    expect(sign({ app: 'simple-manager', version: 'latest', channel: 'stable', files: {} })).toThrow(/valid version/)
  })
  it('refuses downgrades, version mismatches and unwanted betas', async () => {
    const r = await signedRelease('v1.2.0')
    const meta = verifyReleaseMeta(r.bytes, r.sig, [r.key.publicKey])
    expect(() => checkOffer(meta, '1.2.0', '1.1.9', false)).not.toThrow()
    expect(() => checkOffer(meta, '1.2.0', '1.2.0', false)).toThrow(/not newer/)
    expect(() => checkOffer(meta, '1.2.0', '2.0.0', false)).toThrow(/not newer/)
    expect(() => checkOffer(meta, '1.3.0', '1.0.0', false)).toThrow(/signed release information is for 1.2.0/)
    const beta = await signedRelease('v0.2.0')
    const bm = verifyReleaseMeta(beta.bytes, beta.sig, [beta.key.publicKey])
    expect(bm.channel).toBe('beta')
    expect(() => checkOffer(bm, '0.2.0', '0.1.0', false)).toThrow(/beta/)
    expect(() => checkOffer(bm, '0.2.0', '0.1.0', true)).not.toThrow()
  })
  it('checks the downloaded file by name, size and digest', async () => {
    const r = await signedRelease('v1.2.0')
    const meta = verifyReleaseMeta(r.bytes, r.sig, [r.key.publicKey])
    const good = sha256(new TextEncoder().encode('appimage bytes'))
    expect(() => checkDownload(meta, 'Simple-Manager-1.2.0.AppImage', good, 14)).not.toThrow()
    expect(() => checkDownload(meta, 'Simple-Manager-1.2.0.AppImage', good, 15)).toThrow(/does not match/)
    expect(() => checkDownload(meta, 'Simple-Manager-1.2.0.AppImage', 'b'.repeat(64), 14)).toThrow(/does not match/)
    expect(() => checkDownload(meta, 'evil.AppImage', good, 14)).toThrow(/not part of the signed release/)
  })
  it('embeds a usable Ed25519 key', () => {
    expect(RELEASE_KEYS.length).toBeGreaterThan(0)
    for (const k of RELEASE_KEYS) expect(k).toMatch(/^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=]+\n-----END PUBLIC KEY-----$/)
  })
})

describe('versions', () => {
  it('orders semantic versions, prereleases first', () => {
    const sorted = ['1.0.0', '0.9.0', '1.0.0-beta.2', '1.0.0-beta.10', '1.0.0-alpha', '0.10.0', '1.0.1'].sort(compareVersions)
    expect(sorted).toEqual(['0.9.0', '0.10.0', '1.0.0-alpha', '1.0.0-beta.2', '1.0.0-beta.10', '1.0.0', '1.0.1'])
    expect(() => compareVersions('x', '1.0.0')).toThrow()
    expect(channelFor('0.3.0')).toBe('beta')
    expect(channelFor('1.0.0-rc.1')).toBe('beta')
    expect(channelFor('1.0.0')).toBe('stable')
  })
})
