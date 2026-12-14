"""The Security Center's firewall checks and fix as an administrator who isn't root meets them: through firewalld's own
polkit actions, with a text agent answering the password prompt (scripts/sidecar_check.py). Under either of the
policies Fedora installs, checks never ask for a password; a fix asks once (both ranges, runtime and permanent); and
the automatic revert 60 seconds later, which runs while nobody may be at the screen, asks for none.
  server:  Fedora's editions other than Workstation and KDE. Reading zone settings needs a password, so it is skipped.
  desktop: Workstation and KDE. Reading is free. (Their rule that lets the wheel group change the firewall without a
           password needs a local, active logind session, which the container doesn't have, so the fix still asks.)
With "changes": the Firewall page's changes instead, in a sidecar of their own, so no earlier prompt is kept: one
prompt for a change (its zone and service reads are free), none more for its undo or panic mode within a few minutes.
With "network": a zone and DNS servers for a network (NetworkManager's connection "t7", in "work"), through
NetworkManager's own polkit actions: a wrong password changes nothing, the zone change asks once, the DNS change then
asks for none, and both reverts 60 seconds later ask for none. Applying DNS to an interface (network-control) is free
at the computer; the container grants it, having no seat.
Run by scripts/test-firewall-container.sh, never on the host.
Usage: firewall-polkit-check.py <user password> server|desktop [changes|network]"""
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sidecar_check import answer, ask, check, finish  # noqa: E402

password, policy = sys.argv[1:3]
both = ["1025-65535/tcp", "1025-65535/udp", "80/tcp"]


def ports(*where):
    """The zone's ports as this user can see them. Not with firewall-cmd: its client loads D-Bus properties, which
    firewalld guards with its write action. Runtime ports come from the sidecar's summary where reading is free (the
    desktop policy). The permanent ones, and under the server policy all of them, are checked as root once this script
    ends; here they are what the step expects."""
    if policy == "server" or where:
        return expected[where]
    return sorted(ask("firewall.summary")["result"]["zones"]["public"]["ports"])


expected = {(): both, ("--permanent",): both}  # what ports() can't read: see there

if sys.argv[3:] == ["changes"]:
    answer["password"] = password
    r = ask("firewall.change", zone="public", op="add", port="990/tcp")
    check("a Firewall page change asks once (runtime and permanent)", r.get("result") == {"changed": True, "partial": False} and answer["prompts"] == 1, (r, answer))
    answer["password"] = ""  # a prompt from here on would go unanswered
    done = [ask("firewall.change", zone="public", op="remove", port="990/tcp"), ask("firewall.panic", on=True), ask("firewall.panic", on=False)]
    check("its undo, and panic mode on and off, ask for none", all(x.get("result", {}).get("changed") is True for x in done) and answer["prompts"] == 1, (done, answer))
    finish(f"firewall page polkit check ({policy} policy)")
    sys.exit(0)

if sys.argv[3:] == ["network"]:
    def saved(field="connection.zone"):
        return subprocess.run(["nmcli", "-g", field, "connection", "show", "t7"], capture_output=True, text=True).stdout.strip()
    uuid = saved("connection.uuid")
    answer["password"] = "wrong"
    r = ask("network.zone", uuid=uuid, zone="home")
    check("wrong password: refused, nothing changed", r.get("error", {}).get("code") == "cancelled" and answer["prompts"] >= 1 and saved() == "work", (r, answer))
    before = answer["prompts"]
    answer["password"] = password
    r = ask("network.zone", uuid=uuid, zone="home")
    check("right password: saved with the network, its interface moved", r.get("result") == {"changed": True, "partial": False, "previous": "work"} and saved() == "home", r)
    check("one password prompt", answer["prompts"] == before + 1, answer)
    answer["password"] = ""  # a prompt from here on would go unanswered
    quad9 = {"servers": ["9.9.9.9#dns.quad9.net"], "ignore_auto": True}
    r = ask("network.dns", uuid=uuid, ipv4=quad9, ipv6={"servers": [], "ignore_auto": False}, dot="opportunistic")
    check("its DNS servers changed and applied, with no second prompt", r.get("result", {}).get("changed") is True and r["result"]["partial"] is False and answer["prompts"] == before + 1 and saved("ipv4.dns") == "9.9.9.9#dns.quad9.net", (r, answer))
    previous = r["result"]["previous"]
    time.sleep(60)
    r = ask("network.zone", uuid=uuid, zone="work")
    r2 = ask("network.dns", uuid=uuid, **previous)
    check("60 s later both reverts ask for no password", r.get("result", {}).get("changed") is True and r2.get("result", {}).get("changed") is True and answer["prompts"] == before + 1 and saved() == "work" and saved("ipv4.dns") == "", (r, r2, answer))
    finish("network zone polkit check")
    sys.exit(0)

r = ask("security.firewall")
ids = [f["id"] for f in r.get("result", {}).get("findings", [])]
if policy == "server":
    check("checks ask for no password; zone settings left unread", answer["prompts"] == 0 and "zones" in r["result"]["unread"] and "wide-open:public" not in ids, r)
    r = ask("firewall.summary")
    check("the Overview's firewall summary asks for no password either", answer["prompts"] == 0 and r.get("error", {}).get("code") == "needs-password", r)
else:
    check("checks ask for no password and see the open ranges", answer["prompts"] == 0 and "wide-open:public" in ids, (r, ask("firewall.summary")))
    check("the Overview's firewall summary too", "1025-65535/tcp" in ask("firewall.summary")["result"]["zones"]["public"]["ports"] and answer["prompts"] == 0, r)
    answer["password"] = "wrong"
    r = ask("security.fix", key="wide-open:public")
    check("wrong password: refused, nothing changed", r.get("error", {}).get("code") == "cancelled" and answer["prompts"] >= 1 and ports("--permanent") == both and ports() == both, r)
before = answer["prompts"]
answer["password"] = password
expected = {(): ["80/tcp"], ("--permanent",): ["80/tcp"]}
r = ask("security.fix", key="wide-open:public")
check("right password: both ranges closed, now and after restarts", r.get("result") == {"changed": True, "partial": False, "ports": both[:2]} and ports() == ["80/tcp"] and ports("--permanent") == ["80/tcp"], r)
check("one password prompt for the whole fix (4 writes)", answer["prompts"] == before + 1, answer)
answer["password"] = ""  # a prompt from here on would go unanswered
time.sleep(60)
expected = {(): both, ("--permanent",): both}
r = ask("security.undo", key="wide-open:public", ports=both[:2])
check("60 s later the revert asks for no password", r.get("result", {}).get("changed") is True and answer["prompts"] == before + 1 and ports() == both and ports("--permanent") == both, (r, answer))
finish(f"firewall polkit check ({policy} policy)")
