# Privilege model

## Rules

1. **The app never runs as administrator or root.** The main process, the renderer and the sidecars all run as the signed-in user.
2. **Only helpers run with administrator rights, and only from folders an administrator owns.** A helper inside a file the user can change would let any program running as that user become root. So:
   - **rpm / deb / Arch package**: the helper is `/usr/libexec/simple-manager/simple-manager-helper`, root-owned, not group- or world-writable. The app checks ownership and mode before every use (`detect.ts → helperTrusted`).
   - **Windows, installed for all users**: the elevated helper lives in Program Files.
   - **AppImage, portable copies, per-user Windows installs, development builds**: system settings are view only. The app says why on the Overview (*What Simple Manager can change*). Removing apps still works (see below).
   - **macOS**: without an Apple Developer ID there is no supported privileged-helper mechanism (SMAppService needs one). Changes open the matching System Settings page.
3. **Helpers accept a verb and enum values, nothing else.** They take no paths, addresses, directives or shell text. They validate every argument independently of the app and use argv only, with a sanitized environment, absolute tool paths and a timeout per operation.
4. **Helpers only write files they own**, such as drop-ins named `*simple-manager*`. They never edit a file the user or the distribution wrote, so undoing a change means deleting their file. Configuration is validated before it is applied (for example `sshd -t`) and rolled back if validation fails. This design comes from `firewall-gui-helper`.
5. **Authorization uses the system's own prompt.** That means polkit on Linux, where `auth_admin_keep` lets a multi-step change prompt once, and UAC on Windows. Simple Manager never sees or stores the password.
6. **Reading is unprivileged** wherever the system allows it. Opening a page never asks for a password.

## What runs where (0.3.0)

