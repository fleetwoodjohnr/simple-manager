# Code reuse and attribution

Simple Manager is GPL-3.0-or-later. Every project it borrows from has the same author. The MIT and Apache-2.0 code is compatible with the GPL and keeps its notices. Desktop Studio is already GPL-3.0-or-later. Fedora Firewall GUI and Package Uninstaller GUI have no license file; their author relicenses the parts used here under GPL-3.0-or-later.

The original repositories are never modified. Code is copied at the commit below and then maintained here.

| Source (commit) | License | What was taken | Where it lives | Changes |
|---|---|---|---|---|
| Simple Cell `e5d2c02` | MIT (© 2026 Simple Cell contributors) | Electron main-process hardening and `handle()` sender check, preload pattern, `store.ts` atomic writes, `updater.ts`, styles and design tokens, UI kit, title bar overlay, electron-vite/builder configs, CI workflow, `scripts/release.ts`, Playwright helpers and update test | `src/main/index.ts`, `src/main/store.ts`, `src/main/updater.ts`, `src/renderer/styles.css`, `src/renderer/ui/index.tsx`, `src/renderer/app/App.tsx`, `electron.vite.config.ts`, `electron-builder.yml`, `.github/workflows/ci.yml`, `scripts/release.ts`, `tests/e2e/` | Renamed; grid/print/workspace removed; high contrast and status colours added; settings validation; signed release information; Linux ARM64, SBOM and provenance in CI |
| Simple Cell `e5d2c02` | MIT | `isSafeExternalUrl` | `src/shared/urls.ts` | none |
| Simple Viz `9cbb7aa` | MIT (© 2026 Simple Viz contributors) | keychain credential store (planned for GitHub tokens, M4) | — | — |
| Simple Vault `dbaf1d9` | MIT OR Apache-2.0 | release-signing design: offline key, `release-meta.json`, provenance check before signing, update rehearsal | `scripts/release-meta.ts`, `scripts/sign-release.sh`, `scripts/update-rehearsal.sh`, `src/main/release-meta.ts` | Rewritten for Node: Ed25519 via `node:crypto` instead of minisign, no expiry (see UPDATE_SECURITY.md) |
| Desktop Studio `52ad632` | GPL-3.0-or-later | `LICENSE` text | `LICENSE` | Header naming Simple Manager |
| Fedora Firewall GUI `5307b4d` | GPL-3.0-or-later (relicensed by author) | `firewall_gui/backend/*` (all but `zone_assignment.py`, which is tied to a GTK widget), `firewall_gui/data/*` | `py/vendor/firewall_gui/` | none: copied with `git archive` from that commit |
| Fedora Firewall GUI `5307b4d` | same | tests `test_security_findings.py`, `test_protonvpn.py` | `py/tests/firewall_gui/` | none |
| Fedora Firewall GUI `5307b4d` | same | how the dashboard gathers a `Snapshot` for `evaluate()` (`pages/dashboard.py`, `_collect_snapshot` and `_evaluate`) | `py/sm_py.py` (`firewall_snapshot`, `security.firewall`) | Without GTK; sshd falls back to `ssh.service` (Debian, Ubuntu); DNS and crypto-policy state not read yet (`hardening=None`) |
| Fedora Firewall GUI `5307b4d` | same | `firewall-gui-helper` design and rules, polkit policy | `packaging/helper/simple-manager-helper`, `packaging/polkit/app.simplemanager.helper.policy` | New verbs (`version`, `nft-state`); its DNS/crypto/SSH verbs arrive in M5; policy limited to active sessions |

| Simple Setup `11774ac` (tag v0.5.0) | MIT OR Apache-2.0 | `simple-setup-core`: `discovery::scan` (every OS: package managers, Flatpak, Snap, AppImages, cargo/pipx/npm, Windows installed apps, Homebrew, app bundles; deduplication, evidence, confidence) | `native/` (`sm-native inventory`), a git dependency pinned by commit | Used unchanged. Also `catalog::pick_asset`, `classify`, `version_cmp` and `verified_sha` with `probe::detect(home, false)` (`sm-native github`, `sm-native verify`), over release lists Simple Manager fetches itself: `fetch` is not used, because it falls back to the GitHub CLI's sign-in, and `installers` is not, because it runs `sudo`/`pkexec` with the package manager. The crate also brings encryption and pairing code (age, spake2, mdns-sd) that `sm-native` never calls: the linker drops it (an unstripped build has none of their symbols), which is why `scripts/audit-native.sh` ignores two advisories in those crates |
| Package Uninstaller GUI `07e51ba` | GPL-3.0-or-later (relicensed by author) | `dependency_graph._read_protected` (`/etc/dnf/protected.d`) | `py/packagekit.py` `dnf_protected` | Also reads dnf5's `protected_packages` drop-ins, which PackageKit's dnf5 backend doesn't enforce. The rest of the uninstaller is superseded rather than copied: the list comes from Simple Setup's discovery; what a removal does comes from PackageKit's simulation (the real transaction, on any distribution, rather than an estimate from the rpm graph); user-level removals are one fixed argv each (`src/main/apps.ts`). Its `pkexec dnf5` and `pkexec npm` paths are deliberately not reused (arbitrary privileged commands) |
| Package Uninstaller GUI `07e51ba` | GPL-3.0-or-later (relicensed by author) | `pkgcenter/permissions/override_parser.py`, `pkgcenter/models.py` | `py/vendor/pkgcenter/` | Unchanged (`git archive`). Its permission editor UI is replaced by the Applications page; writing goes through `flatpak override --user` (`py/flatpak_perms.py`) instead of editing the keyfile |
| Simple Vault `db51398`, Simple Budget `0b5652d`, SimpleCAD `e4dc25d`, Simple Pod `3fae815` | same author | Release signing public keys (`src-tauri/update-keys/{active,spare}.pub`, `src-tauri/updater.pub`, `data/update_key.pub`, `release-signers`) | `src/main/signatures.ts` | Public keys only, pinned. SimpleCAD's `verifiedChecksum` (Ed25519 over `SHA256SUMS`, one line per name) is the model for the checks; minisign and SSHSIG verification are written here against Node's `crypto`, with BLAKE2b-512 written out because Electron's BoringSSL has none |

Planned reuse, added to this table as each piece is copied:

| Source (commit) | License | What | Milestone |
|---|---|---|---|
| Fedora Firewall GUI `5307b4d` | GPL-3.0-or-later (relicensed by author) | the helper's DNS, crypto-policy and SSH verbs; `test_local_names.py` | M5 |
| Desktop Studio `52ad632` | GPL-3.0-or-later | GNOME Shell extension, `desktop-studiod`, `customize/*`, CLIVE | M7 |
| Windows Firewall & Hardening `71a5560` | MIT (© 2026 jrf) | Windows Firewall, Defender and hardening logic | M5 |

## Third-party dependencies

Runtime: `electron-updater` (MIT). Everything else is bundled at build time: React, Radix, zustand, lucide-react (all MIT/ISC). Each release includes a CycloneDX SBOM (`simple-manager-sbom.cdx.json`) listing exact versions of the JavaScript dependencies. `sm-native`'s Rust dependencies are pinned in `native/Cargo.lock` (built with `--locked`) and audited against RustSec in CI (`scripts/audit-native.sh`); the SBOM does not list them yet.
