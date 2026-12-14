# Repository migration matrix

This records where each existing feature goes. **Reuse** means copied with small changes. **Refactor** means the logic is kept but restructured (for example GTK callbacks become sidecar calls). **Replace** means rebuilt, usually because it was GTK UI that becomes React. **New** means it never existed. The original repositories are not modified.

Status: ✅ done · ⬜ planned (milestone).

## Simple Cell / Simple Docs / Simple Viz (MIT, Electron)

| Feature | Decision | Destination | Status |
|---|---|---|---|
| Window and session hardening, sender-checked IPC, CSP | Reuse | `src/main/index.ts`, `electron.vite.config.ts` | ✅ |
| Preload / typed API pattern | Reuse | `src/preload`, `src/shared/ipc-types.ts` | ✅ |
| Design tokens, light/dark, reduced motion | Reuse (+ high contrast, status colours) | `src/renderer/styles.css` | ✅ |
| UI kit (buttons, menus, dialogs, switches, segmented) | Reuse | `src/renderer/ui` | ✅ |
| Title bar overlay handling, logo pattern | Reuse | `src/renderer/app/App.tsx` | ✅ |
| Atomic writes, settings store | Reuse (+ strict validation) | `src/main/store.ts` | ✅ |
| electron-updater flow, error wording | Reuse (+ signed release information) | `src/main/updater.ts` | ✅ |
| electron-builder config, CI workflow, `release.ts` | Reuse (+ Linux ARM64, SBOM, provenance) | root, `.github/workflows/ci.yml`, `scripts/` | ✅ |
| Playwright Electron helpers, packaged update test | Reuse | `tests/e2e` | ✅ |
| Keychain credential store (Viz `credentials.ts`) | Superseded: safeStorage directly, refusing plain-text fallback | GitHub token (`src/main/github.ts`) | ✅ M4 |

## Simple Vault (MIT/Apache, Tauri)

| Feature | Decision | Destination | Status |
|---|---|---|---|
| Offline-signed `release-meta.json`, provenance-checked `sign-release.sh`, update rehearsal | Refactor (Ed25519 via Node instead of minisign; no expiry) | `scripts/release-meta.ts`, `scripts/sign-release.sh`, `scripts/update-rehearsal.sh`, `src/main/release-meta.ts` | ✅ |

## Fedora Firewall GUI (Python/GTK4)

| Feature | Decision | Destination | Status |
|---|---|---|---|
| firewalld D-Bus client, zones, services, ports | Reuse in sidecar | `py/vendor/firewall_gui/backend/firewalld.py` | ✅ read (M2) / ⬜ changes M5 |
| NetworkManager client, per-connection zones | Reuse in sidecar | `py/vendor/firewall_gui/backend/networkmanager.py` | ⬜ M2/M5 |
| Privileged helper (`firewall-gui-helper`), polkit policy | Reuse (renamed paths, new verbs per milestone) | `packaging/helper`, `packaging/polkit` | ✅ M2 (DNS/crypto/SSH verbs M5) |
| DNS levels, DoT, DNSSEC, local names | Reuse | Network & Internet / Security | ⬜ M5 |
| Crypto policy, SSH hardening | Reuse | Security Center | ⬜ M5 |
| Security findings, hardening rules, zone rating | Refactor into the audit rule engine | Security Center | ⬜ M5 |
| Proton VPN diagnostics | Reuse | Network & Internet | ⬜ M5 |
| Blocked-connection activity | Reuse | Firewall | ⬜ M5 |
| Dashboard, zone editor, pages, charts (GTK) | Replace (React) | `src/renderer/pages` | ⬜ M5 |
| Flatpak packaging and companion, git self-update | Replace (rpm/deb + signed self-update) | — | ✅ (superseded) |

## Package Uninstaller GUI (Python/GTK4)

| Feature | Decision | Destination | Status |
|---|---|---|---|
| rpm/dnf, Flatpak, pip, pipx, npm, cargo backends | Reuse in sidecar (Linux) | `py/vendor/pkgcenter` | ⬜ M3 |
| RPM dependency graph and criticality | Refactor (+ protected.d, dnf transaction plan, no count-only verdicts) | Applications | ⬜ M3 |
| Flatpak override parser, permission diff | Reuse | Applications / Privacy | ⬜ M3 |
| Desktop entry index | Reuse | app inventory | ⬜ M3 |
| Task queue, command runner (pkexec handling) | Refactor into the sidecar's transaction queue | sidecar | ⬜ M3 |
| Pages and dialogs (GTK) | Replace (React) | Applications | ⬜ M3 |

## Desktop Studio (Python/GTK4 + GNOME Shell extension, GPL-3.0+)

| Feature | Decision | Destination | Status |
|---|---|---|---|
| GNOME Shell extension (widgets, tiling, snapping, effects, gestures, panel, edit mode) | Reuse as a service, under its own UUID | `packaging/extension` | ⬜ M7 |
| `desktop-studiod` widget data daemon and providers (weather, news, calendar, system) | Reuse as a service | sidecar / service | ⬜ M7 |
| Customize registry, backends, profiles, presets, timed revert | Reuse in sidecar | Desktop & Customization | ⬜ M7 |
| Desktop shortcuts, folder colours, icons, desktop entries | Reuse in sidecar | Desktop & Customization | ⬜ M7 |
| CLIVE agent, App Access, integrations, emergency stop | Reuse as a service (D-Bus `Call`) + new read-only Simple Manager tools | Assistant | ⬜ M7 |
| Pages (GTK) | Replace (React) | Desktop & Customization | ⬜ M7 |

## Simple Setup (MIT/Apache, Rust)

| Feature | Decision | Destination | Status |
|---|---|---|---|
| App discovery (Linux, Windows, macOS, dev tools) | Reuse (library) | `native/` sm-native sidecar | ⬜ M3 |
| GitHub/winget/cask asset picking, version compare, verified download, zip checks | Reuse (library) | update engine | ⬜ M4 |
| Installer execution with elevation | Reuse (library) | install wizard | Linux: PackageKit (no helper code) and AppImages ✅; Windows/macOS ⬜ |

## Windows Firewall & Hardening (MIT, Python/Qt)

| Feature | Decision | Destination | Status |
|---|---|---|---|
| Windows Firewall and Defender status, hardening checks, virus scan | Refactor into Windows adapters (PowerShell, fixed verbs) | Security Center / Firewall | ⬜ M5 |

## New in Simple Manager

| Feature | Status |
|---|---|
| Cross-platform capability detection, install-type privilege gate | ✅ |
| Overview with evidence-based statuses | ✅ |
| Command palette, Simple/Advanced modes, high contrast | ✅ |
| Activity history with redaction and export | ✅ |
| Universal update engine, GitHub/custom providers, install wizard | ⬜ M4 |
| Hardware and drive health | ✅ M6 |
| Performance monitor, processes, power profiles | ✅ M6 |
| Startup items and services | ✅ M6 |
| Cleanup engine, storage analysis | ✅ M6 (new: `storage.ts`, `storage-scan.ts`) |
| Recommendation engine, checkup, troubleshooting, automation | ⬜ M8 |
