# Platform compatibility

What has actually been run. Built-but-unrun is listed as such. This page is rewritten from real runs at 1.0 (M9).

## 0.8 development validation, 2026-12-15

| Environment | Classification | Observations and limits |
|---|---|---|
| Fedora 45 x86_64, GNOME 51.2 host, Wayland | Partially verified | Typecheck, production bundle, 208 Vitest passes with one skip, 188 Python and 4 Rust tests. Changes to the live session were outside the test scope. |
| Private D-Bus session, Xvfb and GNOME schemas on that host | Partially verified | Draft review, timed presets, widget positioning, shortcuts, rules, local CLIVE tools and screen lock readback with undo. The legacy agent was simulated. No physical multi-monitor validation. |
| Fedora 45 x86_64 container, user systemd | Experimental | Widget data appeared with no Electron process. The conflicting stand-in stopped. It could be restarted after the Manager unit stopped. Real session migration and package removal remain unverified. |
| Windows, macOS, other Linux distributions and ARM64 | Not tested | New features have no current hardware validation. The widget system service targets systemd on Linux. |

These results apply to individual checks. They do not qualify a 1.0 release. See [the development tracker](../DEVELOPMENT_PLAN.md) for timeouts and open gates.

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
