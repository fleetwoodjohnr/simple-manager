# Recovery and rollback

What Simple Manager can undo, what it can only show, and what it leaves to other tools.

## What can be undone from here

Every change made from the Security Center, Firewall, Network, Privacy and Startup pages (and **Fix recommended** in the System Checkup, which uses the same path) is recorded with how to put it back, and listed under **Backup & Recovery → Changes made here** with a **Restore** button.

- The record is written before the change is called done, and read back when you restore it. A restore says what it undid, or says why it couldn't; it is also in the activity history.
- Changes that could cut a connection into this computer (firewall ports and the like) revert by themselves unless you keep them within a minute or so.
- Undo restores the setting that was read just before the change, not a default.
- Some changes are only partly undoable (a firewall refusing the permanent half): the entry says so.

## What is only shown

| Tool | Read | Not done |
|---|---|---|
| snapper (btrfs) | configurations, snapshot count and age, whether the timeline timer is on; with the rpm or deb, its snapshots of the system listed and a restore point made (0.9.0, asks for your password) | rolling back or deleting snapshots: use the boot menu or snapper |
| Timeshift | schedules and whether a device is chosen | listing snapshots needs an administrator; creating or restoring |
| Déjà Dup | last backup time, whether automatic backups are on | running or restoring a backup |
| Time Machine (macOS, experimental) | destination, latest backup | everything else |
| System Restore (Windows, experimental) | restore points | creating or restoring |

The page never says a backup works. Only a restore test shows that, and Simple Manager doesn't do one.

## What this does not cover

Files you delete outside Simple Manager, or a failed disk. Cleanup moves files to the Trash with a manifest (see [CLEANUP_SAFETY](CLEANUP_SAFETY.md)); an update installed through the package manager can be rolled back with the package manager's own history (`dnf history undo`) or a snapshot taken before it.

## Widget service recovery

[Restore previous service](MIGRATION.md) reverses the widget data service handover. It keeps later desktop edits and does not restore or replace configuration files. Use the extension ownership control separately. Before removing the package, reverse the service switch and verify the previous provider is running if you rely on it.

## Removing Desktop Studio

Settings → Apps Simple Manager replaced moves Desktop Studio's files to the Trash, not away for good: until the Trash is emptied, restoring them from the file manager, turning its extension back on in Extensions and switching its services back on (`systemctl --user daemon-reload`, then `systemctl --user enable --now desktop-studiod`) brings it back. Your desktop data was copied, not moved, so Desktop Studio's copy is in the Trash too. Simple Manager uses its own copy from then on, and restoring Desktop Studio's doesn't change that. The widget service handover can't be reversed after this: the journal that knew Desktop Studio's service is removed with it.

## Permanent Trash operations

Restoration through the file manager is available only while the item is still in the Trash. Emptying it is permanent. An interrupted operation can leave a mixture of removed and retained items. Review the files that remain before any further cleanup. The cleanup history is a record of operations and does not contain copies of files.
