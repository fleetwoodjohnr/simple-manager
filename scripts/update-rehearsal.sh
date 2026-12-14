#!/bin/sh
# Runs the whole self-update path against a packaged build: refusal without trusted release information, then a good
# and a tampered signed release. The packaged copy built here also trusts a throwaway key (never committed); the real
# key stays offline. Linux, needs xvfb-run.   scripts/update-rehearsal.sh
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d "${TMPDIR:-/tmp}/sm-rehearsal.XXXXXX")
cp src/main/update-keys.ts "$work/update-keys.ts"
restore() {
  cp "$work/update-keys.ts" src/main/update-keys.ts
  rm -rf "$work"
  # Leave no package that trusts the throwaway key behind, also when a test failed.
  npm run build > /dev/null
  npx electron-builder --linux dir --publish never > /dev/null
}
trap restore EXIT
node scripts/release-meta.ts keygen "$work/key" > /dev/null
node -e '
const fs = require("node:fs"); const f = "src/main/update-keys.ts"
fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("export const RELEASE_KEYS = [\n", "export const RELEASE_KEYS = [\n  `" + fs.readFileSync(process.argv[1], "utf8").trim() + "`,\n"))
' "$work/key/release.pub"
npm run build > /dev/null
npx electron-builder --linux dir --publish never > /dev/null
cp "$work/update-keys.ts" src/main/update-keys.ts
SM_REHEARSAL_KEY="$work/key/release.key" SM_PACKAGED="$PWD/release/linux-unpacked/simple-manager" xvfb-run -a npx playwright test tests/e2e/update.spec.ts
echo "Rehearsal passed; release/linux-unpacked is now rebuilt with the real key only."
