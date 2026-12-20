#!/bin/sh
# The GNOME extension (packaging/gnome-extension) in a headless GNOME Shell inside a throwaway Fedora container, never
# in the desktop session: a stand-in firewalld on the container's system bus starts, stops, starts failed and starts
# again, and the shell is asked (org.gnome.Shell.Eval) whether the shield shows. Then the desktop parts: a stand-in
# Desktop Studio extension (the same code under its own UUID, with its original shader type names) is enabled beside
# ours, adopted, switched back on and given back, and the two must never run at once. A test-only extension turns on
# the shell's unsafe mode, which Eval needs; it never ships.
#   scripts/test-gnome-extension-container.sh [fedora release, default 45]
set -eu
cd "$(dirname "$0")/.."
# GNOME Shell loads images through glycin, which sandboxes them with bwrap; under the container's SELinux label that
# mount is refused and every run filled the host's SELinux troubleshooter with alerts. The container is throwaway.
podman run --rm --security-opt label=disable -v "$PWD:/src:ro" "registry.fedoraproject.org/fedora:${1:-45}" sh -euc '
  quiet() { "$@" > /tmp/step.log 2>&1 || { tail -25 /tmp/step.log; exit 1; }; }
  quiet dnf install -y gnome-shell dbus-daemon python3-gobject mesa-dri-drivers util-linux
  echo "     $(rpm -q gnome-shell)"
  uuid=simple-manager@fleetwoodjohnr.github.io
  ext=/usr/share/gnome-shell/extensions
  mkdir -p $ext/$uuid $ext/sm-test-unsafe@test
  cp -r /src/packaging/gnome-extension/. $ext/$uuid/
  cp -r $ext/$uuid/schemas /tmp/schemas && glib-compile-schemas --strict /tmp/schemas
  cmp /tmp/schemas/gschemas.compiled $ext/$uuid/schemas/gschemas.compiled || echo "note: the committed gschemas.compiled differs from this GLib build"
  ds=desktop-studio@jrf.local
  mkdir -p $ext/$ds
  cp -r $ext/$uuid/studio/. $ext/$uuid/stylesheet.css $ext/$uuid/schemas $ext/$ds/
  sed -i "/SimpleManager\${typeName}/d" $ext/$ds/shader.js
  # Under its real folder names: GNOME names classes after the folder and file, which is why ours are called differently.
  mv $ext/$ds/smFeatures $ext/$ds/features && mv $ext/$ds/smWidgets $ext/$ds/widgets
  sed -i "s#/smFeatures/#/features/#; s#/smWidgets/#/widgets/#" $ext/$ds/*.js $ext/$ds/features/*.js $ext/$ds/widgets/*.js
  printf "{\"uuid\": \"$ds\", \"name\": \"stand-in\", \"description\": \"test\", \"shell-version\": [\"50\", \"51\"], \"session-modes\": [\"user\", \"unlock-dialog\"], \"version\": 13, \"settings-schema\": \"org.gnome.shell.extensions.desktop-studio\"}" > $ext/$ds/metadata.json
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
  as_tester mkdir -p /home/tester/.config/desktop-studio /home/tester/.config/simple-manager-shell
  as_tester sh -c "cat > /home/tester/.config/desktop-studio/config.json" <<JSON
{"version": 5, "widgets": [{"id": "c1", "type": "clock", "enabled": true, "monitor": 0, "x": 40, "y": 40, "width": 320, "height": 200}]}
JSON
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
  asked=/home/tester/.config/simple-manager-shell
  host="Main.extensionManager.lookup(\"$uuid\").stateObj"
  # ours running? how many widgets? which parts failed? then theirs running?
  parts="[!!$host?._studio, $host?._studio?._widgets?.length ?? 0, $host?._studio?._desktopSettings?.failed?.length ?? 0, Main.extensionManager.lookup(\"$ds\")?.state === 1, Main.extensionManager.lookup(\"$ds\")?.state === 3].join()"
  parts_are() {
    i=0
    until [ "$(ev "$parts")" = "(true, '\''\"$2\"'\'')" ]; do
      i=$((i + 1)); [ $i -lt 30 ] || { echo "FAIL $1: $(ev "$parts")"; grep -iE -A8 "JS ERROR|simple-manager" /tmp/shell.log | tail -40; exit 1; }
      sleep 0.5
    done
    echo "ok   $1"
  }
  extensions() { as_tester gsettings set org.gnome.shell enabled-extensions "$1"; }
  both="[\"sm-test-unsafe@test\", \"$ds\", \"$uuid\"]"
  ours="[\"sm-test-unsafe@test\", \"$uuid\"]"
  parts_are "not adopted: no desktop parts" "false,0,0,false,false"
  extensions "$both"
  parts_are "Desktop Studio on, not adopted: only its own run" "false,0,0,true,false"
  as_tester touch $asked/desktop
  sleep 2
  parts_are "asked for while Desktop Studio is on: ours stay off" "false,0,0,true,false"
  extensions "$ours"
  parts_are "adopted: ours run with the widget, Desktop Studio is gone" "true,1,0,false,false"
  as_tester gdbus call --session --dest org.jrf.DesktopStudio.Shell --object-path /org/jrf/DesktopStudio/Shell --method org.freedesktop.DBus.Peer.Ping > /dev/null
  echo "ok   the desktop bridge answers under its old name"
  extensions "$both"
  parts_are "Desktop Studio switched back on: ours let go" "false,0,0,true,false"
  extensions "$ours"
  parts_are "off again: ours take over again" "true,1,0,false,false"
  as_tester touch $asked/no-shield
  expect "shield turned off while the desktop parts stay" ""
  parts_are "desktop parts still running" "true,1,0,false,false"
  as_tester rm $asked/no-shield
  expect "shield back" "true"
  as_tester rm $asked/desktop
  parts_are "given back: no desktop parts" "false,0,0,false,false"
  extensions "$both"
  parts_are "Desktop Studio runs as before" "false,0,0,true,false"
  extensions "$ours"
  expect "shield still there" "true"
  # The folder Simple Manager owns once the data was moved there (Settings, Apps Simple Manager replaced): chosen
  # again each time the desktop parts start, so a pause and resume is enough, without a login
  as_tester touch $asked/desktop
  parts_are "adopted again: one widget from the Desktop Studio folder" "true,1,0,false,false"
  as_tester rm $asked/desktop
  parts_are "paused for the move" "false,0,0,false,false"
  as_tester mkdir -p /home/tester/.config/simple-manager-desktop
  as_tester sh -c "cat > /home/tester/.config/simple-manager-desktop/config.json" <<JSON
{"version": 5, "widgets": [{"id": "c1", "type": "clock", "enabled": true, "monitor": 0, "x": 40, "y": 40, "width": 320, "height": 200}, {"id": "c2", "type": "clock", "enabled": true, "monitor": 0, "x": 400, "y": 40, "width": 320, "height": 200}]}
JSON
  as_tester touch $asked/desktop
  parts_are "resumed: its own folder, with two widgets" "true,2,0,false,false"
  as_tester rm $asked/desktop
  parts_are "given back again" "false,0,0,false,false"

  as_tester gsettings set org.gnome.shell enabled-extensions "[\"sm-test-unsafe@test\"]"
  expect "turned off: the indicator is removed" ""
  if grep -iE "JS ERROR|CRITICAL.*Extension |$uuid" /tmp/shell.log; then echo "FAIL the shell logged the above"; exit 1; fi
  echo "gnome extension container test passed"
'
