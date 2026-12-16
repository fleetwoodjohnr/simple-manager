#!/bin/sh
# Network & Internet → DNS against a real NetworkManager and systemd-resolved, in a Fedora container with systemd,
# never on this computer: one DNS choice saved to a connected wired network and a saved Wi-Fi network, applied and read
# back through resolved, then reverted; Proton VPN's IPv6 leak protection (a dummy connection) refused.
#   scripts/test-dns-container.sh [fedora release]
set -eu
cd "$(dirname "$0")/.."
image=registry.fedoraproject.org/fedora:${1:-45}
name=sm-dns-test-$$
# The VPN test's image (scripts/test-vpn-container.sh) with iproute for a veth pair
podman build -q -t sm-dns-test - > /dev/null <<IMAGE
FROM $image
RUN dnf -y -q install systemd systemd-resolved NetworkManager iproute python3 python3-gobject && dnf clean all
RUN for u in systemd-resolved NetworkManager; do mkdir -p /etc/systemd/system/\$u.service.d && printf '[Service]\nProtectSystem=no\nProtectHome=no\nProtectClock=no\nProtectKernelLogs=no\nProtectKernelModules=no\nProtectKernelTunables=no\nProtectControlGroups=no\nProtectHostname=no\nRestrictNamespaces=no\nPrivateDevices=no\nPrivateTmp=no\nNoNewPrivileges=no\nSystemCallFilter=\nCapabilityBoundingSet=~\nMemoryDenyWriteExecute=no\nDevicePolicy=auto\nPrivateNetwork=no\nRestrictSUIDSGID=no\nLockPersonality=no\nRestrictRealtime=no\nRemoveIPC=no\nSystemCallArchitectures=\nRestrictAddressFamilies=\n' > /etc/systemd/system/\$u.service.d/test.conf; done
CMD ["/sbin/init"]
IMAGE
podman run -d --name "$name" --systemd=always --cap-add NET_ADMIN -v "$PWD/py:/src/py:ro,z" -v "$PWD/scripts:/src/scripts:ro,z" sm-dns-test > /dev/null
trap 'podman rm -f "$name" > /dev/null 2>&1 || true' EXIT
podman exec "$name" sh -euc '
fail() { echo "FAIL: $*"; exit 1; }
for i in $(seq 1 30); do systemctl is-system-running 2>/dev/null | grep -qE "running|degraded" && break; sleep 1; done
systemctl enable --now systemd-resolved NetworkManager > /dev/null 2>&1 || true
for u in systemd-resolved NetworkManager; do systemctl is-active --quiet $u || fail "$u did not start"; done
# A wired network on a veth pair NetworkManager manages, a saved Wi-Fi network, and Proton-style leak protection
ip link add veth-sm type veth peer name veth-sm-p && ip link set veth-sm-p up
nmcli device set veth-sm managed yes
nmcli -t connection add type ethernet con-name Home ifname veth-sm ipv4.method manual ipv4.addresses 192.0.2.2/24 ipv4.gateway 192.0.2.1 ipv4.dns 192.0.2.53 ipv6.method disabled > /dev/null
nmcli -t connection add type wifi con-name Cafe ifname "*" ssid Cafe autoconnect no > /dev/null
nmcli -t connection add type dummy con-name pvpn-killswitch-ipv6 ifname ipv6leakintrf0 ipv4.method disabled ipv6.method manual ipv6.addresses fdeb:446c:912d:8da::/64 ipv6.dns ::1 ipv6.ignore-auto-dns yes > /dev/null
nmcli --wait 30 connection up Home > /dev/null || fail "Home did not come up"
nmcli --wait 30 connection up pvpn-killswitch-ipv6 > /dev/null || fail "the leak protection did not come up"
python3 -I /src/scripts/dns-check.py
'
