"""Turn a snapshot of live system state into a headline and concrete findings.

Pure data in, pure data out -- no GTK, no D-Bus -- so every rule is testable.

Two principles shape the rules:

  * Report what the system is doing, not a made-up score. Each finding names
    the zone, interface or service it is about, and the headline is only ever
    the worst finding's severity.
  * Judge every *active* zone through the interfaces actually in it, not just
    the default zone. A laptop's Wi-Fi and its VPN tunnel routinely sit in
    different zones, and an opening on the physical link (reachable by anyone
    on the café Wi-Fi) matters more than the same opening on a tunnel.
"""

from dataclasses import dataclass, field

from .hardening_rules import WIDE_OPEN_HIGH_PORTS, get_applicable_rules
from .services_catalog import get_service_info
from .zones_catalog import get_zone_info

SEVERITIES = ("critical", "serious", "warning", "low")
SEVERITY_RANK = {name: rank for rank, name in enumerate(SEVERITIES)}
SEVERITY_LABELS = {"critical": "Critical", "serious": "High", "warning": "Medium", "low": "Suggestion"}
# How each severity is drawn (widgets/status.py levels).
SEVERITY_STYLE = {"critical": "critical", "serious": "serious", "warning": "warning", "low": "neutral"}

PHYSICAL_TYPES = {
    "802-11-wireless", "802-3-ethernet", "wifi", "ethernet", "gsm", "cdma",
    "bluetooth", "adsl", "pppoe", "wpan", "infiniband",
}
TUNNEL_TYPES = {"vpn", "wireguard", "dummy", "tun", "tap"}

OPEN_TRUST = {"Permissive", "Fully open"}
LOOSE_DEFAULT_TRUST = {"Balanced", "Balanced (Fedora default)", "Permissive", "Fully open"}
STRICT_TRUST = {"Locked down", "Restrictive"}


def _lets_in_widely(settings):
    """What a zone lets in that a restrictive one wouldn't: everything (target ACCEPT), services that aren't low-risk,
    or ranges of a thousand ports or more. "" when none of these."""
    if settings.get("target") == "ACCEPT":
        return "everything"
    wide = [get_service_info(s).label for s in settings.get("services") or [] if get_service_info(s).risk != "low"]
    for port, protocol in settings.get("ports") or []:
        low, _sep, high = str(port).partition("-")
        if high.isdigit() and low.isdigit() and int(high) - int(low) >= 999:
            wide.append(f"ports {port}/{protocol}")
    return ", ".join(wide)


def classify_connection(conn_type):
    """physical | tunnel | virtual, from a NetworkManager connection type."""
    if conn_type in PHYSICAL_TYPES:
        return "physical"
    if conn_type in TUNNEL_TYPES:
        return "tunnel"
    return "virtual"


@dataclass
class Snapshot:
    panic: bool = False
    default_zone: str | None = None
    # dicts: {"iface", "zone", "kind" (physical|tunnel|virtual), "name"}
    interfaces: list = field(default_factory=list)
    zone_settings: dict = field(default_factory=dict)
    log_mode: str | None = None
    # {"installed": bool, "dns": level | None, "crypto": level | None}; None = unknown
    hardening: dict | None = None
    # {"exists", "active", "enabled"}; None = unknown
    sshd: dict | None = None
    ssh_key_present: bool | None = None


@dataclass(frozen=True)
class Finding:
    id: str
    severity: str
    title: str
    detail: str
    # ("section", name, {context}) or ("fix", rule_id, zone)
    action: tuple

    @property
    def label(self):
        return SEVERITY_LABELS[self.severity]

    @property
    def style(self):
        return SEVERITY_STYLE[self.severity]


@dataclass(frozen=True)
class Headline:
    level: str  # good | warning | serious | critical (widgets/status.py)
    title: str
    summary: str
    icon: str


@dataclass(frozen=True)
class ZoneExposure:
    zone: str
    interfaces: tuple
    kind: str  # the most exposed kind of interface in the zone
    high: tuple
    medium: tuple
    low: tuple

    @property
    def total(self):
        return len(self.high) + len(self.medium) + len(self.low)


def _join(names, limit=4):
    names = list(names)
    shown = ", ".join(names[:limit])
    return shown + (f" and {len(names) - limit} more" if len(names) > limit else "")


def _zones_in_use(snapshot):
    """zone -> {"interfaces", "names", "physical_names", "kind": the most exposed kind}"""
    zones = {}
    order = {"physical": 0, "tunnel": 1, "virtual": 2}
    for entry in snapshot.interfaces:
        zone = entry.get("zone")
        if not zone:
            continue
        info = zones.setdefault(zone, {"interfaces": [], "names": [], "physical_names": [], "kind": "virtual"})
        info["interfaces"].append(entry["iface"])
        info["names"].append(entry.get("name") or entry["iface"])
        kind = entry.get("kind", "virtual")
        if kind == "physical":
            info["physical_names"].append(entry.get("name") or entry["iface"])
        if order.get(kind, 2) < order[info["kind"]]:
            info["kind"] = kind
    return zones


