# Implementation status

The persistent checklist for the milestones in the plan. ✅ = built and verified by the tests named; 🟡 = built, not verified on that platform; ⬜ = not built yet. Nothing is ticked without a test or a recorded manual check.

Last updated: 2026-12-13, version 0.2.0.

## M0 — Foundation ✅

- ✅ Own git repository; Electron 45 + React 19 + TypeScript shell from Simple Cell (hardened `webPreferences`, sender-checked IPC, strict CSP, no navigation, permission handlers).
- ✅ 17-section navigation in the spec's order; unbuilt sections say *Not available yet* and have no controls (e2e: `sections that are not built…`).
- ✅ Capability detection: OS, distribution (os-release), immutable systems, desktop environment, Wayland/X11, CPU architecture, package managers, developer tools, firewall backend and state, DNS backend, mounted filesystems, sensors/battery/smartctl/TPM presence, SELinux/AppArmor, Secure Boot, admin rights, install type (unit: `parse.test.ts`; e2e on Fedora 45).
  - 🟡 Windows and macOS branches (netsh / socketfilterfw / whoami / sw_vers parsing is unit-tested; the live calls run only in CI).
- ✅ Overview with live storage, memory, CPU, battery and uptime; protection findings with evidence; *Check again*; raw data in Advanced mode (e2e).
- ✅ Simple/Advanced mode, theme, text size, high contrast, reduced motion; first-launch welcome.
- ✅ Command palette with plain-phrase search (unit: `shared.test.ts`; e2e).
- ✅ Activity history: JSONL, secret redaction, CSV (formula-safe) and JSON export, survives restart (unit and e2e).
- ✅ Accessibility: axe WCAG 2.2 A/AA on Overview, Settings, Activity and an unbuilt section, light and dark (e2e).
- ✅ App icon in the Suite template.

## M1 — Self-update and release pipeline ✅ (publishing: see below)

- ✅ electron-updater flow from Simple Cell, plus Ed25519-signed `release-meta.json` with the public key built in; refusal before download when the release information is missing, wrongly signed, for another version or older; SHA-256 and size check of the download; install only after verification (unit: `release-meta.test.ts`; e2e against the packaged app: `update.spec.ts`; full path with a throwaway trusted key, including install on quit replacing the AppImage: `scripts/update-rehearsal.sh`, passed 2026-12-13).
- ✅ Release channels: every copy takes betas before 1.0; Stable/Beta setting after.
- ✅ `scripts/release.ts` artifact validation, `scripts/release-meta.ts` (keygen/build/sign), `scripts/sign-release.sh` (provenance check, sign, publish).
- ✅ Release key generated offline (`~/.config/simple-manager-release`), excluded from every repository.
- ✅ CI: Linux x64/ARM64, Windows, macOS builds; packaged e2e (including update refusal on all four); clean installs on Ubuntu 22.04/24.04, Debian 13, Fedora 44/45; runtime `npm audit` gate; SBOM; provenance attestations; draft release. v0.1.0 (run 49122110488): all 21 expected files, provenance verified for 21/21 before signing, published signature checked independently against the built-in key.

## M2 — Linux sidecar and privileged helper ✅

- ✅ `sm-py` sidecar (`py/sm_py.py`): GLib loop, JSON lines over stdio, protocol handshake; runs as the user with a clean environment, closes inherited descriptors and ends with the app. Hosts Fedora Firewall GUI's backend and data modules, copied unchanged at `5307b4d` (`py/vendor`) (Python: `tests/test_sm_py.py`; e2e on Fedora 45).
- ✅ First use: Overview → Protection shows what each active firewalld zone lets in: services, ports, protocols, source and forward ports, a count of rich rules, and *Everything* for zones whose target accepts all (the firewall finding then becomes *Partly open*). Read through the sidecar (unit tests with a trusted-zone fixture; e2e against this machine's firewalld, read-only).
- ✅ `simple-manager-helper` (`packaging/helper`), adapted from `firewall-gui-helper`: verbs `version` and `nft-state`; polkit action `app.simplemanager.helper` (active session only, `auth_admin_keep`). Installed root-owned by the rpm and deb to `/usr/libexec/simple-manager/` (CI checks owner, mode and answer after a clean install).
- ✅ `nft-state` against real nftables rulesets, as root in a throwaway container (`scripts/test-helper-container.sh`, local and CI).
- 🟡 Overview → *Check with administrator rights* (nftables-only systems, installed package): pkexec → helper → finding. *On* needs IPv4 and IPv6 both dropped by default (an `ip`-only table is *IPv4 only*); loaded legacy iptables tables make it *Unable to verify*, never *Off*. The parts are tested separately (helper in a container, output parsing and findings in unit tests); the password prompt itself has not been run end to end (the development machine uses firewalld, and helper tests never run on the host).
- ✅ Original Python tests of the reused modules: 29 of firewall-gui's tests run against the copied code (`npm run test:py`). Its local-names test exercises the original helper's DNS verbs and moves here in M5 with those verbs. pkgcenter's backends are copied in M3, when Applications uses them.

## M3 — Applications ⬜
## M4 — Universal updates ⬜
## M5 — Security Center, Firewall, DNS, Encryption, Privacy ⬜
## M6 — Storage, Performance, Hardware, Startup ⬜
## M7 — Desktop & CLIVE ⬜
## M8 — Intelligence, Checkup, Troubleshooting, Recovery, Automation ⬜
## M9 — v1.0 hardening ⬜

The plan's milestone contents are summarized in [REPOSITORY_MIGRATION.md](REPOSITORY_MIGRATION.md) (what comes from where) and [FEATURE_MATRIX.md](FEATURE_MATRIX.md).

## Documentation (spec §37)

Written: README, CHANGELOG, CONTRIBUTING, SECURITY, ARCHITECTURE, IMPLEMENTATION_STATUS, FEATURE_MATRIX, PLATFORM_COMPATIBILITY, THREAT_MODEL, PRIVILEGE_MODEL, UPDATE_SECURITY, REPOSITORY_MIGRATION, CODE_REUSE, BUILD_AND_RELEASE, TESTING, USER_GUIDE.

Written with the feature they describe, so they document real behaviour:
- ⬜ APPLICATION_UPDATE_PROVIDERS, CUSTOM_GITHUB_APPLICATIONS (M4)
- ⬜ SECURITY_AUDIT_RULES (M5)
- ⬜ CLEANUP_SAFETY (M6)
- ⬜ RECOVERY_AND_ROLLBACK (M8)

## Not verified / known limits

- Windows and macOS: no test hardware; CI runners only. Marked experimental.
- ARM64: built in CI, never run on real ARM hardware.
- No code-signing certificates: Windows unsigned, macOS ad-hoc; macOS self-update opens the download page.
- The sidecar and helper are Linux-only; the AppImage uses the sidecar (read-only) but never the helper.
- deb/rpm cannot be built on the development machine without `libxcrypt-compat` (fpm's bundled Ruby); CI builds them.
- Installing a deb/rpm/NSIS update, and *Restart now* (relaunch), have not run end to end. The AppImage path has, for real: the published 0.1.0 AppImage found 0.2.0 on GitHub, verified it with the offline key and replaced itself with the exact file in `SHA256SUMS` (`tests/e2e/real-update.spec.ts`, 2026-12-13).
- The positive self-update path needs the offline key, so CI only tests the refusal paths; the full path is rehearsed locally with `scripts/update-rehearsal.sh` before each release.
