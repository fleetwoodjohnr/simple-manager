#!/bin/sh
# Removes and updates packages through the sidecar and a real PackageKit, as an ordinary user who types an
# administrator password, inside throwaway Fedora and Debian containers. Never on the host: docs/TESTING.md.
#   scripts/test-packagekit-container.sh [fedora|debian]   (default: both)
# Each container gets a signed update (Fedora: tzdata, downgraded from the release repository; Debian: a package in a
# local repository signed with a throwaway key) and one from a local repository without signature checks.
set -eu
cd "$(dirname "$0")/.."
run() {  # image, setup commands, admin group, then packagekit-check.py's packages
  podman run --rm --network private -v "$PWD/py:/src/py:ro,Z" -v "$PWD/scripts/packagekit-check.py:/src/check.py:ro,Z" "$1" sh -euc "
    $2
    mkdir -p /run/dbus && dbus-daemon --system --fork
    /usr/lib/polkit-1/polkitd --no-debug > /dev/null 2>&1 &
    sleep 1
    useradd -m -G $3 tester && echo 'tester:pw-for-the-test' | chpasswd 2> /dev/null
    setpriv --reuid=tester --regid=tester --init-groups env HOME=/home/tester python3 -I /src/check.py pw-for-the-test $4 $5 $6 $7 $8
  "
}
which=${1:-all}
if [ "$which" = all ] || [ "$which" = fedora ]; then
  echo "== Fedora 45 (dnf5 backend)"
  run registry.fedoraproject.org/fedora:45 '
    dnf install -y -q PackageKit polkit dbus-daemon python3-gobject-base util-linux passwd cowsay rpm-build createrepo_c > /dev/null 2>&1
    dnf downgrade -y -q --repo fedora tzdata > /dev/null 2>&1
    mkdir -p /unsigned /b
    for v in 1 2; do
      printf "Name: sm-unsigned\nVersion: $v\nRelease: 1\nSummary: test\nLicense: MIT\nBuildArch: noarch\n%%description\ntest\n%%files\n" > /b/t.spec
      rpmbuild -bb --define "_rpmdir /unsigned" /b/t.spec > /dev/null 2>&1
    done
    createrepo_c -q /unsigned
    printf "[smtest]\nname=smtest\nbaseurl=file:///unsigned\ngpgcheck=0\nrepo_gpgcheck=0\n" > /etc/yum.repos.d/smtest.repo
    dnf install -y -q /unsigned/noarch/sm-unsigned-1-1.noarch.rpm > /dev/null 2>&1' \
    wheel dnf5 perl-Text-Tabs+Wrap sudo tzdata sm-unsigned
fi
if [ "$which" = all ] || [ "$which" = debian ]; then
  echo "== Debian 13 (apt backend)"
  run docker.io/library/debian:13 '
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq && apt-get install -y -qq packagekit polkitd pkexec dbus python3-gi passwd util-linux cowsay dpkg-dev apt-utils gpg > /dev/null 2>&1
    for n in signed unsigned; do
      mkdir -p /$n
      for v in 1 2; do
        mkdir -p /b/$n$v/DEBIAN
        printf "Package: sm-$n\nVersion: $v\nArchitecture: all\nMaintainer: t <t@example.invalid>\nDescription: test\n" > /b/$n$v/DEBIAN/control
        dpkg-deb -b /b/$n$v /$n/sm-${n}_${v}_all.deb > /dev/null
      done
      (cd /$n && dpkg-scanpackages . /dev/null > Packages 2> /dev/null)
    done
    g="gpg --batch --quiet --pinentry-mode loopback --passphrase="
    $g --quick-gen-key sm-test ed25519 sign never 2> /dev/null
    (cd /signed && apt-ftparchive release . > Release && $g --clearsign -o InRelease Release)
    gpg --export > /usr/share/keyrings/sm-test.gpg
    echo "deb [signed-by=/usr/share/keyrings/sm-test.gpg] file:/signed ./" > /etc/apt/sources.list.d/sm-signed.list
    echo "deb [trusted=yes] file:/unsigned ./" > /etc/apt/sources.list.d/sm-unsigned.list
    dpkg -i /signed/sm-signed_1_all.deb /unsigned/sm-unsigned_1_all.deb > /dev/null
    apt-get update -qq 2> /dev/null' \
    sudo bash perl login sm-signed sm-unsigned
fi
