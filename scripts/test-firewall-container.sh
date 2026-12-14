#!/bin/sh
# The Security Center's firewall fixes and their undo, through the sidecar, against a real firewalld in a throwaway
# Fedora container with its own network namespace and system bus. Root there, so firewalld's polkit doesn't prompt.
# Never on the host: docs/TESTING.md.   scripts/test-firewall-container.sh
set -eu
cd "$(dirname "$0")/.."
image=${SM_TEST_IMAGE:-registry.fedoraproject.org/fedora:45}
podman run --rm --cap-add NET_ADMIN --cap-add NET_RAW --network private -v "$PWD/py:/py:ro,Z" "$image" sh -euc '
  dnf install -y -q firewalld python3-gobject dbus-daemon iproute > /dev/null
  mkdir -p /run/dbus && dbus-daemon --system --fork
  firewalld --nofork --nopid &
  for i in $(seq 60); do firewall-cmd --state > /dev/null 2>&1 && break; sleep 1; done
  firewall-cmd --state
  dev=$(ip -o link show | awk -F": " "\$2 != \"lo\" {print \$2; exit}" | cut -d@ -f1)
  fw() { firewall-cmd "$@" > /dev/null && firewall-cmd --permanent "$@" > /dev/null; }
  firewall-cmd --zone=public --change-interface="$dev" > /dev/null
  fw --zone=public --add-port=1025-65535/tcp --add-port=1025-65535/udp --add-port=80/tcp
  fw --zone=public --add-service=samba-client --add-service=ssh
  firewall-cmd --set-log-denied=off > /dev/null
  ask() { printf "%s\n" "{\"id\":1,\"method\":\"$1\",\"params\":{\"key\":\"$2\"}}" | python3 -I /py/sm_py.py; }
  expect() { out=$(ask "$1" "$2"); echo "$1 $2: $out"; echo "$out" | python3 -c "import json,sys; d=json.load(sys.stdin); assert $3, d"; }
  same() { echo "  $1: $(eval "$2")"; [ "$(eval "$2")" = "$3" ] || { echo "expected: $3"; exit 1; }; }
  ports() { firewall-cmd ${1:-} --zone=public --list-ports; }
  services() { firewall-cmd ${1:-} --zone=public --list-services; }

  expect security.firewall "" "\"wide-open:public\" in [f[\"id\"] for f in d[\"result\"][\"findings\"]] and \"logging-off\" in [f[\"id\"] for f in d[\"result\"][\"findings\"]]"
  expect security.fix wide-open:public "d[\"result\"] == {\"changed\": True, \"partial\": False}"
  same "runtime ports" "ports" "80/tcp"
  same "permanent ports" "ports --permanent" "80/tcp"
  expect security.fix wide-open:public "d[\"result\"][\"changed\"] is False"
  expect security.undo wide-open:public "d[\"result\"][\"changed\"] is True"
  same "runtime ports after undo" "ports | tr \" \" \"\n\" | sort | xargs" "1025-65535/tcp 1025-65535/udp 80/tcp"
  same "permanent ports after undo" "ports --permanent | tr \" \" \"\n\" | sort | xargs" "1025-65535/tcp 1025-65535/udp 80/tcp"

  expect security.fix samba-client:public "d[\"result\"][\"changed\"] is True"
  same "runtime services" "services" "dhcpv6-client mdns ssh"
  same "permanent services" "services --permanent" "dhcpv6-client mdns ssh"
  expect security.undo samba-client:public "d[\"result\"][\"changed\"] is True"
  same "services after undo" "services --permanent" "dhcpv6-client mdns samba-client ssh"

  expect security.fix logging-off "d[\"result\"][\"changed\"] is True"
  same "logging" "firewall-cmd --get-log-denied" "unicast"
  expect security.undo logging-off "d[\"result\"][\"changed\"] is True"
  same "logging after undo" "firewall-cmd --get-log-denied" "off"

  expect security.fix wide-open:nosuchzone "d[\"error\"][\"code\"] == \"bad-request\""
  expect security.fix sshd-reachable "d[\"error\"][\"code\"] == \"bad-request\""
  expect security.undo "wide-open:public;rm -rf /" "d[\"error\"][\"code\"] == \"bad-request\""
  echo "firewall container test passed"
'
