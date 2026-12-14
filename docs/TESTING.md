# Testing

## Suites

| Suite | Command | Covers |
|---|---|---|
| Types | `npm run typecheck` | main/preload (`tsconfig.node.json`) and renderer, shared code and tests (`tsconfig.web.json`) |
| Python | `npm run test:py` | the sidecar protocol, the helper's ruleset summary and argument refusal, and 29 original tests of the reused firewall code |
| Helper (container) | `scripts/test-helper-container.sh` | `simple-manager-helper nft-state` as root in a throwaway Fedora container with its own network namespace, against real rulesets |
| Firewall fixes (container) | `scripts/test-firewall-container.sh` | the Security Center's firewall fixes through the sidecar against a real firewalld (own system bus and network namespace): ports 1025–65535 (both ranges, and a zone with only the TCP one), Samba client and logging fixed and undone, runtime and permanent, a second fix changing nothing, unknown zones, findings and ranges refused. The Firewall page's changes: a service and a port range allowed and removed, runtime and permanent, panic mode on, on again and off, and bad zones, services, ports and protocols refused; as the administrator, in a sidecar of its own, a change asks once and its undo and panic mode ask for none. Then as an administrator who isn't root, with a text polkit agent counting prompts, under both firewalld polkit policies Fedora installs (server; desktop, without the wheel rule, which needs a local logind session): checks and the Overview's summary ask for none, a wrong password changes nothing, the fix asks once, and the undo 60 seconds later asks for none |
| Desktop settings (private bus) | `scripts/test-desktop-settings.sh` (needs dbus, dconf, gsettings, xvfb) | a Security Center fix to GNOME's blank delay, reviewed, done and restored through the UI, on a private session bus with a throwaway home, so your own settings are never touched |
| PackageKit (containers) | `scripts/test-packagekit-container.sh [fedora\|debian]` | as an ordinary user, with a text polkit agent answering for the sidecar. Removals: name checks, plans (dependents, packages nothing else needs), refusals by the package manager and by Simple Manager's own checks before any prompt, a changed plan refused, a wrong password removing nothing, the right one removing and verifying. Updates: a signed update (Fedora: tzdata downgraded from the release repository; Debian: a local repository signed with a throwaway key) planned, a changed plan refused, wrong password, right password and verified; an update from a local repository without signature checks refused before any prompt; ids PackageKit doesn't offer refused. Fedora 45 (dnf5) and Debian 13 (apt). Release notes read on demand. Repository offers (`packages.origin`): a package installed from a file and offered by no repository, and one a repository also offers. Package files (GitHub apps): a file holding another package (`sudo 99`) and an older file refused before any prompt, changed plan refused, wrong password installs nothing, right password installs and is verified |
| Native | `npm run test:native` (`cargo test`) | `sm-native github` and `verify` against recorded release lists (`native/tests/fixtures`: Simple Manager's own, ripgrep's): file choice per system, processor and install format, user patterns, source archives refused, version order, checksum agreement |
| Rust audit | `scripts/audit-native.sh` | RustSec advisories for `native/Cargo.lock` (two documented exceptions in code the binary doesn't contain) |
| Unit | `npm test` | detection parsers, settings validation, redaction, CSV, palette search, statuses, signed release information, version ordering, inventory mapping, removal support and argv, packaged binary architecture |
| End-to-end | `npm run e2e:headless` (needs `npm run build:native` once) | the built app under Xvfb: Overview facts, 17 sections, unbuilt sections have no controls, palette, Advanced mode, activity + CSV export + persistence after restart, Applications (real inventory; removing a cargo tool in a throwaway home with a stand-in `cargo` that records its arguments; Flatpak permissions on a real system Flatpak, overrides in a throwaway home), Updates (the real check on this computer, read only; a real Flatpak update in a throwaway home from local repositories, signed and unsigned), axe WCAG 2.2 AA in light and dark (screenshots with `SM_SHOTS=<dir>`) |
| Packaged | `SM_PACKAGED=<executable> xvfb-run -a npx playwright test` | the same against a packaged build, plus update refusal: missing release information, untrusted key; neither downloads the installer |
| Real update | `SM_REAL_UPDATE_APPIMAGE=<older published AppImage> SM_REAL_UPDATE_EXPECT=<new version> xvfb-run -a npx playwright test real-update` | after publishing: the older release updates itself from GitHub with the offline key, and the installed file matches the new `SHA256SUMS` |
| Keyring | `scripts/test-keyring.sh` (needs gnome-keyring, dbus, xvfb) | a GitHub token saved through the UI into a real GNOME Keyring: on a private session bus with a throwaway home and runtime folder, so your own keyring is never touched. The token file is sealed with the keyring's key (`v11`), kept across a restart, and removed, and the history names neither. The app is started with plain Electron and driven over the DevTools protocol, because Playwright's Electron launcher always adds `--password-store=basic` |
| Update rehearsal | `scripts/update-rehearsal.sh` | the full update path with a throwaway trusted key: a good release is verified and offered for restart, and closing the window installs it (Linux: replaces a stand-in AppImage and runs the new copy); a tampered download is refused. Run before each release |

Tests run with a throwaway user data folder (`SIMPLE_MANAGER_USER_DATA`) and the updater pointed at a closed loopback port (`SM_UPDATE_URL`), so they never touch your settings or the network.

## The rule for disruptive tests

Anything that changes the firewall, DNS, packages, encryption, boot settings or system services is tested in a podman container or a qemu/libvirt VM, **never on the development machine**. That covers the privileged helper (M2 onward), the package backends and the firewall round trips. Each milestone adds its container recipe here: M2 `test-helper-container.sh`, M3 `test-packagekit-container.sh`, M5 `test-firewall-container.sh`. On the host, the Applications tests only read the real inventory; the removal test runs in a throwaway home with a stand-in tool.

## CI

`.github/workflows/ci.yml` runs every suite above, except the rehearsal and the two that need a desktop session's keyring or dconf (keyring, desktop settings: run them by hand), on Linux x64, Linux ARM64, Windows and macOS (the containers and the Rust audit on Linux x64). It builds `sm-native` for each architecture (Windows arm64 and macOS x64 cross-built) and reads each packaged binary's header to check it matches its app. It then installs the deb and rpm into clean Ubuntu 22.04/24.04, Debian 13 and Fedora 44/45 containers, checks that every shared library resolves, and runs the inventory there.

## Manual checks recorded

| Date | What | Result |
|---|---|---|
| 2026-12-13 | Overview on Fedora 45, GNOME/Wayland, legacy BIOS: facts against `cat /etc/os-release`, `firewall-cmd --state`, `getenforce` | match; Secure Boot correctly *Not available* |
| 2026-12-13 | Light and dark screenshots read back | correct |
| 2026-12-13 | `scripts/update-rehearsal.sh` (refusals, good + install on quit, tampered) | pass |
| 2026-12-13 | Sidecar against this machine's firewalld: zone FedoraWorkstation, services and ports match `firewall-cmd --list-all` | match |
| 2026-12-13 | `scripts/test-helper-container.sh` | pass |
| 2026-12-14 | `scripts/test-firewall-container.sh` (Fedora 45, firewalld) | pass: fix, a second fix changing nothing, undo, runtime and permanent, for 1025–65535, Samba client and logging; unknown zone, finding and injected text refused |
| 2026-12-14 | `scripts/test-firewall-container.sh` again, after the fix stopped reading the zone first | pass: as root, also a zone with only 1025–65535/tcp (only it closed, only it reopened). As a non-root administrator with a text polkit agent, server policy: checks and the summary asked for no password (zone settings reported unread), the fix asked once, the revert 60 s later asked for none, the zone as before (checked as root). Desktop policy: the same, with the open ranges found, and a wrong password changing nothing. The first runs found what this commit fixes: two password prompts on connecting (property loading) and one for reading zone settings |
| 2026-12-14 | `scripts/test-packagekit-container.sh` (Fedora 45, Debian 13), after its polkit agent moved to `scripts/sidecar_check.py` | pass |
| 2026-12-14 | `scripts/test-firewall-container.sh` with the Firewall page's changes | pass, both polkit policies as before. A range inside the zone's open 1025–65535 counts as already allowed in firewalld, so the test uses 990–995 |
| 2026-12-14 | `scripts/test-desktop-settings.sh` | pass; the real `idle-delay` on this laptop unchanged afterwards |
| 2026-12-13 | v0.1.0 release: `sign-release.sh` provenance check | 21/21 files verified |
| 2026-12-13 | v0.1.0 published `release-meta.json` against the built-in key; AppImage against `SHA256SUMS` | valid; OK |
| 2026-12-13 | Real update: published 0.1.0 AppImage → 0.2.0 from GitHub (`real-update.spec.ts`) | pass; no files written outside the AppImage's folder |
| 2026-12-13 | `sm-native inventory` on Fedora 45: 79 apps in 3 s, against `rpm -qa`, `flatpak list` and `~/.cargo/.crates2.json` | match |
| 2026-12-13 | PackageKit probes (Fedora 45, Debian 13 containers): unprivileged simulate works; the real removal prompts only with interactive authorization; dnf5 answers refused removals with an empty plan; recursive `RequiredBy` spins forever on dnf5 | recorded in `py/packagekit.py` |
| 2026-12-13 | Applications screenshots read back (list, details, removal review) | correct |
| 2026-12-13 | `packages.plan_remove` in Debian 13 without PackageKit: no system bus, then a system bus without the service | both refused as *unavailable* with a plain reason |
| 2026-12-13 | Flatpak permissions read through the sidecar for OrcaSlicer, which has a hand-made override (`sockets=x11`, `GDK_BACKEND=x11`) | your grant and environment variable shown; nothing written |
| 2026-12-13 | Flatpak panel screenshot (Brave) read back | correct |
| 2026-12-13 | PackageKit as an ordinary user (Fedora 45 container): list, details and simulate need no password; refresh and update need authorization outside an active session; only-trusted doesn't refuse `gpgcheck=0` (Debian: `[trusted=yes]`) | recorded in `py/packagekit.py` |
| 2026-12-13 | Updates on this machine, read only: `pkcon get-updates`, `dnf check-upgrade`, the sidecar's list with and without a forced refresh | the stale-cache case found and fixed; then all agree |
| 2026-12-13 | Updates screenshots (list, review) read back | correct |
| 2026-12-13 | v0.3.0 release: `sign-release.sh` provenance check (first attempt: GitHub download timed out; rerun) | 21/21 files verified; published |
| 2026-12-13 | Real update: published 0.2.0 AppImage (checked against its `SHA256SUMS`) → 0.3.0 from GitHub | pass; differential download; installed file matches 0.3.0's `SHA256SUMS` |
| 2026-12-13 | PackageKit `InstallFiles` probes (Fedora 45, Debian 13 containers): an update simulates as UPDATING, an older file as DOWNGRADING, a file calling itself `sudo 99` as an update of sudo; apt marks the file's package `local` (`+manual:local` when nothing by that name is installed) and refuses local files with only-trusted | recorded in `py/packagekit.py` |
| 2026-12-13 | PackageKit read a package file from a `config_home_t` folder in a simulation on this machine (SELinux enforcing; nothing installed; folder removed) | works |
| 2026-12-13 | PackageKit update details in Ubuntu 24.04: about 2 s a package (apt downloads each changelog); the sidecar's list with the 20 s budget: 8 updates in 18 s | budget kept |
| 2026-12-13 | GitHub apps screenshots (adding, review) read back | correct |
| 2026-12-13 | v0.4.0 release: update rehearsal, then `sign-release.sh` provenance check | rehearsal 4/4 (one earlier run hung in Playwright's worker teardown after all four passed; not seen in four more runs); 21/21 files verified; published |
| 2026-12-13 | Real update: published 0.3.0 AppImage (checked against its `SHA256SUMS`) → 0.4.0 from GitHub | pass; installed file matches 0.4.0's `SHA256SUMS` |
| 2026-12-13 | Packaged 0.4.0, throwaway profile: Install dialog and Other update sources opened, screenshots read back | both work, no page errors; the Simple Suite list stayed blank for about 5 s while apps were scanned, and a failed list would have looked empty: fixed after 0.4.0 |
| 2026-12-13 | Packaged AppImage built from `main` after 0.4.0 (with the Security Center), run as an AppImage (`APPIMAGE_EXTRACT_AND_RUN=1`: FUSE 2 isn't installed here) through the dropped-AppImage e2e (`SM_PACKAGED=…AppImage`) | pass: Simple Manager had `APPIMAGE`, `APPDIR` and `ARGV0`, the AppImage it opened had none of them; menu entry, show in folder, removal as in the dev build. `OWD` is set only by a mounted run, not checked here |
