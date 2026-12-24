# Update security

This page covers how Simple Manager updates itself (spec §33), and then how it updates other apps.

## The chain of trust

1. **Build.** CI builds every installer from the tagged commit. It publishes nothing: the release job creates a *draft* with the installers, `latest*.yml`, an SBOM and GitHub build-provenance attestations for every file.
2. **Sign, offline.** On the maintainer's computer, `scripts/sign-release.sh` does the following:
   - Downloads the draft.
   - Checks each file's attestation. Each one must have been built by `.github/workflows/ci.yml` in this repository from this tag.
   - Writes `release-meta.json` (app, version, channel, date, and the SHA-256 and size of every file) and `SHA256SUMS`.
   - Signs `release-meta.json` with an Ed25519 key that never leaves that computer (`~/.config/simple-manager-release/release.key`). The key is not in CI and not in any repository.
   - Publishes the release.
3. **Verify, in the app.** For every update (`src/main/updater.ts`):
   - electron-updater finds the newest release for the channel. Nothing is downloaded yet.
   - The app downloads `release-meta.json` and its `.sig` (at most 1 MB). The signature must verify against a key built into the app (`src/main/update-keys.ts`).
   - The signed file must be for `simple-manager`, name exactly the offered version, and that version must be newer than the running one (no downgrades). It must also be on an accepted channel.
   - Only then is the installer downloaded. electron-updater checks it against the `latest*.yml` sha512. The app then checks the installer's SHA-256 and size against the signed entry for its file name. On a mismatch the file is deleted and nothing is installed.
   - The update installs only after this verification. AppImage and Windows: when the user chooses *Restart now* or quits; electron-updater's own install-on-quit is turned off. rpm and deb: right after verification, through PackageKit as any package file is (point 4 below: it must update `simple-manager` itself, remove nothing and downgrade nothing; polkit asks for the administrator password), then *Restart now* or *Later*. electron-updater's own path for these (dnf or dpkg through `pkexec bash` at quit) isn't used.
   - Refusals and verified downloads are recorded in Activity & History.

## Why `latest*.yml` is not enough

electron-updater's sha512 comes from the same release as the download. Anyone who can change the release (a stolen GitHub token, a compromised CI run) can change both. The signed release information needs the offline key as well, so the attacker would also have to compromise the maintainer's computer. This follows the spec's rule that a checksum from the same, possibly compromised, source does not establish trust.

## Choices and limits

- **Platform signatures.** There are no code-signing certificates. Windows builds are unsigned and macOS builds are ad-hoc signed. Integrity rests on the release key, not on Authenticode or notarization.
- **macOS** only applies automatic updates to Developer ID-signed apps, so the app opens the release page instead of installing.
- **Channels.** Releases before 1.0, and tags like `v1.1.0-rc.1`, are betas: they are published as GitHub pre-releases and signed with `channel: beta`. Until 1.0 every copy accepts betas. From 1.0, the Stable channel ignores them.
- **No expiry.** Signed information does not expire. Replaying an old signed release can't downgrade anyone, because the offered version must be newer than the running one. A *freeze* attack (hiding newer releases) needs a timestamped feed to defend against; that is out of scope until there is one to sign.
- **Key rotation.** Add the new public key to `update-keys.ts` and release with the old key. Then sign with the new key, and remove the old key a release later. A lost key means users must reinstall by hand from a release page they trust.
- **Testing.** CI tests the refusal paths against the packaged app: missing information, and information signed by an untrusted key. The positive path and the tampered-download path need a trusted key, so `scripts/update-rehearsal.sh` runs them locally before each release. It builds a copy that also trusts a throwaway key and never commits it. After each release, the previous published AppImage updates itself to the new one from GitHub, with the real key (`tests/e2e/real-update.spec.ts`). That first passed from 0.1.0 to 0.2.0.

## Updating other apps (0.4.0)

Simple Manager updates an app only through the source that installed it, and trusts that source's own signatures:

- **System packages** (Linux): PackageKit, with its only-trusted flag. Because that flag still accepts repositories configured without signature checks (`gpgcheck=0`, `[trusted=yes]`), Simple Manager checks each repository itself and fails closed: an update is allowed only when dnf5's effective settings (`dnf5 --dump-repo-config`, which covers every repository folder and drop-in) say package signatures are checked, or, with apt, when the package's source isn't marked trusted and no insecure option is set. A repository it can't find is refused too. The plan is PackageKit's own simulation, shown before anything changes, and re-checked right before the update.
- **Flatpak**: Flatpak verifies its remotes' GPG signatures; remotes with signature checks turned off (`no-gpg-verify`) are refused. The review reads the exact commit offered and compares its sandbox permissions with the installed version's; new access is listed, and the update installs that commit (`flatpak update --commit=`) and is checked afterwards, so a newer one published in the meantime isn't taken unreviewed.
- **Homebrew** (experimental): Homebrew's own checksums.
- **winget** (experimental): winget checks each installer against the SHA-256 in its community manifest. Only the `winget` source is used, and only the reviewed version. winget accepts the package's license agreement for you, and says so in the review; any administrator prompt the installer raises still appears.

