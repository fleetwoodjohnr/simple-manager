#!/bin/bash
# Fixes a GNOME setting through the Security Center and restores it: on a private session bus with a throwaway home,
# so the desktop settings of the person running it are never touched. Needs dbus, dconf, gsettings and xvfb.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
cleanup_private_desktop() {
  # Portal and GVfs processes can outlive the private bus briefly. Never enter a mounted filesystem.
  for _ in {1..50}; do
    if ! grep -Fq " $tmp/" /proc/self/mountinfo; then
      rm -rf --one-file-system -- "$tmp"
      return
    fi
    sleep 0.1
  done
  printf 'Leaving private test directory with active mounts at %s\n' "$tmp" >&2
}
trap cleanup_private_desktop EXIT
mkdir -p "$tmp/home" "$tmp/run"
# the rpm's GNOME extension, as if installed, for the firewall's top-bar shield
mkdir -p "$tmp/data/gnome-shell/extensions/simple-manager@fleetwoodjohnr.github.io"
cp -r packaging/gnome-extension/metadata.json packaging/gnome-extension/schemas "$tmp/data/gnome-shell/extensions/simple-manager@fleetwoodjohnr.github.io/"
export XDG_DATA_DIRS="$tmp/data:${XDG_DATA_DIRS:-/usr/local/share:/usr/share}"
chmod 700 "$tmp/run"
export HOME="$tmp/home" XDG_RUNTIME_DIR="$tmp/run" XDG_DATA_HOME="$tmp/home/.local/share" XDG_CONFIG_HOME="$tmp/home/.config" XDG_CURRENT_DESKTOP=GNOME XDG_SESSION_TYPE=x11 SM_PRIVATE_DESKTOP=1
unset WAYLAND_DISPLAY DISPLAY
dbus-run-session -- xvfb-run -a npx playwright test smoke -g "${SM_G:-security center: a fix|privacy: a switch|firewall: the shield|desktop: studio|desktop: the modern look|desktop: a setting|desktop: icons|desktop: Desktop Studio removed|desktop: keyboard shortcuts|desktop: window rules|desktop: widgets|desktop: a profile switched|desktop: the widget service stopped|desktop: casting|system checkup: Fix recommended}"
