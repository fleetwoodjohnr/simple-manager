#!/bin/sh
# The GNOME extension (packaging/gnome-extension) in a headless GNOME Shell inside a throwaway Fedora container, never
# in the desktop session: a stand-in firewalld on the container's system bus starts, stops, starts failed and starts
# again, and the shell is asked (org.gnome.Shell.Eval) whether the shield shows. A test-only extension turns on the
# shell's unsafe mode, which Eval needs; it never ships.
#   scripts/test-gnome-extension-container.sh [fedora release, default 45]
set -eu
cd "$(dirname "$0")/.."
podman run --rm -v "$PWD:/src:ro,z" "registry.fedoraproject.org/fedora:${1:-45}" sh -euc '
  quiet() { "$@" > /tmp/step.log 2>&1 || { tail -25 /tmp/step.log; exit 1; }; }
  quiet dnf install -y gnome-shell dbus-daemon python3-gobject mesa-dri-drivers util-linux
  echo "     $(rpm -q gnome-shell)"
  uuid=simple-manager@fleetwoodjohnr.github.io
  ext=/usr/share/gnome-shell/extensions
  mkdir -p $ext/$uuid $ext/sm-test-unsafe@test
  cp /src/packaging/gnome-extension/* $ext/$uuid/
  printf "{\"uuid\": \"sm-test-unsafe@test\", \"name\": \"test\", \"description\": \"test\", \"shell-version\": [\"50\", \"51\"]}" > $ext/sm-test-unsafe@test/metadata.json
  printf "import {Extension} from \"resource:///org/gnome/shell/extensions/extension.js\";\nexport default class extends Extension { enable() { global.context.unsafe_mode = true; } disable() {} }\n" > $ext/sm-test-unsafe@test/extension.js

  # A stand-in firewalld: its bus name, the state property, and the Reloaded signal
  cat > /etc/dbus-1/system.d/sm-test-firewalld.conf <<XML
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-BUS Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><policy user="root"><allow own="org.fedoraproject.FirewallD1"/></policy>
<policy context="default"><allow send_destination="org.fedoraproject.FirewallD1"/></policy></busconfig>
XML
  cat > /tmp/firewalld.py <<PY
import sys
from gi.repository import Gio, GLib
XML = "<node><interface name=\"org.fedoraproject.FirewallD1\"><property name=\"state\" type=\"s\" access=\"read\"/><signal name=\"Reloaded\"/></interface></node>"
def got(conn, name):
    conn.register_object("/org/fedoraproject/FirewallD1", Gio.DBusNodeInfo.new_for_xml(XML).interfaces[0], None,
                         lambda *a: GLib.Variant("s", sys.argv[1]), None)
Gio.bus_own_name(Gio.BusType.SYSTEM, "org.fedoraproject.FirewallD1", Gio.BusNameOwnerFlags.NONE, got, None, None)
GLib.MainLoop().run()
PY
  mkdir -p /run/dbus && dbus-daemon --system --fork
  rm -rf /run/systemd/seats # no logind here: the shell then uses its stand-in
  useradd -m tester
  as_tester() { setpriv --reuid=tester --regid=tester --init-groups env HOME=/home/tester XDG_RUNTIME_DIR=/tmp/xdg DBUS_SESSION_BUS_ADDRESS="$bus" "$@"; }
  mkdir -m 700 /tmp/xdg && chown tester /tmp/xdg
  bus=$(setpriv --reuid=tester --regid=tester --init-groups env HOME=/home/tester XDG_RUNTIME_DIR=/tmp/xdg dbus-daemon --session --fork --print-address)
  as_tester gsettings set org.gnome.shell enabled-extensions "[\"sm-test-unsafe@test\", \"$uuid\"]"
  as_tester gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x800 > /tmp/shell.log 2>&1 &
  as_tester gdbus wait --session --timeout 90 org.gnome.Shell
  sleep 5
  ev() { as_tester gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell --method org.gnome.Shell.Eval "$1"; }
  shown="Main.panel.statusArea.quickSettings._indicators.get_children().filter(c => c.get_children().some(i => i.accessible_name === \"Firewall on\")).map(c => c.visible && c.get_children()[0].visible).join()"
  expect() {
    i=0
    until [ "$(ev "$shown")" = "(true, '\''\"$2\"'\'')" ]; do
      i=$((i + 1)); [ $i -lt 20 ] || { echo "FAIL $1: $(ev "$shown")"; grep -iE "JS ERROR|simple-manager|error" /tmp/shell.log | tail -20; exit 1; }
      sleep 0.5
    done
    echo "ok   $1"
  }
  state() { as_tester gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell --method org.gnome.Shell.Extensions.GetExtensionInfo "$uuid" | grep -o "'\''state'\'': <[0-9.]*>"; }
  echo "     extension: $(state)"
  expect "no firewalld: no shield" "false"
  python3 /tmp/firewalld.py RUNNING & fw=$!
  expect "firewalld running: the shield shows" "true"
  kill $fw; wait $fw 2>/dev/null || true
  expect "firewalld stopped: the shield goes" "false"
  python3 /tmp/firewalld.py FAILED & fw=$!
  expect "firewalld up but failed: no shield" "false"
  kill $fw; wait $fw 2>/dev/null || true
  python3 /tmp/firewalld.py RUNNING & fw=$!
  expect "firewalld running again: the shield shows" "true"
  as_tester gsettings set org.gnome.shell enabled-extensions "[\"sm-test-unsafe@test\"]"
  expect "turned off: the indicator is removed" ""
  if grep -iE "JS ERROR|$uuid" /tmp/shell.log; then echo "FAIL the shell logged the above"; exit 1; fi
  echo "gnome extension container test passed"
'
