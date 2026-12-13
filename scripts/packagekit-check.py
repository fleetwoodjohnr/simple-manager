"""Drives the real sidecar against a real PackageKit, as an ordinary user, inside a throwaway container.

A text polkit agent (pkttyagent) registered for the sidecar's process stands in for the desktop's password prompt;
this script answers it with whatever password the current step wants. Run by scripts/test-packagekit-container.sh,
never on the host.
Usage: packagekit-check.py <user password> <package the manager refuses> <a package cowsay needs> <package only our check protects>
                           <package with a signed update> <package with an update from a repository without signature checks>
"""
import json
import os
import pty
import signal
import subprocess
import sys
import termios
import threading
import time

sys.stdout.reconfigure(line_buffering=True)
password, protected, needed, ours, signed, unsigned = sys.argv[1:7]
sidecar = subprocess.Popen([sys.executable, "-I", "/src/py/sm_py.py"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
answer = {"password": "", "prompts": 0}

agent, fd = pty.fork()
if agent == 0:
    os.execv("/usr/bin/pkttyagent", ["pkttyagent", "--process", str(sidecar.pid)])


def answer_prompts():
    buf = b""
    while True:
        try:
            chunk = os.read(fd, 1024)
        except OSError:
            return
        if not chunk:
            return
        buf += chunk
        sys.stderr.write("agent: " + chunk.decode(errors="replace").replace("\r", "").replace("\n", "\n       ") + "\n")
        if b"assword" in buf:
            answer["prompts"] += 1
            # The agent may print the prompt before turning echo off, which flushes anything typed sooner:
            # wait until echo is off (the master reports the terminal's settings).
            deadline = time.time() + 30
            while termios.tcgetattr(fd)[3] & termios.ECHO and time.time() < deadline:
                time.sleep(0.02)
            os.write(fd, answer["password"].encode() + b"\n")
            buf = b""


threading.Thread(target=answer_prompts, daemon=True).start()
time.sleep(1.5)  # let the agent register
next_id = [0]


def too_slow(_sig, _frame):
    print(f"FAIL request {next_id[0]} had no answer within 10 minutes")
    os._exit(1)


signal.signal(signal.SIGALRM, too_slow)


def ask(method, **params):
    next_id[0] += 1
    sidecar.stdin.write(json.dumps({"id": next_id[0], "method": method, "params": params}) + "\n")
    sidecar.stdin.flush()
    signal.alarm(600)
    reply = json.loads(sidecar.stdout.readline())
    signal.alarm(0)
    assert reply["id"] == next_id[0], reply
    return reply


def check(label, ok, detail):
    print(("ok   " if ok else "FAIL ") + label + ("" if ok else f": {json.dumps(detail)[:1500]}"))
    if not ok:
        sys.exit(1)


def version(name):
    for argv in (["rpm", "-q", "--qf", "%{VERSION}-%{RELEASE}", name], ["dpkg-query", "-W", "-f", "${Version}", name]):
        try:
            return subprocess.run(argv, capture_output=True, text=True).stdout.strip()
        except FileNotFoundError:
            continue


def installed(name):
    for argv in (["rpm", "-q", name], ["dpkg-query", "-W", "-f", "${Status}", name]):
        try:
            r = subprocess.run(argv, capture_output=True, text=True)
        except FileNotFoundError:
            continue
        return r.returncode == 0 and ("not-installed" not in r.stdout and "deinstall" not in r.stdout)
    raise SystemExit("no rpm or dpkg-query")


for bad in ("-rf", "a b", "x;y", "", "../etc"):
    r = ask("packages.plan_remove", name=bad)
    check(f"refuses the name {bad!r}", r.get("error", {}).get("code") == "bad-request", r)

r = ask("packages.plan_remove", name="cowsay")
plan = r.get("result", {})
check("plan for cowsay: not blocked, cowsay selected, everything a removal",
      plan.get("blocked") == [] and any(p["name"] == "cowsay" and p["role"] == "selected" for p in plan.get("plan", []))
      and all(p["action"] == "remove" for p in plan["plan"]), r)
print(f"     {len(plan['plan'])} packages: " + ", ".join(f"{p['name']} ({p['role']})" for p in plan["plan"][:8]))
expect = [p["id"] for p in plan["plan"]]

r = ask("packages.plan_remove", name=needed)
res = r.get("result", {})
roles = {p["name"]: p["role"] for p in res.get("plan", [])}
# apt plans the dependents' removal too (never calling cowsay unused); dnf5's PackageKit backend refuses, naming them
check(f"plan for {needed}: cowsay goes too, or is named as needing it",
      roles.get(needed) == "selected" and roles.get("cowsay") in ("dependent", "other") or any("cowsay" in b and "need it" in b for b in res.get("blocked", [])), r)
print("     " + (" | ".join(res["blocked"]) or ", ".join(f"{p['name']} ({p['role']})" for p in res["plan"][:8])))

r = ask("packages.plan_remove", name=ours)
check(f"plan for {ours} is blocked by Simple Manager's own check", any(ours in b for b in r.get("result", {}).get("blocked", [])), r)
print("     " + " | ".join(r["result"]["blocked"]))

r = ask("packages.plan_remove", name=protected)
check(f"plan for {protected} is blocked", bool(r.get("result", {}).get("blocked")), r)
print("     " + " | ".join(r["result"]["blocked"]))
r = ask("packages.remove", name=protected, expect=[p["id"] for p in r["result"]["plan"]] or ["x"])
check(f"removing {protected} is refused before any password prompt", r.get("error", {}).get("code") == "blocked" and answer["prompts"] == 0, r)

r = ask("packages.plan_remove", name="not-a-package-anywhere")
check("a package that isn't installed", r.get("error", {}).get("code") == "not-installed", r)

r = ask("packages.remove", name="cowsay", expect=expect[:-1] if len(expect) > 1 else expect + ["extra;1;noarch;x"])
check("a plan that differs from the reviewed one is refused", r.get("error", {}).get("code") == "changed" and answer["prompts"] == 0, r)

answer["password"] = "wrong"
r = ask("packages.remove", name="cowsay", expect=expect)
check("wrong password: not removed", r.get("error", {}).get("code") == "not-authorized" and answer["prompts"] >= 1 and installed("cowsay"), r)

answer["password"] = password
r = ask("packages.remove", name="cowsay", expect=expect)
res = r.get("result", {})
check("right password: removed and verified", res.get("success") is True and res.get("still_installed") is False and not installed("cowsay"), r)

r = ask("packages.plan_remove", name="cowsay")
check("cowsay is gone", r.get("error", {}).get("code") == "not-installed", r)

# Updates
prompts = answer["prompts"]
r = ask("packages.updates")
updates = {u["name"]: u for u in r.get("result", {}).get("updates", [])}
check(f"updates list {signed} and {unsigned}, with the installed versions", signed in updates and unsigned in updates
      and updates[signed]["installed"] == version(signed) and updates[signed]["security"] in ("yes", "no", "unknown"), r)
print(f"     {len(updates)} updates; {signed} {updates[signed]['installed']} → {updates[signed]['version']} from {updates[signed]['repo']}"
      + (f"; {r['result']['refresh_problem']}" if r["result"].get("refresh_problem") else ""))
for bad in ([], ["-x;1;noarch;r"], ["a;1;x86_64;r\n"]):
    r = ask("packages.plan_update", ids=bad)
    check(f"refuses the ids {bad!r}", r.get("error", {}).get("code") == "bad-request", r)
fake = f"{signed};999-1;{updates[signed]['arch']};{updates[signed]['repo']}"
r = ask("packages.plan_update", ids=[fake])
check("an update that isn't offered is refused", r.get("error", {}).get("code") == "changed", r)

r = ask("packages.plan_update", ids=[updates[unsigned]["id"]])
check(f"{unsigned}, from a repository without signature checks, is blocked", any("Signature checking is turned off" in b for b in r.get("result", {}).get("blocked", [])), r)
print("     " + " | ".join(r["result"]["blocked"]))
r = ask("packages.update", ids=[updates[unsigned]["id"]], expect=[p["id"] for p in r["result"]["plan"]])
check(f"updating {unsigned} is refused before any password prompt", r.get("error", {}).get("code") == "blocked" and answer["prompts"] == prompts and version(unsigned) == updates[unsigned]["installed"], r)

r = ask("packages.plan_update", ids=[updates[signed]["id"]])
plan = r.get("result", {})
check(f"plan for {signed}: not blocked, an update", plan.get("blocked") == [] and any(p["id"] == updates[signed]["id"] and p["action"] == "update" for p in plan.get("plan", [])), r)
expect = [p["id"] for p in plan["plan"]]
r = ask("packages.update", ids=[updates[signed]["id"]], expect=expect + ["extra;1;noarch;x"])
check("an update plan that differs from the reviewed one is refused", r.get("error", {}).get("code") == "changed" and answer["prompts"] == prompts, r)

answer["password"] = "wrong"
r = ask("packages.update", ids=[updates[signed]["id"]], expect=expect)
check("wrong password: not updated", r.get("error", {}).get("code") == "not-authorized" and answer["prompts"] > prompts and version(signed) == updates[signed]["installed"], r)
answer["password"] = password
r = ask("packages.update", ids=[updates[signed]["id"]], expect=expect)
res = r.get("result", {})
check("right password: updated and verified", res.get("updated") == [updates[signed]["id"]] and res.get("not_updated") == [] and version(signed) == updates[signed]["version"].split(":")[-1], r)
r = ask("packages.updates")
check(f"{signed} is no longer offered; {unsigned} still is", signed not in {u["name"] for u in r["result"]["updates"]} and unsigned in {u["name"] for u in r["result"]["updates"]}, r)

# Release notes read on demand (the list skips them after its time budget)
r = ask("packages.update_detail", id=updates[unsigned]["id"])
check("release notes for one update can be read on their own", "error" not in r and (r["result"] is None or isinstance(r["result"].get("notes"), str)), r)
# Who else offers a package: a GitHub release file may replace it only when no repository does
r = ask("packages.origin", name="sm-gh")
check("sm-gh, installed from a file, is offered by no repository", r.get("result") == {"offered_by": []}, r)
r = ask("packages.origin", name=unsigned)
check(f"{unsigned}, installed from a file, is also offered by a repository", len(r.get("result", {}).get("offered_by", [])) > 0, r)
print(f"     {unsigned}: {r['result']['offered_by']}")
r = ask("packages.origin", name="bash")  # the very version installed is offered: dnf's unfiltered Resolve hides that copy
check("bash is offered by the distribution's repository", len(r.get("result", {}).get("offered_by", [])) > 0, r)
print(f"     bash: {r['result']['offered_by']}")

# Package files: a verified GitHub download, which only updates the package of the same name (/files, made by the
# container script: sm-gh 1 and 3 around the installed 2, and a file that calls itself sudo 99)
files = sorted(os.listdir("/files"))
f = lambda stem: "/files/" + next(n for n in files if n.startswith(stem))
before = version("sudo")
r = ask("packages.plan_file", path=f("evil"), name="sm-gh")
check("a file holding another package (sudo 99) is blocked", any("The file holds sudo, not sm-gh" in b for b in r.get("result", {}).get("blocked", [])), r)
prompts = answer["prompts"]
r = ask("packages.install_file", path=f("evil"), name="sm-gh", expect=[p["id"] for p in r["result"]["plan"]])
check("installing it is refused before any password prompt", r.get("error", {}).get("code") == "blocked" and answer["prompts"] == prompts and version("sudo") == before, r)
r = ask("packages.plan_file", path=f("sm-gh-1"), name="sm-gh")
check("an older file is blocked as a downgrade", "It would downgrade packages." in r.get("result", {}).get("blocked", []), r)
r = ask("packages.plan_file", path=f("sm-gh-3"), name="sm-gh")
plan = r.get("result", {})
check("the newer file plans as an update of sm-gh", plan.get("blocked") == [] and [p["action"] for p in plan.get("plan", []) if p["name"] == "sm-gh"] == ["update"], r)
expect = [p["id"] for p in plan["plan"]]
r = ask("packages.install_file", path=f("sm-gh-3"), name="sm-gh", expect=expect + ["extra;1;noarch;x"])
check("a file plan that differs from the reviewed one is refused", r.get("error", {}).get("code") == "changed" and answer["prompts"] == prompts, r)
answer["password"] = "wrong"
r = ask("packages.install_file", path=f("sm-gh-3"), name="sm-gh", expect=expect)
check("wrong password: not installed", r.get("error", {}).get("code") == "not-authorized" and answer["prompts"] > prompts and version("sm-gh").startswith("2"), r)
answer["password"] = password
r = ask("packages.install_file", path=f("sm-gh-3"), name="sm-gh", expect=expect)
check("right password: updated and verified", r.get("result", {}).get("updated") is True and version("sm-gh").startswith("3"), r)

# Fresh installs from a verified file (the install wizard): sm-new isn't installed; sm-needy needs sm-unsigned 2,
# which only the unsigned repository has
r = ask("packages.plan_new_file", path=f("evil"))
check("a new file naming a package the system has or offers (sudo 99) is blocked", any("sudo is already installed" in b or "sudo is offered by" in b for b in r.get("result", {}).get("blocked", [])), r)
r = ask("packages.plan_new_file", path=f("sm-gh-1"))
check("a new file holding an installed package (sm-gh 1) is blocked", any("sm-gh is already installed" in b for b in r.get("result", {}).get("blocked", [])), r)
r = ask("packages.plan_new_file", path=f("sm-needy"))
# (apt calls a local-folder repository "local", as it calls a file: there it is refused as a second package in the file)
check("a new file needing a package from the unsigned repository is blocked", any("sm-unsigned" in b for b in r.get("result", {}).get("blocked", [])), r)
r = ask("packages.plan_new_file", path=f("sm-new"))
plan = r.get("result", {})
check("a new file plans as an install of sm-new", plan.get("blocked") == [] and plan.get("name") == "sm-new" and [p["action"] for p in plan.get("plan", []) if p["name"] == "sm-new"] == ["install"], r)
expect = [p["id"] for p in plan["plan"]]
prompts = answer["prompts"]
r = ask("packages.install_file", path=f("evil"), new=True, expect=expect)
check("installing sudo 99 as new is refused before any password prompt", r.get("error", {}).get("code") == "blocked" and answer["prompts"] == prompts, r)
answer["password"] = "wrong"
r = ask("packages.install_file", path=f("sm-new"), new=True, expect=expect)
check("wrong password: nothing installed", r.get("error", {}).get("code") == "not-authorized" and not installed("sm-new"), r)
answer["password"] = password
r = ask("packages.install_file", path=f("sm-new"), new=True, expect=expect)
check("right password: sm-new installed and verified", r.get("result", {}).get("updated") is True and r["result"].get("name") == "sm-new" and installed("sm-new"), r)
if os.path.exists("/usr/bin/dnf"):
    # Simple Manager's discovery reads dnf's from_repo; a release file's later updates need "@commandline" there
    q = lambda n: subprocess.run(["dnf", "repoquery", "--installed", "--qf", "%{from_repo}", n], capture_output=True, text=True).stdout.strip()
    check("dnf records both files PackageKit installed (sm-gh 3, sm-new) as @commandline", (q("sm-gh"), q("sm-new")) == ("@commandline", "@commandline"), (q("sm-gh"), q("sm-new")))

sidecar.stdin.close()
sidecar.wait(timeout=30)
print("packagekit container test passed")
