#!/bin/sh
# The real GNOME Network Displays with its own two dummy screens, under a real systemd, and a real firewalld, in a
# throwaway Fedora container. Never on the host.   scripts/test-cast-container.sh [44|45]
set -eu
cd "$(dirname "$0")/.."
name=sm-cast-test-$$
trap 'podman rm -f "$name" > /dev/null 2>&1 || true' EXIT
podman build -q -t "sm-cast-test:${1:-45}" - > /dev/null 2>&1 <<IMAGE
FROM registry.fedoraproject.org/fedora:${1:-45}
RUN dnf -y -q install systemd util-linux systemd-container gnome-network-displays firewalld gjs iproute && dnf clean all && useradd -m t && mkdir -p /var/lib/systemd/linger && touch /var/lib/systemd/linger/t
CMD ["/sbin/init"]
IMAGE
podman run -d --name "$name" --systemd=always --cap-add NET_ADMIN,NET_RAW -v "$PWD/packaging/gnome-extension/studio:/studio:ro,z" -v "$PWD/scripts:/scripts:ro,z" "sm-cast-test:${1:-45}" > /dev/null
podman exec "$name" sh -euc '
for i in $(seq 1 30); do systemctl is-system-running 2>/dev/null | grep -qE "running|degraded" && break; sleep 1; done
rpm -q gnome-network-displays firewalld | sed "s/^/     /"
systemctl start user@$(id -u t).service
u() { runuser -u t -- env XDG_RUNTIME_DIR=/run/user/$(id -u t) DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u t)/bus "$@"; }
# A cast goes on for as long as GNOME asks what to show: this stands in for that question and never answers
u python3 -c "
from gi.repository import Gio, GLib
X = \"<node><interface name=\\\"org.freedesktop.portal.ScreenCast\\\"><method name=\\\"CreateSession\\\"><arg type=\\\"a{sv}\\\" direction=\\\"in\\\"/><arg type=\\\"o\\\" direction=\\\"out\\\"/></method><property name=\\\"version\\\" type=\\\"u\\\" access=\\\"read\\\"/><property name=\\\"AvailableSourceTypes\\\" type=\\\"u\\\" access=\\\"read\\\"/><property name=\\\"AvailableCursorModes\\\" type=\\\"u\\\" access=\\\"read\\\"/></interface></node>\"
def ready(c, _n):
    c.register_object(\"/org/freedesktop/portal/desktop\", Gio.DBusNodeInfo.new_for_xml(X).interfaces[0], lambda *_: None, lambda *_: GLib.Variant(\"u\", 5), None)
Gio.bus_own_name(Gio.BusType.SESSION, \"org.freedesktop.portal.Desktop\", 0, ready, None, None)
GLib.MainLoop().run()" &
u env NETWORK_DISPLAYS_DUMMY=1 timeout 60 gnome-network-displays-daemon > /dev/null 2>&1 &
sleep 1
u gjs -m /scripts/cast-check.js streams
gjs -m /scripts/cast-check.js firewall
'
echo "cast container test passed"
