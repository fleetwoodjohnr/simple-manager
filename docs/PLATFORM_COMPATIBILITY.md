# Platform compatibility

What has actually been run. Built-but-unrun is listed as such. Newest runs first.

## 1.0.2 validation, 2026-12-21

| Environment | Classification | Observations and limits |
|---|---|---|
| Fedora 45 x86_64, GNOME 51.2 host | Verified for the tests listed | Typecheck; 271 Vitest passes with one skip; 232 Python tests; full e2e 55 passed, 21 skipped (dev) and 57 passed, 19 skipped (packaged); update rehearsal 4/4. Only read on this laptop: profiles and the icon look. |
| Private D-Bus session, Xvfb and GNOME schemas on that host, throwaway home | Verified for the tests listed | 14 desktop tests on the dev and the packaged build, now with the icon look written and taken out again. |
| Headless GNOME Shell 51.2 in a Fedora 45 container, Dash to Dock 110 | Verified for the tests listed | Snapping by drag and by Super + arrows, with and without tiling; every built-in preset read back from the shell; the Terminal widget's window. Driven by virtual input devices, not a physical mouse. |
| Fedora 45 and Debian 13 containers | Lifecycle | 1.0.1 → 1.0.2 (published packages to the release's), repair and uninstall keep a user's data. A real AppImage updated itself 1.0.1 → 1.0.2 from GitHub. |
| A real login | Not tested | Snapping with a physical mouse, Desktop Icons NG redrawn with a new style, and the Terminal widget on a real desktop wait for the owner. |

## 1.0 validation, 2026-12-21

1.0.0 is a Linux release. Windows and macOS stay Experimental.

| Environment | Classification | Observations and limits |
|---|---|---|
| Fedora 45 x86_64, GNOME 51.2 host | Verified for the tests listed | Typecheck; 264 Vitest passes with one skip; 226 Python tests; full e2e 54 passed, 21 skipped (dev) and 56 passed, 19 skipped (packaged); update rehearsal 4/4; idle cost within budgets. The home scan read this laptop's 955,306 files in 44.5 s with a 448 MB peak. Nothing that changes the system was run on it. |
| Private D-Bus session, Xvfb and GNOME schemas on that host, throwaway home | Verified for the tests listed | 14 desktop tests on the dev and the packaged build, now with folder colours on GNOME's real metadata and Desktop Studio's colours carried over on removal. GNOME Shell itself doesn't run there. |
| Fedora 45 and Debian 13 containers | Lifecycle | 0.7.2 → 0.9.0 → 0.9.1 → 0.10.0 → 1.0.0 upgrades (each step from the published packages), repair and uninstall keep a user's data: see docs/TESTING.md. A real AppImage updated itself from GitHub at each release, 0.10.0 → 1.0.0 the last. |
| Windows Server 2025, macOS (Apple Silicon) GitHub runners | Experimental | Unit, e2e and packaged tests pass for the 1.0.0 tag, on CI runners only. The desktop, restore point, package-leftover and drive-scan features are Linux only. |
| A real login | Not tested | The widget takeover and Desktop Studio's removal run only in containers and the private session. Desktop Icons NG drawing a folder shortcut's colour hasn't been seen on a real desktop. An interrupted upgrade hasn't been tested. |
| Real snapper, Timeshift, Windows and macOS hardware, ARM64 hardware | Not tested | |

## 0.9 validation, 2026-12-20

| Environment | Classification | Observations and limits |
|---|---|---|
| Fedora 45 x86_64, GNOME 51.2 host | Partially verified | Typecheck; 243 Vitest passes with one skip; 195 Python tests; full e2e 50 passed, 18 skipped (they need a packaged build or a private session); update rehearsal 4/4; real AppImage update 0.7.2 → 0.8.0 from GitHub. Read-only features run against this laptop: packages nothing needs and kernels, Flatpak runtimes no app uses (none here), the widget service's CPU and memory. |
| Private D-Bus session, Xvfb and GNOME schemas on that host, throwaway home | Partially verified | 12 desktop tests: studio, settings and presets, desktop icons (app and your own program, trusted flag), shortcuts and keyboard map, window rules, widgets (copy, lock, order, export, import), Desktop Studio removal (refused before a login, then done) and the top-bar shield. GNOME itself doesn't run there: Desktop Icons NG drawing the icons is not tested. |
| Headless GNOME Shell in a Fedora 45 container | Partially verified | Simple Manager's extension, version 3: Simple Manager's own desktop folders used once they exist, Desktop Studio's before; locked widgets left out of edit mode. |
| Fedora 45 containers as root | Partially verified | Administrator helper with real nftables and stand-in snapper and Timeshift (restore points refused without a root configuration or a Timeshift backup device; the exact `snapper create` and `timeshift --create` calls; protocol 5 from 0.10.0); hardening (DNS levels, Firewall GUI settings taken over, SSH server); ClamAV with the size and depth limits on real files. Real snapper is not run (a rootless container can't mount btrfs). |
| Ubuntu 22.04/24.04, Debian 13, Fedora 44/45 containers (CI) | Installs | deb and rpm install cleanly, every library resolves and every sidecar import is found; the app isn't launched there. |
| Fedora 45 and Debian 13 containers | Lifecycle | 0.7.2 → 0.9.0, 0.9.0 → 0.9.1 and 0.9.1 → 0.10.0 upgrades, repair (reinstall) and uninstall keep a user's data (`scripts/test-lifecycle-container.sh`). Arch: no pacman package; the AppImage runs there view-only (untested). |
| Windows Server 2025, macOS (Apple Silicon) GitHub runners | Experimental | Unit, e2e and packaged tests pass for the 0.8.0, 0.9.0, 0.9.1 and 0.10.0 tags. The desktop, restore point, package-leftover and drive-scan features are Linux only. |
| Real snapper, Timeshift, Desktop Icons NG, Windows and macOS hardware, ARM64 hardware | Not tested | |

## 0.8 development validation, 2026-12-15

| Environment | Classification | Observations and limits |
|---|---|---|
| Fedora 45 x86_64, GNOME 51.2 host, Wayland | Partially verified | Typecheck, production bundle, 208 Vitest passes with one skip, 188 Python and 4 Rust tests. Changes to the live session were outside the test scope. |
| Private D-Bus session, Xvfb and GNOME schemas on that host | Partially verified | Draft review, timed presets, widget positioning, shortcuts, rules and screen lock readback with undo. No physical multi-monitor validation. |
| Fedora 45 x86_64 container, user systemd | Experimental | Widget data appeared with no Electron process. The conflicting stand-in stopped. It could be restarted after the Manager unit stopped. Real session migration and package removal remain unverified. |
| Windows, macOS, other Linux distributions and ARM64 | Not tested | New features have no current hardware validation. The widget system service targets systemd on Linux. |

These 0.8 results applied to individual checks. See [the development tracker](../DEVELOPMENT_PLAN.md) for the 1.0 gates.

## Earlier runs

| Platform | Architecture | How tested | Status |
|---|---|---|---|
| Fedora 45 Workstation, GNOME 49, Wayland | x86_64 | Development machine: full unit, e2e, packaged and update rehearsal; screenshots read back | ✅ supported |
| Ubuntu 22.04, 24.04 · Debian 13 · Fedora 44, 45 | x86_64 | CI: deb/rpm installs into clean containers, all libraries resolve (the app is not launched there) | 🧪 installs |
| Ubuntu (GitHub runner) | x86_64, ARM64 | CI: unit, e2e and packaged tests under Xvfb | 🧪 CI only |
| Windows (GitHub runner, Server 2025) | x64 | CI: unit, e2e and packaged tests; NSIS build | 🧪 CI only, experimental |
| Windows | ARM64 | Built into the same installer, never run | ⚠️ untested |
| macOS (GitHub runner) | Apple Silicon | CI: unit, e2e and packaged tests; dmg/zip build | 🧪 CI only, experimental |
| macOS | Intel | Built, never run | ⚠️ untested |
| Linux ARM64 hardware (Raspberry Pi, Ampere…) | ARM64 | Built and tested on the GitHub ARM runner only | 🧪 CI only |

## Requirements

- **Linux**: glibc 2.35 or newer (Ubuntu 22.04 era), GTK 3, NSS, a Secret Service (GNOME Keyring or KWallet) for stored credentials from M4. System changes need the rpm or deb install and polkit (M2 onward).
- **Windows**: 10 or 11. System changes will need the per-machine install (M5 onward).
- **macOS**: 12 or newer. View only: changes open System Settings. First launch needs *Open Anyway* (ad-hoc signature).

## Known differences

- The desktop environment and display server are reported on Linux only.
- The load average isn't available on Windows; the processor card shows the thread count only.
- nftables-only systems: whether the firewall is active can't be read without administrator rights, so it shows *Unable to verify*.
- Immutable systems (Silverblue, Kinoite, SteamOS…) are detected. Package changes there will go through rpm-ostree or Flatpak (M3).