| Operation | Runs as | How |
|---|---|---|
| firewalld zones | user | sidecar → firewalld D-Bus (read methods only; zone and service settings only where polkit allows them without a prompt) |
| DNS for one network (rpm, deb) | root, inside NetworkManager | sidecar → NetworkManager's D-Bus API: `Update2` with only the connection's DNS keys changed (`settings.modify.system`, kept for the revert), then `Device.Reapply` (`network-control`: free at the computer, a password every time elsewhere, so main refuses from a remote session). Server addresses come from Fedora Firewall GUI's presets in the sidecar; main and the sidecar each check every address and server name |
| DNS (Network & Internet) | user | sidecar → systemd-resolved's D-Bus properties (`NO_AUTO_START`: reading never starts it), `nmcli` reads, `/etc/systemd/resolved.conf.d` listing; from main, the levels in `/etc/simple-manager/hardening.json` and `/etc/firewall-gui/hardening.json` (world-readable). Read-only |
| Firewall page | user | sidecar → firewalld and NetworkManager (`nmcli`) reads, `journalctl --system` for refused connections (only if the user may read the system journal); `ss -H -tulnp` and `ip -j addr show` from main. Reading never asks for a password |
| The default zone (rpm, deb) | root, inside firewalld | sidecar → firewalld's D-Bus `setDefaultZone`, same polkit action as the Firewall page's changes; reverts after 60 s unless kept |
| Firewall page changes (rpm, deb) | root, inside firewalld | sidecar → firewalld's D-Bus API: `addService`/`removeService` or `addPort`/`removePort` for one zone, runtime and permanent, one password prompt for both (counted in a container); `enablePanicMode`/`disablePanicMode`. The same polkit action as the Security Center's fixes. Panic mode turns on only when logind says the session isn't remote (`loginctl show-session -p Remote`). Offered only from an installed package (rule 2) and only where firewalld is the running firewall |
| A network's firewall zone (rpm, deb) | root, inside NetworkManager | sidecar → NetworkManager's D-Bus API: `GetSettings`, then `Update2` with only `connection.zone` changed, saved to disk, as `nmcli connection modify` does. NetworkManager's polkit action `settings.modify.system` (Fedora: free for the wheel group at the computer, otherwise `auth_admin_keep`) asks once; the revert a minute later, from the same process, asks for none (counted in a container). The sidecar then only reads firewalld (the interface's zone) |
| nftables state | root | `pkexec simple-manager-helper nft-state`, on request only |
| DNS protection level, local network names, crypto policy and SSH server (rpm, deb) | root | `pkexec simple-manager-helper dns-level\|crypto-level off\|basic\|balanced\|strict`, `local-names on\|off`. Main sends only those words; the helper checks them again and writes only its own files from its own tables. Refused while Fedora Firewall GUI's files are there |
| Taking over Fedora Firewall GUI's settings (rpm, deb) | root | `pkexec simple-manager-helper adopt-firewall-gui`, after a review. The one exception to rule 4, below |
| Hardware and drive health | user | sidecar → udisks2's D-Bus objects and `SmartGetAttributes` (no password; `SmartUpdate` and self-tests, which ask for one, are never called); `/sys`, `/proc`, `lsblk`, `lspci`, `systemctl show fstrim.timer` from main. Read-only. Serial numbers aren't read |
| Performance figures and processes | user | `/proc`, `/sys` from main; per process on request `rpm -qf`/`dpkg-query -S` and `ss -tunapH`; `coredumpctl list` for your own crashes. Ending (SIGTERM) and lowering priority (nice 10) only your own processes, never Simple Manager or its children or the session's core programs, checked by ID and start time |
| Power profile | user, through the power-profiles service | sidecar → `org.freedesktop.UPower.PowerProfiles` (or `net.hadess.PowerProfiles`) `ActiveProfile`: only a profile the service lists; its polkit action lets the person at the computer switch without a password, as the desktop's menu does |
| Storage & Cleanup | user | Reads your home folder (`lstat`, `statfs`, `/proc/self/mounts`, `/proc/*/comm` to see whether a browser is open). Changes: items moved to your Trash with `shell.trashItem`, only inside home, each checked again first; emptying your home Trash (unlink/rmdir, no links followed, no other filesystem entered). Nothing as root |
| Startup items | user | XDG autostart folders, `systemctl [--user] list-unit-files`/`show`/`list-timers`, `systemd-analyze`, `rpm -qf`/`dpkg-query -S`. Changes only to your own: a `Hidden=true` entry in your autostart folder, `systemctl --user disable\|enable -- <unit>` for units whose file is in your own systemd folder. System services are review-only |
| Antivirus status (Security Center) | user | Windows: `powershell -NoProfile -NonInteractive -Command` with a fixed script (`Get-MpComputerStatus`, `root/SecurityCenter2` `AntiVirusProduct`); macOS: `spctl --status`, `csrutil status`, `plutil -extract` on XProtect's Info.plist; Linux: `clamscan --version`. Read-only |
| Capability detection | user | files under `/sys`, `/proc`, `/etc/os-release`; `systemctl is-active`, `id -Gn`, `rpm -qf`, `netsh`, `whoami`, `sw_vers`, `socketfilterfw` through `exec.ts` |
| Installed apps | user | `sm-native inventory`: the package managers' own list commands and files they own |
| What removing a system package would do (Linux) | user | sidecar → PackageKit D-Bus: `Resolve`, `RemovePackages` with the *simulate* flag, `RequiredBy`/`DependsOn` one level at a time. No password |
| Removing a system package (Linux) | root, inside PackageKit | sidecar → PackageKit `RemovePackages`, only when a fresh simulation equals the plan the user reviewed and nothing in it is protected. PackageKit's own polkit action (`org.freedesktop.packagekit.package-remove`) asks for the password. Simple Manager runs no root code for it |
| What can be updated (Linux) | user | sidecar → PackageKit `RefreshCache`, `GetUpdates`, `GetUpdateDetail`, `UpdatePackages` with *simulate*; `flatpak remote-ls --updates`. Refreshing package lists may need authorization outside an active desktop session |
| Updating system packages (Linux) | root, inside PackageKit | sidecar → PackageKit `UpdatePackages` (only trusted), only when a fresh simulation equals the reviewed plan and nothing in it is blocked. PackageKit's polkit action `org.freedesktop.packagekit.system-update` decides whether to ask for a password (Fedora: not for the active local user) |
| Updating Flatpaks | user; system installs through `flatpak-system-helper` | `flatpak update -y --noninteractive --user\|--system --commit=<reviewed> -- <ref>`, one ref at a time |
| Updating Homebrew packages (experimental) | user | `brew upgrade [--cask] -- <names>` |
| Developer tool updates | user | `cargo search`/`install` (crates.io), `pipx runpip … list --outdated` and `pipx upgrade` (pip's configured index), `npm outdated`/`install --global` (npm's configured registry): each tool's own network access, argv only, as you. npm only with a prefix in your home folder |
| Reading GitHub releases | user | Electron's `net.fetch` to `api.github.com` and `github.com`, no cookies, no token. Private projects: your token from the keyring, to `api.github.com` only, with redirects handed back rather than followed |
| Updating a GitHub app's RPM or deb (Linux) | root, inside PackageKit | sidecar → PackageKit `InstallFiles` on the checked download (in Simple Manager's data folder), only when a fresh simulation equals the reviewed plan and updates the installed package of that name. Polkit action `org.freedesktop.packagekit.package-install-untrusted`: a password every time |
| Installing an app from a GitHub or Simple Suite release (Linux) | root, inside PackageKit | sidecar → PackageKit `InstallFiles` on the checked download, only when a fresh simulation equals the reviewed plan, the file holds one package that is neither installed nor offered by any repository, and nothing is removed or downgraded. Same polkit action: a password every time. AppImages: copied to `~/Applications` as the user, never over an existing file |
| Updating a GitHub app's AppImage | user | the checked file copied next to the old one, made executable, renamed into place; the old file moved to the Trash |
| Flatpak sandbox permissions | user | `flatpak override --user --no<kind>=<item> -- <id>` (or `--<kind>=` to give back what your override took away, `--reset`); writes only your own overrides |
| Removing a Flatpak | user; system installs through `flatpak-system-helper` | `flatpak uninstall -y --user\|--system -- <id>`; system installs ask through Flatpak's own polkit action |
| Removing a Snap (experimental) | snapd | `snap remove -- <name>` |
| Removing cargo, pipx and npm tools | user | `<tool> uninstall [--global] -- <name>`; npm only when its prefix is inside your home folder |
| Removing apps on Windows (experimental) | user; the app's uninstaller elevates itself | `winget uninstall --product-code <key> --exact` |
| Removing apps on macOS (experimental) | user | `brew uninstall [--cask] -- <name>`; app bundles in an Applications folder go to the Trash |
| Security Center checks | user | sidecar → firewalld, NetworkManager (`nmcli`) and systemd (read methods); `/proc/self/mountinfo`, `/sys/class/block`, `/etc/crypto-policies/state/current`, `gsettings get`, `systemctl is-enabled`, `apt-config dump` |
| Security Center firewall fixes and their undo (rpm, deb) | root, inside firewalld | sidecar → firewalld's D-Bus API, as Fedora Firewall GUI did: `removePort`/`addPort` for 1025–65535, `removeService`/`addService` for `samba-client`, runtime and permanent; `setLogDenied`. firewalld's own polkit action (`org.fedoraproject.FirewallD1.config`, `auth_admin_keep`) asks for the password once per fix; the automatic revert a minute later needs none. Fedora Workstation and KDE let the wheel group change the firewall without a password in a local session. Nothing is read first that would need a password of its own (`config.info`, required on Fedora's other editions); checks ask polkit without a prompt and skip such reads. Offered only from an installed package (rule 2); AppImage and development builds show why not |
| Vulnerabilities attackers are using | user | `dnf5 -C advisory info --json --security --updates` (cached lists only); CISA's catalog from `www.cisa.gov` when you ask |
| Privacy | user | `gsettings get`/`set` on five GNOME settings (`org.gnome.desktop.privacy` disable-camera, disable-microphone, remember-recent-files, remember-app-usage; `org.gnome.system.location` enabled), from any copy; sidecar → the portal's permission store (`Lookup`, session bus); `abrt-auto-reporting` and `systemctl is-active avahi-daemon.service` (read) |
| Security Center desktop fixes and their undo | user | `gsettings set` on two GNOME settings, `org.gnome.desktop.session idle-delay` and `org.gnome.desktop.screensaver lock-enabled`, from any copy |
| Live statistics | user | `os`, `fs.statfs`, `/proc/meminfo`, `/sys/class/power_supply` |
| Settings, history | user | files in the user data folder, mode 0600 |
| Self-update install | user → system installer | AppImage: replaced in place. deb/rpm: PackageKit `InstallFiles` through the sidecar, after the same simulation as other package files (it must update `simple-manager`, remove nothing, downgrade nothing); polkit asks for the password. NSIS: the installer's own UAC prompt. Only after verification ([UPDATE_SECURITY.md](UPDATE_SECURITY.md)) |

Removing apps goes through the system's own software services (PackageKit, Flatpak's system helper, snapd, an app's own uninstaller) and their own password prompts. Simple Manager's code never runs elevated for it, and those services are open to any program the user runs, so removal also works from the AppImage: it adds no ability a user program doesn't already have. The view-only rule for AppImage and portable copies is about Simple Manager's own helper, which only an installed package can provide.

## Helper verbs (0.6.2, protocol 3)

`simple-manager-helper` (`/usr/libexec/simple-manager/`, root-owned, installed only by the rpm and deb; polkit action `app.simplemanager.helper`, active local sessions only):

| Verb | Runs as | Does | Arguments |
|---|---|---|---|
| `version` | anyone | prints its protocol version | none |
| `nft-state` | root (pkexec) | `nft -j list ruleset`, returns the table count and the input-hook chains' family, table, name and default policy, each truncated to 64 characters | none |
| `dns-level` | root (pkexec) | writes `/etc/systemd/resolved.conf.d/90-simple-manager.conf` (DNS over TLS, DNSSEC, LLMNR, multicast DNS, cache: Fedora Firewall GUI's table), or removes it for `off`; restarts systemd-resolved only if it was running (`reset-failed` first, so quick changes aren't refused by systemd's start limit) | `off`, `basic`, `balanced`, `strict` |
| `local-names` | root (pkexec) | multicast DNS lookups only (`MulticastDNS=resolve`, never announcing this computer) in the same file, and NetworkManager's per-network default off (`/etc/NetworkManager/conf.d/90-simple-manager-mdns.conf`), so each network decides | `on`, `off` |
| `crypto-level` | root (pkexec) | `update-crypto-policies --set` DEFAULT, DEFAULT:NO-SHA1 or FUTURE, and `/etc/ssh/sshd_config.d/49-simple-manager.conf` (mode 600; sorted before Fedora's `50-redhat.conf`, since sshd keeps the first value). `PasswordAuthentication no` only if a user has an SSH key. `sshd -t` before sshd reloads, everything put back if it fails. `off` restores the policy from before the first change | `off`, `basic`, `balanced`, `strict` |
| `adopt-firewall-gui` | root (pkexec) | see below | none |
| `ssh-server` | root (pkexec) | `off`: `systemctl disable --now` for whichever of `sshd.service`, `ssh.service`, `sshd.socket`, `ssh.socket` runs or starts with the computer, then checks none does. `on`: `systemctl enable --now` for the installed service. One password, where systemctl as the user would ask once per step | `on`, `off` |

The state of these levels is `/etc/simple-manager/hardening.json` (root-owned, world-readable). Each verb snapshots the files it touches and restores them, and restarts what it restarted, if any step fails.

**Taking over Fedora Firewall GUI's settings** (the exception to rule 4). Fedora Firewall GUI, by the same author, wrote the same kind of drop-ins under its own names. Two apps writing the same settings would undo each other, so the level verbs are refused while its files exist, and `adopt-firewall-gui` moves them over. It removes another program's files only when every one is a regular file (not a link) that starts with that app's banner and holds exactly what that app writes for the levels in its state file, and the crypto policy is the one its state records. Otherwise it refuses and changes nothing. It writes Simple Manager's files with the same settings, removes Fedora Firewall GUI's (and its empty `/etc/firewall-gui`), checks `sshd -t`, reloads NetworkManager, restarts systemd-resolved and compares the settings resolved reports before and after; any difference or failure puts every file back. Nothing changes in effect. Tested with Fedora Firewall GUI's own helper (`tests/fixtures`, `5307b4d`) in a container: the settings resolved, `sshd -T`, the crypto policy and NetworkManager report are the same before and after.

Anything else is refused. The app checks the protocol version of every answer and asks for a reinstall on a mismatch. Reading firewalld needs no helper: its D-Bus API allows it for the active session, through the sidecar.

A copy of Simple Manager with `NoNewPrivs` set (0.6.1 restarted that way after updating) can't run setuid programs, so it starts pkexec through `systemd-run --user --pipe --wait`: the same polkit prompt and helper, no added rights.

## `exec.ts`, the single way to start a program

- It refuses relative program paths.
- `systemTool(name)` searches only administrator-owned folders. `anyTool(name)` also searches the user's own tool folders (`~/.local/bin`, `~/.cargo/bin`, scoop shims…). Programs found there are marked `scope: 'user'` and are never elevated.
- It passes a fixed environment: system `PATH`, `LC_ALL=C.UTF-8`, and only the session variables tools need. The user's `LD_PRELOAD`, `PYTHONPATH`, aliases and shell configuration never reach a child process.
- Every call has a timeout and an output cap, and never goes through a shell.
