import { afterAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ADVICE, diskEncryption, fromFirewall } from '../../src/main/security'

const dirs: string[] = []
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

/** A fake /proc and /sys: `blocks` maps a block device to its device-mapper uuid (or null) and what sits below it. */
function machine(mounts: [string, string][], blocks: Record<string, [string | null, string[]]>, mapper: Record<string, string> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'sm-sec-'))
  dirs.push(root)
  mkdirSync(path.join(root, 'proc/self'), { recursive: true })
  writeFileSync(path.join(root, 'proc/self/mountinfo'), mounts.map(([at, src], i) => `${i + 40} 1 0:${i} / ${at} rw,relatime shared:1 - btrfs ${src} rw`).join('\n') + '\n')
  for (const [name, [uuid, below]] of Object.entries(blocks)) {
    const d = path.join(root, 'sys/class/block', name)
    mkdirSync(path.join(d, 'slaves'), { recursive: true })
    if (uuid) {
      mkdirSync(path.join(d, 'dm'))
      writeFileSync(path.join(d, 'dm/uuid'), uuid + '\n')
    }
    for (const b of below) mkdirSync(path.join(d, 'slaves', b))
  }
  mkdirSync(path.join(root, 'dev/mapper'), { recursive: true })
  for (const [name, dm] of Object.entries(mapper)) {
    writeFileSync(path.join(root, 'dev', dm), '')
    symlinkSync(`../${dm}`, path.join(root, 'dev/mapper', name))
  }
  return root
}

describe('security center', () => {
  it('traces / and /home down to LUKS (this laptop’s layout, LVM on LUKS, a plain partition, ZFS)', async () => {
    // Fedora's default: btrfs subvolumes of one LUKS device; /home is the same device, so it isn't listed twice
    const fedora = machine([['/', '/dev/mapper/luks-d56'], ['/boot', '/dev/nvme0n1p2'], ['/home', '/dev/mapper/luks-d56']], { 'dm-1': ['CRYPT-LUKS2-d56-luks-d56', ['nvme0n1p3']], nvme0n1p3: [null, []], nvme0n1p2: [null, []] }, { 'luks-d56': 'dm-1' })
    expect(await diskEncryption(fedora)).toEqual([{ mount: '/', encrypted: true }])
    // LVM on LUKS, and a separate /home on a plain partition
    const lvm = machine([['/', '/dev/dm-2'], ['/home', '/dev/sda1']], { 'dm-2': ['LVM-abc', ['dm-1']], 'dm-1': ['CRYPT-LUKS1-x', ['sda2']], sda2: [null, []], sda1: [null, []] })
    expect(await diskEncryption(lvm)).toEqual([{ mount: '/', encrypted: true }, { mount: '/home', encrypted: false }])
    // ZFS (a pool name), and a device /sys doesn't know: not judged
    expect(await diskEncryption(machine([['/', 'rpool/ROOT/ubuntu'], ['/home', '/dev/vdb']], {}))).toEqual([{ mount: '/', encrypted: null }, { mount: '/home', encrypted: null }])
    // the last mount on top wins
    const over = machine([['/', '/dev/sda1'], ['/', '/dev/dm-0']], { sda1: [null, []], 'dm-0': ['CRYPT-PLAIN-y', []] })
    expect(await diskEncryption(over)).toEqual([{ mount: '/', encrypted: true }])
  })

  it('maps the sidecar’s firewall findings, and says what it couldn’t read', () => {
    const r = fromFirewall({
      findings: [
        { id: 'sshd-reachable', severity: 'serious', title: 'The SSH server is reachable from the network', detail: 'sshd is running and “public” allows SSH.' },
        { id: 'wide-open:public', severity: 'nope', title: 'x', detail: 'y' },
        { id: 'something-new:public', severity: 'low', title: 'New', detail: 'A rule Simple Manager hasn’t described.' },
        'junk'
      ],
      unread: ['connections', 'odd']
    })
    expect(r.findings.map((f) => [f.key, f.severity])).toEqual([['sshd-reachable', 'serious'], ['something-new:public', 'low']])
    expect(r.findings[0].source).toMatch(/^Fedora Firewall GUI’s rule/)
    expect(r.findings[0].verified).toBe('Read from firewalld.')
    expect(r.findings[1].why).toBe('Not described by Simple Manager yet.')
    expect(r.problems).toEqual(['Couldn’t read NetworkManager: Wi-Fi and wired connections are treated as virtual, so findings about them may be missing.', 'Couldn’t read odd.'])
    expect(fromFirewall(null)).toEqual({ findings: [], problems: [] })
  })

  it('explains every finding Fedora Firewall GUI’s rules can report here', () => {
    const src = readFileSync('py/vendor/firewall_gui/data/security_findings.py', 'utf8')
    const ids = [...src.matchAll(/Finding\(\s*f?"([a-z-]+)/g)].map((m) => m[1])
    // DNS and crypto-policy findings need the helper's state, which isn't read yet (hardening=None)
    const later = ['helper-missing', 'dns-plaintext', 'crypto-default']
    expect(ids.length).toBeGreaterThan(8)
    for (const id of ids.filter((i) => !later.includes(i))) expect(ADVICE[id], id).toBeDefined()
    for (const a of Object.values(ADVICE)) for (const [k, v] of Object.entries(a)) expect(v.length, k).toBeGreaterThan(2)
  })
})
