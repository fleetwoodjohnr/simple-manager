#!/bin/sh
# RustSec audit of sm-native's dependencies (native/Cargo.lock). Fails on any vulnerability except these two, which
# simple-setup-core pulls in for features sm-native doesn't use, so their code is not in the binary:
#   RUSTSEC-2026-0620 curve25519-dalek 4.1.3 (via spake2 and age's x25519)
#   RUSTSEC-2026-0387 crypto-bigint 0.5.5 (via age's p256)
# Checked 2026-12-13 on an unstripped release build: no curve25519, crypto_bigint, spake2, x25519, age or mdns symbols.
# Recheck whenever the simple-setup pin changes:
#   CARGO_PROFILE_RELEASE_STRIP=false cargo build --release --locked --manifest-path native/Cargo.toml --target-dir /tmp/sm-nostrip
#   nm -C /tmp/sm-nostrip/release/sm-native | grep -cE 'curve25519|crypto_bigint|spake2|x25519|age::'   # must print 0
set -eu
cd "$(dirname "$0")/.."
exec cargo audit --file native/Cargo.lock --ignore RUSTSEC-2026-0620 --ignore RUSTSEC-2026-0387
