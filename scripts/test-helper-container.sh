#!/bin/sh
# Runs simple-manager-helper as root inside a throwaway Fedora container with its own network namespace, against
# real nftables rulesets. Never on the host: docs/TESTING.md.   scripts/test-helper-container.sh
set -eu
cd "$(dirname "$0")/.."
image=${SM_TEST_IMAGE:-registry.fedoraproject.org/fedora:45}
podman run --rm --cap-add NET_ADMIN --network private -v "$PWD/packaging/helper:/helper:ro,z" "$image" sh -euc '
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
  $h version | grep -q "\"protocol\": 3"
  if $h "../../etc/passwd" | grep -q "unknown verb"; then echo "arbitrary verb refused"; else exit 1; fi
  echo "helper container test passed"
'
