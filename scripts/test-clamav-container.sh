#!/bin/sh
# Exercise the production adapter with ClamAV and one signature for a harmless exact text fixture.
# No network during scanning. Only the source adapter is copied into the disposable container.
set -eu
cd "$(dirname "$0")/.."
podman build -q -t sm-clam-test - >/dev/null <<'IMAGE'
FROM registry.fedoraproject.org/fedora:45
RUN dnf -yq --setopt=install_weak_deps=False install clamav nodejs && dnf clean all && useradd -m reader
USER reader
WORKDIR /home/reader
IMAGE
podman build -q -t sm-clam-fixture - >/dev/null <<'IMAGE'
FROM localhost/sm-clam-test
USER root
RUN printf "%s:11:SimpleManager.Harmless\n" "$(printf 'simple test' | md5sum | cut -d' ' -f1)" >/var/lib/clamav/fixture.hdb
USER reader
RUN mkdir inputs && printf 'simple test' > inputs/hit && printf 'just the control' > inputs/other && printf 'simple test' > external && ln -s ../external inputs/link
IMAGE
podman run --rm -i --network none sm-clam-fixture sh -ec '
cat > adapter.mts
node --experimental-strip-types --input-type=module <<JS
import { launchClam, parseEngine, ClamReport } from "./adapter.mts"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
const exe = "/usr/bin/clamscan"
const engine = parseEngine(execFileSync(exe, ["--version"], { encoding:"utf8" }))
assert.equal(engine.unavailable,null)
const scan = () => launchClam(exe, {LC_ALL:"C.UTF-8"}, new ClamReport("folder",engine,["/home/reader/inputs"],[]))
const result = await scan().finished
console.log(result)
assert.equal(result.phase, "completed")
assert.equal(result.reported, 1)
assert.equal(result.files, 2)
assert.equal(result.alerts[0].file, "/home/reader/inputs/hit")
assert.match(result.alerts[0].name, /SimpleManager.Harmless/)
assert.equal(readFileSync("inputs/hit", "utf8"), "simple test")
const task=scan()
task.cancel()
assert.equal((await task.finished).phase, "cancelled")
JS
' <src/main/clamav.ts
