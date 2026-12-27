"""Drives the real sidecar against a real PackageKit, as an ordinary user, inside a throwaway container.

A text polkit agent stands in for the desktop's password prompt (scripts/sidecar_check.py); this script answers it
with whatever password the current step wants. Run by scripts/test-packagekit-container.sh,
never on the host.
Usage: packagekit-check.py <user password> <package the manager refuses> <a package cowsay needs> <package only our check protects>
                           <package with a signed update> <package with an update from a repository without signature checks>
"""
import fcntl
import os
import subprocess
import sys
import threading

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sidecar_check import answer, ask, check, finish  # noqa: E402

password, protected, needed, ours, signed, unsigned = sys.argv[1:7]


def version(name):
    for argv in (["rpm", "-q", "--qf", "%{VERSION}-%{RELEASE}", name], ["dpkg-query", "-W", "-f", "${Version}", name]):
        try:
            return subprocess.run(argv, capture_output=True, text=True).stdout.strip()
        except FileNotFoundError:
            continue


DNF_LOCK = "/var/lib/dnf/system-repo.lock"
dnf = os.path.exists(DNF_LOCK)


def hold_dnf_lock(seconds):
    """Another program reading dnf5's database for a while, as GNOME Software or an app scan's `dnf repoquery` do."""
    fd = os.open(DNF_LOCK, os.O_RDONLY)
    fcntl.lockf(fd, fcntl.LOCK_SH)
    threading.Timer(seconds, os.close, (fd,)).start()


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
# cowsay came into this container with its own Perl modules: removing it leaves some unused, and perl itself stays
in_plan = {p["name"] for p in plan["plan"]}
print(f"     left unused: {', '.join(plan.get('left_unused', [])) or 'none'}; stays: {', '.join(plan.get('stays', [])[:8]) or 'none'}")
# apt's backend leaves out dependencies like Debian's "perl:any", so what stays can be incomplete there (empty here)
check("plan for cowsay: names what it uses that stays" + (" (dnf5)" if dnf else "") + ", and none of it is removed",
      (bool(plan.get("stays")) or not dnf) and not in_plan & set(plan.get("stays", []) + plan.get("left_unused", [])), plan)
# What nothing needs afterwards: dnf5 removes it with cowsay (in the plan, as unused); apt leaves it installed (named)
check("plan for cowsay: what nothing needs afterwards is removed with it (dnf5) or named as left unused (apt)",
      any(p["role"] == "unused" for p in plan["plan"]) if dnf else bool(plan.get("left_unused")), plan)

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

# Packages nothing needs (what the page lists: dnf's --unneeded, apt's autoremove), removed together: one password
import re  # noqa: E402
if dnf:
    unneeded = subprocess.run(["dnf", "-C", "-q", "repoquery", "--unneeded", "--queryformat", "%{name}\n"], capture_output=True, text=True).stdout.split()
else:
    unneeded = re.findall(r"^Remv (\S+)", subprocess.run(["apt-get", "-s", "autoremove"], capture_output=True, text=True).stdout, re.M)
left = ["sm-left-a", "sm-left-b"]
check("the two packages marked as dependencies are listed as nothing needs them", set(left) <= set(unneeded), unneeded)
r = ask("packages.plan_remove", names=left + ["not-a-package-anywhere"])
check("several at once: one that isn't installed refuses the lot", r.get("error", {}).get("code") == "not-installed", r)
r = ask("packages.plan_remove", names=left)
plan = r.get("result", {})
check("plan for both: not blocked, both selected, nothing else", plan.get("blocked") == [] and sorted(p["name"] for p in plan.get("plan", [])) == left
      and all(p["role"] == "selected" and p["action"] == "remove" for p in plan["plan"]), r)
prompts = answer["prompts"]
r = ask("packages.remove", names=left, expect=[p["id"] for p in plan["plan"]])
res = r.get("result", {})
check("both removed, with one password prompt", res.get("success") is True and res.get("still_installed") is False
      and not installed("sm-left-a") and not installed("sm-left-b") and answer["prompts"] == prompts + 1, r)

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
# dnf5: the database locked by another program while the password is asked, which refuses the install outright
# (the first GitHub app update on the development machine failed so): the plan is checked again and it asks once more
once = [True] if dnf else []
answer["before"] = lambda: once and (once.pop(), hold_dnf_lock(3))
prompts = answer["prompts"]
r = ask("packages.install_file", path=f("sm-gh-3"), name="sm-gh", expect=expect)
answer["before"] = None
check("right password: updated and verified" + (" (dnf5 locked during the prompt: asked again)" if dnf else ""),
      r.get("result", {}).get("updated") is True and version("sm-gh").startswith("3") and answer["prompts"] - prompts == (2 if dnf else 1), r)

