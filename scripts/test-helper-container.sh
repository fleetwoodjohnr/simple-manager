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
  $h version | grep -q "\"protocol\": 7"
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
  echo "$out" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d[\"protocol\"] == 7 and d[\"tool\"] == \"snapper\" and d[\"count\"] == 2 and [p[\"number\"] for p in d[\"points\"]] == [7, 8] and d[\"points\"][1][\"ours\"] and not d[\"points\"][0][\"ours\"], d"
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
  # clean-system: only old crash dumps; installed packages kept downloads; old log entries
  mkdir -p /var/lib/systemd/coredump && cd /var/lib/systemd/coredump
  touch core.new keep.txt && touch -d "10 days ago" core.old keep.txt && ln -s /etc/passwd core.link
  out=$($h clean-system crash-dumps); echo "crash dumps: $out"
  echo "$out" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d[\"count\"] == 1, d"
  [ "$(ls | sort | tr "\n" " ")" = "core.link core.new keep.txt " ] && [ -s /etc/passwd ] || exit 1
  cd /
  dnf install -y -q --setopt=keepcache=1 systemd tree > /dev/null
  [ "$(find /var/cache/libdnf5 -name "*.rpm" | wc -l)" -gt 0 ] || exit 1
  daemon=/var/cache/dnf5daemon-server/@commandline-1/packages
  mkdir -p $daemon && head -c 5000000 /dev/urandom > $daemon/old.rpm && cp $daemon/old.rpm $daemon/new.rpm && touch -d "2 days ago" $daemon/old.rpm
  out=$($h clean-system package-downloads); echo "package downloads: $out"
  echo "$out" | python3 -c "import json,sys; d=json.load(sys.stdin); assert d[\"freed\"] > 5_000_000, d"
  [ "$(ls $daemon)" = new.rpm ] || exit 1
  [ "$(find /var/cache/libdnf5 -name "*.rpm" | wc -l)" = 0 ] && tree --version > /dev/null || exit 1
  mv /usr/bin/journalctl /usr/bin/journalctl.real
  printf "%s\n" "#!/bin/sh" "echo \"\$*\" > /tmp/journal.argv" > /usr/bin/journalctl && chmod 755 /usr/bin/journalctl
  $h clean-system logs | grep -q "\"freed\"" || exit 1
  grep -qx -- "--rotate --vacuum-time=14d" /tmp/journal.argv || exit 1
  $h clean-system old-snaps | grep -q "snap isn.t installed" || exit 1
  printf "%s\n" "#!/bin/sh" "echo \"\$*\" >> /tmp/snap.argv" "[ \"\$1\" = list ] && cat /tmp/snap.list; exit 0" > /usr/bin/snap && chmod 755 /usr/bin/snap
  printf "%s\n" "Name Version Rev Tracking Publisher Notes" "core24 1 10 latest/stable canonical base,disabled" "core24 2 11 latest/stable canonical base" "off 1 3 latest/stable me disabled" > /tmp/snap.list
  # snapd keeps a second name of each download in its cache. Here snap itself removes nothing, so the test takes its part
  snaps=/var/lib/snapd/snaps; cache=/var/lib/snapd/cache; old=$(printf %096d 1); used=$(printf %096d 2)
  mkdir -p $snaps $cache && head -c 3000000 /dev/urandom > $snaps/core24_10.snap && head -c 1000000 /dev/urandom > $snaps/core24_11.snap
  ln $snaps/core24_10.snap $cache/$old; ln $snaps/core24_11.snap $cache/$used; echo keep > $cache/notes
  sed -i "\$i [ \"\$1\" = remove ] \&\& rm $snaps/core24_10.snap" /usr/bin/snap
  out=$($h clean-system old-snaps); echo "old snaps: $out"
  echo "$out" | python3 -c "import json,sys; d=json.load(sys.stdin); assert 3_000_000 <= d[\"freed\"] < 4_000_000, d"
  [ "$(ls $cache | sort | tr "\n" ";")" = "$used;notes;" ] && [ ! -e $snaps/core24_10.snap ] && [ -e $snaps/core24_11.snap ] || { ls $cache $snaps; exit 1; }
  [ "$(cat /tmp/snap.argv | tr "\n" ";")" = "list --all;remove core24 --revision=10;" ] || { cat /tmp/snap.argv; exit 1; }
  $h clean-system /etc | grep -q "unexpected arguments" || exit 1
  $h clean-system | grep -q "unexpected arguments" || exit 1
  echo "clean-system: only its four words, only what they name"
  $h restore-point extra | grep -q "unexpected arguments" || exit 1
  echo "extra argument refused"
  if $h "../../etc/passwd" | grep -q "unknown verb"; then echo "arbitrary verb refused"; else exit 1; fi
  echo "helper container test passed"
'
