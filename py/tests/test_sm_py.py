import importlib.machinery
import importlib.util
import json
import os
import subprocess
import sys
import unittest

PY = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOT = os.path.dirname(PY)


def ask(*lines):
    out = subprocess.run([sys.executable, "-I", os.path.join(PY, "sm_py.py")], input="".join(l + "\n" for l in lines), capture_output=True, text=True, timeout=30)
    return [json.loads(l) for l in out.stdout.splitlines()]


class SidecarProtocolTests(unittest.TestCase):
    def test_hello_and_errors(self):
        hello, unknown, bad, not_obj = ask('{"id":1,"method":"hello"}', '{"id":2,"method":"rm -rf"}', "garbage", '{"id":3,"method":"hello","params":[1]}')
        self.assertEqual(hello["result"]["protocol"], 1)
        self.assertIn("firewall.summary", hello["result"]["methods"])
        self.assertEqual(unknown, {"id": 2, "error": {"code": "unknown-method", "message": "no method 'rm -rf'"}})
        self.assertEqual(bad["error"]["code"], "bad-request")
        self.assertEqual(not_obj["error"]["code"], "bad-request")

    def test_exits_when_stdin_closes(self):
        self.assertEqual(ask(), [])


def load_helper():
    path = os.path.join(ROOT, "packaging", "helper", "simple-manager-helper")
    loader = importlib.machinery.SourceFileLoader("sm_helper", path)
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
    loader.exec_module(module)
    return module


class HelperTests(unittest.TestCase):
    helper = load_helper()

    def test_ruleset_summary(self):
        ruleset = {"nftables": [
            {"metainfo": {"version": "1.1"}},
            {"table": {"family": "inet", "name": "filter"}},
            {"chain": {"family": "inet", "table": "filter", "name": "input", "type": "filter", "hook": "input", "policy": "drop"}},
            {"chain": {"family": "inet", "table": "filter", "name": "out", "type": "filter", "hook": "output", "policy": "accept"}},
            {"chain": {"family": "ip", "table": "nat", "name": "in", "type": "nat", "hook": "input"}},
            {"chain": {"family": "inet", "table": "filter", "name": "x" * 500, "type": "filter", "hook": "input"}},
            "junk",
        ]}
        s = self.helper.summarize_ruleset(ruleset)
        self.assertEqual(s["tables"], 1)
        self.assertEqual([c["policy"] for c in s["input_chains"]], ["drop", "accept"])
        self.assertEqual(len(s["input_chains"][1]["name"]), 64)
        self.assertEqual(self.helper.summarize_ruleset([]), {"tables": 0, "input_chains": []})

    def test_cli_refuses_without_root_and_bad_arguments(self):
        h = os.path.join(ROOT, "packaging", "helper", "simple-manager-helper")
        self.assertEqual(json.loads(subprocess.run([h, "version"], capture_output=True, text=True).stdout), {"protocol": 1})
        if os.geteuid() != 0:
            r = subprocess.run([h, "nft-state"], capture_output=True, text=True)
            self.assertEqual(r.returncode, 2)
        r = subprocess.run([h, "version", "extra"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 2)


if __name__ == "__main__":
    unittest.main()


class SecurityFirewallTests(unittest.TestCase):
    def test_snapshot_judged_by_firewall_guis_rules(self):
        import sm_py
        from firewall_gui.data.security_findings import evaluate

        zones = {"public": {"interfaces": ["wlp3s0", "tun0"]}}
        settings = {"public": {"services": ["ssh", "dhcpv6-client"], "ports": []}}
        parts = {"active": (zones, settings), "default": "public", "panic": False, "log": "off",
                 "sshd": {"exists": True, "active": True, "enabled": True}, "ssh_key": False,
                 "connections": [{"name": "Cafe", "type": "802-11-wireless", "uuid": "u", "device": "wlp3s0"}]}
        snap = sm_py.firewall_snapshot(parts)
        self.assertEqual([(i["iface"], i["kind"], i["name"]) for i in snap.interfaces],
                         [("wlp3s0", "physical", "Cafe"), ("tun0", "virtual", "tun0")])
        self.assertIsNone(snap.hardening)
        ids = {f.id: f.severity for f in evaluate(snap)[1]}
        # on Wi-Fi, with no SSH key: password logins from the café
        self.assertEqual(ids["sshd-reachable"], "serious")
        self.assertEqual(ids["logging-off"], "low")
        self.assertNotIn("dns-plaintext", ids)
        # NetworkManager unread: the same Wi-Fi counts as virtual and the finding is gone, which is why the
        # sidecar reports what it couldn't read and the Security Center says findings may be missing
        parts["connections"] = None
        self.assertNotIn("sshd-reachable", {f.id for f in evaluate(sm_py.firewall_snapshot(parts))[1]})

    def test_listed(self):
        hello, = ask('{"id":1,"method":"hello"}')
        self.assertIn("security.firewall", hello["result"]["methods"])


class NetworkDnsTests(unittest.TestCase):
    def test_a_failure_after_saving_still_returns_what_it_was(self):
        """Applying to the interface fails after the save: the answer says so and carries the old settings, so main
        records the change and reverts it."""
        import sm_py
        from gi.repository import GLib

        old = GLib.Variant("a{sa{sv}}", {"connection": {"id": GLib.Variant("s", "Cafe")},
                                         "ipv4": {"method": GLib.Variant("s", "auto"), "dns": GLib.Variant("au", [0x01010101])}})
        seen = []

        class FakeNM(sm_py._NM):
            def __init__(self, done):
                self.done = done

            def call(self, path, iface, name, args, reply, then, interactive=False, fail=None):
                seen.append(name)
                answers = {"GetConnectionByUuid": GLib.Variant("(o)", ("/c/1",)), "GetSettings": GLib.Variant.new_tuple(old),
                           "Update2": GLib.Variant("(a{sv})", ({},)), "GetDeviceByIpIface": GLib.Variant("(o)", ("/d/1",))}
                if name in answers:
                    return then(answers[name])
                fail("not allowed") if fail else self.done(error=sm_py.Error("failed", "not allowed"))

            def devices(self, uuid, then):
                then(["wlp3s0"])

        out = {}
        real, sm_py._NM = sm_py._NM, FakeNM
        try:
            sm_py.network_dns({"uuid": "1733dc8a-d35e-4fd6-95e4-c5d9a8c36348", "dot": "yes",
                               "ipv4": {"servers": ["9.9.9.9#dns.quad9.net"], "ignore_auto": True},
                               "ipv6": {"servers": [], "ignore_auto": False}}, lambda result=None, error=None: out.update(result=result, error=error))
        finally:
            sm_py._NM = real
        self.assertEqual(seen, ["GetConnectionByUuid", "GetSettings", "Update2", "GetDeviceByIpIface", "Reapply"])
        self.assertIsNone(out["error"])
        self.assertEqual(out["result"]["changed"], True)
        self.assertEqual(out["result"]["partial"], True)
        self.assertIn("not allowed", out["result"]["problem"])
        # the deprecated dns (network byte order) read back as an address
        self.assertEqual(out["result"]["previous"], {"ipv4": {"servers": ["1.1.1.1"], "ignore_auto": False},
                                                      "ipv6": {"servers": [], "ignore_auto": False}, "dot": "default"})
