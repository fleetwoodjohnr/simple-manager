# Application update providers

Every update comes from the source that installed the app (spec §7). Code: `src/main/updates.ts` (list, plan, run, verify), one section per provider.

| Provider | Systems | Lists with | Installs with | Verified by | Blocked when |
|---|---|---|---|---|---|
| System packages (PackageKit) | Linux | `GetUpdates`, `GetUpdateDetail` (20 s budget; the rest when opened) | `UpdatePackages` with only-trusted, after a simulation equal to the reviewed plan | the package manager's signatures, and Simple Manager's own check that each repository verifies them (dnf5's effective settings; apt's sources and options) | protected/essential/running-kernel removals, downgrades, unverifiable repositories |
| Flatpak | Linux | `flatpak remote-ls --updates` | `flatpak update --commit=<reviewed> -- <ref>` | the remote's GPG signature; the installed commit checked afterwards | remotes with `no-gpg-verify`; new sandbox access is shown and approved by updating |
| Homebrew (experimental) | macOS | `brew outdated --json=v2` | `brew upgrade [--cask] -- <names>` | Homebrew's checksums | pinned formulae |
| winget (experimental) | Windows | `winget upgrade --source winget` (a text table) | `winget upgrade --id <id> --exact --version <reviewed> --source winget --silent` | the manifest's SHA-256, checked by winget | winget itself (App Installer); other sources (Microsoft Store) |
| GitHub and Simple Suite apps | all (installing: Linux) | release lists from `api.github.com` | PackageKit `InstallFiles` (RPM, deb) or replacing the AppImage | GitHub's digest and the release's checksum list | no checksum, another package in the file, downgrades, removals; see [CUSTOM_GITHUB_APPLICATIONS.md](CUSTOM_GITHUB_APPLICATIONS.md) |
| Other sources (§9) | all (installing: Linux) | the publisher's electron-builder feed or signed JSON manifest, at an https address you enter | as for GitHub apps | the feed's SHA-512 (same server), or the manifest's signature by the key you entered | http, a bad signature, files not matching; see UPDATE_SECURITY.md |

All providers share the same path: the list says which sources were checked and which aren't yet → **Review** shows each source's plan (packages it brings or removes, new access, blocks) bound to a 15-minute token → **Update** runs one source at a time; a failure doesn't stop the others → a fresh check decides what was installed → Activity & History records it.

**Developer tools** (`src/main/devtools.ts`): tools discovery lists from cargo's own record (crates.io installs only), `pipx list` and `npm ls -g`.
- Latest versions: `cargo search --limit 1 -- <name>` (the first line, only for that exact crate), `pipx runpip <name> list --outdated --format=json` (pip's configured index), `npm outdated --global --json`.
- Updates run as you, one command each: `cargo install --version <reviewed> -- <name>`, `npm install --global -- <name>@<reviewed>`, and `pipx upgrade -- <name>` (pipx can't pin a version; the review says so).
- npm tools installed for everyone (a prefix outside your home folder) are listed but refused, as with removal.
- Their build and install scripts run as when you install them yourself, and the registry's checksum is the only check, so they will never be updated automatically.

Not built yet: winget (Windows), Snap, Sparkle appcasts, Tauri update manifests, automatic update policies.
