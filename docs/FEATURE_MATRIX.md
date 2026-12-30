# Feature matrix

Legend: **✅ Implemented** (tested on that platform) · **🧪 Implemented, CI-only** (no hardware test) · **👁 Read-only** · **🔑 Permission-required** (needs an installed package and your password) · **📦 Dependency-required** (needs a tool to be installed) · **— Not supported** (the platform has no equivalent) · **⬜ Not built yet** (milestone in brackets).

| Feature | Linux | Windows | macOS |
|---|---|---|---|
| **Overview** | | | |
| OS, version, kernel, architecture | ✅ | 🧪 | 🧪 |
| Desktop environment, Wayland/X11 | ✅ | — | — |
| Storage, memory, CPU load, uptime | ✅ | 🧪 (no load average) | 🧪 |
| Battery charge and health | ✅ (sysfs) | ⬜ M6 | ⬜ M6 |
| Firewall backend and state | ✅ firewalld, UFW 👁; nftables 🔑 (*Check with administrator rights*, rpm/deb) | 🧪 Windows Defender Firewall | 🧪 Application Firewall |
| What the firewall lets in | ✅ firewalld zones, services (with their ports) and ports, per network connection 👁 (📦 python3-gobject) | ⬜ M5 | ⬜ M5 |
| SELinux / AppArmor | ✅ 👁 | — | — |
| Secure Boot | ✅ 👁 (EFI variable) | ⬜ M5 | ⬜ M5 |
| Package managers found | ✅ dnf/dnf5, apt, pacman, zypper, rpm-ostree, flatpak, snap | 🧪 winget, scoop, choco | 🧪 brew, port, mas |
| Developer tools found | ✅ pip, pipx, uv, npm, cargo, gem | 🧪 | 🧪 |
| Can this copy change system settings | ✅ (rpm/deb/pacman with helper; AppImage/portable 👁) | 🧪 (per-machine only, from M5) | 👁 (System Settings) |
| **App** | | | |
| Command palette, modes, accessibility settings | ✅ | 🧪 | 🧪 |
| Activity history, CSV/JSON export | ✅ | 🧪 | 🧪 |
| Self-update with signed release information | ✅ AppImage (real update 0.1.0 → 0.2.0 from GitHub) · rpm through PackageKit ✅ (Fedora 45 container: 0.6.0 → 99.0.0) · deb through PackageKit 🧪 | 🧪 NSIS | 👁 opens the download page (no Developer ID) |
| **Sections** | | | |
| Security Center: read-only checks | ✅ firewalld zones and SSH (Fedora Firewall GUI's rules), SELinux/AppArmor, Secure Boot, LUKS (and every drive's partitions: encrypted, unlocked, mounted), screen lock (GNOME), automatic updates (dnf, apt) | 🧪 firewall on/off only | 🧪 firewall on/off only |
| Security Center: fixes | ✅ ports 1025–65535, Samba client, firewall logging (rpm/deb); GNOME blank delay and screen lock | ⬜ M5 | ⬜ M5 |
| Firewall page: read-only | ✅ firewalld zones per connection; listening programs and whether other computers can reach them (`ss`, `ip`); refused connections in the last 24 h (journal, when logging is on and you may read it) 👁 | ⬜ M5 | ⬜ M5 |
| Firewall page: changes | ✅ firewalld: allow or stop allowing a service or port in a zone, panic mode, a zone per saved network (NetworkManager), zones no network uses, the default zone (rpm/deb) | ⬜ M5 | ⬜ M5 |
| SSH server on or off | ✅ systemd, sockets included (rpm/deb) | ⬜ | ⬜ |
| Firewall shield in the top bar | ✅ GNOME 50/51 with firewalld (rpm, deb): extension tested in a headless GNOME Shell | — | — |
| Security Center → VPN | ✅ Proton VPN (state, connect, disconnect, sign out), NetworkManager VPNs (connect, disconnect), leftover kill switch removal, leak and encrypted-DNS checks, lookup test 🧪 (NetworkManager parts tested in a container; Proton actions not run against a real account) | ⬜ | ⬜ |
| Network & Internet, DNS: read-only | ✅ systemd-resolved (servers per interface, DNS over TLS, DNSSEC, how /etc/resolv.conf uses it), NetworkManager's per-network DNS, the DNS protection level 👁 | ⬜ M5 | ⬜ M5 |
| Network & Internet, DNS: changes | ✅ one provider for every saved Wi-Fi and wired network, never a VPN's connections (0.8.0; Quad9, Cloudflare, Mullvad, AdGuard, or the network's own; NetworkManager, rpm/deb, at the computer); DNS protection levels and local network names (systemd-resolved, rpm/deb); ⬜ custom servers (DNS over HTTPS isn't offered: systemd-resolved doesn't support it) | ⬜ M5 | ⬜ M5 |
| Security Center: crypto policy and SSH server levels; taking over Fedora Firewall GUI's settings | ✅ rpm, where crypto-policies exists (Fedora, RHEL); not offered elsewhere | — | — |
| Antivirus status | ✅ ClamAV's definitions, when installed | 🧪 Microsoft Defender (on, real-time and tamper protection, definitions), other antivirus registered with Windows | 🧪 Gatekeeper, SIP, XProtect definitions |
| Security Center: updates fixing exploited vulnerabilities (CISA KEV) | ✅ dnf5 systems; ⬜ apt | ⬜ | ⬜ |
| Privacy | ✅ GNOME: camera, microphone, location, recent files and app usage (changed after review, restorable); what the desktop portal let each app use; ABRT problem reporting; Avahi and GNOME Sharing (read-only) | ⬜ listed as not checked | ⬜ listed as not checked |
| Applications: inventory | ✅ (Fedora 45 host; Ubuntu, Debian, Fedora in CI) | 🧪 | 🧪 |
| Applications: remove system packages | ✅ PackageKit (Fedora/dnf5 and Debian/apt in containers), with what it changes: apps, running programs, services, login items, space, what stays or is left unused, data kept (0.9.1; review e2e on this laptop, containers for what stays and is left unused; apt's backend leaves out dependencies such as `perl:any`) | — | — |
| Applications: remove Flatpak, cargo, pipx, npm (home) | ✅ cargo (e2e, stand-in tool) · Flatpak, pipx, npm: 🧪 | 🧪 cargo, pipx, npm | 🧪 cargo, pipx, npm |
| Applications: Flatpak sandbox permissions (your overrides) | ✅ | — | — |
| Applications: Flatpak runtimes no app uses | 🧪 libflatpak's list, removed after review (0.9.0; unit-tested, none unused on the test laptop) | — | — |
| Desktop icons | ✅ GNOME with Desktop Icons NG: installed apps and your own programs, a sidebar page of its own and Add to desktop in Applications (0.9.0, 0.9.1; Python, private-session e2e); how they look: size, glass, tint, artwork, label colour, icon theme (1.0.2; Python, private-session e2e; Desktop Icons NG's redraw not run on a real login), and the space between them (1.3.1; unit, private-session e2e, container with Desktop Icons NG) | — | — |
| Removing Fedora Firewall GUI and Desktop Studio | ✅ settings taken over and leftovers to the Trash (0.9.0; stand-in install in a throwaway home, GNOME Shell container for the data move); packages through Applications' review | — | — |
| Applications: other removals | 🧪 Snap · AppImage to Trash | 🧪 winget | 🧪 Homebrew · app bundles to Trash |
| Updates: system packages (PackageKit) | ✅ (Fedora/dnf5 and Debian/apt in containers) · other package managers (RHEL 9 dnf4, zypper, pacman): listed, but every update is blocked because Simple Manager can't confirm their repositories check signatures | — | — |
| Updates: Flatpak | ✅ user installs (e2e) · system installs 🧪 | — | — |
| Updates: Homebrew | — | — | 🧪 |
| Updates: winget | — | 🧪 | — |
| Updates: GitHub and Simple Suite apps | ✅ AppImage (e2e) · rpm/deb through PackageKit (containers) · Simple Connect and Simple Share's Tauri signatures (0.9.1; unit tests with their real signatures, and their real releases downloaded and checked here without installing) | 🧪 listed only | 🧪 listed only |
| Updates: developer tools (cargo from crates.io, pipx, npm in your home folder) | ✅ cargo (e2e with a stand-in cargo) · pipx, npm (parsers unit-tested) | 🧪 | 🧪 |
| Updates: winget, automatic | ⬜ M4 | ⬜ M4 | ⬜ M4 |
| Storage & Cleanup | ✅ drives with daily history; home scan in a worker (no links followed, no other filesystems, hard links once) with treemap, types, the 200 largest files filtered by size and age; another mounted drive scanned apart (0.9.0); cleanup in classes, each item reviewed, moved to the Trash after checks, manifest; what development tools, Podman and git-ignored work folders leave (1.5.0); empty the Trash; duplicates moved only after a byte check | 🧪 drives, scan, treemap; no cleanup list or duplicates | 🧪 drives, scan, treemap; no cleanup list or duplicates |
| Performance | ✅ live processor (per core, speed, temperature, throttling), memory, swap and pressure, drives (rates, busy, latency), network, AMD graphics, battery power, with 1–15 minute graphs; processes (details, the package that installed each, its connections; ending and lowering priority for your own); power profiles (power-profiles-daemon, tuned-ppd); advice from measurements (memory pressure, free space, crashes, profile on battery, throttling, busy background programs) | 🧪 processor per core and memory only | 🧪 processor per core and memory only |
| Hardware | ✅ 👁 drive health (udisks2's SMART data, NVMe and SATA, no password), TRIM, battery health, charge rate and time left, temperatures, processor, memory, graphics, firmware, TPM, virtualization, displays, network adapters, USB, sound, Bluetooth | 🧪 processor and memory only | 🧪 processor and memory only |
| Startup & Services | ✅ login apps (XDG autostart: turned off with a Hidden=true entry in your folder, restorable), your systemd user services (disable/enable), system services and timers 👁, start-up time; the desktop's own parts protected, unknown items review-only | ⬜ listed as not read | ⬜ listed as not read |
| Desktop & Customization | ✅ GNOME (0.7.0): Desktop Studio's settings, presets (tried for 20 s, then undone unless kept) and profiles; widgets, tiling and effects run from Simple Manager's extension once adopted (rpm, deb). keyboard shortcuts and your own command shortcuts (0.7.1); window rules, widgets (add, set up, look, arrangements) and their background services started and stopped here (0.7.2). CLIVE stays in Desktop Studio (removed from Simple Manager in 0.8.0) | — | — |
| Casting to a TV or projector | 🟡 GNOME (1.4.0): Miracast through GNOME Network Displays, Chromecast and Google TV with Simple Manager's own sender, from the island and quick settings; containers, unit tests and a stand-in device. AirPlay ⬜ | — | — |
| System Checkup | ✅ one list from security, updates, storage, hardware, services, performance and backups; Fix recommended runs the Security Center's own fixes after review | 🧪 | 🧪 |
| Backup & Recovery | ✅ 👁 snapper, Timeshift, Déjà Dup status (parsers unit-tested; real tools not run); undo list of changes made here · 🧪 snapper restore points listed and made through the helper (rpm/deb, 0.9.0; stand-in snapper in a container, real snapper not run) | 🧪 System Restore (experimental) | 🧪 Time Machine (experimental) |
| Troubleshooting | ✅ No internet, Wi-Fi, No sound, Slow computer, Overheating (read-only; e2e on this system) | 🧪 internet, slow, overheating only | 🧪 internet, slow, overheating only |
| Automation | ✅ systemd user timers for five checks, on the days and at the time you choose, each finding listed with its fix (container-tested on real systemd) | ⬜ Task Scheduler | ⬜ launchd |
