#!/bin/bash
# Fixes a GNOME setting through the Security Center and restores it: on a private session bus with a throwaway home,
# so the desktop settings of the person running it are never touched. Needs dbus, dconf, gsettings and xvfb.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/home" "$tmp/run"
# the rpm's GNOME extension, as if installed, for the firewall's top-bar shield
mkdir -p "$tmp/data/gnome-shell/extensions/simple-manager@fleetwoodjohnr.github.io"
cp -r packaging/gnome-extension/metadata.json packaging/gnome-extension/schemas "$tmp/data/gnome-shell/extensions/simple-manager@fleetwoodjohnr.github.io/"
export XDG_DATA_DIRS="$tmp/data:${XDG_DATA_DIRS:-/usr/local/share:/usr/share}"
chmod 700 "$tmp/run"
export HOME="$tmp/home" XDG_RUNTIME_DIR="$tmp/run" XDG_DATA_HOME="$tmp/home/.local/share" XDG_CONFIG_HOME="$tmp/home/.config" XDG_CURRENT_DESKTOP=GNOME XDG_SESSION_TYPE=x11 SM_PRIVATE_DESKTOP=1
unset WAYLAND_DISPLAY DISPLAY
exec dbus-run-session -- xvfb-run -a npx playwright test smoke -g "${SM_G:-security center: a fix|privacy: a switch|firewall: the shield|desktop: studio|desktop: a setting|desktop: keyboard shortcuts|desktop: window rules|desktop: widgets|desktop: CLIVE|system checkup: Fix recommended}"