# Several release files at once (two GitHub apps updated together): one transaction, so one password prompt
two = [{"path": f("sm-gh-4"), "name": "sm-gh"}, {"path": f("sm-two-2"), "name": "sm-two"}]
r = ask("packages.plan_files", files=[{"path": f("sm-gh-4"), "name": "sm-two"}, {"path": f("sm-two-2"), "name": "sm-gh"}])
check("files swapped between two apps are each refused", any("sm-two: The file holds sm-gh" in b for b in r.get("result", {}).get("blocked", [])), r)
r = ask("packages.plan_files", files=two)
plan = r.get("result", {})
check("two files plan together as updates of sm-gh and sm-two", plan.get("blocked") == [] and sorted(p["name"] for p in plan.get("plan", []) if p["action"] == "update") == ["sm-gh", "sm-two"], r)
prompts = answer["prompts"]
r = ask("packages.install_files", files=two, expect=[p["id"] for p in plan["plan"]])
check("both installed and verified after a single password prompt",
      r.get("result", {}).get("updated") == {"sm-gh": True, "sm-two": True} and version("sm-gh").startswith("4") and version("sm-two").startswith("2") and answer["prompts"] - prompts == 1, r)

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
if dnf:
    hold_dnf_lock(75)  # held when the install starts, past the old 60 s limit (dnf-automatic holds it for minutes): waited for, so one prompt
prompts = answer["prompts"]
r = ask("packages.install_file", path=f("sm-new"), new=True, expect=expect)
check("right password: sm-new installed and verified" + (" (after waiting for dnf5's lock)" if dnf else ""),
      r.get("result", {}).get("updated") is True and r["result"].get("name") == "sm-new" and installed("sm-new") and answer["prompts"] - prompts == 1, r)
if os.path.exists("/usr/bin/dnf"):
    # Simple Manager's discovery reads dnf's from_repo; a release file's later updates need "@commandline" there
    q = lambda n: subprocess.run(["dnf", "repoquery", "--installed", "--qf", "%{from_repo}", n], capture_output=True, text=True).stdout.strip()
    check("dnf records both files PackageKit installed (sm-gh 4, sm-new) as @commandline", (q("sm-gh"), q("sm-new")) == ("@commandline", "@commandline"), (q("sm-gh"), q("sm-new")))

# A package a feature needs, from the system's own repositories (casting to a TV): only the one on the list
CAST = "gnome-network-displays"
r = ask("packages.plan_add", name="cowsay")
check("a package that no feature needs isn't installed", r.get("error", {}).get("code") == "bad-request", r)
r = ask("packages.plan_add", name=CAST)
plan = r.get("result", {})
check(f"plan for {CAST}: signed packages only, nothing removed", plan.get("blocked") == [] and any(p["name"] == CAST and p["role"] == "selected" for p in plan["plan"])
      and all(p["action"] in ("install", "update") for p in plan["plan"]), r)
print(f"     {len(plan['plan'])} packages, {CAST} {next(p['version'] for p in plan['plan'] if p['name'] == CAST)}")
if dnf:  # Debian's is the same call with far more to download
    expect = [p["id"] for p in plan["plan"]]
    prompts = answer["prompts"]
    r = ask("packages.add", name=CAST, expect=expect + ["extra;1;noarch;x"])
    check("a plan that differs from the reviewed one is refused", r.get("error", {}).get("code") == "changed" and answer["prompts"] == prompts, r)
    r = ask("packages.add", name=CAST, expect=expect)
    check(f"{CAST} installed and verified, with its service", r.get("result", {}).get("installed") is True and installed(CAST) and os.path.exists("/usr/bin/gnome-network-displays-daemon"), r)
    print(f"     password prompts: {answer['prompts'] - prompts}")
    r = ask("packages.plan_add", name=CAST)
    check("once it is there, there is nothing to install", r.get("result", {}).get("blocked") == [f"{CAST} is already installed."], r)

finish("packagekit container test")
