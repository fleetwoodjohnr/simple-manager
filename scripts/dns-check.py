"""Drives the real sidecar's DNS methods against a real NetworkManager and systemd-resolved, inside the throwaway
container scripts/test-dns-container.sh makes (as root there, so no password prompt). Never on the host."""
import json
import subprocess
import sys
import time

sidecar = subprocess.Popen([sys.executable, "-I", "/src/py/sm_py.py"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
n = [0]


def ask(method, **params):
    n[0] += 1
    sidecar.stdin.write(json.dumps({"id": n[0], "method": method, "params": params}) + "\n")
    sidecar.stdin.flush()
    reply = json.loads(sidecar.stdout.readline())
    assert reply["id"] == n[0], reply
    return reply


def check(label, ok, detail=None):
    print(("ok   " if ok else "FAIL ") + label + ("" if ok else f": {json.dumps(detail)[:1500]}"), flush=True)
    if not ok:
        sys.exit(1)


def nm(uuid, field):
    return subprocess.run(["nmcli", "-e", "no", "-g", field, "connection", "show", uuid], capture_output=True, text=True).stdout.strip()


def resolved(dev):
    return subprocess.run(["resolvectl", "dns", dev], capture_output=True, text=True).stdout


status = ask("dns.status")["result"]
saved = {c["name"]: c["uuid"] for c in status["saved"] or []}
# (NetworkManager also makes "Wired connection N" profiles for the container's own interfaces)
check("saved networks include Home (wired) and Cafe (Wi-Fi), never the VPN's kill switch",
      {"Cafe", "Home"} <= set(saved) and "pvpn-killswitch-ipv6" not in saved and all(c["type"] in ("802-11-wireless", "802-3-ethernet") for c in status["saved"]), status["saved"])
pvpn = nm("pvpn-killswitch-ipv6", "connection.uuid")
quad9 = {"ipv4": {"servers": ["9.9.9.9#dns.quad9.net"], "ignore_auto": True}, "ipv6": {"servers": ["2620:fe::fe#dns.quad9.net"], "ignore_auto": True}, "dot": "yes"}

r = ask("network.dns", uuid=pvpn, **quad9)
check("Proton's pvpn-killswitch-ipv6 (a dummy connection) is refused, its ::1 left alone",
      r.get("error", {}).get("code") == "bad-request" and nm(pvpn, "ipv6.dns") == "::1", r)

r = ask("network.dns", uuid=saved["Home"], **quad9)
res = r.get("result", {})
check("Home (connected): saved, applied and read back with nothing reported wrong", res.get("changed") is True and res.get("partial") is False, r)
check("Home is saved with Quad9, always encrypted", nm(saved["Home"], "ipv4.dns") == "9.9.9.9#dns.quad9.net" and nm(saved["Home"], "connection.dns-over-tls").startswith("2"),
      [nm(saved["Home"], "ipv4.dns"), nm(saved["Home"], "connection.dns-over-tls")])
for _ in range(20):
    if "9.9.9.9" in resolved("veth-sm"):
        break
    time.sleep(0.5)
check("systemd-resolved uses it on the interface now", "9.9.9.9" in resolved("veth-sm") and "192.0.2.53" not in resolved("veth-sm"), resolved("veth-sm"))
home_before = res["previous"]

r = ask("network.dns", uuid=saved["Cafe"], **quad9)
check("Cafe (saved, not connected): saved only", r.get("result", {}).get("changed") is True and r["result"].get("partial") is False and nm(saved["Cafe"], "ipv4.dns") == "9.9.9.9#dns.quad9.net", r)

r = ask("network.dns", uuid=saved["Home"], **home_before)
check("the revert puts Home's own server back", r.get("result", {}).get("changed") is True and nm(saved["Home"], "ipv4.dns") == "192.0.2.53", r)
for _ in range(20):
    if "192.0.2.53" in resolved("veth-sm"):
        break
    time.sleep(0.5)
check("and systemd-resolved uses it again", "192.0.2.53" in resolved("veth-sm") and "9.9.9.9" not in resolved("veth-sm"), resolved("veth-sm"))

r = ask("network.dns", uuid="00000000-0000-4000-8000-000000000000", **home_before)
check("a connection that's gone is named as gone (the undo skips it)", r.get("error", {}).get("code") == "bad-request" and "no such connection" in r["error"]["message"], r)
sidecar.stdin.close()
sidecar.wait(timeout=30)
print("PASS dns container test")
