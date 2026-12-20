# Scanning engines

What each scanner in Simple Manager runs, what it covers and what it doesn't. Simple Manager ships no signatures and no engine of its own: it runs the system's tools and shows what they report.

## Malware Scanner: ClamAV (Linux, macOS)

- **Engine**: `clamscan` from the system's ClamAV package (`src/main/clamav.ts`). Simple Manager reads `clamscan --version` for the engine version, the definitions number and their build date. Definitions over a week old are flagged. On Linux it also says whether `clamav-freshclam.service` keeps them current. It never downloads definitions itself.
- **Scopes**: a quick scan (Downloads, `~/.config/autostart` and `~/.local/share/applications` on Linux; Downloads, `~/Library/LaunchAgents` and `~/Applications` on macOS), files you choose, a folder, or a mounted drive's root folder (Linux only). Only paths you chose in the system's file dialog, or the quick-scan list, are passed. The page sends no paths.
- **Fixed arguments**: `--stdout --recursive --cross-fs=no --follow-dir-symlinks=0 --follow-file-symlinks=0 --alert-exceeds-max=yes --max-dir-recursion=64`, then `--max-filesize` and `--max-scansize` from Settings, and `--exclude-dir` for each skipped folder (the whole path, escaped). No `--remove`, `--move`, `--copy` or `--database` is ever passed (unit test).
- **Limits**:
  - **Files per scan**: 25 MB, 100 MB (the default), 400 MB or 2 GB, chosen on the Malware Scanner page. Larger files are skipped and counted in the report.
  - **Archives**: four times the file limit, and never below 400 MB.
  - **Folder depth**: 64 levels. ClamAV's own default of 15 silently left deeper folders out.
  - **Run time**: six hours per scan. After that the scan is stopped and reported as incomplete.
  - **Links and drives**: symbolic links aren't followed, and a scan doesn't cross into other filesystems.
- **Results**: lines from clamscan count as provisional until its final summary and exit status agree (forged or partial output is refused; unit-tested). A file named in the output is never acted on from that text. **Quarantine** takes only a file from this session's alerts. ClamAV checks it again first, then the file is moved to `~/.local/share/simple-manager/quarantine` (folder 0700, file 0400) with its SHA-256. **Restore** refuses a copy whose hash changed, and **delete** removes it for good.
- **Scheduled**: a quick scan on AC power only, through a systemd user timer (Automation). Off until you turn it on.
- **Not covered**: real-time protection (files aren't checked as they're opened), memory and boot sectors, rootkits, anything a file's permissions keep you from reading (it's counted as unreadable), and other users' files.
- **Tested**: unit tests (arguments, report parsing, refusals) and a Fedora 45 container with real `clamscan` and a harmless test signature (`scripts/test-clamav-container.sh`: one detection, two files, cancel).

## Windows: Microsoft Defender (read only)

The Security Center reads Defender's state: real-time protection, tamper protection and how old its definitions are. Simple Manager doesn't start Defender scans. Use Windows Security for those. This is experimental and is checked only on CI runners.

## Storage scan (all systems)

- `src/main/storage-scan.ts`, in a worker thread: your home folder, or (Linux) another mounted drive you choose from the drive list. A drive's scan is kept apart: cleanup suggestions, duplicates and insights only ever come from the home scan. It walks the tree without following symbolic links, never crosses into other mounted filesystems (those are listed as skipped), and counts each hard-linked file once. Sizes are allocated blocks, not file lengths, so sparse files count what they really use.
- It reads no file contents. Only the duplicate finder reads files: it compares sizes, then a partial hash, then a full hash, and only for files of 1 MB and more outside hidden and cache-tagged folders.
- **Kept**: folders over 1 MB, the 200 largest files, and totals by file type. Stop ends a scan at once.
- **Not covered**: files your account can't read (counted as unreadable), which on a system drive is much of it, and other drives on Windows and macOS.

## Security audit

The Security Center reads each setting from the system as it is (firewalld over D-Bus, systemd units such as the SSH server's, GSettings, `/etc` files). Each finding names its source and how it was read. Nothing is sent anywhere. **Known vulnerabilities** come from the package manager's own update metadata (the CVEs named by waiting updates) and CISA's KEV list. Your installed packages are never sent to an outside service: OSV was refused for that reason.