def zone_exposure(snapshot):
    """What each active zone lets in, bucketed by risk, most exposed first."""
    result = []
    for zone, info in _zones_in_use(snapshot).items():
        settings = snapshot.zone_settings.get(zone)
        if settings is None:
            continue
        buckets = {"high": [], "medium": [], "low": []}
        for service in settings.get("services") or []:
            buckets[get_service_info(service).risk].append(service)
        for port, protocol in settings.get("ports") or []:
            risk = "high" if (port, protocol) in WIDE_OPEN_HIGH_PORTS else "medium"
            buckets[risk].append(f"{port}/{protocol}")
        result.append(ZoneExposure(
            zone, tuple(info["interfaces"]), info["kind"],
            tuple(buckets["high"]), tuple(buckets["medium"]), tuple(buckets["low"]),
        ))
    kind_order = {"physical": 0, "tunnel": 1, "virtual": 2}
    result.sort(key=lambda z: (kind_order.get(z.kind, 2), -len(z.high), -z.total, z.zone))
    return result


def evaluate(snapshot):
    """-> (Headline, [Finding]) with findings most severe first."""
    findings = []
    zones = _zones_in_use(snapshot)
    ssh_zones = []

    for entry in snapshot.interfaces:
        zone = entry.get("zone")
        info = get_zone_info(zone or "")
        if info.trust_label not in OPEN_TRUST:
            continue
        name = entry.get("name") or entry["iface"]
        if entry.get("kind") == "physical":
            severity = "critical"
            detail = (f"{entry['iface']} is in “{zone}” ({info.trust_label.lower()}), so every device on "
                      f"that network can reach anything listening on this laptop. Assign it a stricter zone.")
        elif entry.get("kind") == "tunnel" and info.trust_label == "Fully open":
            severity = "warning"
            detail = (f"The tunnel {entry['iface']} accepts all incoming traffic. That is only safe when the "
                      "far end of the tunnel is a machine you control.")
        else:
            continue
        findings.append(Finding(
            f"open-zone:{entry['iface']}", severity, f"{name} is in the “{zone}” zone", detail,
            ("section", "network-profiles", {}),
        ))

    for zone, info in zones.items():
        settings = snapshot.zone_settings.get(zone)
        if settings is None:
            continue
        physical = info["kind"] == "physical"
        where = _join(info["interfaces"])
        trust = get_zone_info(zone).trust_label
        services = list(settings.get("services") or [])

        for rule in get_applicable_rules(settings):
            if rule.id == "wide-open-high-ports":
                findings.append(Finding(
                    f"wide-open:{zone}", "serious" if physical else "warning",
                    f"Ports 1025–65535 are open in “{zone}”",
                    (f"Every unprivileged port accepts incoming connections on {where}. "
                     if physical else
                     f"Only reachable through {where}, but anyone who can reach that interface can connect "
                     "to any program listening on a high port. ")
                    + "Apps that need incoming connections normally open their own service instead.",
                    ("fix", rule.id, zone),
                ))
            elif rule.id == "samba-client-enabled" and physical:
                findings.append(Finding(
                    f"samba-client:{zone}", "low", f"Samba client browsing is allowed in “{zone}”",
                    rule.description, ("fix", rule.id, zone),
                ))

        if "ssh" in services and info["kind"] != "virtual":
            ssh_zones.append((zone, physical))

        high = [s for s in services if get_service_info(s).risk == "high"]
        if high:
            labels = _join(get_service_info(s).label for s in high)
            findings.append(Finding(
                f"high-risk:{zone}", "serious" if physical else "warning",
                f"{len(high)} high-risk service{'s' if len(high) != 1 else ''} allowed in “{zone}”",
                f"{labels} {'is' if len(high) == 1 else 'are'} reachable from {where}. Close anything you are "
                "not actively using.",
                ("section", "zone-editor", {"zone": zone}),
            ))

        sshd_reported = _sshd_exposed(snapshot)
        medium = [s for s in services if get_service_info(s).risk == "medium"
                  and not (s == "ssh" and sshd_reported)]
        if medium and physical:
            strict = trust in STRICT_TRUST
            labels = _join(medium)
            findings.append(Finding(
                f"medium-risk:{zone}", "warning" if strict else "low",
                f"{len(medium)} service{'s' if len(medium) != 1 else ''} reachable on {info['physical_names'][0]}",
                (f"“{zone}” is meant for networks you don't trust, yet it allows {labels}."
                 if strict else
                 f"“{zone}” allows {labels} from other devices on this network. Fine on a network you "
                 "trust; close them if you don't need them."),
                ("section", "zone-editor", {"zone": zone}),
            ))

    if _sshd_exposed(snapshot) and ssh_zones:
        zone, physical = sorted(ssh_zones, key=lambda item: not item[1])[0]
        no_key = snapshot.ssh_key_present is False
        findings.append(Finding(
            "sshd-reachable", "serious" if physical and no_key else "warning",
            "The SSH server is reachable from the network",
            f"sshd is running and “{zone}” allows SSH"
            + (", and no SSH key is installed, so logins would use your password." if no_key else ".")
            + " Turn the server off if you don't log in to this laptop remotely.",
            ("section", "hardening", {}),
        ))

    default_info = get_zone_info(snapshot.default_zone or "")
    default_settings = snapshot.zone_settings.get(snapshot.default_zone or "") or {}
    # Simple Manager: a zone changed from how firewalld ships it is judged by what it lets in, not by its name
    wide = _lets_in_widely(default_settings) if default_settings.get("changed") else None
    if snapshot.default_zone and (wide if wide is not None else default_info.trust_label in LOOSE_DEFAULT_TRUST):
        findings.append(Finding(
            "loose-default-zone", "warning",
            f"New networks start in “{snapshot.default_zone}”",
            (f"Any network you join for the first time gets your default zone, which lets in {wide}. "
             if wide else
             f"Any network you join for the first time gets your default zone, rated “{default_info.trust_label}” "
             "rather than restrictive. ") + "Assign “public” to networks you don't control as soon as you join them.",
            ("section", "network-profiles", {}),
        ))

    hardening = snapshot.hardening
    if hardening is not None:
        if not hardening.get("installed"):
            findings.append(Finding(
                "helper-missing", "low", "DNS and encryption hardening are unavailable",
                "The optional system helper isn't installed, so this app can't encrypt DNS lookups or "
                "tighten the system crypto policy.",
                ("section", "hardening", {}),
            ))
        else:
            if hardening.get("dns") in (None, "off"):
                findings.append(Finding(
                    "dns-plaintext", "warning", "DNS lookups are sent in plain text",
                    "Anyone on the same network, and your internet provider, can read and tamper with "
                    "the list of sites you look up.",
                    ("section", "hardening", {}),
                ))
            if hardening.get("crypto") in (None, "off"):
                findings.append(Finding(
                    "crypto-default", "low", "Encryption hardening is off",
                    "The system-wide crypto policy and SSH server use their defaults.",
                    ("section", "hardening", {}),
                ))

    if snapshot.log_mode == "off":
        findings.append(Finding(
            "logging-off", "low", "Blocked connections aren't being logged",
            "Turn on logging to see how often, and on which ports, something tries to get in.",
            ("section", "dashboard", {"focus": "logging"}),
        ))

    findings.sort(key=lambda f: (SEVERITY_RANK[f.severity], f.title))
    return _headline(snapshot, findings), findings


