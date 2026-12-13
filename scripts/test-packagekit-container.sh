#!/bin/sh
# Removes packages through the sidecar and a real PackageKit, as an ordinary user who types an administrator password,
# inside throwaway Fedora and Debian containers. Never on the host: docs/TESTING.md.
#   scripts/test-packagekit-container.sh [fedora|debian]   (default: both)
set -eu
cd "$(dirname "$0")/.."
run() {  # image, install command, admin group, then packagekit-check.py's three packages
  podman run --rm --network private -v "$PWD/py:/src/py:ro,Z" -v "$PWD/scripts/packagekit-check.py:/src/check.py:ro,Z" "$1" sh -euc "
    $2
    mkdir -p /run/dbus && dbus-daemon --system --fork
    /usr/lib/polkit-1/polkitd --no-debug > /dev/null 2>&1 &
    sleep 1
    useradd -m -G $3 tester && echo 'tester:pw-for-the-test' | chpasswd 2> /dev/null
    setpriv --reuid=tester --regid=tester --init-groups env HOME=/home/tester python3 -I /src/check.py pw-for-the-test $4 $5 $6
  "
}
which=${1:-all}
if [ "$which" = all ] || [ "$which" = fedora ]; then
  echo "== Fedora 45 (dnf5 backend)"
  run registry.fedoraproject.org/fedora:45 'dnf install -y -q PackageKit polkit dbus-daemon python3-gobject-base util-linux passwd cowsay > /dev/null 2>&1' wheel dnf5 perl-Text-Tabs+Wrap sudo
fi
if [ "$which" = all ] || [ "$which" = debian ]; then
  echo "== Debian 13 (apt backend)"
  run docker.io/library/debian:13 'export DEBIAN_FRONTEND=noninteractive; apt-get update -qq && apt-get install -y -qq packagekit polkitd pkexec dbus python3-gi passwd util-linux cowsay > /dev/null 2>&1' sudo bash perl login
fi
