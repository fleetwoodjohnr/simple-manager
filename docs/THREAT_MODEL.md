# Threat model

## What we protect

- **The computer's integrity.** Simple Manager must never become the way an attacker gains administrator rights, installs software or weakens settings.
- **The user's data and secrets**: files, repository tokens, VPN keys, recovery keys and passwords.
- **The user's trust.** Results must be true: no invented findings, scores or successes.

## Who we defend against

| Adversary | Can | Examples |
|---|---|---|
| Network attacker | Read or alter unencrypted traffic, answer DNS | Hostile Wi-Fi |
| Release-channel attacker | Change GitHub releases, CI artifacts or update feeds | Stolen token, compromised workflow |
| Malicious content | Put text or files where Simple Manager reads them | Release notes, package metadata, manifests, archives, web pages that reach the AI assistant |
| Local unprivileged program | Run as the same user | Malware without root that wants root |
| Another local user | Read or write shared locations | Multi-user computers |

Out of scope: an attacker who already has administrator rights, or physical access to an unlocked session.

## Threats and mitigations

Status: ✅ in place and tested · 📐 designed, arrives with the named milestone.

| Threat (spec §32) | Mitigation | Status |
|---|---|---|
| Privilege escalation through the app | The app never runs elevated. Helpers only from admin-owned paths, ownership and mode checked before use. AppImage and portable copies are view-only. | ✅ |
| Command injection | `exec.ts`: argv arrays, no shell, absolute trusted paths, clean environment. Helpers accept enum values only. | ✅ |
| IPC abuse | Context isolation, sandboxed renderer, no Node in the renderer. Every handler checks the sender frame and re-validates arguments. Strict CSP, no navigation, no new windows, no webviews. | ✅ |
| Path traversal / symlink attacks / races | Helpers take no paths. Cleanup re-checks every item right before deletion, never follows symlinks or reparse points, stays within mount boundaries, and moves files to the trash. | 📐 M2, M6 |
| Removing the wrong thing | The renderer sends only an inventory id, then a plan token; main maps them to package names from its own scan. Plans expire after 15 minutes and run once. The real removal runs only if a fresh simulation gives exactly the reviewed plan; any package in it that the package manager protects (`/etc/dnf/protected.d`, dnf5's `protected_packages`), that Debian marks essential, protected or required, or that is the running kernel blocks it. PackageKit's dnf5 backend enforces none of these itself (seen: it planned removing `sudo`). A plan that leaves out the selection is a refusal, not success. Afterwards, a fresh scan must agree the app is gone | ✅ (Fedora 45 and Debian 13 containers) |
| A page naming a file to install | A dropped file's path is read in the preload (`webUtils.getPathForFile`); main takes only an absolute path to a regular file named `.rpm`, `.deb` or `.AppImage`, copies it into its own folder before reading it, and shows its SHA-256. Download addresses must be https, and so must every redirect. Nothing is installed without the review (and, for packages, the administrator password). | ✅ |
| A page asking to run a program | *Open* takes an inventory id, not a path: main runs only an AppImage its own scan lists, detached, with Simple Manager's own variables (AppImage runtime, Electron, Node, `LD_*`) removed from its environment. Otherwise programs run only through a reviewed plan (install, update, removal), and links go to the system only when they are web or email addresses. | ✅ |
| A page asking for a security change | The renderer sends only a finding's key. Main runs the checks again and fixes only a finding found now, with a fix from its own fixed table; firewall fixes only from an installed package. The sidecar accepts only those keys, only for a zone firewalld has and a rule that applies there, and changes only what that rule names. Desktop fixes write two fixed GNOME settings. The Firewall page sends one zone, add or remove, and one service or port, or a connected network's UUID and a zone: main and the sidecar each check the names and numbers, and the sidecar changes only a zone firewalld has and a service it defines. The record kept for undoing is checked when read: firewall undo goes back through the same refusals, desktop values must look like the setting's own (a number, true or false). | ✅ |
| A change that cuts a connection into this computer | Closing ports 1025–65535 (remote desktop and VNC often use them), stopping any service or port on the Firewall page, and moving a network to another zone, revert by themselves after 60 s unless kept, from Simple Manager's main process. A revert that can't run leaves the change, the more closed state, and it stays listed for Restore. The revert asks for no second password (firewalld's `auth_admin_keep` keeps the first for a few minutes): checked in a container as an administrator who isn't root, under both polkit policies Fedora installs. | ✅ |
| DNS changed so that lookups fail | A provider for one network reverts by itself after 60 s unless kept, and only from a session at the computer, where NetworkManager applies it without a password; the result is read back from what NetworkManager applied. While a VPN is connected the review warns that pinned servers can be asked around the tunnel, and VPN connections themselves aren't offered. | ✅ |
| A network's settings lost when its zone or DNS changes | Only the keys being changed are replaced; every other setting goes back with its own D-Bus type, and NetworkManager keeps the secrets it isn't sent. Checked in a container: addresses and a saved Wi-Fi password unchanged. | ✅ |
| Panic mode cutting off the person using it | Main refuses it unless logind says the session isn't remote, and when that can't be told. Screen sharing into the desktop's own session (GNOME Remote Desktop, VNC, RustDesk) counts as local there, so panic mode also turns itself off after 60 s unless kept: the revert reaches firewalld over the system bus, a local socket the firewall doesn't filter. Turning it off is never refused. | ✅ |
| A check that asks for a password | Checks are read-only and never prompt. Connecting to firewalld doesn't load D-Bus properties, which firewalld guards with its write action (a vendored change, docs/CODE_REUSE.md). Where firewalld shows zone settings only after an administrator password (Fedora's policy for editions other than Workstation and KDE), the sidecar asks polkit first, without a prompt, and leaves them unread, saying so; the Overview's firewall summary too. A fix doesn't read them first either, so it asks for the password once. | ✅ |
| "No findings" read as "secure" | The Security Center lists every check that ran with what it found, and the ones it doesn't make yet; what couldn't be read (NetworkManager, say) is reported, since findings depending on it would be missing. | ✅ |
| A listening program shown as unreachable when it isn't | Reachability is judged only from what firewalld says, against the zone of the socket's interface. Rich rules, unread service definitions and an inactive default zone give *Can't tell*, never *refused*. The page says that ports published by container engines (Docker forwards them before the input zone applies) and rules outside firewalld aren't judged. | 🟡 |
| A package name read as an option | Names are checked (no leading `-`, no control characters) and passed after `--`. | ✅ |
| Updates from unverified sources | PackageKit's only-trusted flag doesn't refuse repositories with signature checking turned off (seen with dnf5 `gpgcheck=0` and apt `[trusted=yes]`), so Simple Manager refuses them itself and fails closed (a repository it can't confirm is refused), and Flatpak remotes with `no-gpg-verify`. Only updates the package manager itself offers can be chosen. PackageKit plans are simulated, bound to a token and re-checked before they run; Flatpak updates are pinned to the reviewed commit, with any new sandbox access shown first; downgrades are refused | ✅ (containers; Flatpak e2e) |
| A GitHub release file that installs something else | PackageKit's `InstallFiles` installs whatever package the file names (a file calling itself `sudo 99` simulated as an update of sudo): only an update of the installed package of the same name is allowed, with no removals or downgrades | ✅ (containers) |
| GitHub and a package manager both updating an app | Release files only for RPMs dnf says came from a file and packages no repository offers (`apt-cache policy`, PackageKit `Resolve`); unknown origin is refused | ✅ (containers, unit) |
| A compromised GitHub account publishing a Simple Suite release | Signing Suite projects: only through their signed checksum list, against keys pinned in Simple Manager; a re-tagged old release is refused because the signed file name must carry the release's version | ✅ (unit with real signatures, e2e) |
| A tampered or swapped download | GitHub's digest and the release's checksum list must agree; the file is checked when downloaded and again right before installing; no checksum, no install | ✅ (e2e, unit) |
| Simple Manager using a GitHub sign-in it wasn't given | Releases are read without cookies or tokens; Simple Setup's fetching (which uses the GitHub CLI's token) isn't used | ✅ (code review) |
| A GitHub token leaking | Kept only in a keyring (refused when Chromium would fall back to plain text). Sent only to `api.github.com`, only for projects not found without it. Never with a redirect: Electron's `net.fetch` forwards `Authorization` to the redirect target, so token requests use `net.request` with manual redirects. Asset ids come from the release list, never its URLs. Write-only over IPC | ✅ (e2e: the objects host and github.com never see it) |
| "Up to date" read as "safe" | The page names the sources it checked and the ones it doesn't check yet; with nothing to check it says so and offers no button | ✅ (e2e on every OS) |
| A stuck package manager | Read-only PackageKit calls stop after 5 minutes and are cancelled; the backends' recursive dependency queries are never used (dnf5's can spin forever and block every later transaction, GNOME Software's included). | ✅ |
| Malicious installers or archives | Install through native installers only. Archive entries are checked for traversal and links. Nothing is executed to identify it. | 📐 M3–M4 |
| Malicious update packages or manifests | Self-update: offline-signed release information, version pinning, downgrade refusal, SHA-256 of the download. Other apps: verified sources only for unattended updates; manifests are declarative data that can't run commands. | ✅ self-update / 📐 M4 |
| Compromised GitHub repository or CI | The signing key never reaches CI. Build provenance is checked before signing. The app checks the offline signature, not GitHub's checksum. | ✅ |
| Package name confusion / wrong repository | Apps are matched to update sources by identity evidence, never by name similarity alone. Ambiguous matches need the user's confirmation. | 📐 M4 |
| Unauthorized downgrades | `checkOffer` refuses versions that are not newer. electron-updater's `allowDowngrade` is off. | ✅ |
| Signing-key changes | The trusted keys are compiled into the app; rotation is documented ([UPDATE_SECURITY.md](UPDATE_SECURITY.md)). For third-party apps, a changed key blocks automatic updates and asks the user. | ✅ / 📐 M4 |
| Dependency vulnerabilities | A runtime `npm audit` gate in CI. CycloneDX SBOM in every release. Minimal runtime dependencies (one: electron-updater). | ✅ |
| Credential exposure | No secrets in logs: `redact()` runs before every history write and export. Tokens go to the OS keychain (safeStorage). Exports never include secrets. | ✅ redaction / ✅ GitHub token (e2e) / 📐 other tokens M4 |
| Configuration tampering | Settings are type-checked on load and on every change. Imported configurations are shown as a change plan before anything is applied. | ✅ / 📐 M8 |
| AI prompt injection | CLIVE gets structured, read-only Simple Manager tools. Untrusted text is passed as quoted data. AI cannot run privileged actions, delete files or install anything, and is never the final authority. | 📐 M7 |
| Unauthorized scheduled operations | Scheduled tasks run the same checked operations as manual ones, are opt-in, and are listed with their history. | 📐 M8 |
| Cross-user access | Per-user data with mode 0600. Helpers check who is asking (polkit subject). | ✅ (polkit: active local session only) |
| Fabricated results | Unknown is reported as *Unable to verify*. Every finding carries its evidence. Actions are verified after they run. | ✅ |
