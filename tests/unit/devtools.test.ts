import { describe, expect, it } from 'vitest'
import { cargoLatest, newer, npmOutdated, pipLatest } from '../../src/main/devtools'

describe('developer tools', () => {
  it('reads cargo search for exactly that crate', () => {
    const out = 'cargo-audit = "0.23.0"    # Audit Cargo.lock for crates with security vulnerabilities\n... and 427 crates more (use --limit N to see more)\n'
    expect(cargoLatest(out, 'cargo-audit')).toBe('0.23.0')
    expect(cargoLatest('cargo-audit-plus = "9.0.0"    # x\n', 'cargo-audit')).toBeNull() // the nearest match isn't the crate
    expect(cargoLatest('', 'x')).toBeNull()
  })

  it('reads npm outdated', () => {
    expect(npmOutdated('{"eslint":{"current":"9.1.0","wanted":"9.1.0","latest":"9.2.0","location":"/home/u/.npm-global/lib/node_modules/eslint"}}')).toEqual([{ name: 'eslint', current: '9.1.0', latest: '9.2.0' }])
    expect(npmOutdated('')).toEqual([]) // nothing outdated
    expect(npmOutdated('not json')).toBeNull()
    expect(npmOutdated('{"x":{"current":"1","latest":"--global"}}')).toEqual([]) // never an option
  })

  it('reads pip outdated for the main package, names compared as pip does', () => {
    const out = '[{"name":"black","version":"24.1.0","latest_version":"24.2.0","latest_filetype":"wheel"},{"name":"click","version":"8.1.0","latest_version":"8.1.7","latest_filetype":"wheel"}]'
    expect(pipLatest(out, 'black')).toBe('24.2.0')
    expect(pipLatest('[{"name":"Poetry_Core","version":"1","latest_version":"2"}]', 'poetry-core')).toBe('2')
    expect(pipLatest(out, 'ruff')).toBeNull()
  })

  it('orders versions', () => {
    expect(newer('0.23.0', '0.22.2')).toBe(true)
    expect(newer('0.22.2', '0.23.0')).toBe(false)
    expect(newer('24.2', '24.1')).toBe(true) // not semver: any difference
  })
})
