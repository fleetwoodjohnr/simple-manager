# Custom GitHub applications

Apps whose updates come from a GitHub project's releases (spec §8). Code: `src/main/github.ts`, `native/src/main.rs` (`github`, `verify`), `py/packagekit.py` (`plan_file`, `install_file`), `src/renderer/pages/GithubApps.tsx`.

## Adding one

**Updates → GitHub apps…**

| Field | What it does |
|---|---|
| GitHub project | `https://github.com/owner/name`, any page in it, or `owner/name` |
| Installed app it updates | One of the installed apps a release file can replace; apps whose own metadata names the project are listed first |
| Installed version | Only for apps that don't say which version they are (an AppImage named without one); compared with release tags in version order |
| Releases | Stable releases, or beta (pre-release) releases too. Drafts are never used |
| Only use files matching | A file-name pattern (`*`, `?`) for projects with unusual names; without one the format the app is installed as is kept |

Before adding, the dialog shows the latest usable release, the file, why it was chosen (processor, format, emulation), and what the download will be checked against. Settings are kept in `github-apps.json` in Simple Manager's data folder, written only through these checks.

## What can be updated

| Installed as | Update | Asks for a password |
|---|---|---|
| RPM installed from a downloaded file (`@commandline`) | PackageKit installs the release's RPM | yes, every time |
| deb | PackageKit installs the release's deb (if a repository also provides the package, apt may update it too) | yes, every time |
| AppImage | the new file next to the old one, under the release's file name; the old one to the Trash | no |
| Windows or macOS app | listed only (experimental): get it from the release page | — |
| RPM from a repository, Flatpak, Snap, Homebrew | not offered: those update themselves | — |
| Simple Manager | not offered: it updates itself with its own signed release information | — |

## Simple Suite apps

Checked without adding them, on the stable channel: Simple Cell, Docs, Viz, CAD, Setup, Budget, Vault and Pod (`SUITE` in `src/main/github.ts`). An installed app counts only when its package name is the expected one and its own metadata names the same repository; nothing is matched by display name.

## Checks

1. Release lists are read from `api.github.com` without cookies or tokens (60 requests an hour; answers kept 10 minutes; an `ETag` check when they expire).
2. The file: Simple Setup's `pick_asset` for this operating system, processor and format; source archives, checksum lists, signatures, update metadata and blockmaps are never chosen. Links must be on `github.com`.
3. The checksum: GitHub's digest and the release's checksum list (`SHA256SUMS`, `<file>.sha256`, `checksums.txt`) must agree when both exist (`verified_sha`); one of them is required.
4. The download goes to `downloads/` in Simple Manager's data folder (owner-only), is hashed while it arrives and deleted if it doesn't match, and is hashed again right before installing.
5. Packages: PackageKit simulates the install first. Refused: a file holding any other package than the installed one, anything that isn't an update of it (including a different architecture), downgrades, removals, and dependencies from repositories without signature checks. The real install runs only if a fresh simulation equals the reviewed one.
6. Afterwards a fresh app scan decides whether the update is installed.

## Not yet

Private repositories (needs a token you give, kept with the system's secret storage), installing on Windows and macOS, update frequency and automatic updates (M4, later parts).
