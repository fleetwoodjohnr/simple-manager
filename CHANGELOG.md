# Changelog

## 0.2.0 — 2026-12-13 (beta)

The Linux foundations for changing system settings safely.

- **What the firewall lets in**: Overview → Protection lists, for each active firewalld zone, the connections and what other computers can reach: services, ports, protocols, source and forwarded ports, and how many custom rules there are. A zone that accepts everything (like *trusted*) shows *Everything*, and the firewall shows *Partly open*. It is read through a new background helper that reuses Fedora Firewall GUI's firewalld code.
- **nftables-only systems** (Debian, Arch and others without firewalld or UFW): *Check with administrator rights* reads the ruleset with your password and reports whether incoming IPv4 and IPv6 connections are dropped by default.
- **Administrator helper**: the rpm and deb now install `simple-manager-helper`, root-owned, with a polkit action that only the person at the computer can authorize. It accepts two fixed verbs and nothing else. AppImage and development copies never use it.
- The packages now depend on `python3`, Python's GObject bindings and polkit.

## 0.1.0 — 2026-12-13 (beta)

The foundation of Simple Manager.

- **Overview**: the operating system and version, desktop and session, processor, storage, memory, battery charge and health, and uptime, read live from the system. Also the firewall (firewalld, UFW, nftables, Windows Defender Firewall, macOS application firewall), SELinux/AppArmor, Secure Boot, the package managers and developer tools found, and whether this copy may change system settings (installed packages only; AppImage and portable copies only view them).
- **All 17 sections** are in the sidebar. The ones not built yet say so and have no controls.
- **Command palette** (Ctrl+K / ⌘K) that understands plain phrases.
- **Simple and Advanced modes**: Advanced shows the raw detection data and tool paths.
- **Activity & History**: searchable, filterable, exportable as CSV (safe to open in a spreadsheet) or JSON. Secrets are removed before writing.
- **Settings**: theme, text size, high contrast, reduced motion, mode, automatic update checks and release channel.
- **Self-update** from GitHub Releases. The release information is signed with an offline Ed25519 key built into the app. An update is refused before download unless that signature is valid, it names the offered version and the version is newer than this one. The downloaded installer must then match the signed SHA-256 and size before it can be installed.
- **Releases** are built by CI for Linux x64/ARM64 (AppImage, deb, rpm), Windows x64/ARM64 (NSIS) and macOS (dmg, zip), with a CycloneDX SBOM and build-provenance attestations. They are signed offline after the provenance has been checked.
