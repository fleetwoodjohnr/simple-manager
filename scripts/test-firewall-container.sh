#!/bin/sh
# The Security Center's firewall fixes and their undo, through the sidecar, against a real firewalld in a throwaway
# Fedora container with its own network namespace and system bus: first as root there (polkit doesn't prompt), then as
# an administrator who types a password (scripts/firewall-polkit-check.py).
# Never on the host: docs/TESTING.md.   scripts/test-firewall-container.sh
set -eu
cd "$(dirname "$0")/.."
image=${SM_TEST_IMAGE:-registry.fedoraproject.org/fedora:45}
podman run --rm --cap-add NET_ADMIN --cap-add NET_RAW --network private -v "$PWD/py:/src/py:ro,z" -v "$PWD/scripts:/src/scripts:ro,z" "$image" sh -euc '
  dnf install -y -q firewalld python3-gobject dbus-daemon iproute polkit util-linux passwd procps-ng NetworkManager > /dev/null
  mkdir -p /run/dbus && dbus-daemon --system --fork
  /usr/lib/polkit-1/polkitd --no-debug > /dev/null 2>&1 &
  firewalld --nofork --nopid &
  for i in $(seq 60); do firewall-cmd --state > /dev/null 2>&1 && break; sleep 1; done
  firewall-cmd --state
  dev=$(ip -o link show | awk -F": " "\$2 != \"lo\" {print \$2; exit}" | cut -d@ -f1)
  fw() { firewall-cmd "$@" > /dev/null && firewall-cmd --permanent "$@" > /dev/null; }
  fw --zone=public --change-interface="$dev"  # permanent too: turning on logging reloads firewalld
  fw --zone=public --add-port=1025-65535/tcp --add-port=1025-65535/udp --add-port=80/tcp
  fw --zone=public --add-service=samba-client --add-service=ssh
  firewall-cmd --set-log-denied=off > /dev/null
  ask() { printf "%s\n" "{\"id\":1,\"method\":\"$1\",\"params\":{\"key\":\"$2\"${4:-}}}" | python3 -I /src/py/sm_py.py; }
  expect() { out=$(ask "$1" "$2" "" "${4:-}"); echo "$1 $2: $out"; echo "$out" | python3 -c "import json,sys; d=json.load(sys.stdin); assert $3, d"; }
  same() { echo "  $1: $(eval "$2")"; [ "$(eval "$2")" = "$3" ] || { echo "expected: $3"; exit 1; }; }
  ports() { firewall-cmd ${1:-} --zone=public --list-ports; }
  services() { firewall-cmd ${1:-} --zone=public --list-services; }

  expect security.firewall "" "\"wide-open:public\" in [f[\"id\"] for f in d[\"result\"][\"findings\"]] and \"logging-off\" in [f[\"id\"] for f in d[\"result\"][\"findings\"]]"
  expect security.fix wide-open:public "d[\"result\"] == {\"changed\": True, \"partial\": False, \"ports\": [\"1025-65535/tcp\", \"1025-65535/udp\"]}"
  same "runtime ports" "ports" "80/tcp"
  same "permanent ports" "ports --permanent" "80/tcp"
  expect security.fix wide-open:public "d[\"result\"][\"changed\"] is False"
  expect security.undo wide-open:public "d[\"result\"][\"changed\"] is True" ",\"ports\":[\"1025-65535/tcp\",\"1025-65535/udp\"]"
  same "runtime ports after undo" "ports | tr \" \" \"\n\" | sort | xargs" "1025-65535/tcp 1025-65535/udp 80/tcp"
  same "permanent ports after undo" "ports --permanent | tr \" \" \"\n\" | sort | xargs" "1025-65535/tcp 1025-65535/udp 80/tcp"

  # only the TCP range open: only that is closed, and only that comes back
  fw --zone=work --add-port=1025-65535/tcp
  expect security.fix wide-open:work "d[\"result\"][\"ports\"] == [\"1025-65535/tcp\"]"
  same "work ports" "firewall-cmd --zone=work --list-ports" ""
  same "work ports, permanent" "firewall-cmd --permanent --zone=work --list-ports" ""
  expect security.undo wide-open:work "d[\"result\"][\"changed\"] is True" ",\"ports\":[\"1025-65535/tcp\"]"
  same "work ports after undo" "firewall-cmd --zone=work --list-ports" "1025-65535/tcp"
  same "work ports after undo, permanent" "firewall-cmd --permanent --zone=work --list-ports" "1025-65535/tcp"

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
  expect security.undo "wide-open:public;rm -rf /" "d[\"error\"][\"code\"] == \"bad-request\"" ",\"ports\":[\"1025-65535/tcp\"]"
  expect security.undo wide-open:public "d[\"error\"][\"code\"] == \"bad-request\"" ",\"ports\":[\"22/tcp\"]"
  expect security.undo wide-open:public "d[\"error\"][\"code\"] == \"bad-request\""
  # The Firewall page: one service or port in one zone, now and after restarts; panic mode
  askp() { printf "%s\n" "{\"id\":1,\"method\":\"$1\",\"params\":$2}" | python3 -I /src/py/sm_py.py; }
  expectp() { out=$(askp "$1" "$2"); echo "$1 $2: $out"; echo "$out" | python3 -c "import json,sys; d=json.load(sys.stdin); assert $3, d"; }
  expectp firewall.change "{\"zone\":\"public\",\"op\":\"add\",\"service\":\"http\"}" "d[\"result\"][\"changed\"] is True"
  same "http allowed" "services | grep -cw http" "1"
  same "http allowed, permanent" "services --permanent | grep -cw http" "1"
  expectp firewall.change "{\"zone\":\"public\",\"op\":\"add\",\"service\":\"http\"}" "d[\"result\"][\"changed\"] is False"
  expectp firewall.change "{\"zone\":\"public\",\"op\":\"remove\",\"service\":\"http\"}" "d[\"result\"][\"changed\"] is True"
  same "http gone, permanent" "services --permanent | grep -cw http || true" "0"
  expectp firewall.change "{\"zone\":\"public\",\"op\":\"add\",\"port\":\"990-995/tcp\"}" "d[\"result\"][\"changed\"] is True"
  same "range allowed" "ports --permanent | grep -cw 990-995/tcp" "1"
  expectp firewall.change "{\"zone\":\"public\",\"op\":\"remove\",\"port\":\"990-995/tcp\"}" "d[\"result\"][\"changed\"] is True"
  same "range gone" "ports | grep -cw 990-995/tcp || true" "0"
  for bad in "{\"zone\":\"nosuch\",\"op\":\"add\",\"service\":\"http\"}" "{\"zone\":\"public\",\"op\":\"add\",\"service\":\"nosuchservice\"}" \
             "{\"zone\":\"public\",\"op\":\"add\",\"port\":\"0/tcp\"}" "{\"zone\":\"public\",\"op\":\"add\",\"port\":\"70000/udp\"}" \
             "{\"zone\":\"public\",\"op\":\"add\",\"port\":\"9-3/tcp\"}" "{\"zone\":\"public\",\"op\":\"add\",\"port\":\"22/icmp\"}" \
             "{\"zone\":\"public\",\"op\":\"add\",\"port\":\"22/tcp\",\"service\":\"ssh\"}" "{\"zone\":\"public;x\",\"op\":\"add\",\"service\":\"ssh\"}" \
             "{\"zone\":\"public\",\"op\":\"flush\",\"service\":\"ssh\"}" "{\"zone\":\"public\",\"op\":\"add\",\"service\":\"--all\"}"; do
    expectp firewall.change "$bad" "d[\"error\"][\"code\"] == \"bad-request\""
  done
  expectp firewall.panic "{\"on\":true}" "d[\"result\"][\"changed\"] is True"
  same "panic" "firewall-cmd --query-panic" "yes"
  expectp firewall.panic "{\"on\":true}" "d[\"result\"][\"changed\"] is False"
  expectp firewall.panic "{\"on\":false}" "d[\"result\"][\"changed\"] is True"
  same "panic after turning it off" "firewall-cmd --query-panic || true" "no"
  expectp firewall.panic "{\"on\":\"yes\"}" "d[\"error\"][\"code\"] == \"bad-request\""
  # The default zone: now and after restarts
  expectp firewall.default_zone "{\"zone\":\"home\"}" "d[\"result\"] == {\"changed\": True, \"partial\": False, \"previous\": \"public\"}"
  same "default zone" "firewall-cmd --get-default-zone" "home"
  same "saved for restarts" "grep ^DefaultZone= /etc/firewalld/firewalld.conf" "DefaultZone=home"
  expectp firewall.default_zone "{\"zone\":\"home\"}" "d[\"result\"][\"changed\"] is False"
  expectp firewall.default_zone "{\"zone\":\"public\"}" "d[\"result\"][\"previous\"] == \"home\""
  same "default zone back" "firewall-cmd --get-default-zone" "public"
  for bad in "{\"zone\":\"nosuch\"}" "{\"zone\":\"public;x\"}" "{}"; do
    expectp firewall.default_zone "$bad" "d[\"error\"][\"code\"] == \"bad-request\""
  done
  echo "firewall container test (as root) passed"
  useradd -m -G wheel tester && echo "tester:pw-for-the-test" | chpasswd 2> /dev/null
  as_tester() { setpriv --reuid=tester --regid=tester --init-groups env HOME=/home/tester python3 -I /src/scripts/firewall-polkit-check.py pw-for-the-test "$@"; }
  a=/usr/share/polkit-1/actions/org.fedoraproject.FirewallD1
  [ "$(readlink $a.policy)" = org.fedoraproject.FirewallD1.server.policy.choice ]  # the container is not Workstation
  # as root: the fix by tester, and its undo, left the zone as it was
  restored() {
    same "ports after the fix and undo by tester" "ports | tr \" \" \"\n\" | sort | xargs" "1025-65535/tcp 1025-65535/udp 80/tcp"
    same "permanent ports after the fix and undo by tester" "ports --permanent | tr \" \" \"\n\" | sort | xargs" "1025-65535/tcp 1025-65535/udp 80/tcp"
  }
  as_tester server
  restored
  as_tester server changes
  restored
  ln -sf $a.desktop.policy.choice $a.policy
  pkill -x polkitd; /usr/lib/polkit-1/polkitd --no-debug > /dev/null 2>&1 & sleep 2
  same "interface still in the zone after the reloads" "firewall-cmd --get-zone-of-interface=$dev" "public"
  as_tester desktop
  restored
  as_tester desktop changes
  restored

  # A zone per network: saved with the NetworkManager connection, which moves its interface
  NetworkManager --no-daemon > /tmp/nm.log 2>&1 &
  for i in $(seq 30); do nmcli general status > /dev/null 2>&1 && break; sleep 1; done
  # A wired network (DNS is set only for Wi-Fi, wired and mobile broadband): one end of a veth pair, still named dummy7
  ip link add dummy7 type veth peer name dummy7-p && ip link set dummy7-p up
  for i in $(seq 20); do nmcli -g GENERAL.STATE device show dummy7 > /dev/null 2>&1 && break; sleep 0.5; done
  nmcli device set dummy7 managed yes
  nmcli con add type ethernet ifname dummy7 con-name t7 ipv4.method manual ipv4.addresses 10.77.0.1/24 ipv6.method disabled connection.zone work > /dev/null
  nmcli --wait 30 con up t7 > /dev/null
  nmcli con add type wifi ifname wlan9 con-name w9 ssid test-net wifi-sec.key-mgmt wpa-psk wifi-sec.psk secret-for-the-test connection.autoconnect no > /dev/null
  for i in $(seq 20); do [ "$(firewall-cmd --get-zone-of-interface=dummy7 2>&1)" = work ] && break; sleep 0.5; done
  same "dummy7 starts in" "firewall-cmd --get-zone-of-interface=dummy7" "work"
  u=$(nmcli -g connection.uuid con show t7); w=$(nmcli -g connection.uuid con show w9)
  expectp network.zone "{\"uuid\":\"$u\",\"zone\":\"home\"}" "d[\"result\"] == {\"changed\": True, \"partial\": False, \"previous\": \"work\"}"
  same "saved with the network" "nmcli -g connection.zone con show t7" "home"
  same "dummy7 moved" "firewall-cmd --get-zone-of-interface=dummy7" "home"
  same "its other settings kept" "nmcli -g ipv4.addresses con show t7" "10.77.0.1/24"
  expectp network.zone "{\"uuid\":\"$u\",\"zone\":\"home\"}" "d[\"result\"][\"changed\"] is False"
  expectp network.zone "{\"uuid\":\"$u\",\"zone\":\"\"}" "d[\"result\"] == {\"changed\": True, \"partial\": False, \"previous\": \"home\"}"
  same "the default zone: nothing saved" "nmcli -g connection.zone con show t7" ""
  same "dummy7 in the default zone" "firewall-cmd --get-zone-of-interface=dummy7" "public"
  expectp network.zone "{\"uuid\":\"$u\",\"zone\":\"work\"}" "d[\"result\"][\"previous\"] == \"\""
  # a saved Wi-Fi password survives: NetworkManager keeps the secrets it is not sent
  expectp network.zone "{\"uuid\":\"$w\",\"zone\":\"home\"}" "d[\"result\"] == {\"changed\": True, \"partial\": False, \"previous\": \"\"}"
  same "Wi-Fi password kept" "nmcli -s -g 802-11-wireless-security.psk con show w9" "secret-for-the-test"
  same "Wi-Fi network in" "nmcli -g connection.zone con show w9" "home"
  for bad in "{\"uuid\":\"$u\",\"zone\":\"nosuch\"}" "{\"uuid\":\"00000000-0000-0000-0000-000000000000\",\"zone\":\"home\"}" "{\"uuid\":\"$u\",\"zone\":\"--all\"}" "{\"uuid\":\"$u;x\",\"zone\":\"home\"}" "{\"uuid\":\"$u\"}"; do
    expectp network.zone "$bad" "d[\"error\"][\"code\"] == \"bad-request\""
  done
  # The own DNS of a network: saved, applied to its interface now, and what it was returned for undoing
  q4="{\"servers\":[\"9.9.9.9#dns.quad9.net\",\"149.112.112.112#dns.quad9.net\"],\"ignore_auto\":true}"
  q6="{\"servers\":[\"2620:fe::fe#dns.quad9.net\"],\"ignore_auto\":true}"
  none="{\"servers\":[],\"ignore_auto\":false}"
  expectp network.dns "{\"uuid\":\"$u\",\"ipv4\":$q4,\"ipv6\":$q6,\"dot\":\"opportunistic\"}" "d[\"result\"] == {\"changed\": True, \"partial\": False, \"previous\": {\"ipv4\": {\"servers\": [], \"ignore_auto\": False}, \"ipv6\": {\"servers\": [], \"ignore_auto\": False}, \"dot\": \"default\"}}"
  same "DNS saved with the network" "nmcli -g ipv4.dns,ipv4.ignore-auto-dns,connection.dns-over-tls con show t7 | xargs" "9.9.9.9#dns.quad9.net,149.112.112.112#dns.quad9.net yes 1"
  same "DNS applied to dummy7 now" "nmcli -g IP4.DNS device show dummy7" "9.9.9.9#dns.quad9.net | 149.112.112.112#dns.quad9.net"
  same "IPv6 is off on t7: its servers left alone" "nmcli -g ipv6.dns con show t7" ""
  expectp network.dns "{\"uuid\":\"$u\",\"ipv4\":$q4,\"ipv6\":$q6,\"dot\":\"opportunistic\"}" "d[\"result\"][\"changed\"] is False"
  expectp network.dns "{\"uuid\":\"$u\",\"ipv4\":$none,\"ipv6\":$none,\"dot\":\"default\"}" "d[\"result\"][\"changed\"] is True and d[\"result\"][\"partial\"] is False"
  same "DNS back to the network own" "nmcli -g ipv4.dns,ipv4.ignore-auto-dns,connection.dns-over-tls con show t7 | xargs" "no -1"
  same "and applied" "nmcli -g IP4.DNS device show dummy7" ""
  expectp network.dns "{\"uuid\":\"$w\",\"ipv4\":$q4,\"ipv6\":$q6,\"dot\":\"yes\"}" "d[\"result\"][\"changed\"] is True and d[\"result\"][\"partial\"] is False"
  same "Wi-Fi password kept after DNS" "nmcli -s -g 802-11-wireless-security.psk con show w9" "secret-for-the-test"
  same "Wi-Fi DNS saved" "nmcli -g ipv6.dns,connection.dns-over-tls con show w9 | xargs" "2620:fe::fe#dns.quad9.net 2"
  for bad in "{\"uuid\":\"$u\",\"ipv4\":{\"servers\":[\"1.2.3\"],\"ignore_auto\":true},\"ipv6\":$none,\"dot\":\"yes\"}" "{\"uuid\":\"$u\",\"ipv4\":{\"servers\":[\"2620:fe::fe\"],\"ignore_auto\":true},\"ipv6\":$none,\"dot\":\"yes\"}" "{\"uuid\":\"$u\",\"ipv4\":{\"servers\":[\"9.9.9.9#bad_name\"],\"ignore_auto\":true},\"ipv6\":$none,\"dot\":\"yes\"}" "{\"uuid\":\"$u\",\"ipv4\":$none,\"ipv6\":$none,\"dot\":\"always\"}" "{\"uuid\":\"$u\",\"ipv4\":$none,\"dot\":\"yes\"}"; do
    expectp network.dns "$bad" "d[\"error\"][\"code\"] == \"bad-request\""
  done
  nmcli con add type dummy ifname pvpntest0 con-name pvpn-killswitch-ipv6 ipv4.method disabled ipv6.method manual ipv6.addresses fdeb:446c:912d:8da::/64 ipv6.dns ::1 > /dev/null
  p=$(nmcli -g connection.uuid con show pvpn-killswitch-ipv6)
  expectp network.dns "{\"uuid\":\"$p\",\"ipv4\":$q4,\"ipv6\":$q6,\"dot\":\"yes\"}" "d[\"error\"][\"code\"] == \"bad-request\""
  echo "network zone and DNS test (as root) passed"
  # At the computer, NetworkManager applies settings to an interface without a password (network-control); a
  # container session has no seat, so the test grants it as being at the computer would
  printf "polkit.addRule(function(a, s) { if (a.id == \"org.freedesktop.NetworkManager.network-control\") return polkit.Result.YES; });\n" > /etc/polkit-1/rules.d/49-test-at-the-computer.rules
  as_tester desktop network
  same "after the zone change and revert by tester" "nmcli -g connection.zone con show t7" "work"
  same "dummy7 back in" "firewall-cmd --get-zone-of-interface=dummy7" "work"
'
