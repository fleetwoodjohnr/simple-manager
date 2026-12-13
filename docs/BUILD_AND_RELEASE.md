# Build and release

## Local builds

```sh
npm ci && npm run build:native && npm run build   # build:native needs Rust (rustup) and the musl target on Linux
npx electron-builder --linux            # AppImage, deb, rpm → release/
npx electron-builder --linux dir        # unpacked only (fast; what the packaged tests use)
```

deb and rpm builds use fpm's bundled Ruby, which needs `libcrypt.so.1` (`sudo dnf install libxcrypt-compat` on Fedora). CI builds them anyway. Windows and macOS installers are built in CI.

`npm run build:native` builds `sm-native` (`native/`, Rust) into `native/dist/<arch>/`, where packaging picks it up; `node scripts/build-native.ts x64 arm64` builds both architectures (Windows and macOS can cross-build; Linux builds are static musl binaries, so one runs on every distribution). `scripts/audit-native.sh` checks its locked dependencies against RustSec (needs `cargo install cargo-audit`).

`npm audit` reports issues in electron-builder's own build tooling (devDependencies, not shipped). CI gates on `npm audit --omit=dev --audit-level=high`, which covers what is inside the app.

## Releasing

1. Update `version` in `package.json` and add a `## <version>` section to `CHANGELOG.md`. Commit.
2. Run `scripts/update-rehearsal.sh`.
3. `git tag v<version> && git push origin main v<version>`.
4. CI builds, tests and installs everything, then creates a **draft** release with the installers, `latest*.yml`, the SBOM and provenance attestations. `scripts/release.ts verify` checks that every expected file is there and that each update feed names only files in the release.
5. On the computer with the release key: `scripts/sign-release.sh v<version>`. It verifies every file's provenance (built by this repository's CI from this tag), writes and signs `release-meta.json`, uploads it with `SHA256SUMS`, and publishes. 0.x and `-suffix` versions become pre-releases.

To rebuild a release, re-run the tag's own workflow run (*Re-run all jobs*). A manual *Run workflow* with a tag builds from the right commit, but its provenance names the branch, not the tag, so `sign-release.sh` refuses it.

6. Download the previous release's AppImage and run the real update test against the new release ([TESTING.md](TESTING.md)). If it fails, copies of the previous version can't update themselves: fix it and say so in the release notes.

Until step 5, the draft is invisible to users and the updater. Copies of the app refuse a release that lacks `release-meta.json`.

## The release key

- Ed25519, created once with `node scripts/release-meta.ts keygen ~/.config/simple-manager-release`. That writes `release.key` (mode 0600, never overwritten) and `release.pub`.
- The private key lives only on the maintainer's computer. It is never in CI, a secret store or any repository. Back it up offline; losing it means users must reinstall by hand to trust a new key.
- `src/main/update-keys.ts` holds the public key(s) the app trusts. Rotation: [UPDATE_SECURITY.md](UPDATE_SECURITY.md).

## Artifact names

| Platform | Files |
|---|---|
| Linux x64 | `Simple-Manager-<v>.AppImage`, `simple-manager_<v>_amd64.deb`, `simple-manager-<v>.x86_64.rpm`, `latest-linux.yml` |
| Linux ARM64 | `Simple-Manager-<v>-arm64.AppImage`, `simple-manager_<v>_arm64.deb`, `simple-manager-<v>.aarch64.rpm`, `latest-linux-arm64.yml` |
| Windows (x64 + ARM64 in one) | `Simple-Manager-Setup-<v>.exe`, `latest.yml` |
| macOS | `Simple-Manager-<v>.dmg`, `Simple-Manager-<v>-arm64.dmg`, `Simple-Manager-<v>-mac.zip`, `Simple-Manager-<v>-arm64-mac.zip`, `latest-mac.yml` |
| All | `simple-manager-sbom.cdx.json`, `*.blockmap`; after signing `release-meta.json`, `release-meta.json.sig`, `SHA256SUMS` |