def _sshd_exposed(snapshot):
    sshd = snapshot.sshd or {}
    return bool(sshd.get("exists") and sshd.get("active"))


def _headline(snapshot, findings):
    counts = {severity: sum(1 for f in findings if f.severity == severity) for severity in SEVERITIES}
    parts = [f"{counts[s]} {SEVERITY_LABELS[s].lower()}" for s in ("critical", "serious", "warning") if counts[s]]
    suggestions = counts["low"]
    tail = f"{suggestions} suggestion{'s' if suggestions != 1 else ''}" if suggestions else ""

    if snapshot.panic:
        return Headline("critical", "Traffic blocked",
                        "Panic Mode is on — all network traffic is blocked until you turn it off.",
                        "action-unavailable-symbolic")
    if counts["critical"] or counts["serious"]:
        level = "critical" if counts["critical"] else "serious"
        summary = ", ".join(parts + ([tail] if tail else []))
        return Headline(level, "At risk", f"Needs action: {summary}.", "security-low-symbolic")
    if counts["warning"]:
        summary = ", ".join(parts + ([tail] if tail else []))
        return Headline("warning", "Needs attention", f"Worth reviewing: {summary}.", "security-medium-symbolic")
    zones = len(_zones_in_use(snapshot))
    if not snapshot.interfaces:
        summary = "No active network connections."
    else:
        summary = f"No issues found across {zones} active zone{'s' if zones != 1 else ''}."
    if tail:
        summary += f" {tail[0].upper()}{tail[1:]} available."
    return Headline("good", "Protected", summary, "security-high-symbolic")
