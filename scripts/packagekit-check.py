"""Drives the real sidecar against a real PackageKit, as an ordinary user, inside a throwaway container.

A text polkit agent (pkttyagent) registered for the sidecar's process stands in for the desktop's password prompt;
this script answers it with whatever password the current step wants. Run by scripts/test-packagekit-container.sh,
never on the host.
Usage: packagekit-check.py <user password> <package the manager refuses> <a package cowsay needs> <package only our check protects>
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
password, protected, needed, ours = sys.argv[1:5]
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
sidecar.stdin.close()
sidecar.wait(timeout=30)
print("packagekit container test passed")
