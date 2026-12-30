# Cleanup safety

Storage & Cleanup is the only part of Simple Manager that removes your files, so it is built to be conservative.
This document describes what it does and how that is tested. The code is in `src/main/storage.ts` (the rules) and
`src/main/storage-scan.ts` (the scanner), with what development tools leave behind in `src/main/storage-dev.ts`; the
tests are `tests/unit/storage.test.ts`, `tests/unit/storage-scan.test.ts`, `tests/unit/storage-dev.test.ts` and the `storage:` test in `tests/e2e/smoke.spec.ts`.

## Your files go to the Trash; caches are deleted

- Your own files (installers, old downloads, duplicates, large files) are moved to the Trash. You can restore them
  from Files until the Trash is emptied. On Linux Simple Manager moves them itself, as the freedesktop Trash
  specification says (`src/main/trash.ts`: the `.trashinfo` written first, with a unique name, then one rename into
  `~/.local/share/Trash/files`). It doesn't go through GNOME's file services (GVFS) for this: in 0.10.0 they stalled
  for 25 seconds per call after a large cleanup, and the window stopped responding. An item on another filesystem
  goes through Electron's `shell.trashItem`, as before.
- Caches and build folders (the Regenerable class below) are deleted after the same review, not moved to the Trash:
  their programs make them again, and a few Rust `target` folders can hold a million files that would only fill the
  Trash. The review says which items are deleted and which go to the Trash; results and the activity log say
  "deleted for good (made again when needed)". The deletion runs in `py/home_trash.py` (`delete`): it opens each folder
  from your home folder down without following links, stays on the same filesystem, and refuses a folder with a mount
  point inside it.
- Moving something to the Trash frees no space. The page, the result message and the activity log all say so:
  "moved to the Trash", never "freed".
- Emptying the home Trash is permanent and requires a separate confirmation. **Empty the Trash…** first checks every
  file in it, in the background (you can leave the page), and hashes as it goes: names, identities, modes, timestamps,
  sizes and the `.trashinfo` entries. Emptying walks each item again and must reach the same hash; an item that
  changed since the review stays, and the result names it and why. File contents are not hashed.
- The helper opens directories relative to parent descriptors without following links. It checks mount IDs in procfs,
  ownership and per-entry identity, rejects device files, limits the walk to 5 million entries and 200 nested
  levels, and leaves unrelated metadata and expunged items alone. An item it can't check stays in the Trash, with the
  reason; the rest is emptied, and the result counts what stayed. Sockets and named pipes hold no data and are removed
  like files (until 1.5.0 one of them kept its whole folder in the Trash); they are never opened.
- Concurrent edits or an interruption during removal can leave some items already deleted. The final name check and unlink are separate operations. This cannot guarantee protection against another process acting with your user privileges. Storage figures are estimates of allocated bytes. No measured reclaim amount is reported.
- Every cleanup is recorded in a manifest (`cleanup-history.json`, the last 50 runs, shown as Cleanup history) and in
  the activity log. Each entry records what was chosen, its path, its class, its size, and whether it was moved (or deleted) or why
  it wasn't.

## The five classes (spec §19)

| Class | What is in it | Why it is safe |
|---|---|---|
| Verified safe | Only Simple Manager's own leftover downloads (`<userData>/downloads`) older than a day. | Simple Manager deletes these itself after installing, or after 15 minutes unused. A leftover means it was closed in between. |
| Regenerable | A fixed list of caches: thumbnails, Mesa and NVIDIA shader caches, and the download caches of pip, npm, Yarn and Cargo, plus Go's build cache. Also browser caches (Firefox `cache2`; Chrome, Chromium, Brave and Edge `Cache`, `Code Cache` and `GPUCache`), and folders their program marked as a cache with a valid `CACHEDIR.TAG`. Deleted, not moved to the Trash. | Their programs make them again when needed. Each item says what it costs: slower first loads, or a slower next build. |
| Not needed any more (1.1.0) | What development tools leave behind: Rust toolchains, stopped containers and unused images (Podman), tools PlatformIO, Playwright and cargo-xwin downloaded, `node_modules` of projects with a lock file, build folders git ignores, Cargo's unpacked sources, old update downloads, other large folders in `~/.cache`. Since 1.5.0 also what Podman leaves behind (unused layers, containers of interrupted builds, unnamed volumes) and earlier versions of Claude Code and Codex. Each says when it was last used. | You choose each one: the nightly cleanup and the Checkup never touch this class. **Select recommended** takes only what hasn't been used for 30 days, Podman's unused layers and those earlier versions, and never containers, images you built, volumes, build folders or a cache Simple Manager doesn't know. |
| Requires review | Files in the top level of your Downloads folder that are installers or disk images (`.rpm .deb .iso .exe .msi .dmg .pkg .flatpakref .run`), or that haven't changed for 90 days. Since 1.5.0 also folders of 1 GB or more that a project's git ignores, whatever their name. | Never chosen for you. Only you know whether you still need them. |
| Protected | Everything else: documents, settings, app data, keyrings, the system. | Never listed. |

