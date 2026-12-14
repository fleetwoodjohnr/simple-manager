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
        self.assertEqual(json.loads(subprocess.run([h, "version"], capture_output=True, text=True).stdout), {"protocol": 2})
        if os.geteuid() != 0:
            r = subprocess.run([h, "nft-state"], capture_output=True, text=True)
            self.assertEqual(r.returncode, 2)
        r = subprocess.run([h, "version", "extra"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 2)



FFGUI_BANNER = "# Managed by firewall-gui. Delete this file to undo, or use the app's Hardening page.\n"


class HardeningTests(unittest.TestCase):
    """The helper's DNS, crypto and SSH verbs and adopt-firewall-gui, on a temporary /etc with the system's commands
    replaced: sshd -t, the crypto policy and systemd-resolved are stand-ins here (the container test runs the real ones)."""

    def setUp(self):
        import tempfile
        self.h = load_helper()
        self.tmp = tempfile.mkdtemp()
        h = self.h
        for name in ("RESOLVED_DROPIN", "NM_MDNS_DROPIN", "SSHD_DROPIN", "STATE_FILE"):
            setattr(h, name, self.tmp + getattr(h, name))
        h.FFGUI = {k: self.tmp + v for k, v in h.FFGUI.items()}
        self.sys = {"policy": "DEFAULT", "sshd_ok": True, "key": False, "restarts": 0, "props": {"DNSOverTLS": 's "opportunistic"'}}
        h.current_crypto_policy = lambda: self.sys["policy"]
        h.set_crypto_policy = lambda p: self.sys.update(policy=p)
        h.ssh_key_owner_exists = lambda: self.sys["key"]
        h.sshd = lambda: "/usr/sbin/sshd"
        h.reload_sshd = lambda: None
        h.reload_nm = lambda: None
        h.resolved_props = lambda: dict(self.sys["props"])

        def check():
            if not self.sys["sshd_ok"]:
                raise h.Refused("sshd -t: bad")
        h.check_sshd = check

        def restart(running):
            self.sys["restarts"] += 1
            return running
        h.restart_resolved = restart
        h.resolved_running = lambda: True

    def tearDown(self):
        import shutil
        shutil.rmtree(self.tmp)

    def write(self, path, content):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as f:
            f.write(content)

    def read(self, path):
        try:
            with open(path) as f:
                return f.read()
        except FileNotFoundError:
            return None

    def firewall_gui(self, ssh=None):
        """What Fedora Firewall GUI leaves on a computer like this laptop: balanced DNS with local names, the balanced
        crypto policy, and SSH without the password line (no key)."""
        h = self.h
        self.write(h.FFGUI["resolved"], FFGUI_BANNER + "[Resolve]\nCache=yes\nDNSOverTLS=opportunistic\nDNSSEC=allow-downgrade\nLLMNR=no\nMulticastDNS=resolve\n")
        self.write(h.FFGUI["nm"], FFGUI_BANNER + "[connection]\nconnection.mdns=0\n")
        self.write(h.FFGUI["sshd"], FFGUI_BANNER + (ssh or "PermitRootLogin no\nPermitEmptyPasswords no\nX11Forwarding no\nMaxAuthTries 3\nKbdInteractiveAuthentication no\nLoginGraceTime 30\n"))
        self.write(h.FFGUI["state"], json.dumps({"dns": {"level": "balanced", "local_names": True}, "crypto": {"level": "balanced", "previous_policy": "DEFAULT", "ssh_applied": True, "ssh_password_auth_disabled": False, "ssh_skipped_reason": "x"}, "version": 1}))
        self.sys["policy"] = "DEFAULT:NO-SHA1"

    def test_takes_over_the_same_settings_and_removes_the_old_files(self):
        h = self.h
        self.firewall_gui()
        out = h.adopt_firewall_gui()
        self.assertEqual(self.read(h.RESOLVED_DROPIN), h.BANNER + "[Resolve]\nCache=yes\nDNSOverTLS=opportunistic\nDNSSEC=allow-downgrade\nLLMNR=no\nMulticastDNS=resolve\n")
        self.assertEqual(self.read(h.NM_MDNS_DROPIN), h.BANNER + "[connection]\nconnection.mdns=0\n")
        self.assertEqual(self.read(h.SSHD_DROPIN), h.BANNER + "PermitRootLogin no\nPermitEmptyPasswords no\nX11Forwarding no\nMaxAuthTries 3\nKbdInteractiveAuthentication no\nLoginGraceTime 30\n")
        self.assertEqual(oct(os.stat(h.SSHD_DROPIN).st_mode & 0o777), "0o600")
        self.assertTrue(all(self.read(p) is None for p in h.FFGUI.values()))
        self.assertFalse(os.path.exists(os.path.dirname(h.FFGUI["state"])))
        state = json.loads(self.read(h.STATE_FILE))
        self.assertEqual(state["dns"], {"level": "balanced", "local_names": True})
        self.assertEqual(state["crypto"]["previous_policy"], "DEFAULT")
        self.assertEqual(state["crypto"]["ssh_skipped_reason"], h.NO_KEY)
        self.assertEqual(sorted(out["removed"]), sorted(h.FFGUI.values()))
        self.assertEqual(self.sys["policy"], "DEFAULT:NO-SHA1")  # nothing changes in effect
        # now its own: levels are allowed, and "off" puts the policy from before back
        h.crypto_level("off")
        self.assertEqual(self.sys["policy"], "DEFAULT")
        self.assertIsNone(self.read(h.SSHD_DROPIN))
        h.dns_level("strict")
        self.assertIn("DNSOverTLS=yes", self.read(h.RESOLVED_DROPIN))
        self.assertIn("MulticastDNS=resolve", self.read(h.RESOLVED_DROPIN))

    def test_refuses_an_edited_file_and_changes_nothing(self):
        h = self.h
        self.firewall_gui(ssh="PermitRootLogin yes\n")
        before = {p: self.read(p) for p in h.FFGUI.values()}
        with self.assertRaises(h.Refused) as e:
            h.adopt_firewall_gui()
        self.assertIn("PermitRootLogin=yes", str(e.exception))
        self.assertEqual({p: self.read(p) for p in h.FFGUI.values()}, before)
        self.assertIsNone(self.read(h.STATE_FILE))
        # a file it didn't write, and a crypto policy changed since
        self.firewall_gui()
        self.write(h.FFGUI["nm"], "[connection]\nconnection.mdns=0\n")
        self.sys["policy"] = "LEGACY"
        with self.assertRaises(h.Refused) as e:
            h.adopt_firewall_gui()
        self.assertIn("wasn't written by Fedora Firewall GUI", str(e.exception))
        self.assertIn("the crypto policy is LEGACY", str(e.exception))

    def test_puts_everything_back_when_a_check_fails(self):
        h = self.h
        self.firewall_gui()
        before = {p: self.read(p) for p in h.FFGUI.values()}
        self.sys["sshd_ok"] = False
        with self.assertRaises(h.Refused):
            h.adopt_firewall_gui()
        self.assertEqual({p: self.read(p) for p in h.FFGUI.values()}, before)
        self.assertTrue(all(self.read(p) is None for p in (h.RESOLVED_DROPIN, h.NM_MDNS_DROPIN, h.SSHD_DROPIN, h.STATE_FILE)))
        # resolved coming back with other settings is a failure too
        self.sys["sshd_ok"] = True
        props = iter([{"DNSOverTLS": 's "opportunistic"'}, {"DNSOverTLS": 's "no"'}])
        h.resolved_props = lambda: next(props)
        with self.assertRaises(h.Refused) as e:
            h.adopt_firewall_gui()
        self.assertIn("came out different", str(e.exception))
        self.assertEqual({p: self.read(p) for p in h.FFGUI.values()}, before)

    def test_levels_wait_until_it_is_taken_over_and_keep_to_their_own_files(self):
        h = self.h
        self.firewall_gui()
        for verb in (lambda: h.dns_level("basic"), lambda: h.local_names(False), lambda: h.crypto_level("strict")):
            with self.assertRaises(h.Refused):
                verb()
        for p in list(h.FFGUI.values()):
            os.unlink(p)
        self.write(h.RESOLVED_DROPIN, "[Resolve]\nDNSOverTLS=no\n")  # someone else's file under our name
        with self.assertRaises(h.Refused):
            h.dns_level("basic")
        os.unlink(h.RESOLVED_DROPIN)
        self.sys["policy"] = "DEFAULT"
        out = h.crypto_level("balanced")
        self.assertEqual(out["crypto"]["previous_policy"], "DEFAULT")
        self.assertNotIn("PasswordAuthentication", self.read(h.SSHD_DROPIN))  # no key: passwords stay on
        self.sys["key"] = True
        h.crypto_level("strict")
        self.assertIn("PasswordAuthentication no", self.read(h.SSHD_DROPIN))
        self.assertEqual(json.loads(self.read(h.STATE_FILE))["crypto"]["previous_policy"], "DEFAULT")
        self.assertEqual(self.sys["policy"], "FUTURE")
        # sshd refusing the new settings puts the old ones and the old policy back
        self.sys["sshd_ok"] = False
        old = self.read(h.SSHD_DROPIN)
        with self.assertRaises(h.Refused):
            h.crypto_level("basic")
        self.assertEqual(self.read(h.SSHD_DROPIN), old)
        self.assertEqual(self.sys["policy"], "FUTURE")

    def test_cli(self):
        hp = os.path.join(ROOT, "packaging", "helper", "simple-manager-helper")
        for bad in (["dns-level"], ["dns-level", "../x"], ["local-names", "yes"], ["adopt-firewall-gui", "now"], ["rm"]):
            r = subprocess.run([hp, *bad], capture_output=True, text=True)
            self.assertEqual(r.returncode, 2, bad)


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


class HardwareTests(unittest.TestCase):
    def test_drive_health_keeps_what_main_needs_and_no_serial(self):
        import sm_py

        drive = {"Model": "Example SSD", "Vendor": "", "Revision": "1.0", "Size": 500107862016, "RotationRate": 0, "Removable": False,
                 "ConnectionBus": "", "Optical": False, "Serial": "SECRET123", "WWN": "eui.0123", "Id": "Example-SSD-SECRET123"}
        nvme = {"SmartUpdated": 1797266015, "SmartTemperature": 301, "SmartPowerOnHours": 2075, "SmartCriticalWarning": ["spare"], "SmartSelftestStatus": ""}
        attrs = {"percent_used": 1, "avail_spare": 100, "spare_thresh": 10, "media_errors": 0, "wctemp": 356, "temp_sensors": [0, 0]}
        out = sm_py.drive_health(drive, nvme, None, attrs)
        self.assertNotIn("SECRET123", repr(out))
        self.assertEqual(out["kind"], "nvme")
        self.assertEqual(out["smart"]["critical_warnings"], ["spare"])
        self.assertEqual((out["smart"]["temperature_k"], out["smart"]["percent_used"], out["smart"]["wctemp"]), (301, 1, 356))
        self.assertNotIn("temp_sensors", out["smart"])
        ata = {"SmartSupported": True, "SmartEnabled": True, "SmartUpdated": 1797266015, "SmartTemperature": 306.15, "SmartPowerOnSeconds": 8568000,
               "SmartFailing": False, "SmartNumBadSectors": 2, "SmartNumAttributesFailing": 0, "SmartNumAttributesFailedInThePast": 0, "SmartSelftestStatus": "success"}
        a = sm_py.drive_health(drive, None, ata, None)["smart"]
        self.assertEqual((a["power_on_hours"], a["temperature_k"], a["bad_sectors"]), (2380, 306, 2))
        # SMART turned off, or never read: no data rather than zeros.
        self.assertIsNone(sm_py.drive_health(drive, None, {**ata, "SmartEnabled": False}, None)["smart"])
        self.assertIsNone(sm_py.drive_health(drive, {**nvme, "SmartUpdated": 0}, None, attrs)["smart"])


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
