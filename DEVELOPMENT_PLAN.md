# Simple Manager 1.0 development tracker

The starting point is 75c5727 (0.8.0 in development, latest tag v0.7.2). Simple Manager owns the application, installer, update identity and integrated desktop. Keep Desktop Studio installable independently. Preserve existing user data and test disruptive operations only in disposable environments.

## Audit and evidence, 2026-12-15

Fedora 45 x86_64, GNOME 51.2 Wayland host. Typecheck and build passed, Vitest 197 passed and one container-only test skipped, Python 134 passed, Rust 4 passed. Ten desktop tests passed on a private session bus with Xvfb. Packaged storage and two untrusted update refusal tests passed. Systemd timer container passed. GNOME 51.2 headless container passed extension handover with a stand-in and one widget. This does not verify login migration. Three isolated AppImage automatic update runs passed, earlier intermittent exit unresolved. Desktop Studio 52ad632 donor tests passed (48 provider/configuration, 19 CLIVE transport with simulated HTTP).

Preliminary dev baseline: 3.53 s median launch to heading (three fresh Xvfb profiles), 1.37 s median direct storage traversal of 18,578 node_modules files (five runs). Repeat on matched builds and fixtures before claiming improvement. Still need steady-state CPU, memory, I/O, battery, widgets and closed-window measurements.

M0 shell, M1 signed updates, M2 Linux sidecar/helper, M3 inventory/removal, M4 updates, M5 security and M6 storage/performance have working paths and tests. See docs/IMPLEMENTATION_STATUS.md for historical coverage. Recheck native authorization, non-Linux package operations, platform security coverage and recovery. A UI or a fixture alone does not verify a feature.

## Work sequence

Each row requires implementation, regression tests, integration evidence and user documentation. Partial means existing code covers only part of the new scope. Pending rows have no completion evidence. Keep independent work moving when hardware or signing blocks validation.