Each item shows what it is, its location, its size, why it is suggested, what it does to speed and to programs, and how
to get it back. Nothing is preselected.

### How the "Not needed any more" things are removed

- **By the tool itself where it keeps records**: `rustup toolchain uninstall`, `podman rm`, `podman rmi`, never forced.
  Podman refuses a container or image that is in use. Success is checked by asking the tool afterwards.
- **Podman's unused layers** come from `podman system check --quick` and go with its `--repair`, never with `--force`.
  `--repair` also removes damaged images, so this is offered only when unused layers are the *only* thing the check
  reports.
- **Containers of interrupted builds** are offered a day after they were made, since a build may still be running. One
  that Podman still has mounted is refused until the computer was restarted.
- **Unnamed volumes** are one item, never recommended. Podman makes them for containers that didn't name one, and they
  can hold a database. Only volumes no container uses, that Podman itself marks as unnamed, are in it.
- **Earlier versions** of Claude Code and Codex are offered only when the version in use is known (the link the tool
  itself starts from), and only those older than it.
- **To the Trash** when they could hold something of yours: build folders and unknown caches. The rest is deleted; the
  tool downloads or builds it again.
- **Never offered**: the default Rust toolchain and any a project names (`rust-toolchain`), running containers,
  container volumes you named (their data is yours), a folder git tracks files in, `node_modules` without a lock file. A folder
  a running program uses is listed, with its box disabled.
- **Last used** is the newest time a file in it was read or changed. Drives mounted with `noatime` don't record
  reading; the page then says it isn't known, and nothing is recommended by it.
- A stopped container's own written files are lost with it. The review says so.

### Large folders git ignores (1.5.0)

Being ignored by git doesn't mean a folder is worthless: it may hold downloads that took days, or the only copy of a
result. So these are in "Requires review", are never recommended, say what most of the space is, and go to the Trash.
When such a folder holds folders of 1 GB or more, those are offered one by one instead of the whole. Left out: hidden
folders, Python environments, anything git tracks a file in, and projects whose top folder is your home folder itself
(dotfiles are often kept that way, with a rule that ignores everything else).

### What is never offered, on purpose

- **A Downloads folder that isn't a real folder inside home.** xdg-user-dirs turns a folder off by pointing it at home
  itself (`XDG_DOWNLOAD_DIR="$HOME/"`). Taking its contents as "downloads" would offer your whole home folder. A
  Downloads folder that is home, outside home, or reached through a symbolic link offers nothing.
- **Tagged folders inside hidden folders.** `CACHEDIR.TAG` also appears inside container image layers
  (`~/.local/share/containers/storage/overlay/…`), in tools that uv installed (`~/.local/share/uv/tools/…`), and in
  the Trash. A tagged folder is offered only if no folder on its way is hidden or `node_modules`. Only the outermost
  tagged folder is offered, never one inside another.
- **Python environments, whatever their name** (a folder with `pyvenv.cfg`, or inside one), even when tagged: they may
  hold packages installed by hand. Checked when listing and once more just before deleting. Until 1.0.2 only the names
  `venv` and `.venv` were known, and the automatic cleanup could delete one with another name.
- **A browser's cache while the browser is open.** It is listed, but marked as in use, with the box disabled; a
  request to move it is refused.
- **Old folders in Downloads, judged by the folder's own date.** A folder's date only changes when entries are added
  to it or removed. The scan keeps the newest change anywhere inside each folder, and that is the age shown.
