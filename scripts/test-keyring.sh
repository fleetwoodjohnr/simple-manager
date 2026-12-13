#!/bin/bash
# Saves a GitHub token through a real keyring: GNOME Keyring on a private session bus, with a throwaway home and
# runtime folder, so the keyring of the person running it is never touched. Needs gnome-keyring, dbus and xvfb.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/home" "$tmp/run"
chmod 700 "$tmp/run"
export HOME="$tmp/home" XDG_RUNTIME_DIR="$tmp/run" XDG_DATA_HOME="$tmp/home/.local/share" XDG_CONFIG_HOME="$tmp/home/.config" XDG_CURRENT_DESKTOP=GNOME XDG_SESSION_TYPE=x11 SM_KEYRING=1
unset GNOME_KEYRING_CONTROL SSH_AUTH_SOCK WAYLAND_DISPLAY DISPLAY
exec dbus-run-session -- sh -c 'printf throwaway | gnome-keyring-daemon --unlock --components=secrets > /dev/null && xvfb-run -a npx playwright test updates -g "github token: saved"'
