import { describe, expect, it } from 'vitest'
import { parseElectron, parseKey, parseSigned } from '../../src/main/custom'

const sha512 = Buffer.alloc(64, 1).toString('base64')
const sha256 = 'ab'.repeat(32)

describe('custom update sources', () => {
  it('takes a minisign key (its line or .pub file) or a raw Ed25519 key, and nothing else', () => {
    const rw = 'RWTi1FlqNzMueGU1zqgHaLvUU2VqhfwwzH3Q3D/KRU5mUj4NT0uPjhR3'
    expect(parseKey(rw)).toEqual({ format: 'minisign', key: rw, sig: '.minisig' })
    expect(parseKey(`untrusted comment: minisign public key 782E33376A59D4E2\n${rw}\n`)?.key).toBe(rw)
    const ed = Buffer.alloc(32, 9).toString('base64')
    expect(parseKey(ed)).toEqual({ format: 'ed25519', key: ed, sig: '.sig' })
    for (const bad of ['', 'RWnotakey', Buffer.alloc(31).toString('base64'), 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAINHf29FJTDdrEb5FWjWd8MNwIbiE8/Gu4vKYDBwPYvAu']) expect(parseKey(bad)).toBeNull()
  })

  it('reads electron-builder feeds: relative files on https, each with its SHA-512', () => {
    const yml = `version: 2.1.0\nfiles:\n  - url: App-2.1.0.AppImage\n    sha512: ${sha512}\n    size: 1234\n  - url: App-2.1.0.zip\n    size: 5\npath: App-2.1.0.AppImage\nsha512: ${sha512}\nreleaseDate: '2026-12-01T00:00:00.000Z'\n`
    const f = parseElectron(yml, 'https://dl.example.org/app/latest-linux.yml')
    expect(f.version).toBe('2.1.0')
    expect(f.files).toEqual([{ name: 'App-2.1.0.AppImage', url: 'https://dl.example.org/app/App-2.1.0.AppImage', size: 1234, sha256: null, sha512 }]) // no checksum: left out
    expect(f.date).toBe('2026-12-01T00:00:00.000Z')
    expect(() => parseElectron(yml.replace('url: App-2.1.0.AppImage', 'url: http://dl.example.org/App-2.1.0.AppImage'), 'https://dl.example.org/x.yml')).toThrow('isn’t an https address')
    expect(() => parseElectron(yml.replace('url: App-2.1.0.AppImage', 'url: "%2E%2E%2Fevil"'), 'https://dl.example.org/x.yml')).toThrow('won’t save')
    expect(() => parseElectron('version: 2.1.0\nfiles: []\n', 'https://dl.example.org/x.yml')).toThrow('no file with a SHA-512')
    expect(() => parseElectron(`version: "1; rm -rf ~"\nfiles:\n  - url: a.AppImage\n    sha512: ${sha512}\n`, 'https://dl.example.org/x.yml')).toThrow('no version')
    // js-yaml's load runs no code: a tag that would build a function is an error
    expect(() => parseElectron('version: !!js/function "function(){}"\n', 'https://dl.example.org/x.yml')).toThrow()
  })

  it('reads signed manifests (once verified): files with a SHA-256, an https page', () => {
    const m = JSON.stringify({ version: 'v3.0.0', files: [{ url: 'https://cdn.example.org/App-3.0.0.AppImage', sha256: sha256.toUpperCase(), size: 10 }, { url: 'App-3.0.0.rpm', sha256 }], page: 'http://example.org/news' })
    const f = parseSigned(m, 'https://example.org/updates/manifest.json')
    expect(f.version).toBe('v3.0.0')
    expect(f.files.map((x) => [x.url, x.sha256])).toEqual([
      ['https://cdn.example.org/App-3.0.0.AppImage', sha256],
      ['https://example.org/updates/App-3.0.0.rpm', sha256]
    ])
    expect(f.page).toBeNull() // not https
  })
})
