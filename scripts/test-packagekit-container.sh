#!/bin/sh
# Removes and updates packages through the sidecar and a real PackageKit, as an ordinary user who types an
# administrator password, inside throwaway Fedora and Debian containers. Never on the host: docs/TESTING.md.
#   scripts/test-packagekit-container.sh [fedora|debian]   (default: both)
# Each container gets a signed update (Fedora: tzdata, downgraded from the release repository; Debian: a package in a
# local repository signed with a throwaway key) and one from a local repository without signature checks, plus package
# files for sm-gh (installed: 2; offered: 1, 3 and 4), sm-two (installed: 1; offered: 2) and one that calls itself sudo 99.
set -eu
cd "$(dirname "$0")/.."
run() {  # image, setup commands, admin group, then packagekit-check.py's packages
  podman run --rm --network private -v "$PWD/py:/src/py:ro,z" -v "$PWD/scripts:/src/scripts:ro,z" "$1" sh -euc "
    $2
    mkdir -p /run/dbus && dbus-daemon --system --fork
    /usr/lib/polkit-1/polkitd --no-debug > /dev/null 2>&1 &
    sleep 1
    useradd -m -G $3 tester && echo 'tester:pw-for-the-test' | chpasswd 2> /dev/null
    setpriv --reuid=tester --regid=tester --init-groups env HOME=/home/tester python3 -I /src/scripts/packagekit-check.py pw-for-the-test $4 $5 $6 $7 $8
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
    for v in 1 2 3 4; do
      printf "Name: sm-gh\nVersion: $v\nRelease: 1\nSummary: test\nLicense: MIT\nBuildArch: noarch\n%%description\ntest\n%%files\n" > /b/g.spec
      rpmbuild -bb --define "_rpmdir /b/gh" /b/g.spec > /dev/null 2>&1
    done
    for v in 1 2; do
      printf "Name: sm-two\nVersion: $v\nRelease: 1\nSummary: test\nLicense: MIT\nBuildArch: noarch\n%%description\ntest\n%%files\n" > /b/t2.spec
      rpmbuild -bb --define "_rpmdir /b/gh" /b/t2.spec > /dev/null 2>&1
    done
    printf "Name: sudo\nVersion: 99\nRelease: 1\nSummary: not sudo\nLicense: MIT\nBuildArch: noarch\n%%description\ntest\n%%files\n" > /b/e.spec
    rpmbuild -bb --define "_rpmdir /b/gh" /b/e.spec > /dev/null 2>&1
    printf "Name: sm-new\nVersion: 1\nRelease: 1\nSummary: test\nLicense: MIT\nBuildArch: noarch\n%%description\ntest\n%%files\n" > /b/n.spec
    rpmbuild -bb --define "_rpmdir /b/gh" /b/n.spec > /dev/null 2>&1
    printf "Name: sm-needy\nVersion: 1\nRelease: 1\nSummary: test\nLicense: MIT\nBuildArch: noarch\nRequires: sm-unsigned >= 2\n%%description\ntest\n%%files\n" > /b/y.spec
    rpmbuild -bb --define "_rpmdir /b/gh" /b/y.spec > /dev/null 2>&1
    dnf install -y -q /b/gh/noarch/sm-gh-2-1.noarch.rpm /b/gh/noarch/sm-two-1-1.noarch.rpm > /dev/null 2>&1
    for n in a b; do
      printf "Name: sm-left-$n\nVersion: 1\nRelease: 1\nSummary: test\nLicense: MIT\nBuildArch: noarch\n%%description\ntest\n%%files\n" > /b/l.spec
      rpmbuild -bb --define "_rpmdir /b/left" /b/l.spec > /dev/null 2>&1
    done
    dnf install -y -q /b/left/noarch/sm-left-*.rpm > /dev/null 2>&1 && dnf mark dependency -y -q sm-left-a sm-left-b > /dev/null 2>&1
    mkdir -p /files && cp /b/gh/noarch/sm-gh-1-1.noarch.rpm /b/gh/noarch/sm-gh-3-1.noarch.rpm /b/gh/noarch/sm-gh-4-1.noarch.rpm /b/gh/noarch/sm-two-2-1.noarch.rpm /b/gh/noarch/sm-new-1-1.noarch.rpm /b/gh/noarch/sm-needy-1-1.noarch.rpm /files/ && cp /b/gh/noarch/sudo-99-1.noarch.rpm /files/evil.rpm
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
    mkdir -p /files
    for v in 1 2 3 4; do
      mkdir -p /b/gh$v/DEBIAN
      printf "Package: sm-gh\nVersion: $v\nArchitecture: all\nMaintainer: t <t@example.invalid>\nDescription: test\n" > /b/gh$v/DEBIAN/control
      dpkg-deb -b /b/gh$v /files/sm-gh-$v.deb > /dev/null
    done
    for v in 1 2; do
      mkdir -p /b/two$v/DEBIAN
      printf "Package: sm-two\nVersion: $v\nArchitecture: all\nMaintainer: t <t@example.invalid>\nDescription: test\n" > /b/two$v/DEBIAN/control
      dpkg-deb -b /b/two$v /files/sm-two-$v.deb > /dev/null
    done
    mkdir -p /b/evil/DEBIAN
    printf "Package: sudo\nVersion: 99\nArchitecture: all\nMaintainer: t <t@example.invalid>\nDescription: not sudo\n" > /b/evil/DEBIAN/control
    dpkg-deb -b /b/evil /files/evil.deb > /dev/null
    mkdir -p /b/new/DEBIAN /b/needy/DEBIAN
    printf "Package: sm-new\nVersion: 1\nArchitecture: all\nMaintainer: t <t@example.invalid>\nDescription: test\n" > /b/new/DEBIAN/control
    printf "Package: sm-needy\nVersion: 1\nArchitecture: all\nDepends: sm-unsigned (>= 2)\nMaintainer: t <t@example.invalid>\nDescription: test\n" > /b/needy/DEBIAN/control
    dpkg-deb -b /b/new /files/sm-new-1.deb > /dev/null && dpkg-deb -b /b/needy /files/sm-needy-1.deb > /dev/null
    for n in a b; do
      mkdir -p /b/left-$n/DEBIAN
      printf "Package: sm-left-$n\nVersion: 1\nArchitecture: all\nMaintainer: t <t@example.invalid>\nDescription: test\n" > /b/left-$n/DEBIAN/control
      dpkg-deb -b /b/left-$n /b/sm-left-$n.deb > /dev/null
    done
    dpkg -i /b/sm-left-a.deb /b/sm-left-b.deb > /dev/null && apt-mark auto sm-left-a sm-left-b > /dev/null
    dpkg -i /signed/sm-signed_1_all.deb /unsigned/sm-unsigned_1_all.deb /files/sm-gh-2.deb /files/sm-two-1.deb > /dev/null && rm /files/sm-gh-2.deb /files/sm-two-1.deb
    apt-get update -qq 2> /dev/null' \
    sudo bash perl login sm-signed sm-unsigned
fi
