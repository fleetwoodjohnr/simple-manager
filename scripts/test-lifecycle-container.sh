#!/bin/sh
# Install, upgrade, repair and uninstall the rpm or deb in a throwaway container, as root (never on this computer):
#   scripts/test-lifecycle-container.sh fedora:45 old.rpm new.rpm
#   scripts/test-lifecycle-container.sh debian:13 old.deb new.deb
# Checks: the upgrade replaces the old version and its helper; a deleted helper comes back with a reinstall, root-owned;
# uninstalling removes the app, helper, policy and service, and leaves a user's settings and desktop data alone.
set -eu
image=$1 old=$(realpath "$2") new=$(realpath "$3")
case "$old" in *.rpm) kind=rpm ;; *.deb) kind=deb ;; *) echo "old.rpm or old.deb" >&2; exit 2 ;; esac
podman run --rm -e kind=$kind -v "$old:/pkg/old.$kind:ro,z" -v "$new:/pkg/new.$kind:ro,z" "$image" sh -euc '
  ok() { echo "ok   $*"; }
  if [ "$kind" = rpm ]; then
    install() { dnf install -y -q "$@" >/dev/null; }
    reinstall() { dnf reinstall -y -q "$1" >/dev/null; }
    remove() { dnf remove -y -q simple-manager >/dev/null; }
    version() { rpm -q --qf "%{VERSION}" simple-manager; }
  else
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    install() { apt-get install -y -qq "$@" >/dev/null; }
    reinstall() { apt-get install -y -qq --reinstall "$1" >/dev/null; }
    remove() { apt-get remove -y -qq simple-manager >/dev/null; }
    version() { dpkg-query -W -f "\${Version}" simple-manager; }
  fi
  h=/usr/libexec/simple-manager/simple-manager-helper
  install /pkg/old.$kind
  old=$(version)
  ok "installed $old"
  # a user with settings and desktop data, as the app and the desktop leave them
  useradd -m tester
  for f in "/home/tester/.config/Simple Manager/settings.json" /home/tester/.config/simple-manager-desktop/config.json /home/tester/.local/share/simple-manager-desktop/state/todos.json; do
    mkdir -p "$(dirname "$f")"; echo "{\"mine\": true}" > "$f"
  done
  chown -R tester: /home/tester

  install /pkg/new.$kind
  new=$(version)
  [ "$new" != "$old" ] || { echo "still $old after the upgrade"; exit 1; }
  "$h" version | grep -q "\"protocol\": 4" || exit 1
  test -f "/opt/Simple Manager/resources/py/launchers.py" || exit 1
  ok "upgraded $old to $new: helper protocol 4, the new sidecar modules there"

  rm "$h"
  reinstall /pkg/new.$kind
  test "$(stat -c "%U:%G %a" "$h")" = "root:root 755" || exit 1
  ok "repaired: a deleted helper is back after a reinstall, root-owned"

  remove
  for f in "$h" /usr/share/polkit-1/actions/app.simplemanager.helper.policy /usr/lib/systemd/user/simple-manager-widgets.service "/opt/Simple Manager/simple-manager"; do
    if [ -e "$f" ]; then echo "left after uninstalling: $f"; exit 1; fi
  done
  ok "uninstalled: app, helper, policy and widget service gone"
  for f in "/home/tester/.config/Simple Manager/settings.json" /home/tester/.config/simple-manager-desktop/config.json /home/tester/.local/share/simple-manager-desktop/state/todos.json; do
    grep -q mine "$f" || { echo "lost: $f"; exit 1; }
  done
  ok "the user'"'"'s settings and desktop data are untouched"
'
echo "lifecycle container test passed on $image"
