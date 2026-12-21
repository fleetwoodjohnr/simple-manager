#!/bin/sh
# Automation's timers on a real systemd, in a Fedora container, never on this computer: the unit files the app writes
# (src/main/automation.ts, taken from the unit tests' own output) pass systemd's verifier, enable as a user's timers
# with the next run in the future, start their service, and disable again, with the same systemctl calls main makes.
#   scripts/test-automation-container.sh [fedora release]
set -eu
cd "$(dirname "$0")/.."
image=registry.fedoraproject.org/fedora:${1:-45}
units=$(mktemp -d)
name=sm-auto-test-$$
trap 'podman rm -f "$name" > /dev/null 2>&1 || true; rm -rf "$units"' EXIT
# The installed package lives in a folder with a space, as the app does: it must be quoted and started
SM_UNITS_DIR="$units" SM_UNITS_EXE="/opt/Simple Manager/simple-manager" npx vitest run tests/unit/automation.test.ts > /dev/null
chmod -R a+rX "$units"
podman build -q -t sm-auto-test - > /dev/null <<IMAGE
FROM $image
RUN dnf -y -q install systemd util-linux systemd-container && dnf clean all && useradd -m t && loginctl enable-linger t 2>/dev/null || mkdir -p /var/lib/systemd/linger && touch /var/lib/systemd/linger/t
CMD ["/sbin/init"]
IMAGE
podman run -d --name "$name" --systemd=always -v "$units:/units:ro,z" sm-auto-test > /dev/null
podman exec "$name" sh -euc '
fail() { echo "FAIL: $*"; exit 1; }
for i in $(seq 1 30); do systemctl is-system-running 2>/dev/null | grep -qE "running|degraded" && break; sleep 1; done
systemctl start user@$(id -u t).service || fail "the user manager did not start"
for i in $(seq 1 20); do [ -S /run/user/$(id -u t)/bus ] && break; sleep 1; done
u() { runuser -u t -- env XDG_RUNTIME_DIR=/run/user/$(id -u t) DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u t)/bus "$@"; }
d=/home/t/.config/systemd/user
mkdir -p "/opt/Simple Manager" && cp /usr/bin/true "/opt/Simple Manager/simple-manager"
u mkdir -p $d && cp /units/* $d/ && chown -R t $d
u systemctl --user daemon-reload
for id in checkup updates malware security cleanup profile-work; do
  u systemd-analyze --user verify $d/simple-manager-$id.service $d/simple-manager-$id.timer || fail "verify $id"
  u systemctl --user enable --now simple-manager-$id.timer 2>&1 || fail "enable $id"
  u systemctl --user restart simple-manager-$id.timer
  out=$(u systemctl --user show simple-manager-$id.timer -p ActiveState -p NextElapseUSecRealtime)
  echo "$out" | grep -q "ActiveState=active" || fail "$id timer not active: $out"
  echo "$out" | grep -qE "NextElapseUSecRealtime=[A-Z][a-z]{2} " || fail "$id has no next run: $out"
  u systemctl --user start simple-manager-$id.service || fail "start $id service"
  [ "$(u systemctl --user show simple-manager-$id.service -p Result --value)" = success ] || fail "$id service result"
done
# Each schedule as the app wrote it, and when systemd runs it next: checkup every day at 06:15, the others on Monday,
# Wednesday or Friday at 21:40 (local time)
grep -q "^OnCalendar=\*-\*-\* 06:15:00$" $d/simple-manager-checkup.timer && grep -q "^OnCalendar=Mon,Wed,Fri \*-\*-\* 21:40:00$" $d/simple-manager-updates.timer || fail "schedules"
u systemctl --user show simple-manager-checkup.timer -p NextElapseUSecRealtime --value | grep -q " 06:15:00 " || fail "checkup not next at 06:15"
for id in updates malware security cleanup; do
  u systemctl --user show simple-manager-$id.timer -p NextElapseUSecRealtime --value | grep -qE "^(Mon|Wed|Fri) .* 21:40:00 " || fail "$id not next on Mon, Wed or Fri at 21:40"
done
# The switch to a profile: next at 07:30 local time
u systemctl --user show simple-manager-profile-work.timer -p NextElapseUSecRealtime --value | grep -q " 07:30:00 " || fail "profile timer not at 07:30"
# Off: disabled, files removed, daemon reloaded
for id in checkup updates malware security cleanup profile-work; do
  u systemctl --user disable --now simple-manager-$id.timer > /dev/null 2>&1
  rm -f $d/simple-manager-$id.timer $d/simple-manager-$id.service
done
u systemctl --user daemon-reload
[ "$(u systemctl --user is-enabled simple-manager-checkup.timer 2>&1 || true)" != enabled ] || fail "still enabled"
echo "OK: timers verified, enabled, started their service, and disabled"
'
