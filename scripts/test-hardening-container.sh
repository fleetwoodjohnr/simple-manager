#!/bin/sh
# Fedora Firewall GUI's own helper (5307b4d, tests/fixtures) sets balanced DNS, local names and the balanced crypto
# policy with SSH settings, as on a real computer; Simple Manager's helper then takes them over. Checked against what
# the system itself reports: systemd-resolved over D-Bus, sshd -T, the crypto policy and NetworkManager's settings
# must be the same before and after. Then: an edited file is refused, a failing sshd check puts everything back, and
# Simple Manager's own levels work. In a Fedora container with systemd, never on this computer.
set -eu
cd "$(dirname "$0")/.."
image=${SM_TEST_IMAGE:-registry.fedoraproject.org/fedora:45}
name=sm-hardening-test-$$
podman build -q -t sm-hardening-test - > /dev/null <<EOF
FROM $image
RUN dnf -y -q install systemd systemd-resolved openssh-server NetworkManager crypto-policies-scripts python3 && dnf clean all
# Rootless containers can't apply these units' sandboxing; the test relaxes it (never shipped)
RUN for u in systemd-resolved NetworkManager; do mkdir -p /etc/systemd/system/\$u.service.d && printf '[Service]\nProtectSystem=no\nProtectHome=no\nProtectClock=no\nProtectKernelLogs=no\nProtectKernelModules=no\nProtectKernelTunables=no\nProtectControlGroups=no\nProtectHostname=no\nRestrictNamespaces=no\nPrivateDevices=no\nPrivateTmp=no\nNoNewPrivileges=no\nSystemCallFilter=\nCapabilityBoundingSet=\nMemoryDenyWriteExecute=no\nDevicePolicy=auto\nPrivateNetwork=no\nRestrictSUIDSGID=no\nLockPersonality=no\nRestrictRealtime=no\nRemoveIPC=no\nSystemCallArchitectures=\nRestrictAddressFamilies=\n' > /etc/systemd/system/\$u.service.d/test.conf; done
CMD ["/sbin/init"]
EOF
podman run -d --name "$name" --systemd=always --cap-add NET_ADMIN -v "$PWD/packaging/helper:/src/helper:ro,z" -v "$PWD/tests/fixtures:/src/fixtures:ro,z" sm-hardening-test > /dev/null
trap 'podman rm -f "$name" > /dev/null 2>&1 || true' EXIT
podman exec "$name" sh -euc '
for i in $(seq 60); do s=$(systemctl is-system-running 2>/dev/null || true); [ "$s" = running ] || [ "$s" = degraded ] && break; sleep 1; done
systemctl enable --now systemd-resolved NetworkManager sshd > /dev/null 2>&1 || true
for u in systemd-resolved NetworkManager sshd; do systemctl is-active --quiet $u || { echo "FAIL: $u did not start"; systemctl status $u --no-pager | tail -20; exit 1; }; done
ff=/src/fixtures/firewall-gui-helper-5307b4d
sm=/src/helper/simple-manager-helper
fail() { echo "FAIL: $*"; exit 1; }
ok() { echo "ok   $*"; }
effective() {
  for p in DNSOverTLS DNSSEC LLMNR MulticastDNS; do busctl get-property org.freedesktop.resolve1 /org/freedesktop/resolve1 org.freedesktop.resolve1.Manager $p; done
  # OpenSSH 10 prints these capitalised; an empty answer must never compare equal to another
  ssh=$(sshd -T | grep -i -E "^(permitrootlogin|permitemptypasswords|x11forwarding|maxauthtries|passwordauthentication|kbdinteractiveauthentication|logingracetime|ciphers|macs|kexalgorithms) " | sort)
  [ $(echo "$ssh" | grep -c .) -ge 10 ] || { echo "sshd -T printed too little: $ssh" >&2; exit 1; }
  echo "$ssh"
  update-crypto-policies --show
  NetworkManager --print-config 2>/dev/null | grep -E "^connection.mdns" || echo "connection.mdns unset"
}
reset() {
  rm -f /etc/systemd/resolved.conf.d/90-simple-manager.conf /etc/NetworkManager/conf.d/90-simple-manager-mdns.conf /etc/ssh/sshd_config.d/49-simple-manager.conf /etc/simple-manager/hardening.json
  update-crypto-policies --set DEFAULT > /dev/null
  systemctl reset-failed systemd-resolved
  python3 $ff apply-dns balanced > /dev/null && python3 $ff enable-local-names > /dev/null && python3 $ff apply-crypto balanced > /dev/null
}
ffgui_files="/etc/systemd/resolved.conf.d/90-firewall-gui.conf /etc/NetworkManager/conf.d/90-firewall-gui-mdns.conf /etc/ssh/sshd_config.d/49-firewall-gui.conf /etc/firewall-gui/hardening.json"

