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
| RPM that dnf says came from a downloaded file (`@commandline`), offered by no repository | PackageKit installs the release's RPM | yes, every time |
| deb offered by no repository (`apt-cache policy` lists only what is installed) | PackageKit installs the release's deb | yes, every time |
| AppImage | the new file next to the old one, under the release's file name (never over a different file already there); the old one to the Trash; Simple Manager keeps following it under the new name | no |
| Windows or macOS app | listed only (experimental): get it from the release page | — |
| RPM or deb that a repository also offers, an RPM whose origin dnf can't tell, Flatpak, Snap, Homebrew | not offered: its own package manager keeps it up to date (or that can't be confirmed) | — |
| Simple Manager | not offered: it updates itself with its own signed release information | — |

## Simple Suite apps

Checked without adding them, on the stable channel: Simple Cell, Docs, Viz, CAD, Setup, Budget, Vault and Pod (`SUITE` in `src/main/github.ts`). An installed app counts only when its package name is the expected one and its own metadata names the same repository; nothing is matched by display name.

## Checks

1. When another file in the release fits just as well (two apps in one release, say), the dialog names it. Adding the app then needs a file pattern, or your confirmation that the chosen file is right.
1. Release lists are read from `api.github.com` without cookies or a token (60 requests an hour; answers kept 10 minutes, and *Check again* asks again). For a project GitHub reports as not found, your token is used if you saved one (see Private projects).
2. The file: Simple Setup's `pick_asset` for this operating system, processor and format; source archives, checksum lists, signatures, update metadata and blockmaps are never chosen. Links must be on `github.com`.
3. The checksum: GitHub's digest and the release's checksum list (`SHA256SUMS`, `<file>.sha256`, `checksums.txt`) must agree when both exist (`verified_sha`); one of them is required.
4. The download goes to `downloads/` in Simple Manager's data folder (owner-only), is hashed while it arrives and deleted if it doesn't match, and is hashed again right before installing.
5. Packages: PackageKit simulates the install first. Refused: a file holding any other package than the installed one, anything that isn't an update of it (including a different architecture), downgrades, removals, and dependencies from repositories without signature checks. The real install runs only if a fresh simulation equals the reviewed one.
6. An update counts as installed only with proof: PackageKit's installed version afterwards, or the AppImage's checksum in its place. The checked download is then deleted, and a fresh check of the release list follows.

## Private projects

Under **GitHub apps → Private projects**, save a GitHub token that can read the project's contents. A fine-grained token limited to that repository, with read-only *Contents*, is enough.

- It is kept in your system's keyring (GNOME Keyring, KWallet, Windows' DPAPI, macOS Keychain). Without one, Simple Manager doesn't keep it rather than store it as plain text.
- It goes only to `api.github.com`, and only for projects GitHub doesn't show without it. Public projects are always read without it.
- Files are fetched through GitHub's API. Its redirect to a short-lived download link is followed without the token.
- It is never shown again, written to the history, or passed to other programs. *Remove token* deletes it.

## Not yet

- Signatures for projects you add: their downloads are trusted on GitHub's digest and the release's checksum list. Only the Simple Suite projects that sign their releases (Simple Vault, Simple Budget, SimpleCAD, Simple Pod, Simple Files, Simple ID, Simple Mail) are checked against signing keys, pinned in Simple Manager (see UPDATE_SECURITY.md).
- Coordinating with an app's own updater: nothing stops an app from updating itself at the same moment (PackageKit's lock keeps package installs one at a time).
- Recognizing Simple Suite apps on Windows and macOS (only RPMs, debs and AppImages on Linux), and installing release files there.
- Update frequency and automatic updates (M4, later parts).
