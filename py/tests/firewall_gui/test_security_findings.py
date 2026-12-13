import unittest

from firewall_gui.data.ports_catalog import port_label, port_name
from firewall_gui.data.security_findings import Snapshot, classify_connection, evaluate, zone_exposure


def wifi(zone, iface="wlp3s0", name="Cafe"):
    return {"iface": iface, "zone": zone, "kind": "physical", "name": name}


def tunnel(zone, iface="proton0", name="VPN"):
    return {"iface": iface, "zone": zone, "kind": "tunnel", "name": name}


HARDENED = {"installed": True, "dns": "balanced", "crypto": "balanced"}


def snapshot(**overrides):
    base = dict(
        default_zone="public",
        interfaces=[wifi("public")],
        zone_settings={"public": {"services": ["dhcpv6-client"], "ports": []}},
        log_mode="unicast",
        hardening=HARDENED,
        sshd={"exists": True, "active": False, "enabled": False},
        ssh_key_present=True,
    )
    base.update(overrides)
    return Snapshot(**base)


def ids(findings):
    return {f.id.split(":")[0]: f for f in findings}


class SecurityFindingsTests(unittest.TestCase):
    def test_clean_snapshot_is_protected(self):
        headline, findings = evaluate(snapshot())
        self.assertEqual(findings, [])
        self.assertEqual((headline.level, headline.title), ("good", "Protected"))

    def test_physical_link_in_trusted_zone_is_critical(self):
        headline, findings = evaluate(snapshot(
            interfaces=[wifi("trusted")],
            zone_settings={"trusted": {"services": [], "ports": []}},
        ))
        self.assertEqual(ids(findings)["open-zone"].severity, "critical")
        self.assertEqual((headline.level, headline.title), ("critical", "At risk"))

    def test_wide_range_on_tunnel_zone_is_a_warning_with_a_fix_for_that_zone(self):
        headline, findings = evaluate(snapshot(
            default_zone="public",
            interfaces=[wifi("public"), tunnel("FedoraWorkstation")],
            zone_settings={
                "public": {"services": [], "ports": []},
                "FedoraWorkstation": {"services": [], "ports": [("1025-65535", "tcp"), ("1025-65535", "udp")]},
            },
        ))
        finding = ids(findings)["wide-open"]
        self.assertEqual(finding.severity, "warning")
        self.assertEqual(finding.action, ("fix", "wide-open-high-ports", "FedoraWorkstation"))
        self.assertEqual(headline.title, "Needs attention")

    def test_wide_range_on_physical_zone_is_serious(self):
        _headline, findings = evaluate(snapshot(
            zone_settings={"public": {"services": [], "ports": [("1025-65535", "tcp")]}},
        ))
        self.assertEqual(ids(findings)["wide-open"].severity, "serious")

    def test_high_risk_service_on_physical_zone_is_serious(self):
        headline, findings = evaluate(snapshot(
            zone_settings={"public": {"services": ["telnet"], "ports": []}},
        ))
        finding = ids(findings)["high-risk"]
        self.assertEqual(finding.severity, "serious")
        self.assertEqual(finding.action, ("section", "zone-editor", {"zone": "public"}))
        self.assertEqual(headline.title, "At risk")

    def test_medium_risk_services_depend_on_zone_intent(self):
        strict = evaluate(snapshot(zone_settings={"public": {"services": ["mdns"], "ports": []}}))[1]
        self.assertEqual(ids(strict)["medium-risk"].severity, "warning")
        balanced = evaluate(snapshot(
            interfaces=[wifi("home")],
            zone_settings={"home": {"services": ["mdns"], "ports": []}},
        ))[1]
        self.assertEqual(ids(balanced)["medium-risk"].severity, "low")

    def test_running_sshd_without_key_is_serious_and_not_double_counted(self):
        _headline, findings = evaluate(snapshot(
            zone_settings={"public": {"services": ["ssh"], "ports": []}},
            sshd={"exists": True, "active": True, "enabled": True},
            ssh_key_present=False,
        ))
        by_id = ids(findings)
        self.assertEqual(by_id["sshd-reachable"].severity, "serious")
        self.assertNotIn("medium-risk", by_id)

    def test_logging_off_and_missing_hardening_are_suggestions(self):
        headline, findings = evaluate(snapshot(log_mode="off", hardening={"installed": False}))
        by_id = ids(findings)
        self.assertEqual(by_id["logging-off"].severity, "low")
        self.assertEqual(by_id["logging-off"].action, ("section", "dashboard", {"focus": "logging"}))
        self.assertEqual(by_id["helper-missing"].severity, "low")
        self.assertEqual(headline.title, "Protected")

    def test_loose_default_zone_is_flagged(self):
        _headline, findings = evaluate(snapshot(default_zone="FedoraWorkstation"))
        self.assertEqual(ids(findings)["loose-default-zone"].severity, "warning")

    def test_panic_mode_overrides_headline(self):
        headline, _findings = evaluate(snapshot(panic=True, interfaces=[wifi("trusted")]))
        self.assertEqual(headline.title, "Traffic blocked")

    def test_exposure_buckets_by_risk_and_puts_physical_zones_first(self):
        exposure = zone_exposure(snapshot(
            interfaces=[tunnel("FedoraWorkstation"), wifi("work")],
            zone_settings={
                "work": {"services": ["ssh", "dhcpv6-client", "telnet"], "ports": [("8080", "tcp")]},
                "FedoraWorkstation": {"services": [], "ports": [("1025-65535", "tcp")]},
            },
        ))
        self.assertEqual([z.zone for z in exposure], ["work", "FedoraWorkstation"])
        self.assertEqual(exposure[0].high, ("telnet",))
        self.assertEqual(exposure[0].medium, ("ssh", "8080/tcp"))
        self.assertEqual(exposure[0].low, ("dhcpv6-client",))
        self.assertEqual(exposure[1].high, ("1025-65535/tcp",))

    def test_connection_types_are_classified(self):
        self.assertEqual(classify_connection("802-11-wireless"), "physical")
        self.assertEqual(classify_connection("wireguard"), "tunnel")
        self.assertEqual(classify_connection("dummy"), "tunnel")
        self.assertEqual(classify_connection("bridge"), "virtual")


class PortsCatalogTests(unittest.TestCase):
    def test_known_and_unknown_ports(self):
        self.assertEqual(port_label("22"), "22 · SSH")
        self.assertEqual(port_name(445), "SMB")
        self.assertEqual(port_label("40123"), "40123")
        self.assertIsNone(port_name("not-a-port"))


if __name__ == "__main__":
    unittest.main()
