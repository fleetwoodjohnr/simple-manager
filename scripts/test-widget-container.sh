#!/bin/sh
# Verify the packaged daemon under a disposable user manager with a stand-in legacy service.
set -eu
cd "$(dirname "$0")/.."
image=registry.fedoraproject.org/fedora:${1:-45}
units=$(mktemp -d)
name=sm-widgets-test-$$
trap 'podman rm -f "$name" > /dev/null 2>&1 || true; rm -rf "$units"' EXIT
# The second argument may be a staged or extracted package root.
if [ -n "${2:-}" ]; then
    scripts/test-linux-payload.sh "$2"
    src="$2/opt/Simple Manager/resources/py"
    unit="$2/usr/lib/systemd/user/simple-manager-widgets.service"
else
    src=py
    unit=packaging/systemd/simple-manager-widgets.service
fi
cp "$unit" "$units/"
cp -r "$src/vendor" "$src/widget_service.py" "$units/"
chmod -R a+rX "$units"
podman build -q -t sm-widgets-test - > /dev/null <<IMAGE
FROM $image
RUN dnf -y -q install systemd util-linux systemd-container python3-gobject-base && dnf clean all && useradd -m t && loginctl enable-linger t 2>/dev/null || mkdir -p /var/lib/systemd/linger && touch /var/lib/systemd/linger/t
CMD ["/sbin/init"]
IMAGE
podman run -d --name "$name" --systemd=always -v "$units:/units:ro,z" sm-widgets-test > /dev/null
podman exec "$name" sh -euc '
fail() { echo "FAIL: $*"; exit 1; }
for i in $(seq 1 30); do systemctl is-system-running 2>/dev/null | grep -qE "running|degraded" && break; sleep 1; done
systemctl start user@$(id -u t).service || fail "the user manager did not start"
for i in $(seq 1 20); do [ -S /run/user/$(id -u t)/bus ] && break; sleep 1; done
u() { runuser -u t -- env XDG_RUNTIME_DIR=/run/user/$(id -u t) DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u t)/bus "$@"; }
dir="/opt/Simple Manager/resources/py"
mkdir -p "$dir"
cp -r /units/vendor /units/widget_service.py "$dir/"
cp /units/*.service /usr/lib/systemd/user/
cat > /usr/lib/systemd/user/desktop-studiod.service <<UNIT
[Service]
ExecStart=/usr/bin/sleep infinity
[Install]
WantedBy=graphical-session.target
UNIT
u mkdir -p /home/t/.local/share/desktop-studio /home/t/.config/desktop-studio
u systemctl --user daemon-reload
u systemd-analyze --user verify simple-manager-widgets.service
u systemctl --user start desktop-studiod.service
u systemctl --user enable --now simple-manager-widgets.service || {
  journalctl -b --no-pager -n 30
  exit 1
}
u systemctl --user is-active --quiet desktop-studiod.service && fail "two providers"
state=/home/t/.local/share/desktop-studio/state/system.json
for i in $(seq 1 10); do [ -f "$state" ] && break; sleep 1; done
grep -q "\"ok\": true" "$state" || fail "no system reading"
u systemctl --user disable --now simple-manager-widgets.service
u systemctl --user start desktop-studiod.service
u systemctl --user is-active desktop-studiod.service
echo "OK: widget data, conflict and rollback"
'
