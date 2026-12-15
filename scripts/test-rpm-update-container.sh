#!/bin/sh
# An installed rpm of Simple Manager updating itself (tests/e2e/rpm-update.spec.ts), in a throwaway Fedora container,
# never on the host: both rpms are built there from a packaged build that also trusts a throwaway key (never
# committed; the release key stays offline), the older one is installed with dnf, and the app updates itself through
# PackageKit as an ordinary user (a polkit rule stands in for the administrator password).
#   scripts/test-rpm-update-container.sh
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d "${TMPDIR:-/tmp}/sm-rpm-update.XXXXXX")
cp src/main/update-keys.ts "$work/update-keys.ts"
restore() {
  cp "$work/update-keys.ts" src/main/update-keys.ts
  npm run build > /dev/null # out/ trusts the real key only again
  rm -rf "$work"
}
trap restore EXIT
node scripts/release-meta.ts keygen "$work/key" > /dev/null
node -e '
const fs = require("node:fs"); const f = "src/main/update-keys.ts"
fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("export const RELEASE_KEYS = [\n", "export const RELEASE_KEYS = [\n  `" + fs.readFileSync(process.argv[1], "utf8").trim() + "`,\n"))
' "$work/key/release.pub"
npm run build > /dev/null
npx electron-builder --linux dir --publish never -c.directories.output="$work/build" > /dev/null
cp "$work/update-keys.ts" src/main/update-keys.ts
podman run --rm --shm-size=1g -v "$PWD:/src:ro,z" -v "$work:/work:z" registry.fedoraproject.org/fedora:45 sh -euc '
  quiet() { "$@" > /tmp/step.log 2>&1 || { tail -25 /tmp/step.log; exit 1; }; }
  quiet dnf install -y nodejs rpm-build libxcrypt-compat PackageKit polkit dbus-daemon xorg-x11-server-Xvfb xorg-x11-xauth util-linux passwd
  cd /src
  # electron-builder writes only its output folders (and its own cache, in this container)
  quiet npx electron-builder --linux rpm --publish never --prepackaged /work/build/linux-unpacked -c.directories.output=/work/a
  quiet npx electron-builder --linux rpm --publish never --prepackaged /work/build/linux-unpacked -c.directories.output=/work/b -c.extraMetadata.version=99.0.0
  mkdir /feed && cp /work/b/*.rpm /feed/ && cp /work/key/release.key /tmp/release.key
  quiet dnf install -y /work/a/*.rpm
  echo "installed: $(rpm -q simple-manager)"
  grep -qx "MimeType=application/x-rpm;application/vnd.debian.binary-package;application/vnd.appimage;application/x-iso9660-appimage;" /usr/share/applications/simple-manager.desktop \
    || { echo "FAIL the desktop file does not offer Open With:"; cat /usr/share/applications/simple-manager.desktop; exit 1; }
  gio mime application/x-rpm | grep -q simple-manager.desktop \
    || { echo "FAIL GIO does not list Simple Manager for .rpm files:"; gio mime application/x-rpm; exit 1; }
  echo "open with: the desktop file lists the package types, and GIO offers it for .rpm"
  ext=/usr/share/gnome-shell/extensions/simple-manager@fleetwoodjohnr.github.io
  # every file of packaging/gnome-extension, at the same place under the extension folder, and nothing else
  (cd /src/packaging/gnome-extension && find . -type f | sed "s#^\./#$ext/#" | sort) > /tmp/want
  rpm -ql simple-manager | grep "^$ext/" | while IFS= read -r f; do if [ -f "$f" ]; then echo "$f"; fi; done | sort > /tmp/have
  diff /tmp/want /tmp/have || { echo "FAIL the GNOME extension in the rpm differs from packaging/gnome-extension"; exit 1; }
  echo "gnome extension: in the rpm"
  mkdir -p /etc/polkit-1/rules.d
  echo "polkit.addRule(function(a, s) { if (a.id == \"org.freedesktop.packagekit.package-install-untrusted\" && s.user == \"tester\") return polkit.Result.YES; });" > /etc/polkit-1/rules.d/10-test.rules
  mkdir -p /run/dbus && dbus-daemon --system --fork
  /usr/lib/polkit-1/polkitd --no-debug > /dev/null 2>&1 &
  sleep 1
  useradd -m tester && chown tester /tmp/release.key
  setpriv --reuid=tester --regid=tester --init-groups env HOME=/home/tester PATH=/usr/bin:/bin SM_PACKAGED="/opt/Simple Manager/simple-manager" \
    SM_RPM_FEED=/feed SM_REHEARSAL_KEY=/tmp/release.key xvfb-run -a npx playwright test tests/e2e/rpm-update.spec.ts --output /tmp/pw-out
  echo "after: $(rpm -q simple-manager)"
'