reset
for f in $ffgui_files; do [ -f $f ] || fail "Fedora Firewall GUI did not write $f"; done
before=$(effective)
echo "$before" | grep -q "s \"opportunistic\"" || fail "balanced DNS not in effect: $before"
echo "$before" | grep -q "DEFAULT:NO-SHA1" || fail "balanced policy not in effect"
echo "$before" | grep -q "^MaxAuthTries 3$" && echo "$before" | grep -q "^PermitRootLogin no$" || fail "Fedora Firewall GUI s SSH settings not in effect: $before"

# levels wait until it is taken over
$sm dns-level strict | grep -q "take them over first" || fail "a level was allowed while Fedora Firewall GUI s files are here"
ok "levels refused while Fedora Firewall GUI s files are here"

# through pkexec the helper inherits the umask of the user: a strict one must not hide the state from the app
out=$(umask 077; $sm adopt-firewall-gui) || fail "adopt: $out"
runuser -u nobody -- cat /etc/simple-manager/hardening.json > /dev/null || fail "the state is unreadable for a user"
echo "$out" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d[\"adopted\"][\"dns\"]=={\"level\":\"balanced\",\"local_names\":True}, d; assert d[\"adopted\"][\"crypto\"][\"previous_policy\"]==\"DEFAULT\", d; assert len(d[\"removed\"])==4, d" || fail "adopt answered $out"
after=$(effective)
[ "$before" = "$after" ] || { echo "before:"; echo "$before"; echo "after:"; echo "$after"; fail "the settings in effect changed"; }
ok "taken over: the same settings in effect (resolved, sshd -T, crypto policy, NetworkManager)"
for f in $ffgui_files; do [ ! -e $f ] || fail "$f is still here"; done
[ ! -e /etc/firewall-gui ] || fail "/etc/firewall-gui is still here"
for f in /etc/systemd/resolved.conf.d/90-simple-manager.conf /etc/NetworkManager/conf.d/90-simple-manager-mdns.conf /etc/ssh/sshd_config.d/49-simple-manager.conf /etc/simple-manager/hardening.json; do [ -f $f ] || fail "$f missing"; done
[ "$(stat -c %a /etc/ssh/sshd_config.d/49-simple-manager.conf)" = 600 ] || fail "sshd drop-in mode"
[ "$(stat -c %a /etc/simple-manager/hardening.json)" = 644 ] || fail "state mode"
ok "its files removed, Simple Manager s in place"
$sm adopt-firewall-gui | grep -q "aren.t here" || fail "a second take-over was not refused"

# Simple Manager s own levels now
out=$($sm dns-level strict) || fail "dns-level strict: $out"
busctl get-property org.freedesktop.resolve1 /org/freedesktop/resolve1 org.freedesktop.resolve1.Manager DNSOverTLS | grep -q "s \"yes\"" || fail "strict DNS not in effect"
busctl get-property org.freedesktop.resolve1 /org/freedesktop/resolve1 org.freedesktop.resolve1.Manager MulticastDNS | grep -q "s \"resolve\"" || fail "local names lost"
ok "dns-level strict in effect (resolved reports DNSOverTLS yes), local names kept"
out=$($sm local-names off) || fail "local-names off: $out"
[ ! -e /etc/NetworkManager/conf.d/90-simple-manager-mdns.conf ] || fail "local-names off left its NetworkManager file"
busctl get-property org.freedesktop.resolve1 /org/freedesktop/resolve1 org.freedesktop.resolve1.Manager MulticastDNS | grep -q "s \"no\"" || fail "MulticastDNS not back to no"
ok "local names off"
out=$($sm crypto-level off) || fail "crypto-level off: $out"
[ "$(update-crypto-policies --show)" = DEFAULT ] || fail "the policy from before was not put back"
[ ! -e /etc/ssh/sshd_config.d/49-simple-manager.conf ] || fail "sshd drop-in left after off"
ok "crypto-level off: the policy from before Fedora Firewall GUI (DEFAULT) back, SSH settings removed"
out=$($sm crypto-level strict) || fail "crypto-level strict: $out"
[ "$(update-crypto-policies --show)" = FUTURE ] || fail "strict policy"
sshd -T | grep -qi "^passwordauthentication yes" || fail "passwords turned off with no SSH key"
sshd -T | grep -qi "^permitrootlogin no" || fail "strict SSH settings not in effect"
ok "crypto-level strict: FUTURE, passwords left on (no key)"
$sm crypto-level off > /dev/null
$sm dns-level off > /dev/null
[ ! -e /etc/systemd/resolved.conf.d/90-simple-manager.conf ] || fail "dns-level off left its file"

# an edited file is refused, with nothing changed
reset
echo "PermitRootLogin yes" >> /etc/ssh/sshd_config.d/49-firewall-gui.conf
sums=$(md5sum $ffgui_files)
$sm adopt-firewall-gui | grep -q "differs from what Fedora Firewall GUI sets" || fail "an edited file was not refused"
[ "$sums" = "$(md5sum $ffgui_files)" ] && [ ! -e /etc/simple-manager/hardening.json ] || fail "a refused take-over changed something"
ok "an edited file is refused, nothing changed"

# sshd refusing the result puts everything back
reset
printf "Bogus yes\n" > /etc/ssh/sshd_config.d/10-broken.conf
sums=$(md5sum $ffgui_files)
$sm adopt-firewall-gui | grep -q "sshd" || fail "a failing sshd check did not stop the take-over"
[ "$sums" = "$(md5sum $ffgui_files)" ] || fail "Fedora Firewall GUI s files not put back"
for f in /etc/systemd/resolved.conf.d/90-simple-manager.conf /etc/NetworkManager/conf.d/90-simple-manager-mdns.conf /etc/ssh/sshd_config.d/49-simple-manager.conf /etc/simple-manager/hardening.json; do [ ! -e $f ] || fail "$f left after a rollback"; done
rm /etc/ssh/sshd_config.d/10-broken.conf
[ "$(effective)" = "$before" ] || fail "settings in effect differ after the rollback"
ok "a failing sshd check puts everything back"
# restarts in quick succession: systemd would refuse the sixth start within 10 s, leaving lookups broken
out=$($sm adopt-firewall-gui) || fail "adopt after the rollback: $out"
for l in off basic balanced strict off basic balanced strict; do out=$($sm dns-level $l) || fail "dns-level $l in quick succession: $out"; done
systemctl is-active --quiet systemd-resolved || fail "systemd-resolved left stopped"
ok "eight level changes in a row: resolved restarted each time"

# the SSH server off and on, with its socket too: nothing may answer on port 22 while off
answers() { python3 -c "import socket; socket.create_connection((\"127.0.0.1\", 22), 3)" 2>/dev/null; }
rm -f /etc/ssh/sshd_config.d/49-simple-manager.conf
# from a clean start: the reloads above, close together, can leave sshd down until systemd restarts it 42 s later
start() { systemctl reset-failed $1 > /dev/null 2>&1 || true; { systemctl enable $1 && systemctl restart $1; } > /tmp/start.log 2>&1 || { cat /tmp/start.log; systemctl status $1 --no-pager -l | tail -20; fail "$1 did not start"; }; }
start sshd; sleep 1; answers || { systemctl status sshd --no-pager -l | tail -20; fail "sshd does not answer before the test"; }
out=$($sm ssh-server off) || fail "ssh-server off: $out"
! systemctl is-active --quiet sshd && ! systemctl is-enabled --quiet sshd && ! answers || fail "sshd still on after off: $out"
ok "ssh-server off: stopped, disabled, port 22 closed"
out=$($sm ssh-server on) || fail "ssh-server on: $out"
sleep 1; systemctl is-active --quiet sshd && systemctl is-enabled --quiet sshd && answers || fail "sshd not back on: $out"
ok "ssh-server on: running, enabled, answering"
systemctl disable --now sshd > /dev/null 2>&1; start sshd.socket; answers || fail "the socket does not answer"
out=$($sm ssh-server off) || fail "ssh-server off with the socket: $out"
! systemctl is-active --quiet sshd.socket && ! systemctl is-enabled --quiet sshd.socket && ! answers || fail "the socket is still on: $out"
ok "ssh-server off: a socket that would start it is off too"
echo "hardening container test passed"
'
