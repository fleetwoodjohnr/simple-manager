# Security audit rules

Every check the Security Center makes, what it reads, and where its recommendation comes from. The code is `src/main/security.ts` (`ADVICE` holds each finding's full explanation) and, for the firewall rules, Fedora Firewall GUI's `evaluate()` (`py/vendor/firewall_gui/data/security_findings.py`, `5307b4d`), run unchanged in the sidecar.

Severities: **Critical**, **High** (`serious`), **Medium** (`warning`), **Suggestion** (`low`). Checks never ask for a password and never change anything. What couldn't be read is reported as a problem or listed under *Not checked yet*, never counted as a pass.

## Firewall (Linux, firewalld)

Fedora Firewall GUI's rules, read through firewalld's and NetworkManager's D-Bus APIs. A "physical" network is Wi-Fi or Ethernet; tunnels and virtual interfaces are judged more leniently.

| Key | Severity | Found when | Fix Now |
|---|---|---|---|
| `open-zone:<interface>` | Critical (physical), Medium (a fully open tunnel) | a connection's zone is rated permissive or fully open (trusted, home, internal…) | no: *Change zone…* on the Firewall page |
| `wide-open:<zone>` | High (physical), Medium | the zone allows ports 1025–65535 | yes: close the range (reverts after 60 s unless kept) |
| `samba-client:<zone>` | Suggestion | Samba client browsing allowed on a physical network | yes |
| `high-risk:<zone>` | High (physical), Medium | services the catalog rates high risk are allowed (remote desktop, VNC, Samba, NFS, telnet, FTP…) | no: the Firewall page |
| `medium-risk:<zone>` | Medium (in a zone rated locked down or restrictive), Suggestion | medium-risk services reachable on a physical network | no |
| `sshd-reachable` | High (physical, no SSH key), Medium | the SSH server runs and the firewall lets it in | no |
| `loose-default-zone` | Medium | the default zone (for new networks) is permissive | no |
| `logging-off` | Suggestion | firewalld doesn't log refused connections | yes: LogDenied *unicast* |

Source: Fedora Firewall GUI's rules and service catalog. When firewalld isn't the running firewall, these are listed as not checked.

## System (Linux)

| Key | Severity | Found when | Read from | Source |
|---|---|---|---|---|
| `firewall-off` | High | the firewall service is installed but stopped | systemd, firewalld, UFW, nftables | Simple Manager |
| `no-firewall` | Medium | no firewall was found | the same | Simple Manager |
| `selinux-permissive` | Medium | SELinux only logs | `/sys/fs/selinux/enforce` | Simple Manager |
| `mac-off` | Suggestion | neither SELinux nor AppArmor is active | `/sys/fs/selinux`, `/sys/module/apparmor` | Simple Manager |
| `secure-boot-off` | Suggestion | UEFI with Secure Boot off (legacy BIOS is reported, not flagged) | efivarfs | Simple Manager |
| `disk-unencrypted:<mount>` | Medium | `/` or a separate `/home` isn't on LUKS | `/proc/self/mountinfo`, `/sys/class/block` | Simple Manager |
| `screen-lock-off` | Medium | GNOME's automatic screen lock is off (fix: turn it on) | gsettings | Simple Manager |
| `screen-never-locks` | Suggestion | the screen never blanks, so it never locks (fix: 5 minutes) | gsettings | Simple Manager |
| `crypto-legacy` | Medium | the system crypto policy is LEGACY | `/etc/crypto-policies/state/current` | crypto-policies(7) |
| `auto-updates-off` | Suggestion | no automatic installation of system updates (dnf5-automatic, dnf-automatic with `apply_updates`, unattended-upgrades) | systemd, `/etc/dnf/automatic.conf`, apt-config | Simple Manager |
| `exploited` | Critical | an update waiting fixes a CVE in CISA's Known Exploited Vulnerabilities catalog (dnf5 systems, after you download the catalog) | dnf5's cached security advisories | CISA KEV |

The *Encryption* card lists every drive's partitions (`lsblk`); an unencrypted `/boot` or EFI partition is explained, not flagged.

## Antivirus and the system's own protections

| Key | Severity | System | Found when | Read from |
|---|---|---|---|---|
| `av-off` | Critical (no other antivirus registered), High (Windows Server: another can't be ruled out) | Windows | Microsoft Defender Antivirus is off or not running and nothing replaces it | `Get-MpComputerStatus`, Security Center (`root/SecurityCenter2`) |
| `av-realtime-off` | High | Windows | Defender is on but real-time protection is off | `Get-MpComputerStatus` |
| `av-tamper-off` | Suggestion | Windows | tamper protection is off | `Get-MpComputerStatus` |
| `defender-outdated` | Medium | Windows | definitions more than 7 days old, or never updated | `Get-MpComputerStatus` |
| `av-several` | Suggestion | Windows | two or more antivirus programs other than Microsoft's are registered | Security Center |
| `gatekeeper-off` | High | macOS | Gatekeeper assessments are disabled | `spctl --status` |
| `sip-off` | High (off), Medium (custom configuration) | macOS | System Integrity Protection is off or partly off | `csrutil status` |
| `xprotect-outdated` | Medium | macOS | XProtect's definitions are more than 60 days old | XProtect.bundle's Info.plist |
| `clamav-outdated` | Medium | Linux | ClamAV is installed and its definitions are missing or more than 7 days old | `clamscan --version` |

Sources: Microsoft's documentation for Microsoft Defender Antivirus and tamper protection; Apple Platform Security guide; ClamAV's documentation. Passive Defender with another antivirus registered is correct and not flagged. No antivirus on Linux is listed as not checked, not flagged: ClamAV is optional there.

## Not checked yet

Listed in the app on every run, so *No findings* is never read as *secure*: accounts, whether listening programs should be reachable (the Firewall page lists them), vulnerable software with no update waiting or outside the system's packages (checking it would mean sending the software list to an outside service), DNS encryption and leaks, VPN, startup entries and browser extensions; on Windows SmartScreen, UAC, BitLocker, Secure Boot and automatic updates; on macOS FileVault and automatic updates; antivirus scans and quarantine.

## Adding a rule

A rule needs a key, a severity with a reason, a full `ADVICE` entry (why, risk, recommendation, benefit, compatibility, performance, administrator rights, restart, reversibility, source) and a *How it was checked* line. A source other than Simple Manager's own reasoning must be cited and read. Unit tests cover the reading; the e2e test checks that every finding shown is fully explained.
