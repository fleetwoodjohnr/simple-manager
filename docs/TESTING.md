# Testing

## Suites

| Suite | Command | Covers |
|---|---|---|
| Types | `npm run typecheck` | main/preload (`tsconfig.node.json`) and renderer, shared code and tests (`tsconfig.web.json`) |
| Unit | `npm test` | detection parsers, settings validation, redaction, CSV, palette search, statuses, signed release information, version ordering |
| End-to-end | `npm run e2e:headless` | the built app under Xvfb: Overview facts, 17 sections, unbuilt sections have no controls, palette, Advanced mode, activity + CSV export + persistence after restart, axe WCAG 2.2 AA in light and dark (screenshots with `SM_SHOTS=<dir>`) |
| Packaged | `SM_PACKAGED=<executable> xvfb-run -a npx playwright test` | the same against a packaged build, plus update refusal: missing release information, untrusted key; neither downloads the installer |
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
