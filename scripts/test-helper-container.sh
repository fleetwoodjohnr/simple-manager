#!/bin/sh
# Runs simple-manager-helper as root inside a throwaway Fedora container with its own network namespace, against
# real nftables rulesets. Never on the host: docs/TESTING.md.   scripts/test-helper-container.sh
set -eu
cd "$(dirname "$0")/.."
image=${SM_TEST_IMAGE:-registry.fedoraproject.org/fedora:45}
podman run --rm --cap-add NET_ADMIN --network private -v "$PWD/packaging/helper:/helper:ro,z" -v "$PWD/tests/fixtures:/fixtures:ro,z" "$image" sh -euc '
  dnf install -y -q nftables python3 > /dev/null
  h=/helper/simple-manager-helper
  check() { out=$($h nft-state); echo "$1: $out"; echo "$out" | python3 -c "import json,sys; d=json.load(sys.stdin); assert $2, d"; }
  check "empty ruleset" "d[\"tables\"] == 0 and d[\"input_chains\"] == [] and d[\"legacy_iptables\"] is False"
  nft add table inet filter
  nft "add chain inet filter input { type filter hook input priority 0; policy drop; }"
  check "input policy drop" "d[\"input_chains\"] == [{\"family\": \"inet\", \"table\": \"filter\", \"name\": \"input\", \"policy\": \"drop\"}]"
  nft "add chain inet filter output { type filter hook output priority 0; policy accept; }"
  nft "add table ip nat"
  check "output and nat chains are not input" "d[\"tables\"] == 2 and len(d[\"input_chains\"]) == 1"
  nft flush ruleset
  nft add table ip t
  nft "add chain ip t in { type filter hook input priority 0; }"
  check "input chain without policy defaults to accept" "d[\"input_chains\"][0][\"policy\"] == \"accept\""
  $h version | grep -q "\"protocol\": 5"
  # restore points: a stand-in snapper that records what it was asked (real snapshots need btrfs, which a rootless
  # container cannot mount)
  printf "%s\n" "#!/bin/sh" "echo \"\$*\" >> /tmp/snapper.argv" \
    "case \"\$*\" in" \
    "  \"--jsonout list-configs\") cat /tmp/configs.json ;;" \
    "  \"--jsonout -c root list\") echo \"{\\\"root\\\": [{\\\"number\\\": 0, \\\"type\\\": \\\"single\\\"}, {\\\"number\\\": 7, \\\"type\\\": \\\"pre\\\", \\\"date\\\": \\\"2026-12-20 10:00:00\\\", \\\"description\\\": \\\"dnf\\\"}, {\\\"number\\\": 8, \\\"type\\\": \\\"single\\\", \\\"description\\\": \\\"Simple Manager restore point\\\"}]}\" ;;" \
    "  *create*) echo 42 ;;" \
    "  *) exit 1 ;;" \
    "esac" > /usr/bin/snapper
  chmod 755 /usr/bin/snapper
  echo "{\"configs\": [{\"config\": \"home\", \"subvolume\": \"/home\"}]}" > /tmp/configs.json
  $h restore-point | grep -q "neither snapper (with a configuration for the system) nor Timeshift" || exit 1
  if grep -q create /tmp/snapper.argv; then exit 1; fi
  echo "no root configuration: refused, nothing made"
  echo "{\"configs\": [{\"config\": \"root\", \"subvolume\": \"/\"}]}" > /tmp/configs.json
  out=$($h restore-points); echo "restore points: $out"
  echo "$out" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d[\"protocol\"] == 5 and d[\"tool\"] == \"snapper\" and d[\"count\"] == 2 and [p[\"number\"] for p in d[\"points\"]] == [7, 8] and d[\"points\"][1][\"ours\"] and not d[\"points\"][0][\"ours\"], d"
  out=$($h restore-point); echo "restore point: $out"
  echo "$out" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d[\"number\"] == 42, d"
  grep -qx -- "-c root create --type single --cleanup-algorithm number --description Simple Manager restore point --print-number" /tmp/snapper.argv || exit 1
  echo "create: the exact argv"
  # Timeshift, when snapper has no configuration for the system: a stand-in (tests/fixtures/timeshift-standin)
  echo "{\"configs\": []}" > /tmp/configs.json
  cp /fixtures/timeshift-standin /usr/bin/timeshift
  mkdir -p /etc/timeshift && echo "{\"backup_device_uuid\": \"\"}" > /etc/timeshift/timeshift.json
  $h restore-point | grep -q "nor Timeshift (with a backup device) is set up" || exit 1
  if grep -q create /tmp/ts.argv 2> /dev/null; then exit 1; fi
  echo "Timeshift without a backup device: refused, nothing made"
  echo "{\"backup_device_uuid\": \"1b2c3d4e\"}" > /etc/timeshift/timeshift.json
  out=$($h restore-points); echo "Timeshift, none yet: $out"
  echo "$out" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d[\"tool\"] == \"timeshift\" and d[\"count\"] == 0, d"
  printf "%s\n" "2026-12-19_10-00-01|D|" "2026-12-19_18-30-00|O|DB backup" > /tmp/ts.rows
  out=$($h restore-points); echo "Timeshift restore points: $out"
  echo "$out" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d[\"count\"] == 2 and [(p[\"number\"], p[\"date\"], p[\"type\"], p[\"description\"], p[\"ours\"]) for p in d[\"points\"]] == [(0, \"2026-12-19 10:00:01\", \"D\", \"\", False), (1, \"2026-12-19 18:30:00\", \"O\", \"DB backup\", False)], d"
  out=$($h restore-point); echo "Timeshift restore point: $out"
  echo "$out" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d[\"tool\"] == \"timeshift\" and d[\"number\"] == 2 and d[\"date\"] == \"2026-12-20 12:00:00\", d"
  grep -qx -- "--create --scripted --yes --comments Simple Manager restore point --tags O" /tmp/ts.argv || exit 1
  echo "Timeshift create: the exact argv, and the new snapshot found in its list"
  touch /tmp/ts.garble
  $h restore-points | grep -q "Timeshift couldn.t list the snapshots" || exit 1
  echo "a list it can not read: refused, no count made up"
  $h restore-point extra | grep -q "unexpected arguments" || exit 1
  echo "extra argument refused"
  if $h "../../etc/passwd" | grep -q "unknown verb"; then echo "arbitrary verb refused"; else exit 1; fi
  echo "helper container test passed"
'
