# Simple Manager

Manage, secure, update and maintain your computer from one place. Simple Manager is part of the Simple Suite (Simple Cell, Simple Docs, Simple Viz, Simple Setup, Simple Budget, Simple Vault…) and shares its design.

It is being built to replace a drawer of single-purpose tools: a firewall manager, a package uninstaller, a desktop customizer, an update checker, a cleanup tool and a task manager. It brings together three earlier projects ([Fedora Firewall GUI](https://github.com/fleetwoodjohnr/fedora_firewall_gui), [Package Uninstaller GUI](https://github.com/fleetwoodjohnr/package-uninstaller-gui), [Desktop Studio](https://github.com/fleetwoodjohnr/desktop-studio)) into one app, for Linux, Windows and macOS.

> **Status — 1.0.** For Linux: desktop settings, widgets, desktop icons and folder colours, security checks, applications, updates, storage, performance, System Checkup and scheduled checks. Windows and macOS builds are Experimental (tested only on CI runners). See [platform compatibility](docs/PLATFORM_COMPATIBILITY.md) for what has been tested and what hasn't, and the [development tracker](DEVELOPMENT_PLAN.md) for remaining work.

## What it does today

- **Overview**: your system, desktop, processor, storage, memory and battery, read live from the system. It also shows the firewall and, on Linux with firewalld, what each network zone lets in; SELinux/AppArmor; Secure Boot; where your software comes from (DNF, APT, Flatpak, Snap, WinGet, Homebrew…), and whether this copy can change system settings.
- **Command palette** (Ctrl+K / ⌘K): type what you want, like “free up storage” or “check my battery”.
- **Simple and Advanced modes**: Advanced shows the raw evidence behind every result. Both modes follow exactly the same safety rules.
- **Applications**: every installed app, whatever installed it: system packages, Flatpaks, Snaps, AppImages, cargo/pipx/npm tools, Windows installers, Homebrew and app bundles, with where each came from and how Simple Manager knows. **Remove** first shows exactly what would go, including packages that need it and ones nothing else needs any more, and refuses anything the system protects. On Linux, system packages are removed by PackageKit, which asks for your password itself; Simple Manager runs no administrator code for it. Afterwards a fresh scan confirms the app is gone. For Flatpaks, see what each may reach outside its sandbox and take permissions away (your own overrides, never more than the app came with).
- **Activity & History**: everything Simple Manager has done, searchable, and exportable as CSV or JSON. Passwords, keys and tokens are removed before anything is written.
- **Accessibility**: high contrast, larger text, reduced motion, full keyboard use and screen-reader labels. Every page is checked with axe in light and dark.
- **Self-update** from GitHub Releases. Nothing is installed unless it matches release information signed with a key that never leaves the maintainer's computer ([docs/UPDATE_SECURITY.md](docs/UPDATE_SECURITY.md)).

## Principles

- **Nothing changes without asking.** Every change is shown first, needs your approval, is checked afterwards and is written to the history.
- **Evidence, not scores.** Statuses are *Protected*, *Healthy*, *Needs attention*, *At risk*, *Unable to verify* and *Not supported*. Each one says what it was based on, and anything that couldn't be read says so.
- **Least privilege.** The app never runs as administrator. System changes go through small helpers with fixed, checked operations ([docs/PRIVILEGE_MODEL.md](docs/PRIVILEGE_MODEL.md)).
- **Local-first.** There is no account, no telemetry and no advertising. It works offline.

## Install

Download the file for your system from the [releases page](https://github.com/fleetwoodjohnr/simple-manager/releases). [docs/INSTALLATION.md](docs/INSTALLATION.md) covers what each file can change, first start, upgrading, repairing and uninstalling.

| System | File | How to install |
|---|---|---|
| Fedora, RHEL, openSUSE | `simple-manager-<version>.x86_64.rpm` (ARM: `.aarch64.rpm`) | `sudo dnf install ./simple-manager-*.rpm` |
| Ubuntu, Debian, Mint, Pop!_OS | `simple-manager_<version>_amd64.deb` (ARM: `_arm64.deb`) | `sudo apt install ./simple-manager_*.deb` |
| Any Linux | `Simple-Manager-<version>.AppImage` | `chmod +x` it and run it. It can view system settings but not change them. Removing apps still works: that goes through your system's software service, which asks for your password itself. |
| Windows 10/11 (x64, ARM64) | `Simple-Manager-Setup-<version>.exe` | Run it. If SmartScreen says “Windows protected your PC”, choose **More info → Run anyway** (the builds are not code-signed). |
| macOS (Apple Silicon, Intel) | `Simple-Manager-<version>-arm64.dmg` / `Simple-Manager-<version>.dmg` | Drag it to Applications. The first time, open **System Settings → Privacy & Security → Open Anyway**. |

Check a download against the release's `SHA256SUMS` (`sha256sum -c SHA256SUMS --ignore-missing`). `release-meta.json.sig` signs `release-meta.json`, which lists the same hashes. Windows and macOS builds are tested in CI only (see [docs/PLATFORM_COMPATIBILITY.md](docs/PLATFORM_COMPATIBILITY.md)).

## Documentation

| | |
|---|---|
| [Installation](docs/INSTALLATION.md) | Installing, upgrading, repairing, uninstalling |
| [User guide](docs/USER_GUIDE.md) | Using the app |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | When something about Simple Manager itself goes wrong |
| [Architecture](docs/ARCHITECTURE.md) | Processes, modules, data |
| [Implementation status](docs/IMPLEMENTATION_STATUS.md) | The milestone checklist and what is verified |
| [Feature matrix](docs/FEATURE_MATRIX.md) · [Platform compatibility](docs/PLATFORM_COMPATIBILITY.md) | What works where |
| [Security](SECURITY.md) · [Threat model](docs/THREAT_MODEL.md) · [Privilege model](docs/PRIVILEGE_MODEL.md) · [Update security](docs/UPDATE_SECURITY.md) | How it stays safe |
| [Repository migration](docs/REPOSITORY_MIGRATION.md) · [Code reuse](docs/CODE_REUSE.md) | What came from which project |
| [Development](docs/DEVELOPMENT.md) · [Testing](docs/TESTING.md) · [Build and release](docs/BUILD_AND_RELEASE.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) | For developers |

## License

GPL-3.0-or-later. Parts come from MIT-licensed Simple Suite projects and from GPL-licensed Desktop Studio; [docs/CODE_REUSE.md](docs/CODE_REUSE.md) lists their origins.