| ID | Work and dependencies | State and remaining verification |
|---|---|---|
| M7.1 | Interactive desktop canvas over registry | Partial, draft review and readback passed private desktop test, multi-monitor and crash recovery pending |
| M7.2 | Reusable graphical setting previews over M7.1 | Partial, scene and preset thumbnails, physical display tests pending |
| M7.3 | Widget editor and background providers | Partial, placement and resize passed keyboard UI and stale batch tests. Copy, lock in place, front/back and checked import/export in 0.9.0 (Python tests). Verify physical monitors and closed UI |
| M7.4 | Wallpaper gallery and slideshow | Partial, native picture and folder selection, slideshow tested with isolated GSettings. Needs monitor tests |
| M7.5 | Native panels and docks | Partial, a dock or panel setting the system can't take says why (extension missing, locked by the administrator) and is disabled. Verify on a real Dash to Dock |
| M7.6 | Window rules and workspaces | Partial, size drawn on a picture of the screen and rules that never apply flagged in 0.9.0 (unit test). Real compositor test pending |
| M7.7 | Keyboard shortcut map | Partial, keyboard map with GNOME's reserved keys and clashes in 0.9.0 (private-session e2e). Real compositor test pending |
| M7.8 | Complete versioned desktop profiles | Done on Linux with GNOME: copy, rename, compare and checked import/export (0.9.0), and a switch to a profile every day at a chosen time as a systemd user timer that runs Try then Keep, removed with its profile (0.10.0: unit; the units on a real systemd in a container, next run at the chosen time; the task run in the private GNOME session; a missed switch isn't caught up) |
| M7.9 | Owned daemon, migration journal and recovery | Partial, optional systemd service and restoration. Startup, conflict and output tested in a Fedora 45 container with a stand-in legacy unit. Removing Desktop Studio (0.9.0) moves the desktop data into Simple Manager's folders while the extension is paused (headless GNOME Shell container). A service that stopped with an error (systemd gave up restarting it) is shown with its last journal lines and a Restart (0.10.0, unit and private-session e2e with stand-in handlers; the extension picks the data up again through its file monitors once the service writes). Real login unverified |
| M7.11 | Desktop icons and removing the replaced apps | Partial, desktop icons for apps and your own programs (Python and private-session e2e); folder colours and folder shortcuts on the desktop from Desktop Studio's `folder_colors.py` (1.0.0: its 11 tests and 6 of Simple Manager's with a metadata stand-in; private-session e2e with GNOME's real metadata: coloured, put on the desktop as a link with the same icon, taken off, reset; Desktop Studio's colours repointed to the copied icons on removal). Desktop Icons NG's drawing of a link's colour not seen on a real desktop; Firewall GUI and Desktop Studio leftovers removed from Settings (unit tests; the whole removal from Settings against a stand-in install in a throwaway home on a private session bus, without a user service manager; headless GNOME Shell container for the data move). Not run against a real install, where systemd stops its services |
| M7.10 | CLIVE | Dropped by the owner (2026-12-15): CLIVE stays in Desktop Studio; removed from Simple Manager in 0.8.0 |
| M8.1 | Evidence, severity, confidence and risk | Partial, security, malware and cleanup feed one list with evidence, action risk and savings; each finding says whether it was read from the system or is an estimate (0.9.0, unit) |
| M8.2 | Scan coordination and reviewed fixes | Partial, coverage, duration, readback for security fixes; cleanup fix verified by recheck. Malware scan result included, scan started separately |
| M8.3 | Platform security and supported fixes | Partial, see feature matrix |
| M8.4 | Native malware scans and signatures | Partial, ClamAV quick/file/folder/drive scans, scheduled quick scan, FreshClam state. Windows Defender scans pending |
| M8.5 | Vendor-aware advisory matching | Partial, waiting updates' advisories (CVE list) with KEV flag in Security Center. No feed beyond package metadata (OSV refused: inventory privacy) |
| M8.6 | Rule-driven cleanup scans | Partial, Linux home |
| M8.7 | Risk and protected locations | Partial, revalidate every reviewed entry |
| M8.8 | Graphical file review | Done on Linux: folder treemap, the 200 largest files filtered by size and age (0.9.0), and each one's Open (not a program), Show in folder and Move to the Trash, only for a file of the last home scan, unchanged and with no link on its path (0.10.0, unit and e2e in a throwaway home) |
| M8.9 | Shared deletion and staging after M8.7 | Partial: each item checked again just before it moves (identity, size, times, no link on its path; a reviewed file swapped for a link is refused), Stop between items (what moved stays in the Trash, the rest is named), one cleanup at a time (0.10.0, unit). 1.0.0: moved to the Trash by Simple Manager itself per the freedesktop spec, not through GVFS (unit: names, info first, links and another filesystem fall back); caches and build folders deleted after review without following links or crossing mounts (Python, unit and e2e); a Trash of any size emptied after a background review, an item changed since staying (Python with 60,000 files, unit, e2e). A folder's contents changed deep inside after the scan aren't noticed: only the folder's own identity is compared |
| M8.10 | Duplicate verification | Done on Linux: size, partial then full hash, hard links counted once, a copy is always kept |
| M8.11 | Storage scopes and visualizations | Partial, home treemap, by-type bars, largest files; another mounted drive scanned on Linux, kept apart from the home scan that cleanup uses (0.9.0, e2e scans /boot where it exists). Windows and macOS drives pending |
| M8.12 | Native package cleanup | Partial, Flatpak runtimes no app uses (libflatpak's list, re-checked before removal, 0.9.0, unit). packages autoremove would take (dnf5 repoquery --unneeded, apt-get -s autoremove) and installed kernels shown, read without a password (0.9.0, unit and e2e on Fedora 45). Removing them in the app (0.10.0): the ones ticked, only those still on the list, in one reviewed PackageKit transaction with one password, blocked if it would remove anything not on the list (unit; container: two packages marked as dependencies on Fedora 45 and Debian 13; e2e with stand-in handlers) |
| M8.13 | Separate threat quarantine and cleanup recovery | Partial, malware quarantine with restore and delete (Trash remains the cleanup recovery) |
| M8.14 | Measured performance advice | Partial, widget service memory and CPU from systemd's accounting (0.9.0, unit; read on this laptop). The extension can't be measured apart from GNOME Shell. Crashes of copies inside the home folder (builds of one's own) are information, not a warning, and the advice for the rest says how to update and report (1.0.1, unit). GPU beyond AMD pending |
| M8.15 | Guided troubleshooting | Partial, nine read-only flows (adds DNS, disk space, failed services, crashes). One-step fixes in place, from a fixed list run as you: unmute, volume to 50%, restart PipeWire, Wi-Fi radio on, then the check runs again (0.10.0, unit and e2e with stand-in handlers; not run on real sound or Wi-Fi hardware by the tests). Other fixes open their page and its review |
| M8.16 | Unified history and verified undo | Partial, day timeline, area filter, undo from history. A change not kept in time is reverted when the app quits, or at the next start after a crash (0.10.0, unit; the quit hook itself not run end to end: every change with a timer needs firewalld or NetworkManager) |
| M8.17 | Backup coverage and restore | Partial, status; restore points listed and made through the helper, and offered before system fixes in Checkup: snapper (protocol 4, 0.9.0), and Timeshift when snapper has no configuration for the system and Timeshift has a backup device (protocol 5, 0.10.0: on-demand snapshot with Simple Manager's description; its list read only when it prints Timeshift's table or its words for none). Helper container test with stand-in snapper and Timeshift (refusals, the exact argv, the lists parsed, an unreadable list refused); e2e with stand-ins. Real snapper and Timeshift untested; restoring stays with snapper, Timeshift and the boot menu |
| M8.18 | Graphical scheduling with scoped grants | Partial, five Linux timers (checkup, updates, malware, security, cleanup), AC-only for heavy ones, opt-in safe maintenance. 1.0.1: the days and the time chosen (systemd `OnCalendar=Mon,Wed,Fri *-*-* 21:40:00`, catch-up after the computer was off; 1.0.0's daily and weekly timers read as midnight; unit, and the next runs on a real systemd in the container); each run's findings kept with the Checkup's fix for them, run only when pressed (unit and e2e with stand-ins); a notification click opens Automation (`--show automation`, through `systemd-run --scope` so the app outlives the task's service: not run on a real desktop by the tests). No Windows/macOS scheduler |
| M8.19 | Per-engine scope, exclusions and limits | Partial, separate cleanup and malware exclusions; the malware per-file limit is a setting and folders are scanned 64 deep (0.9.0, unit and the ClamAV container) |
| M8.20 | Least privilege, IPC, redaction and local processing | Partial, gate every action |
| M9.1 | Capability and platform matrix | Partial, real hardware required |
| M9.2 | Install, upgrade, repair, uninstall | Partial: rpm and deb lifecycle (0.7.2 → 0.9.0, reinstall, uninstall keeps your data) in Fedora 45 and Debian 13 containers (`scripts/test-lifecycle-container.sh`, 2026-12-20). No Arch package (electron-builder's pacman target needs its own dependency list and self-update support); Windows and macOS uninstall not tested |
| M9.3 | Signed GitHub updates and migrations | Partial: real AppImage updates 0.7.2 → 0.8.0 and 0.8.0 → 0.9.0 from GitHub; the intermittent e2e passes 11 of 11 at 0.9.0 (cause unknown). macOS signing and rollback not done |
| M9.4 | Performance budgets and regression checks | Partial, preliminary baseline above; idle cost of the open window measured 2026-12-20 (`SM_MEASURE=60`, `tests/e2e/measure.spec.ts`, packaged, Xvfb, Ryzen 3 3200U): 0.5% of one core on Overview, 3.7% on Performance's live figures, 0.0% on Applications and Storage; 334–360 MB PSS over 7 processes. Closing the window quits the app; the widget service is measured on the Performance page. Budgets (0.10.0): 10% of one core idle on Overview, Applications and Storage, 15% on Performance, 700 MB PSS, checked by the same test in CI's Linux x64 job against the packaged app (20 s a page); local dev-build run within them (4.2% and 366 MB at most). No real-GPU or battery figures |
| M9.5 | Adversarial safety tests | Partial: forged and partial clamscan output (unit); a tampered release file, checksum list or Tauri update signature, and another key's (unit); a link or swapped file in cleanup, quarantine, desktop icons and the largest files (unit and Python); emptying the Trash with links inside it, its folder or the data folder swapped for a link, anything changed after the review, a made-up review (Python, 0.10.0); crafted desktop profile files: wrong types, NaN, huge or multi-line names, deep nesting, odd keys (Python, 0.10.0). No fuzzing, and no external review yet: release still blocks on critical issues |
| M9.6 | Compatibility evidence | Partial, record exact versions and coverage |
| M9.7 | Guides, screenshots, release notes | Partial: INSTALLATION, TROUBLESHOOTING and DEVELOPMENT guides written (0.9.1), the user guide kept with each release. Screenshots only from throwaway homes (none of a real computer's apps); refresh as features land |

## 1.0.2 (2026-12-21)

Fixes the owner reported with 1.0.1: snapping (dragging and Super + arrows) failed while tiling was on, presets
"changed little or nothing", and desktop icon styles couldn't be changed. A headless GNOME Shell 51 test
(`scripts/test-desktop-shell-container.sh`) drives real windows with a virtual pointer and keyboard: it showed both
snapping failures before the fix (Super + Left gave GNOME's gapless half; a tiled window dragged to the edge stayed in
its tile) and passes after. Profiles: In use is the profile the desktop matches (the stored one kept 1.0.1's stale
Compact on the owner's laptop while the desktop matched Productivity), and each profile shows its number of changes.
Every built-in preset is tried and kept in that shell and read back; the floating top bar losing its margins on a style
reload was found and fixed there. Desktop icon styles from Desktop Studio's `desktop_icons.py` (Python, unit and
private-session e2e). The Terminal widget no longer needs Desktop Studio's program (container: its window comes from
`terminal_widget.py`). Not run on a real login: snapping with a physical mouse, and Desktop Icons NG redrawn with a new
style. Released 2026-12-21: CI all green (run 50903716018), lifecycle 1.0.1 → 1.0.2 (Fedora 45, Debian 13), signed
(stable, Latest), real AppImage update 1.0.1 → 1.0.2.

## 1.0.1 (2026-12-21)

Fixes from the owner's first day with 1.0.0: folder colours whose records name Desktop Studio's icons through its old
folder name (desktop-forge), which also stopped Remove Desktop Studio after its data was copied; Flatpaks installed
for everyone (Flatpak refuses a pinned commit from anyone but root: `scripts/test-flatpak-container.sh` shows 1.0.0's
command refused and 1.0.1's installing the reviewed commit as an ordinary user); registry Flatpaks compared by Alt-id;
GitHub apps that aren't Suite apps checked when their rpm or AppImage names their project; Automation's days, time and
findings with fixes; sm-native no longer dumps core when its reader closes early.

## 1.0.0 (2026-12-21)

Released at the owner's request after 0.10.0's freezes were fixed, as a Linux release; Windows and macOS stay
Experimental. Gates met: upgrades 0.7.2 → 0.9.0 → 0.9.1 → 0.10.0 → 1.0.0 (rpm and deb, containers) and real AppImage
updates from GitHub, configuration kept across them, signed artifacts with provenance checks, the full Linux
regression runs (docs/TESTING.md). Not met, and labelled in PLATFORM_COMPATIBILITY: an interrupted upgrade, the
widget takeover and Desktop Studio's removal on a real login (only in containers and a private session), real snapper,
Timeshift and Desktop Icons NG, and any Windows, macOS or ARM64 hardware. These stay open below.

## Release gate

Require clean and interrupted upgrade tests from v0.7.0 through v0.7.2 and the 0.8.0 state, configuration preservation, real service takeover and rollback, scanner and recovery validation, signed artifact checks and supported platform regression runs. Keep untested capabilities labeled. No v1.0 release until these gates pass.

## Widget service checkpoint

The isolated service test verified readiness, a system reading, private new state files, slideshow settings and shutdown without Electron. The first run exposed an import-time umask issue. The corrected entry point passed the Python suite (137 tests), and 48 additional donor tests passed separately. The Fedora 45 container test checked the packaged systemd unit with a stand-in previous service. The first test harness had a shell quoting error in its JSON check. The corrected harness passed. Pending work includes real login and package lifecycle tests, custom XDG paths and physical multi-monitor behavior.

## Regression and cleanup checkpoint

185 Python tests and 12 targeted service tests passed. The initial private desktop run passed 10 of 11 tests. The firewall shield assertion timed out during refresh despite the setting changing. A targeted rerun passed with the same wait as initial startup. The 19 storage tests passed with a 30-second per-test deadline after one default timeout under load. Fixtures cover changed contents with unchanged count, redirected Trash directories, and a changed cache marker. Use disposable homes only.

## Checkup checkpoint

Typecheck and build passed. Targeted Vitest runs for security, automation and checkup passed 17 tests, with one container-only skip. The disposable-home Electron cleanup test passed. In the same run the shield test reached its 120-second overall deadline, so the earlier isolated pass is not proof of consistent timing.

## Linux packaging checkpoint

The 0.8.0 development AppImage, DEB and RPM were built locally for x86_64 from the application code at 84bc765. The DEB build needed Fedora's libxcrypt-compat from the temporary build container. Both extracted package layouts passed the service, provider, CLIVE and Trash payload checks. The RPM’s files passed readiness, conflict and restoration checks in a Fedora 45 user manager with a stand-in legacy service. These are unsigned validation artifacts, with no publication, upgrade or installer lifecycle claim.

During concurrent installer compression, packaged storage exceeded its move timeout and firewalld did not answer in ten seconds. Commit 52039b7 avoids unnecessary process enumeration and lengthens the firewall read deadline. A new unpacked build passed all 12 private desktop and storage tests in 2.5 minutes after the build jobs finished. This included test teardown after waiting for GVfs mounts. The new process enumeration regression passed in the 12-test storage file. The distribution artifacts predate that follow-up. Rebuild from the intended release commit and repeat the tests before distribution.

## Fixes reported by the owner, 2026-12-15

DNS chosen on one network only, and offered on Proton VPN's leak-protection connection (which broke the VPN and disappeared with it): now one choice for every saved Wi-Fi and wired network, VPN connections refused. Cleanup had no Select all: added with Select recommended and Clear. GitHub app updates asked for the password once per app (unsigned files, `package-install-untrusted` has no keep): now one transaction. Tested in containers (NetworkManager and resolved; PackageKit on Fedora 45 and Debian 13) and e2e. Still to do on the owner's laptop: choose DNS for all networks, connect and disconnect Proton VPN; update two Suite apps and count the prompts.