- **Virtual machines, volumes you named, Flatpak apps, Steam games, offline mail and AI models.** These are shown under "Worth knowing" with
  their sizes, but never offered: remove them with the program that made them.
- **Everything on Windows and macOS for now.** The caches listed are where Linux programs keep them, and app data sits
  among your files there, so other systems get the scan and the treemap, but no cleanup list and no duplicate finder.

## System leftovers (1.1.0)

With the rpm or deb, four things outside your home folder can be cleaned after your administrator password: system logs
older than 14 days (`journalctl --vacuum-time`), crash dumps older than 7 days, packages the package manager
downloaded and already installed, and (1.5.0) the earlier versions snap keeps of each snap. The page sends only which of
the four; the helper decides everything else (docs/PRIVILEGE_MODEL.md). They are deleted for good. The space freed is the
size of the files that went, not the change in the drive's free space, which btrfs updates later.

## Checked again before anything moves

The page sends only item ids, plus, for files, the identity you reviewed. It never sends paths. For each request,
`clean()`:

1. Works the list out again from the files as they are now. An id that is no longer offered is refused ("No longer
   offered"). An id the page makes up matches nothing.
2. Refuses an item whose program is open.
3. For a file or folder, compares its identity as reviewed (device, inode, size, mode, modification and change times) with the file now, and
   once more immediately before moving it. Any difference is refused ("It changed since you reviewed it").
4. For any item, file or folder, checks its path:
   - it is strictly inside your home folder;
   - no part of the path, from home down, is a symbolic link (checked with `lstat` at each step);
   - its real path equals home's real path joined with the item's place (home may itself sit behind a link, as on
     Fedora Atomic).

   A tagged cache must still carry its valid marker. Directory identity alone cannot detect every nested edit: a file
   you put inside a cache folder after the scan is deleted with it.

A symbolic link swapped in on the way after the scan is caught by step 4. The unit tests rename a project folder,
put a link in its place, and check that the move is refused and the target untouched.

## The scanner

- It runs in a worker thread, so the window stays responsive. It only reads.
- It uses `lstat` only: symbolic links are counted as links and never followed, so loops are impossible.
- It stays on the filesystem it started on. Another drive mounted inside home is listed as "not entered". This is
  tested with a tmpfs in a private mount namespace.
- A file with several hard links is counted once, by device and inode.
- Sizes are space used on the drive (`blocks × 512`). A sparse disk image counts what it uses, not what it claims, and
  the difference is shown.
- Space shared through btrfs or ZFS compression, reflinks or snapshots isn't measured (only the filesystem's own tools,
  run as root, can measure it). The page says so, and notes a `/.snapshots` folder when there is one.
- Folders using under 1 MB aren't kept in the result; their space is in their parent's total. On a home folder with a
  million files in 128,000 folders, this cut the result from 54 MB to 5 MB. Measured on the development machine: 33
  seconds.

## Duplicate files

- Linux only for now: on macOS and Windows, app data (`~/Library`, `AppData`, a Photos library) sits among your
  files.
- It compares files of 1 MB and more in your own folders. Left out: hidden folders (app data and the Trash), folders
  marked as caches (build output: offered as caches instead), and app
  data whose folder isn't hidden — `node_modules`, `snap`, and the places listed under "Worth knowing" (virtual
  machines, Go, Steam and the other development tools).
- Files must match in size, then in a hash of their first and last 64 KB, then in a full SHA-256. Hard links to one
  file aren't copies and are left out.
- Nothing is removed by itself. You choose a copy and see which one is kept. Before the move:
  - both files must still be the ones found (same device, inode, size and time);
  - both must pass the path checks above;
  - both are compared byte for byte.

  If anything differs, nothing moves.

## Storage history

Each drive's used space is noted once a day, on days the Storage page is opened (`storage-history.json`, 400 readings).
The page shows the change since the first reading within the last 30 days.

## Automatic cleanup

Off unless you turn it on under Automation. It takes only "Verified safe" and "Regenerable" (`automatic()` in
`src/shared/ipc-types.ts`, the one place that decides it), with the same checks as above.

## Not done

- No Windows or macOS cleanup list yet.
- No removal of what Docker keeps: Podman only.
