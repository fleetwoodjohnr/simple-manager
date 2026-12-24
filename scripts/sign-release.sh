#!/bin/sh
# Signs and publishes a release that CI drafted, on the computer that holds the release key (never CI).
#   scripts/sign-release.sh v0.1.0
# Checks: the draft exists; every file was built by this repository's CI workflow from this tag (GitHub build
# provenance); the key matches the one built into the app. Then writes release-meta.json + SHA256SUMS, signs the
# release information, uploads it and publishes (0.x and -prerelease tags as pre-releases).
# Keys: $SIMPLE_MANAGER_RELEASE_KEYS or ~/.config/simple-manager-release (release.key, release.pub). Needs gh, node 24.
set -eu
cd "$(dirname "$0")/.."
tag=$1
repo=fleetwoodjohnr/simple-manager
keys=${SIMPLE_MANAGER_RELEASE_KEYS:-$HOME/.config/simple-manager-release}
[ -f "$keys/release.key" ] || { echo "no release key in $keys" >&2; exit 1; }
node -e '
const fs = require("node:fs")
const pub = fs.readFileSync(process.argv[1], "utf8").trim()
if (!fs.readFileSync("src/main/update-keys.ts", "utf8").includes(pub)) { console.error("the key in " + process.argv[1] + " is not built into the app"); process.exit(1) }
' "$keys/release.pub"
[ "$(gh release view "$tag" --repo "$repo" --json isDraft -q .isDraft)" = true ] || { echo "$tag is not a draft release" >&2; exit 1; }
work=$(mktemp -d "${TMPDIR:-/var/tmp}/simple-manager-sign.XXXXXX")
trap 'rm -rf "$work"' EXIT
# Over 1 GB: four files at a time, each tried up to five times (GitHub drops a connection now and then). A file cut short
# is fetched anew, and the provenance check below refuses anything that isn't the file CI built.
gh release view "$tag" --repo "$repo" --json assets -q '.assets[].name' | xargs -P 4 -I '{}' sh -c '
  for _ in 1 2 3 4 5; do gh release download "$1" --repo "$2" --dir "$3" --clobber --pattern "$4" && exit 0; sleep 5; done
  echo "could not download $4" >&2; exit 1' sh "$tag" "$repo" "$work" '{}'
[ "$(ls "$work" | wc -l)" = "$(gh release view "$tag" --repo "$repo" --json assets -q '.assets | length')" ] || { echo "some files are missing" >&2; exit 1; }
rm -f "$work/release-meta.json" "$work/release-meta.json.sig" "$work/SHA256SUMS"
for f in "$work"/*; do
  gh attestation verify "$f" --repo "$repo" --signer-workflow "$repo/.github/workflows/ci.yml" --source-ref "refs/tags/$tag" > /dev/null
done
echo "Provenance verified for $(ls "$work" | wc -l) files."
node scripts/release-meta.ts build "$work" "$tag"
node scripts/release-meta.ts sign "$work/release-meta.json" "$keys/release.key"
gh release upload "$tag" --repo "$repo" --clobber "$work/release-meta.json" "$work/release-meta.json.sig" "$work/SHA256SUMS"
case "${tag#v}" in
  0.* | *-*) gh release edit "$tag" --repo "$repo" --draft=false --prerelease ;;
  *) gh release edit "$tag" --repo "$repo" --draft=false --latest ;;
esac
echo "Published https://github.com/$repo/releases/tag/$tag"