Nothing is matched by name: each update comes from the package manager that owns the app.

### GitHub and Simple Suite apps

Apps you add from a GitHub project, and the Simple Suite's own apps (recognized only when the installed package itself names the project), are checked against the project's releases. Simple Manager verifies these itself:

1. The release list is read without cookies or a token. For private projects, your saved token is used with `api.github.com` only (see CUSTOM_GITHUB_APPLICATIONS.md). The file is chosen by Simple Setup's rules for this system, processor and install format; source archives and update metadata are never chosen.
2. **Simple Suite projects that sign their releases** (Simple Vault, Simple Budget, SimpleCAD, Simple Pod, Simple Files, Simple ID, Simple Mail): the release's checksum list must carry a valid signature by the project's key, pinned in Simple Manager (`src/main/signatures.ts`, copied from each project's repository; never fetched). The file's name must appear in that signed list, its hash must match it (and GitHub's digest, when there is one), and the signed file name must carry the release's version: the tag isn't signed, so an old signed release re-tagged as newer is refused. No signature, a bad one, or any mismatch: the release isn't used. There is no fallback to GitHub's digest. Formats: minisign with its trusted comment (Vault, Budget; either of Vault's two keys), a raw Ed25519 signature (SimpleCAD), OpenSSH's SSHSIG with namespace `simple-pod-release` (Pod).
3. **Other projects**: the download must match GitHub's published digest, and the release's checksum list when there is one (they must agree). A file that doesn't match is deleted. Projects that publish no checksum can't be installed from here. Simple Cell, Docs, Viz and Setup publish no signatures, so they are in this group.
4. RPM and deb files go to PackageKit, which asks for an administrator password every time. Simple Manager first simulates the install and refuses it unless it updates the installed package of the same name, removes nothing and downgrades nothing.
5. AppImages replace the old file, which goes to the Trash.

Trusting a GitHub project is your choice: its packages' install scripts run as administrator, as with any package.

### Automatic updates (spec §10)

Off unless you turn them on (Settings → Automatic app updates). An automatic run plans each update exactly as a reviewed one is planned, and installs it only when nothing in that plan needs you: no new access (Flatpak), no password, nothing blocked. On top of that, only these sources may install by themselves: Flatpaks installed just for you, and release files signed by their publisher's key (pinned Simple Suite keys, or the key you entered for a signed manifest). Never by themselves: a new major version (or versions that can't be compared), system packages, system-wide Flatpaks, files checked only against a published checksum, developer tools, anything you skipped or keep for yourself. Nothing is closed or restarted; apps that are open use the new version after they restart. Runs and their results are recorded in Activity & History.

### Other update sources (spec §9)

An installed app and its publisher's own feed, declared under Updates → *Other sources*. A source is data only: an address, a kind, a public key and a file pattern. Nothing from a feed is ever run, and a source can't say how to install: that follows how the app is installed, with exactly the GitHub rules above (an AppImage is replaced only by the same app; a package is updated only as the same package, installed from a file and offered by no repository; PackageKit asks for the password).

- **electron-builder feeds** (`latest-linux.yml`): read over https (also after redirects), at most 1 MB, with js-yaml's `load` (plain data; no tags that build code). Each file's SHA-512 comes from the feed, and the download must match it. That checksum comes from the same server as the file, so it is as trustworthy as that server; the review says so.
- **Signed manifests**: a JSON manifest `{version, files: [{url, sha256, size?}], notes?, page?}` with a detached signature next to it (`.minisig` for a minisign key, `.sig` for a raw Ed25519 key) by the key you entered. A signature that doesn't verify: the manifest isn't used. The version is inside what is signed, so an old manifest replayed offers only an old version, which is never offered as an update.
- **Only a page**: Simple Manager doesn't check it; Updates lists the app under *Check these yourself* with a link.
- Every file address is https; file names are plain (no paths); downloads are no bigger than the feed says.
- Not supported: custom install commands, Sparkle appcasts (XML; mostly macOS disk images, which can't be installed from here), Tauri `latest.json` (signed over the whole file: minisign's BLAKE2b prehash, which Electron lacks and which is too slow written out for large files).
