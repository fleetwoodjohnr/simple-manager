# Implementation status

The persistent checklist for the milestones in the plan. ✅ = built and verified by the tests named; 🟡 = built, not verified on that platform; ⬜ = not built yet. Nothing is ticked without a test or a recorded manual check.

Last updated: 2026-12-13, version 0.3.0 (0.4.0 in progress).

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
- ✅ Original Python tests of the reused modules: 29 of firewall-gui's tests run against the copied code (`npm run test:py`). Its local-names test exercises the original helper's DNS verbs and moves here in M5 with those verbs. pkgcenter's removal code is superseded in M3 (see [CODE_REUSE.md](CODE_REUSE.md)); its protected-packages reader is reused.

## M3 — Applications ✅ (0.3.0)

- ✅ **Inventory, every OS**: `sm-native inventory` (`native/`, Rust) over Simple Setup's `discovery::scan`, pinned to the public v0.5.0 commit `11774ac`. Lists system packages, Flatpaks, Snaps, AppImages, hand-installed programs, cargo/pipx/npm tools, Windows installed apps, Homebrew and app bundles, with evidence and confidence; libraries are counted, not listed. Static musl binaries on Linux. On this Fedora 45 machine: 79 apps in 3 s, matching `rpm -qa`, `flatpak list` and cargo's records (manual check; e2e reads the real inventory, read-only). 🧪 Windows and macOS: the packaged inventory runs in CI on the native runners; each packaged binary's architecture is checked from its header (`scripts/check-native-arch.ts`); deb/rpm installs run it on Ubuntu 22.04/24.04, Debian 13, Fedora 44/45.
- ✅ **Applications page**: Apps / Command-line tools / Everything, search, details (source, package, version, size, publisher, data folders, evidence). axe WCAG 2.2 AA in light and dark (e2e).
- ✅ **Linux system packages through PackageKit, not our helper** (`py/packagekit.py`): the plan is PackageKit's own simulation, needing no password; the removal is authorized by PackageKit's polkit action, with interactive authorization. It runs only if a fresh simulation gives exactly the reviewed package-ids, and is verified by resolving again and by a fresh scan. Tested end to end as an ordinary user typing a password, in Fedora 45 (dnf5) and Debian 13 (apt) containers (`scripts/test-packagekit-container.sh`, local and CI): refusals before any prompt, a changed plan refused, wrong password removes nothing, right password removes and verifies. Not run on this machine (packages are never removed on the development machine); the desktop's own password window (rather than a text agent) is therefore unverified.
- ✅ **Safety**: a plan that leaves out the selection is a refusal (dnf5's PackageKit backend answers that way, with success, when other packages need the selection; the message names them). Blocked: anything in `/etc/dnf/protected.d` or dnf5's `protected_packages` drop-ins (PackageKit's dnf5 backend does not enforce them: it planned removing `sudo`), Debian's essential, protected and required packages, the running kernel, and any plan that would install or change packages. The plan is grouped into what you chose, what needs it, what only it needed (by `DependsOn`) and anything else; unproven relationships are never labelled. Recursive dependency queries are never sent: dnf5's `RequiredBy` recursion spins forever and blocks PackageKit (Python unit tests; containers).
- ✅ **cargo** removal as the user (`cargo uninstall -- <name>`): e2e in a throwaway home with a stand-in `cargo` that records its arguments, through review, removal, rescan and history.
- 🟡 **Flatpak** (`flatpak uninstall -y --user|--system -- <id>`; system installs prompt through Flatpak), **pipx**, **npm** (home prefix only; system-wide npm is refused), **Snap**, **AppImage to Trash**: built on the same path as cargo, argv unit-tested; not yet run end to end.
- 🧪 **Windows** `winget uninstall --product-code <key> --exact`; **macOS** `brew uninstall [--cask]`, app bundles in an Applications folder to the Trash. Argv unit-tested; never run (CI-only platforms, and removal isn't exercised in CI).
- Not removable here, with the reason shown: hand-installed programs, source checkouts, Chocolatey (needs an administrator prompt), Scoop, and Simple Manager itself.
- ✅ **Flatpak permissions** (`py/flatpak_perms.py`, parsing by Package Center's `override_parser`, unchanged): what the app came with, your own overrides, and the result; take one away, give back one you took away, undo all your changes, all with `flatpak override --user`. It can never widen a sandbox: “give back” is refused unless your own override removed it and the app came with it. Your overrides' environment variables and your own grants are shown, so “undo” hides nothing. e2e against a real system Flatpak with overrides in a throwaway home (this machine's own overrides are compared before and after); real overrides read back (OrcaSlicer's). D-Bus names are shown, not editable. System-wide and global overrides are counted in the result but not editable.
- Supply chain: `native/Cargo.lock` with `--locked`; RustSec audit in CI (`scripts/audit-native.sh`), with two advisories ignored in crypto crates the binary doesn't contain (unstripped build checked for their symbols).
## M4 — Universal updates (in progress)

Part 1, updates from the sources that installed each app:

- ✅ **Updates page**: every available update, with installed and new version, source and repository, release notes, advisory/bug/CVE links, release date, download size, whether it is a security fix, and what to restart. Filters: all, security, apps, system and runtimes, skipped. *Skip this version* (offered again when a newer one appears). *Check again* downloads fresh package lists even if the cached ones haven't expired (seen on this machine: PackageKit's copy of a third-party repository was a day old and missed an update that `dnf check-upgrade` showed; a forced refresh found it).
- ✅ **System packages through PackageKit** (`py/packagekit.py`): list, details and a simulated plan without a password; the update runs only if a fresh simulation equals the reviewed plan, with PackageKit's only-trusted flag, authorized by PackageKit's own polkit action; installed versions are checked afterwards. Blocked: removals of protected or essential packages or the running kernel, downgrades, and anything from a repository whose signatures aren't checked — **PackageKit's only-trusted flag doesn't stop those**: in containers, dnf5's backend installed from a `gpgcheck=0` repository and apt's from a `[trusted=yes]` one. Simple Manager fails closed: dnf5's effective settings (`dnf5 --dump-repo-config='*'`, every repository folder included) must say package signatures are checked, and with apt the package's source (from `apt-get download --print-uris`, matched against the sources `apt-config` names) must not be marked trusted, with no insecure option set; a repository it can't confirm is refused. Security: *yes* when the package manager marks it or the advisory lists CVEs; dnf5's backend never gives a type, so otherwise it is *the package manager doesn't say*, never "not a security fix". Tested as a user typing a password in Fedora 45 and Debian 13 containers (`scripts/test-packagekit-container.sh`): signed update planned, changed plan refused, wrong password changes nothing, right password updates and verifies; unsigned repository refused before any prompt. On this machine only read: the list matched `pkcon get-updates` and, after a forced refresh, `dnf check-upgrade`.
- ✅ **Flatpak** (apps and runtimes, for you and for everyone): `flatpak remote-ls --updates`; the review reads the exact commit offered (`remote-info --show-commit`) and lists sandbox access it adds over the installed version; `flatpak update --commit=<reviewed> -- <ref>` installs that commit, checked afterwards; remotes with `no-gpg-verify` are blocked. e2e: a real update in a throwaway home from a local repository signed with a throwaway key, whose new version adds network access (shown in the review), an unsigned remote blocked, confirmed by checking again; this machine's own installations compared before and after. System-wide Flatpak updates (Flatpak's own polkit prompt) are not tested end to end.
- 🧪 **Homebrew** (macOS): `brew outdated --json=v2`, `brew upgrade [--cask] -- <names>`; pinned formulae blocked. Unit-tested parsing; never run.
- Sources run one at a time; a failure in one doesn't stop the others; each result is decided by checking again, then recorded in Activity.
- PackageKit's apt backend downloads each update's changelog (about 2 s a package on Ubuntu): release notes are read for 20 seconds while listing, and the rest when an update is opened. Measured in an Ubuntu 24.04 container; found when CI's Ubuntu runner took more than five minutes.

Part 2, GitHub and Simple Suite apps:

- ✅ **Choosing the release file** (`sm-native github`, Simple Setup's `pick_asset`): the newest release on the chosen channel (stable, or beta too; drafts never) with a file for this system and processor, in the format the app is installed as (an AppImage stays an AppImage, an RPM an RPM), or matching the user's pattern; never source archives, checksum lists or update metadata. `cargo test` against recorded release lists (Simple Manager's own, ripgrep's).
- ✅ **Checksums** (`sm-native verify`, Simple Setup's `verified_sha`): GitHub's digest and the release's checksum list must agree when both exist; a project that publishes neither can't be installed from here. A download that doesn't match is deleted, never used; the file is hashed again right before installing.
- ✅ **No hidden credentials**: releases are read with Electron's network stack, without cookies or tokens. Simple Setup's own fetching (which falls back to the GitHub CLI's sign-in) is not used. Without a token GitHub allows 60 requests an hour; answers are kept for 10 minutes and the limit is explained when reached.
- ✅ **RPM and deb files through PackageKit** (`packages.plan_file`, `packages.install_file`): `InstallFiles` simulated first; allowed only as an update of the very package already installed (a release file naming another package, such as `sudo 99`, is refused), with no removals or downgrades, and only for packages no repository offers (`packages.origin`: `apt-cache policy`, PackageKit `Resolve`; an RPM whose origin dnf can't tell is refused), and dependencies from repositories checked like any update. PackageKit asks for an administrator password every time (`package-install-untrusted`). Containers: Fedora 45 and Debian 13, as a user typing a password: wrong-name file and older file refused before any prompt, changed plan refused, wrong password installs nothing, right password installs and is verified. On this machine, read only: PackageKit (SELinux enforcing) read a file from Simple Manager's data folder in a simulation.
- ✅ **AppImages**: the new file is written next to the old one under the release's file name (never over a different file), made executable, checked in place, and the old one moved to the Trash; the app stays tracked under its new name. e2e in a throwaway home with GitHub answered inside the app: a tampered file refused, a pattern picking a tarball refused, the right one installed, the old one in the Trash, the next release offered for the new file, the download deleted.
- ✅ **Proof, not absence**: an update counts as installed only with PackageKit's installed version or the AppImage's checksum in place; a failure the run reported is never turned into "installed" because the update is missing from the next list.
- ✅ **GitHub apps dialog**: a GitHub address → the installed app it updates (apps that name the project first), channel, optional file pattern, the version for apps that don't say → the release, the file, why it was chosen and what it is checked against → added. Only apps a release file can replace: RPMs installed from a file (not from a repository), debs, AppImages; Flatpaks, Snaps and Homebrew keep their own updates.
- ✅ **Simple Suite apps** are checked without being added: Simple Cell, Docs, Viz, CAD, Setup, Budget, Vault and Pod, when the package's own metadata names the same repository (all but Budget, Connect and Share do on this machine).
- 🧪 Windows and macOS: GitHub apps are checked and listed (experimental); installing their files isn't built yet, so they are marked as such.
- ✅ **Signed Simple Suite releases**: Simple Vault, Simple Budget, SimpleCAD and Simple Pod releases are used only through their signed checksum list, against keys pinned in Simple Manager (minisign, Ed25519, SSHSIG); a re-tagged old release is refused. Unit tests with each project's real signatures; e2e with Simple Vault 1.4.0's: a changed list refused, the release re-tagged as 1.5.0 refused, the signed checksum used.
- ✅ **Check again** asks GitHub again instead of using the 10-minute cache (each check counts against GitHub's 60 requests an hour without sign-in); the check after an update uses the cache, except for the project just updated.
- ✅ **One release, several apps** (Simple Vault and Simple Vault Reader): an AppImage is replaced only by a file with the same name, or the same name before the version; packages only by a file holding the same package.
- Not yet: coordinating with an app's own updater, Simple Suite apps on Windows and macOS.
- ⬜ Next: private repositories (a token you give, kept with the system's secret storage), Windows (winget), developer tools, automatic update policies, custom update sources.
## M5 — Security Center, Firewall, DNS, Encryption, Privacy ⬜
## M6 — Storage, Performance, Hardware, Startup ⬜
## M7 — Desktop & CLIVE ⬜
## M8 — Intelligence, Checkup, Troubleshooting, Recovery, Automation ⬜
## M9 — v1.0 hardening ⬜

The plan's milestone contents are summarized in [REPOSITORY_MIGRATION.md](REPOSITORY_MIGRATION.md) (what comes from where) and [FEATURE_MATRIX.md](FEATURE_MATRIX.md).

## Documentation (spec §37)

Written: README, CHANGELOG, CONTRIBUTING, SECURITY, ARCHITECTURE, IMPLEMENTATION_STATUS, FEATURE_MATRIX, PLATFORM_COMPATIBILITY, THREAT_MODEL, PRIVILEGE_MODEL, UPDATE_SECURITY, REPOSITORY_MIGRATION, CODE_REUSE, BUILD_AND_RELEASE, TESTING, USER_GUIDE.

Written with the feature they describe, so they document real behaviour:
- ✅ APPLICATION_UPDATE_PROVIDERS, CUSTOM_GITHUB_APPLICATIONS (M4; grow with each provider)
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
