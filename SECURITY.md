# Security

Simple Manager changes sensitive system settings, so its own security comes first. The design is documented in:

- [Threat model](docs/THREAT_MODEL.md): what we defend against, and how.
- [Privilege model](docs/PRIVILEGE_MODEL.md): what may run with administrator rights, and where from.
- [Update security](docs/UPDATE_SECURITY.md): how a release is verified before it is installed.

## Reporting a vulnerability

Please use GitHub's **private vulnerability reporting** (Security → Report a vulnerability) on this repository. Don't open a public issue. Include the version, your system, and steps to reproduce. You'll get a reply within a week.

## Supported versions

Only the newest release gets fixes. Simple Manager updates itself, and each update is verified against the offline release key.

## Known limitations

- Builds are not code-signed (no Windows Authenticode or Apple Developer ID certificate). Windows SmartScreen warns once, and macOS needs *Open Anyway*. Update integrity relies on the offline Ed25519 release key, not on platform signing.
- macOS updates are downloaded by hand: macOS only applies automatic updates to apps with a Developer ID signature.
- The Windows and macOS builds are tested in CI only, not yet on real hardware.
