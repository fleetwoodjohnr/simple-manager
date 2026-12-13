# Testing

## Suites

| Suite | Command | Covers |
|---|---|---|
| Types | `npm run typecheck` | main/preload (`tsconfig.node.json`) and renderer, shared code and tests (`tsconfig.web.json`) |
| Python | `npm run test:py` | the sidecar protocol, the helper's ruleset summary and argument refusal, and 29 original tests of the reused firewall code |
| Helper (container) | `scripts/test-helper-container.sh` | `simple-manager-helper nft-state` as root in a throwaway Fedora container with its own network namespace, against real rulesets |
| Unit | `npm test` | detection parsers, settings validation, redaction, CSV, palette search, statuses, signed release information, version ordering |
| End-to-end | `npm run e2e:headless` | the built app under Xvfb: Overview facts, 17 sections, unbuilt sections have no controls, palette, Advanced mode, activity + CSV export + persistence after restart, axe WCAG 2.2 AA in light and dark (screenshots with `SM_SHOTS=<dir>`) |
| Packaged | `SM_PACKAGED=<executable> xvfb-run -a npx playwright test` | the same against a packaged build, plus update refusal: missing release information, untrusted key; neither downloads the installer |
| Real update | `SM_REAL_UPDATE_APPIMAGE=<older published AppImage> SM_REAL_UPDATE_EXPECT=<new version> xvfb-run -a npx playwright test real-update` | after publishing: the older release updates itself from GitHub with the offline key, and the installed file matches the new `SHA256SUMS` |
| Update rehearsal | `scripts/update-rehearsal.sh` | the full update path with a throwaway trusted key: a good release is verified and offered for restart, and closing the window installs it (Linux: replaces a stand-in AppImage and runs the new copy); a tampered download is refused. Run before each release |

Tests run with a throwaway user data folder (`SIMPLE_MANAGER_USER_DATA`) and the updater pointed at a closed loopback port (`SM_UPDATE_URL`), so they never touch your settings or the network.

## The rule for disruptive tests

Anything that changes the firewall, DNS, packages, encryption, boot settings or system services is tested in a podman container or a qemu/libvirt VM, **never on the development machine**. That covers the privileged helper (M2 onward), the package backends and the firewall round trips. Each milestone adds its container recipe here.

## CI

`.github/workflows/ci.yml` runs every suite above, except the rehearsal, on Linux x64, Linux ARM64, Windows and macOS. It then installs the deb and rpm into clean Ubuntu 22.04/24.04, Debian 13 and Fedora 44/45 containers and checks that every shared library resolves.

## Manual checks recorded

| Date | What | Result |
|---|---|---|
| 2026-12-13 | Overview on Fedora 45, GNOME/Wayland, legacy BIOS: facts against `cat /etc/os-release`, `firewall-cmd --state`, `getenforce` | match; Secure Boot correctly *Not available* |
| 2026-12-13 | Light and dark screenshots read back | correct |
| 2026-12-13 | `scripts/update-rehearsal.sh` (refusals, good + install on quit, tampered) | pass |
| 2026-12-13 | Sidecar against this machine's firewalld: zone FedoraWorkstation, services and ports match `firewall-cmd --list-all` | match |
| 2026-12-13 | `scripts/test-helper-container.sh` | pass |
| 2026-12-13 | v0.1.0 release: `sign-release.sh` provenance check | 21/21 files verified |
| 2026-12-13 | v0.1.0 published `release-meta.json` against the built-in key; AppImage against `SHA256SUMS` | valid; OK |
| 2026-12-13 | Real update: published 0.1.0 AppImage → 0.2.0 from GitHub (`real-update.spec.ts`) | pass; no files written outside the AppImage's folder |
