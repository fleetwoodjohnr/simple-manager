#!/bin/sh
# Window snapping, tiling and the desktop presets in a headless GNOME Shell inside a throwaway Fedora container, never
# in the desktop session: real GTK 4 windows are dragged and keys pressed through the shell's own virtual input
# devices, settings are changed through the sidecar's code (py/desktop.py) as the page changes them, and the shell is
# asked (org.gnome.Shell.Eval) where the windows went and what took effect. desktop_shell_check.py does the steps.
# A test-only extension turns on the shell's unsafe mode, which Eval needs; it never ships.
#   scripts/test-desktop-shell-container.sh [fedora release, default 45]
#   SM_DING=/folder/of/ding@rastersoft.com: also the spacing of desktop icons, with that copy of Desktop Icons NG
#   SM_SCREENS: the virtual displays, the first is the main one; dock_holds wants two
#   SM_ONLY=island,terminal: only those steps; SM_SHOTS=/an/empty/folder: pictures of the Island look go there
set -eu
cd "$(dirname "$0")/.."
release=${1:-45}
image=localhost/sm-desktop-shell-test:$release${SM_DING:+-icons}
context=$(mktemp -d)
trap 'rm -rf "$context"' EXIT
# The packages once, cached as an image: the steps below run on a fresh container from it every time.
cat > "$context/Containerfile" <<EOF
FROM registry.fedoraproject.org/fedora:$release
RUN dnf install -y gnome-shell gtk4 libadwaita vte291-gtk4 dbus-daemon python3-gobject mesa-dri-drivers util-linux \
    xdg-desktop-portal-gnome wireplumber pipewire-pulseaudio pipewire-utils python3-cryptography gstreamer1-plugins-good \
    gnome-shell-extension-dash-to-dock ${SM_DING:+gvfs gnome-desktop4 nautilus xdg-user-dirs} && dnf clean all
EOF
podman build -q -t "$image" "$context" > /dev/null
# GNOME Shell loads images through glycin, which sandboxes them with bwrap; under the container's SELinux label that
# mount is refused. The container is throwaway.
podman run --rm --security-opt label=disable -v "$PWD:/src:ro" -e SM_ONLY="${SM_ONLY:-}" -e SM_HOLD="${SM_HOLD:-}" -e SM_SCREENS="${SM_SCREENS:-1280x800 1024x768}" ${SM_SHOTS:+-v "$SM_SHOTS:/shots"} ${SM_DING:+-v "$SM_DING:/ding:ro"} ${SM_HOLD:+--name sm-desktop-hold} "$image" sh -euc '
  echo "     $(rpm -q gnome-shell gnome-shell-extension-dash-to-dock)"
  uuid=simple-manager@fleetwoodjohnr.github.io
  ext=/usr/share/gnome-shell/extensions
  mkdir -p $ext/$uuid $ext/sm-test-unsafe@test "/opt/Simple Manager/resources"
  cp -r /src/packaging/gnome-extension/. $ext/$uuid/
  if [ -d /ding ]; then cp -r /ding $ext/ding@rastersoft.com; chmod -R a+rX $ext/ding@rastersoft.com; chmod a+w $ext/ding@rastersoft.com/app/enums.js; fi
  ln -s /src/py "/opt/Simple Manager/resources/py" # where the rpm and deb put it, for the terminal widget
  printf "{\"uuid\": \"sm-test-unsafe@test\", \"name\": \"test\", \"description\": \"test\", \"shell-version\": [\"50\", \"51\"]}" > $ext/sm-test-unsafe@test/metadata.json
  printf "import {Extension} from \"resource:///org/gnome/shell/extensions/extension.js\";\nexport default class extends Extension { enable() { global.context.unsafe_mode = true; } disable() {} }\n" > $ext/sm-test-unsafe@test/extension.js
  # The cast step has a stand-in firewalld, owned by the test user
  printf "<!DOCTYPE busconfig PUBLIC \"-//freedesktop//DTD D-BUS Bus Configuration 1.0//EN\" \"http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd\">\n<busconfig><policy context=\"default\"><allow own=\"org.fedoraproject.FirewallD1\"/><allow send_destination=\"org.fedoraproject.FirewallD1\"/></policy></busconfig>\n" > /etc/dbus-1/system.d/sm-test-firewalld.conf
  mkdir -p /run/dbus && dbus-daemon --system --fork
  rm -rf /run/systemd/seats # no logind here: the shell then uses its stand-in
  useradd -m tester
  mkdir -m 700 /tmp/xdg && chown tester /tmp/xdg
  [ ! -d /shots ] || chmod 777 /shots
  bus=$(setpriv --reuid=tester --regid=tester --init-groups env HOME=/home/tester XDG_RUNTIME_DIR=/tmp/xdg dbus-daemon --session --fork --print-address)
  as_tester() { setpriv --reuid=tester --regid=tester --init-groups env HOME=/home/tester XDG_RUNTIME_DIR=/tmp/xdg DBUS_SESSION_BUS_ADDRESS="$bus" "$@"; }
  # Simple Manager s own folders, as after Desktop Studio s data was moved there
  as_tester mkdir -p /home/tester/.config/simple-manager-desktop /home/tester/.local/share/simple-manager-desktop /home/tester/.config/simple-manager-shell
  as_tester gsettings set org.gnome.shell enabled-extensions "[\"sm-test-unsafe@test\", \"$uuid\", \"dash-to-dock@micxgx.gmail.com\"]"
  as_tester gsettings set org.gnome.shell welcome-dialog-last-shown-version "999" # its tour would cover the screen
  screens=""
  for size in $SM_SCREENS; do screens="$screens --virtual-monitor $size"; done
  as_tester env PATH="/home/tester/bin:$PATH" gnome-shell --headless --wayland --no-x11 $screens > /tmp/shell.log 2>&1 &
  as_tester gdbus wait --session --timeout 90 org.gnome.Shell
  sleep 5
  if [ -n "${SM_HOLD:-}" ]; then echo "bus=$bus"; echo held; sleep infinity; fi
  if ! as_tester env WAYLAND_DISPLAY=wayland-0 GDK_BACKEND=wayland python3 -I /src/scripts/desktop_shell_check.py; then
    echo "--- shell log"; grep -vE "Could not load cursor|libinput|Overwriting existing binding|^\$" /tmp/shell.log | grep -B3 -A14 -E "JS ERROR|Unhandled promise|Error:" | head -80; exit 1
  fi
  # Dash to Dock 110 on GNOME 51 throws while redrawing its indicators after any theme reload ("_bodyColor.shade is
  # not a function"): its own bug, logged with its own files first in the stack. Everything else fails the test.
  if awk "/JS ERROR/ { getline next_line; if (next_line !~ /dash-to-dock@/) { print; print next_line; bad = 1 } } /desktop-studio: .* failed|CRITICAL.*Extension / { print; bad = 1 } END { exit !bad }" /tmp/shell.log; then
    echo "FAIL the shell logged the above"; exit 1
  fi
  echo "desktop shell container test passed"
'
