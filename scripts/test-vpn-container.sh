#!/bin/sh
# Security → VPN against a real NetworkManager, in a Fedora container with systemd, never on this computer: look-alikes
# of Proton VPN's leftover blocking connections and a WireGuard VPN are listed by the sidecar (vpn.status), the lookup
# test answers, and the nmcli commands main runs (src/main/vpn.ts) connect, disconnect and remove them.
#   scripts/test-vpn-container.sh [fedora release]
set -eu
cd "$(dirname "$0")/.."
image=registry.fedoraproject.org/fedora:${1:-45}
name=sm-vpn-test-$$
podman build -q -t sm-vpn-test - > /dev/null <<IMAGE
FROM $image
RUN dnf -y -q install systemd systemd-resolved NetworkManager wireguard-tools python3 python3-gobject && dnf clean all
# Rootless containers cannot apply these units' sandboxing; the test relaxes it (never shipped)
RUN for u in systemd-resolved NetworkManager; do mkdir -p /etc/systemd/system/\$u.service.d && printf '[Service]\nProtectSystem=no\nProtectHome=no\nProtectClock=no\nProtectKernelLogs=no\nProtectKernelModules=no\nProtectKernelTunables=no\nProtectControlGroups=no\nProtectHostname=no\nRestrictNamespaces=no\nPrivateDevices=no\nPrivateTmp=no\nNoNewPrivileges=no\nSystemCallFilter=\nCapabilityBoundingSet=~\nMemoryDenyWriteExecute=no\nDevicePolicy=auto\nPrivateNetwork=no\nRestrictSUIDSGID=no\nLockPersonality=no\nRestrictRealtime=no\nRemoveIPC=no\nSystemCallArchitectures=\nRestrictAddressFamilies=\n' > /etc/systemd/system/\$u.service.d/test.conf; done
CMD ["/sbin/init"]
IMAGE
podman run -d --name "$name" --systemd=always --cap-add NET_ADMIN -v "$PWD/py:/src/py:ro,z" sm-vpn-test > /dev/null
trap 'podman rm -f "$name" > /dev/null 2>&1 || true' EXIT
podman exec "$name" sh -euc '
fail() { echo "FAIL: $*"; exit 1; }
for i in $(seq 1 30); do systemctl is-system-running 2>/dev/null | grep -qE "running|degraded" && break; sleep 1; done
systemctl enable --now systemd-resolved NetworkManager > /dev/null 2>&1 || true
for u in systemd-resolved NetworkManager; do systemctl is-active --quiet $u || fail "$u did not start"; done
# (podman gives the container an interface of its own: it is left out of what is listed below)
# As Proton names its standard kill switch and IPv6 leak protection
nmcli -t connection add type dummy con-name pvpn-killswitch ifname pvpnksintrf0 ipv4.method manual ipv4.addresses 100.85.0.1/24 ipv6.method disabled > /dev/null
nmcli -t connection add type dummy con-name pvpn-killswitch-ipv6 ifname ipv6leakintrf0 ipv4.method disabled ipv6.method manual ipv6.addresses fdeb:446c:912d:8da::/64 > /dev/null
nmcli -t connection add type wireguard con-name "Test VPN" ifname wgtest0 autoconnect no wireguard.private-key "$(wg genkey)" ipv4.method manual ipv4.addresses 10.9.0.2/32 ipv6.method disabled > /dev/null
for c in pvpn-killswitch pvpn-killswitch-ipv6; do nmcli --wait 30 connection up $c > /dev/null || fail "$c did not come up"; done
status() { printf "%s\n" "{\"id\":1,\"method\":\"vpn.status\",\"params\":{}}" | python3 -I /src/py/sm_py.py; }
listed() { status | python3 -c "import json,sys; print(*sorted(c[\"name\"] + (\"*\" if c[\"device\"] else \"\") for c in json.load(sys.stdin)[\"result\"][\"connections\"] if c[\"name\"].startswith((\"pvpn\", \"Test\"))), sep=\", \")"; }
uuid() { nmcli -g connection.uuid connection show "$1"; }
for i in $(seq 1 10); do [ "$(listed)" = "Test VPN, pvpn-killswitch*, pvpn-killswitch-ipv6*" ] && break; sleep 1; done
[ "$(listed)" = "Test VPN, pvpn-killswitch*, pvpn-killswitch-ipv6*" ] || fail "listed: $(listed)"
echo "listed: $(listed) (* active)"
printf "%s\n" "{\"id\":2,\"method\":\"vpn.lookup\",\"params\":{}}" | python3 -I /src/py/sm_py.py | grep -q "\"result\":{\"ok\":" || fail "the lookup test did not answer"
echo "lookup test: answered"
nmcli --wait 60 connection up uuid "$(uuid "Test VPN")" > /dev/null
case $(listed) in "Test VPN*,"*) ;; *) fail "not connected: $(listed)";; esac
nmcli --wait 60 connection down uuid "$(uuid "Test VPN")" > /dev/null
case $(listed) in "Test VPN,"*) ;; *) fail "not disconnected: $(listed)";; esac
echo "connect and disconnect: ok"
for c in pvpn-killswitch pvpn-killswitch-ipv6; do nmcli --wait 60 connection delete uuid "$(uuid $c)" > /dev/null; done
[ "$(listed)" = "Test VPN" ] || fail "left after restore: $(listed)"
[ ! -e /sys/class/net/pvpnksintrf0 ] && [ ! -e /sys/class/net/ipv6leakintrf0 ] || fail "a blocking device is left"
echo "restore: the leftovers and their devices are gone"
'
echo PASS
