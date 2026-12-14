import { describe, expect, it, vi } from 'vitest'

vi.mock('../../src/main/sidecar', () => ({ SidecarError: Error, call: async () => ({}) }))
const { toDrives } = await import('../../src/main/security')

// This laptop's layout (two LUKS2 partitions, one holding /home; an unencrypted /boot; zram swap; a snap loop device), with
// the EFI partition a UEFI install also has
const LSBLK = JSON.stringify({
  blockdevices: [
    { name: 'loop0', type: 'loop', fstype: 'squashfs', fsver: '4.0', mountpoints: ['/var/lib/snapd/snap/core24/1'], size: '66.8M' },
    { name: 'sda', type: 'disk', fstype: null, fsver: null, mountpoints: [null], size: '119.2G', children: [{ name: 'sda1', type: 'part', fstype: 'crypto_LUKS', fsver: '2', mountpoints: [null], size: '119.2G', children: [{ name: 'luks-1af3', type: 'crypt', fstype: 'btrfs', fsver: null, mountpoints: [null], size: '119.2G' }] }] },
    { name: 'zram0', type: 'disk', fstype: 'swap', fsver: '1', mountpoints: ['[SWAP]'], size: '8G' },
    {
      name: 'nvme0n1',
      type: 'disk',
      fstype: null,
      mountpoints: [null],
      size: '465.8G',
      children: [
        { name: 'nvme0n1p1', type: 'part', fstype: 'vfat', fsver: 'FAT32', mountpoints: ['/boot/efi'], size: '600M' },
        { name: 'nvme0n1p2', type: 'part', fstype: 'ext4', fsver: '1.0', mountpoints: ['/boot'], size: '2G' },
        { name: 'nvme0n1p3', type: 'part', fstype: 'crypto_LUKS', fsver: '2', mountpoints: [null], size: '463.8G', children: [{ name: 'luks-d563', type: 'crypt', fstype: 'btrfs', mountpoints: ['/home', '/'], size: '463.7G' }] }
      ]
    },
    { name: 'sdb', type: 'disk', fstype: 'crypto_LUKS', fsver: '1', mountpoints: [null], size: '32G' }
  ]
})

describe('drives', () => {
  it('lists each partition with its encryption and mounts, and nothing that isn’t a drive', () => {
    expect(toDrives(LSBLK)).toEqual([
      { name: 'sda', size: '119.2G', partitions: [{ name: 'sda1', size: '119.2G', encryption: 'LUKS 2', unlocked: true, mounts: [], fs: 'btrfs', startup: false }] },
      {
        name: 'nvme0n1',
        size: '465.8G',
        partitions: [
          { name: 'nvme0n1p1', size: '600M', encryption: null, unlocked: false, mounts: ['/boot/efi'], fs: 'vfat', startup: true },
          { name: 'nvme0n1p2', size: '2G', encryption: null, unlocked: false, mounts: ['/boot'], fs: 'ext4', startup: true },
          { name: 'nvme0n1p3', size: '463.8G', encryption: 'LUKS 2', unlocked: true, mounts: ['/home', '/'], fs: 'btrfs', startup: false }
        ]
      },
      // a whole disk encrypted, locked
      { name: 'sdb', size: '32G', partitions: [{ name: 'sdb', size: '32G', encryption: 'LUKS 1', unlocked: false, mounts: [], fs: null, startup: false }] }
    ])
    expect(toDrives('not json')).toBeNull()
  })
})
