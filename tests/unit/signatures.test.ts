import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { blake2b512, listed, SIGNERS, signed } from '../../src/main/signatures'

const fixture = (f: string): Buffer => readFileSync(path.join(__dirname, 'fixtures', 'signatures', f))
// Real signed lists from each project's latest release (vault 1.4.0, budget 0.4.1, cad 0.12.0, pod 0.5.0)
const cases = [
  ['fleetwoodjohnr/simple-vault', 'vault', 'minisig'],
  ['fleetwoodjohnr/simple-budget', 'budget', 'minisig'],
  ['fleetwoodjohnr/simplecad', 'cad', 'sig'],
  ['fleetwoodjohnr/simple-pod', 'pod', 'sig'],
] as const

describe('signed release lists', () => {
  for (const [repo, f, ext] of cases) {
    it(`${SIGNERS[repo].name}: its key's signature holds, a changed byte or another key's doesn't`, () => {
      const sums = fixture(`${f}.sums`), sig = fixture(`${f}.${ext}`)
      expect(signed(SIGNERS[repo], sums, sig)).toBe(true)
      const tampered = Buffer.from(sums)
      tampered[10] ^= 1
      expect(signed(SIGNERS[repo], tampered, sig)).toBe(false)
      const other = cases.find(([r]) => SIGNERS[r].format === SIGNERS[repo].format && r !== repo)
      if (other) expect(signed(SIGNERS[other[0]], sums, sig)).toBe(false)
    })
  }

  it('minisign: the trusted comment is signed too', () => {
    const sig = fixture('vault.minisig').toString('utf8').replace('file:SHA256SUMS', 'file:SHA256SUMX')
    expect(signed(SIGNERS['fleetwoodjohnr/simple-vault'], fixture('vault.sums'), Buffer.from(sig))).toBe(false)
  })

  it('BLAKE2b-512 matches OpenSSL (Electron has none of its own)', () => {
    for (const n of [0, 1, 127, 128, 129, 256, 1000, 70_000]) {
      const data = randomBytes(n)
      expect(blake2b512(data).toString('hex')).toBe(createHash('blake2b512').update(data).digest('hex'))
    }
  })

  it('names one file exactly', () => {
    const sums = fixture('vault.sums')
    expect(listed(sums, 'Simple-Vault_1.4.0_linux-x86_64.AppImage')).toBe('cd3390d569826123596f6aa0f2c6e05611e2ef46eeaa1eb7740cb3d6d85a161e')
    expect(listed(sums, 'Simple-Vault_1.4.0_linux-x86_64')).toBeNull()
    expect(listed(Buffer.from(`${'a'.repeat(64)}  x\n${'b'.repeat(64)}  x\n`), 'x')).toBeNull() // listed twice: ambiguous
  })
})
