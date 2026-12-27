"""sm-py: Simple Manager's Linux sidecar.

Runs as the signed-in user (never root), started by the main process as `python3 -I sm_py.py`. It hosts the Python
backends reused from Fedora Firewall GUI (vendor/, copied unchanged at a pinned commit; docs/CODE_REUSE.md) on a GLib
main loop, because they are asynchronous GLib/D-Bus clients.

Protocol: one JSON object per line. Request {"id": n, "method": "...", "params": {...}}; reply {"id": n, "result": ...}
or {"id": n, "error": {"code": "...", "message": "..."}}. `hello` returns PROTOCOL; the main process refuses a sidecar
whose protocol differs from its own. Methods only read, except `packages.remove`, which asks PackageKit (and through
it the user's administrator password) to remove what the user reviewed (packagekit.py), and `flatpak.change` /
`flatpak.reset`, which write the user's own Flatpak overrides and can only take permissions away (flatpak_perms.py),
and `power.set`, which asks the power-profiles service to switch profile, `desktop.*` except `desktop.state`, which write the
user's own desktop settings (desktop.py), and `vpn.proton`, which closes Proton VPN's
app and uses Proton's own command line to connect, disconnect or sign out, then reopens the app.
"""
import os

# Chromium leaves many of its descriptors inheritable (sockets, caches, the test runner's debugging pipes): drop
# everything but stdio, and end with the app even if it crashes (PR_SET_PDEATHSIG), so no orphan holds them.
os.closerange(3, 65536)
try:
    import ctypes
    import signal

    ctypes.CDLL(None).prctl(1, signal.SIGTERM)
except (OSError, AttributeError):
    pass

import json  # noqa: E402
import platform  # noqa: E402
import re  # noqa: E402
import sys  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "vendor"))
sys.path.insert(0, HERE)

PROTOCOL = 1

try:
    from gi.repository import GLib
except ImportError:  # python3-gobject missing: answer hello, refuse the rest
    GLib = None


def send(obj):
    sys.stdout.write(json.dumps(obj, separators=(",", ":")) + "\n")
    sys.stdout.flush()


class Error(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


METHODS = {}
STATE = {"in_flight": 0, "eof": False, "loop": None}


def method(name):
    def register(fn):
        METHODS[name] = fn
        return fn
    return register


@method("hello")
def hello(_params, done):
    done({"protocol": PROTOCOL, "python": platform.python_version(), "gi": GLib is not None, "methods": sorted(METHODS)})


@method("files.blake2b")
def files_blake2b(params, done):
    """BLAKE2b-512 of a downloaded release file, which Tauri apps sign: Electron has no BLAKE2."""
    import hashlib

    p = params.get("path")
    if not isinstance(p, str) or not os.path.isabs(p):
        raise Error("bad-request", "not a file path")
    h = hashlib.blake2b()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    done({"blake2b": h.hexdigest()})


@method("system.metered")
def system_metered(_params, done):
    """NetworkManager's view of the connection: metered (true), not (false), or unknown (null; no NetworkManager)."""
    from gi.repository import Gio

    try:
        bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
        r = bus.call_sync("org.freedesktop.NetworkManager", "/org/freedesktop/NetworkManager", "org.freedesktop.DBus.Properties", "Get",
                          GLib.Variant("(ss)", ("org.freedesktop.NetworkManager", "Metered")), GLib.VariantType("(v)"), Gio.DBusCallFlags.NONE, 5000, None)
        m = r.unpack()[0]
    except GLib.Error:
        m = 0
    done({"metered": True if m in (1, 3) else False if m in (2, 4) else None})  # NMMetered: yes, no, guess-yes, guess-no


def _firewalld_reads_quietly(callback):
    """Whether firewalld answers zone-settings and logging reads (its config.info action) for this process without a
    password prompt, asked of polkit without one. Fedora gives Workstation and KDE a policy where it does, and its other
    editions one where reading needs an administrator password: checks must never prompt. True when polkit can't be
    asked: firewalld then checks the user id itself, and never prompts either."""
    from gi.repository import Gio

    try:
        bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
    except GLib.Error:
        return callback(True)
    subject = ("system-bus-name", {"name": GLib.Variant("s", bus.get_unique_name())})

    def got(conn, res):
        try:
            callback(bool(conn.call_finish(res).unpack()[0][0]))
        except GLib.Error:
            callback(True)
    bus.call("org.freedesktop.PolicyKit1", "/org/freedesktop/PolicyKit1/Authority", "org.freedesktop.PolicyKit1.Authority",
             "CheckAuthorization", GLib.Variant("((sa{sv})sa{ss}us)", (subject, "org.fedoraproject.FirewallD1.config.info", {}, 0, "")),
             GLib.VariantType("((bba{ss}))"), Gio.DBusCallFlags.NONE, 5000, None, got)


NO_PASSWORD = "No administrator password was given (the prompt was closed, or the password was wrong), so nothing changed."
NEEDS_PASSWORD = "firewalld on this system shows its zone settings only after an administrator password, so they weren't read."


@method("firewall.summary")
def firewall_summary(_params, done):
    """firewalld as the Overview and the Firewall page show it: default zone, panic mode, logging, and for each active zone
    its interfaces, sources, settings and Fedora Firewall GUI's words for it; the services those zones allow, with their
    ports (firewalld's definitions) and words; the zones no network uses, the same way (for moving a network); and
    every saved NetworkManager connection (active ones first; device "" when not connected) with the zone each is saved
    with ("" for the default zone, null if unread), or null if NetworkManager can't be asked."""
    from firewall_gui.backend.firewalld import FirewalldClient
    from firewall_gui.backend.networkmanager import NetworkManagerClient
    from firewall_gui.data.ports_catalog import port_name
    from firewall_gui.data.services_catalog import COMMON_SERVICES, SERVICES, get_service_info
    from firewall_gui.data.zones_catalog import get_zone_info

    client = FirewalldClient()
    out = {"zones": {}, "others": {}, "services": {}, "port_names": {}}
    pending = {"n": 0, "failed": False}

    def fail(error):
        if not pending["failed"]:
            pending["failed"] = True
            done(error=Error("unavailable", str(error) or type(error).__name__))

    def finish_one():
        pending["n"] -= 1
        if pending["n"] == 0 and not pending["failed"]:
            done(out)

    def service(name):
        def cb(value, error):
            ports = None if error or value is None else [(str(p), str(pr)) for p, pr in value.get("ports", [])]
            info = get_service_info(name, ports)
            curated = name in SERVICES  # the others have only a placeholder text: say it plainly instead
            out["services"][name] = {"label": info.label, "risk": info.risk, "common": name in COMMON_SERVICES,
                                     "summary": info.summary if curated else "No plain description for this one: allow it only if you know you need it.",
                                     "advice": info.recommendation if curated else "",
                                     "ports": None if ports is None else [f"{p}/{pr}" for p, pr in ports]}
            finish_one()
        return cb

    def ask(name):
        if name not in out["services"]:
            out["services"][name] = None  # asked
            pending["n"] += 1
            client.get_service_settings(name, service(name))

    def step(key=None, zone=None, into="zones"):
        def cb(value, error):
            if pending["failed"]:
                return
            if error:
                return fail(error)
            if zone is not None:
                about = get_zone_info(zone)
                ports = sorted(f"{p}/{proto}" for p, proto in value.get("ports", []))
                changed = zone_changed(zone, value.get("services", []), ports)
                out[into][zone].update(
                    target=value.get("target"),
                    # firewalld's description and the rating describe the zone as shipped: not one changed since
                    description="" if changed else value.get("description") or "",
                    trust="Changed from its original settings" if changed else about.trust_label,  # its guidance: left out
                    services=sorted(value.get("services", [])),
                    ports=ports,
                    protocols=sorted(value.get("protocols", [])),
                    source_ports=sorted(f"{p}/{proto}" for p, proto in value.get("source_ports", [])),
                    forward_ports=sorted(f"{fp[0]}/{fp[1]}" for fp in value.get("forward_ports", [])),
                    rich_rules=len(value.get("rich_rules", [])),
                )
                for name in value.get("services", []):
                    ask(name)
                for port in ports:
                    named = port_name(port.split("/")[0])
                    if named:
                        out["port_names"][port] = named
            elif key == "active":
                for name in SERVICES:  # the ones described here: the zone editor offers them, allowed or not
                    ask(name)
                for name, members in value.items():
                    out["zones"][name] = {"interfaces": sorted(members.get("interfaces", [])), "sources": sorted(members.get("sources", []))}
                    pending["n"] += 1
                    client.get_zone_settings(name, step(zone=name))
                pending["n"] += 1
                client.get_zones(step("all"))
            elif key == "all":
                for name in value:
                    if name not in out["zones"]:
                        out["others"][name] = {"interfaces": [], "sources": []}
                        pending["n"] += 1
                        client.get_zone_settings(name, step(zone=name, into="others"))
            else:
                out[key] = value
            finish_one()
        return cb

    def connected(error):
        if error:
            return fail(error)
        _firewalld_reads_quietly(lambda quiet: read() if quiet else done(error=Error("needs-password", NEEDS_PASSWORD)))

    def connections(conns, error):
        saved = [] if error else sorted((c for c in conns if c.get("type") != "loopback"), key=lambda c: (not c.get("device"), c.get("name", "").lower()))
        out["connections"] = None if error else saved[:50]
        for c in out["connections"] or []:
            pending["n"] += 1
            nm.get_connection_zone(c["uuid"], lambda zone, e, c=c: (c.update(zone=None if e else zone or ""), finish_one()))
        finish_one()

    def read():
        pending["n"] = 5
        client.get_default_zone(step("default_zone"))
        client.query_panic_mode(step("panic_mode"))
        client.get_log_denied(step("log_denied"))
        client.get_active_zones(step("active"))
        nm.list_connections(connections)

    nm = NetworkManagerClient()
    client.connect_async(connected)


RESOLVED_DROPINS = "/etc/systemd/resolved.conf.d"


def _address(family, raw):
    """resolved's (family, bytes) as text; None for anything that isn't an IPv4 or IPv6 address."""
    import socket

    try:
        return socket.inet_ntop(family, bytes(raw)) if family in (socket.AF_INET, socket.AF_INET6) else None
    except (ValueError, OSError):
        return None


@method("dns.status")
def dns_status(_params, done):
    """Which DNS servers this computer uses and how, read without a password: systemd-resolved's settings, globally and
    for each network interface (its D-Bus properties; resolved isn't started to read them, and is null when it isn't
    running), each active NetworkManager connection's own DNS settings, and the drop-in files that set
    resolved's options. The protection level is read by main (hardening.ts)."""
    import socket

    from gi.repository import Gio
    from firewall_gui.backend.networkmanager import NetworkManagerClient

    from firewall_gui.data.dns_levels import DNS_PROVIDERS

    out = {"resolved": None, "connections": None, "dropins": [],
           "providers": [{"id": p.id, "label": p.label, "detail": p.detail, "ipv4": list(p.ipv4), "ipv6": list(p.ipv6), "name": p.dot_hostname} for p in DNS_PROVIDERS]}
    try:
        out["dropins"] = sorted(f for f in os.listdir(RESOLVED_DROPINS) if f.endswith(".conf"))[:20]
    except OSError:
        pass

    bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)

    def get(path, iface, method="GetAll", args=None, reply="(a{sv})"):
        try:
            r = bus.call_sync("org.freedesktop.resolve1", path, iface if method != "GetAll" else "org.freedesktop.DBus.Properties", method,
                              args if args is not None else GLib.Variant("(s)", (iface,)), GLib.VariantType(reply), Gio.DBusCallFlags.NO_AUTO_START, 5000, None)
            return r.unpack()[0]
        except GLib.Error:
            return None

    m = get("/org/freedesktop/resolve1", "org.freedesktop.resolve1.Manager")
    if m is not None:
        def servers(entries, link=False):
            # Manager: (ifindex, family, address); a link's own: (family, address). Only the global ones (ifindex 0).
            return [a for a in (_address(e[0], e[1]) if link else (_address(e[1], e[2]) if e[0] == 0 else None) for e in entries or []) if a]

        def current(v, link=False):
            return (_address(v[0], v[1]) if link else _address(v[1], v[2])) if v and len(v) >= 2 else None

        def common(p):
            return {"dot": str(p.get("DNSOverTLS", "")), "dnssec": str(p.get("DNSSEC", "")), "dnssec_supported": p.get("DNSSECSupported") is True,
                    "llmnr": str(p.get("LLMNR", "")), "mdns": str(p.get("MulticastDNS", ""))}

        links = []
        for index, name in socket.if_nameindex():
            path = get("/org/freedesktop/resolve1", "org.freedesktop.resolve1.Manager", "GetLink", GLib.Variant("(i)", (index,)), "(o)")
            p = get(path, "org.freedesktop.resolve1.Link") if path and name != "lo" else None
            if p is None:
                continue
            link = {"name": name[:32], "servers": servers(p.get("DNS"), True), "current": current(p.get("CurrentDNSServer"), True),
                    "domains": [str(d[0])[:253] for d in p.get("Domains") or []][:20], "default_route": p.get("DefaultRoute") is True, **common(p)}
            if link["servers"] or link["domains"]:
                links.append(link)
        out["resolved"] = {"mode": str(m.get("ResolvConfMode", "")), "servers": servers(m.get("DNS")), "fallback": servers(m.get("FallbackDNS")),
                           "current": current(m.get("CurrentDNSServer")), "links": links, **common(m)}

    def saved(conns, error):
        # Every network a DNS choice is saved to: Wi-Fi, wired and mobile broadband, never a VPN's own connections
        out["saved"] = None if error else sorted(({"name": c["name"][:200], "uuid": c["uuid"], "type": c["type"]} for c in conns or []
                                                  if c.get("type") in DNS_TYPES and NM_UUID.match(c.get("uuid") or "")), key=lambda c: c["name"])[:100]
        nm.get_active_connections(dns_of)

    def dns_of(conns, error):
        conns = [c for c in conns or [] if c.get("device") and c.get("type") != "loopback"]
        if error or not conns:
            out["connections"] = None if error else []
            return done(out)
        out["connections"], left = [], {"n": len(conns)}

        def one(c, d, e):
            out["connections"].append({"name": c["name"], "uuid": c["uuid"], "device": c["device"], "type": c["type"], **({} if e or d is None else {
                "ipv4": [x for x in d["ipv4"].split(",") if x][:8], "ipv6": [x for x in d["ipv6"].split(",") if x][:8],
                "ignore_auto": d["ignore_auto"], "dot": {"-1": "", "0": "no", "1": "opportunistic", "2": "yes"}.get(d["dns_over_tls"], "")})})
            left["n"] -= 1
            if not left["n"]:
                out["connections"].sort(key=lambda x: x["name"])
                done(out)
        for c in conns:
            nm.get_connection_dns(c["uuid"], lambda d, e, c=c: one(c, d, e))

    nm = NetworkManagerClient()
    nm.list_connections(saved)


# The name Fedora's own connectivity check asks for
LOOKUP_NAME = "fedoraproject.org"
NO_CACHE = 1 << 12  # SD_RESOLVED_NO_CACHE (org.freedesktop.resolve1)


def _proton_client():
    import shutil
    import subprocess

    from firewall_gui.backend.errors import ProtonVpnError
    from firewall_gui.backend.networkmanager import NetworkManagerClient
    from firewall_gui.backend.protonvpn import ProtonVpnClient

    class Client(ProtonVpnClient):
        @staticmethod
        def _launch_proton_gui():
            # The app must not get this process's stdout: it carries the protocol
            executable = shutil.which("protonvpn-app")
            if executable is None:
                return ProtonVpnError("Proton VPN's desktop app could not be found")
            null = subprocess.DEVNULL
            subprocess.Popen([executable], stdin=null, stdout=null, stderr=null, start_new_session=True)
            return None

    return Client(NetworkManagerClient())


@method("vpn.status")
def vpn_status(_params, done):
    """Every VPN, tunnel and dummy connection NetworkManager knows, active or not (Proton's kill switch uses dummy
    ones), Proton VPN's kill switch setting, and, when its command line is installed, the reused Proton diagnosis
    (NetworkManager, the keyring's item count and safe states from Proton's log; no secret is read)."""
    import dataclasses
    import shutil

    from firewall_gui.backend.networkmanager import NetworkManagerClient

    nm = NetworkManagerClient()

    def listed(conns, error):
        out = {"connections": None if error else [c for c in conns if nm.is_vpn_like(c["type"])][:100], "killswitch": None, "proton": None}
        try:
            with open(os.path.join(GLib.get_user_config_dir(), "Proton", "VPN", "settings.json"), encoding="utf-8") as f:
                k = json.load(f).get("killswitch")
            out["killswitch"] = k if k in (0, 1, 2) else None
        except (OSError, ValueError, AttributeError):
            pass
        if shutil.which("protonvpn") is None:
            return done(out)

        def diagnosed(diagnosis, _error):
            out["proton"] = dataclasses.asdict(diagnosis)
            done(out)

        _proton_client().diagnose(diagnosed)

    nm.list_connections(listed)


@method("vpn.lookup")
def vpn_lookup(_params, done):
    """Asks systemd-resolved for one name, past its cache: whether lookups work, and which interface answered."""
    import socket

    from gi.repository import Gio

    try:
        bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
        # ponytail: blocks the loop for up to 8 s; async if anything else needs the sidecar meanwhile
        addresses = bus.call_sync("org.freedesktop.resolve1", "/org/freedesktop/resolve1", "org.freedesktop.resolve1.Manager", "ResolveHostname",
                                  GLib.Variant("(isit)", (0, LOOKUP_NAME, 0, NO_CACHE)), GLib.VariantType("(a(iiay)st)"), Gio.DBusCallFlags.NONE, 8000, None).unpack()[0]
    except GLib.Error as e:
        return done({"ok": False, "name": LOOKUP_NAME, "interface": None, "message": str(e.message)[:300]})
    interface = None
    for a in addresses:
        try:
            interface = socket.if_indextoname(a[0]) if a[0] > 0 else None
        except OSError:
            continue
        if interface:
            break
    done({"ok": bool(addresses), "name": LOOKUP_NAME, "interface": interface, "message": None})


@method("vpn.proton")
def vpn_proton(params, done):
    """Connect (again), disconnect, sign out or open Proton VPN, with the reused Proton client. All but "open" close
    Proton's app first (its app and command line refuse to run together) and reopen it afterwards."""
    action = params.get("action")
    if action not in ("retry", "disconnect", "signout", "open"):
        return done(error=Error("bad-request", "Unknown Proton VPN action."))
    client = _proton_client()

    def finished(ok, error):
        if ok and error is None:
            return done({"ok": True})
        done(error=Error("failed", str(error or "Proton VPN didn't finish that.")[:300]))

    if action == "retry":
        client.retry_connection(finished)
    elif action == "signout":
        client.reset_credentials(finished)
    elif action == "open":
        error = client._launch_proton_gui()
        finished(error is None, error)
    else:
        def stopped(ok, error):
            if not ok:
                return finished(False, error)
            client._run_cli(["disconnect"], lambda _out, e: client._finish_repair(e is None, e, finished))

        client._stop_proton_gui(stopped)


@method("firewall.services")
def firewall_services(_params, done):
    """Every service firewalld defines (its info action: never a prompt), with Fedora Firewall GUI's label where it has one."""
    from firewall_gui.backend.firewalld import FirewalldClient
    from firewall_gui.data.services_catalog import SERVICES

    fw = FirewalldClient()

    def listed(names, error):
        if error:
            return done(error=Error("unavailable", str(error)))
        done({"services": [{"name": n, "label": SERVICES[n].label if n in SERVICES else n} for n in sorted(names or [], key=str.lower)]})
    fw.connect_async(lambda error: done(error=Error("unavailable", str(error))) if error else fw.list_all_services(listed))


def _journal_readable():
    """Whether this user may read the system journal (systemd-journal, adm or wheel, through its ACL). journalctl reads
    only the user's own journal otherwise, without failing, which would look like "nothing refused"."""
    import glob

    files = glob.glob("/var/log/journal/*/system.journal") + glob.glob("/run/log/journal/*/system.journal")
    return any(os.access(f, os.R_OK) for f in files)


@method("firewall.events")
def firewall_events(_params, done):
    """Refused connections over the last 24 hours, from the kernel's log lines firewalld writes when LogDenied is on
    (Fedora Firewall GUI's summary: counts per hour and the most refused ports; source addresses aren't kept).
    `limited`: only the newest 20,000 kernel lines were read, so hours before the first one counted weren't read."""
    from firewall_gui.backend.activity import ActivityClient

    if not _journal_readable():
        return done(error=Error("unreadable", "The system journal is readable only by its groups (systemd-journal, adm, wheel), so refused connections couldn't be read."))
    from firewall_gui.data.ports_catalog import port_name

    def got(report, error):
        if error:
            return done(error=Error("failed", str(error)))
        report["top_ports"] = [[port, count, port_name(port)] for port, count in report["top_ports"]]
        done(report)
    ActivityClient().read(got)


@method("packages.plan_remove")
def packages_plan_remove(params, done):
    """What removing one system package would remove, and why it must not run (PackageKit's simulation)."""
    import packagekit

    packagekit.plan_remove(params, done)


@method("packages.updates")
def packages_updates(params, done):
    """System package updates, with details (PackageKit; no password)."""
    import packagekit

    packagekit.list_updates(params, done)


@method("packages.plan_update")
def packages_plan_update(params, done):
    """What updating these packages would do, and why it must not run (PackageKit's simulation)."""
    import packagekit

    packagekit.plan_update(params, done)


@method("packages.update")
def packages_update(params, done):
    """Updates system packages through PackageKit, only if a fresh simulation matches the reviewed plan."""
    import packagekit

    packagekit.update(params, done)


@method("packages.remove")
def packages_remove(params, done):
    """Removes one system package through PackageKit, only if a fresh simulation matches the reviewed plan."""
    import packagekit

    packagekit.remove(params, done)


@method("flatpak.permissions")
def flatpak_permissions(params, done):
    """A Flatpak app's permissions: what it came with, your overrides, and the result."""
    import flatpak_perms

    flatpak_perms.permissions(params, done)


@method("flatpak.change")
def flatpak_change(params, done):
    """Takes one permission away, or gives back one your override took away."""
    import flatpak_perms

    flatpak_perms.change(params, done)


@method("packages.update_detail")
def packages_update_detail(params, done):
    """Release notes, advisories and restart needs for one update (read when the list skipped them for time)."""
    import packagekit

    packagekit.update_detail(params, done)


@method("packages.plan_add")
def packages_plan_add(params, done):
    """What installing a package a feature needs would do (only packagekit.ADDABLE, from the system's repositories)."""
    import packagekit

    packagekit.plan_add(params, done)


@method("packages.add")
def packages_add(params, done):
    """Installs it if a fresh plan still equals the reviewed one (PackageKit asks for a password if the system wants one)."""
    import packagekit

    packagekit.add(params, done)


@method("packages.origin")
def packages_origin(params, done):
    """Repositories that also offer an installed package (a release file may replace it only when none does)."""
    import packagekit

    packagekit.origin(params, done)


@method("packages.plan_new_file")
def packages_plan_new_file(params, done):
    """A fresh install from a verified file: the one package it holds, which mustn't be installed."""
    import packagekit

    packagekit.plan_new_file(params, done)


@method("packages.plan_file")
def packages_plan_file(params, done):
    """What installing a downloaded package file would do; it must update the installed package of that name."""
    import packagekit

    packagekit.plan_file(params, done)


@method("packages.install_file")
def packages_install_file(params, done):
    """Installs a downloaded package file if a fresh plan still equals the reviewed one (PackageKit asks for a password)."""
    import packagekit

    packagekit.install_file(params, done)


@method("packages.plan_files")
def packages_plan_files(params, done):
    """What installing several downloaded package files together would do; each must update its own installed package."""
    import packagekit

    packagekit.plan_files(params, done)


@method("packages.install_files")
def packages_install_files(params, done):
    """Installs several downloaded package files in one transaction (one password prompt) if a fresh plan still equals
    the reviewed one."""
    import packagekit

    packagekit.install_files(params, done)


@method("flatpak.update_check")
def flatpak_update_check(params, done):
    """The exact commit an update would install, and any access it adds."""
    import flatpak_perms

    flatpak_perms.update_check(params, done)


@method("flatpak.unused")
def flatpak_unused(params, done):
    """Runtimes and extensions no installed app uses, as libflatpak decides."""
    import flatpak_unused

    done(flatpak_unused.unused())


@method("flatpak.reset")
def flatpak_reset(params, done):
    """Removes your overrides for one app."""
    import flatpak_perms

    flatpak_perms.reset(params, done)


SHIPPED_ZONES = "/usr/lib/firewalld/zones"


def zone_changed(name, services, ports, root=SHIPPED_ZONES):
    """Whether a zone lets in other services or ports than firewalld ships it with (its rating and description are of
    the shipped zone); None for a zone firewalld doesn't ship. `ports`: "port/protocol" strings."""
    import xml.etree.ElementTree as ET

    if not re.fullmatch(r"[A-Za-z0-9_+-]{1,64}", name or ""):
        return None
    try:
        shipped = ET.parse(os.path.join(root, name + ".xml")).getroot()
    except (OSError, ET.ParseError):
        return None
    return (sorted(s.get("name") for s in shipped.iter("service")) != sorted(services)
            or sorted(f"{p.get('port')}/{p.get('protocol')}" for p in shipped.iter("port")) != sorted(ports))


def firewall_snapshot(parts):
    """Fedora Firewall GUI's dashboard (_evaluate), without GTK: what was read -> the Snapshot its evaluate() judges.

    Interfaces NetworkManager doesn't know count as virtual, as there. hardening stays None (not checked), so the
    DNS and crypto-policy findings are left out until their helper verbs arrive."""
    from firewall_gui.data.security_findings import Snapshot, classify_connection

    zones, settings = parts["active"]
    by_device = {c["device"]: c for c in parts.get("connections") or [] if c["device"]}
    interfaces = []
    for zone, info in sorted(zones.items()):
        for iface in info.get("interfaces", []):
            conn = by_device.get(iface)
            interfaces.append({
                "iface": iface, "zone": zone, "name": conn["name"] if conn else iface, "type": conn["type"] if conn else "",
                "kind": classify_connection(conn["type"]) if conn else "virtual",
            })
    return Snapshot(panic=bool(parts.get("panic")), default_zone=parts.get("default"), interfaces=interfaces,
                    zone_settings=settings, log_mode=parts.get("log"), hardening=None, sshd=parts.get("sshd"),
                    ssh_key_present=parts.get("ssh_key"))


@method("security.firewall")
def security_firewall(_params, done):
    """Fedora Firewall GUI's findings for this computer: firewalld zones, NetworkManager connections, sshd.
    `unread` names what couldn't be read (findings that depend on it may be missing or understated)."""
    from firewall_gui.backend.firewalld import FirewalldClient
    from firewall_gui.backend.networkmanager import NetworkManagerClient
    from firewall_gui.backend.systemd import SystemdClient
    from firewall_gui.data.security_findings import evaluate

    fw, nm, sd = FirewalldClient(), NetworkManagerClient(), SystemdClient()
    parts, skipped = {}, []  # skipped: "zones" when reading their settings would ask for a password
    tasks = ("active", "default", "connections", "panic", "log", "sshd")

    def put(key, value):
        if key in parts:
            return
        parts[key] = value
        if all(k in parts for k in tasks):
            if parts["active"] is None:
                return done(error=Error("unavailable", "firewalld didn't answer"))
            try:
                parts["ssh_key"] = os.path.getsize(os.path.expanduser("~/.ssh/authorized_keys")) > 0
            except OSError:
                parts["ssh_key"] = False
            _headline, findings = evaluate(firewall_snapshot(parts))
            done({"findings": [{"id": f.id, "severity": f.severity, "title": f.title, "detail": f.detail} for f in findings],
                  "logDenied": parts["log"],
                  "sambaAllowed": {name: "samba-client" in entry["services"]
                                   for name, entry in parts["active"][1].items()
                                   if isinstance(entry.get("services"), (list, tuple))},
                  "unread": skipped + [k for k in tasks if parts[k] is None]})

    def on_active(zones, error):
        if error or zones is None:
            return put("active", None)
        settings, left = {}, {"n": len(zones)}
        if not zones or "zones" in skipped:
            return put("active", (zones, {}))

        def reader(name):
            def one(result, read_error):
                if result is not None and not read_error:
                    settings[name] = dict(result, changed=zone_changed(name, result.get("services", []), [f"{p}/{proto}" for p, proto in result.get("ports", [])]))
                elif "zone-settings" not in skipped:
                    skipped.append("zone-settings")  # findings about that zone would be missing: say so
                left["n"] -= 1
                if not left["n"]:
                    put("active", (zones, settings))
            return one

        for name in sorted(zones):
            fw.get_zone_settings(name, reader(name))

    def sshd(unit, fallback=None):
        # Debian and Ubuntu name it ssh.service
        def got(state, error):
            if not error and state and not state.get("exists") and fallback:
                return sshd(fallback)
            put("sshd", None if error else state)
        sd.get_service_state(unit, got)

    def fw_ready(error):
        if error:
            for k in ("active", "default", "panic", "log"):
                put(k, None)
            return
        _firewalld_reads_quietly(lambda quiet: read(quiet))

    def read(quiet):
        if not quiet:
            skipped.append("zones")
        fw.get_active_zones(on_active)
        fw.get_default_zone(lambda zone, e: put("default", None if e else zone))
        fw.query_panic_mode(lambda panic, e: put("panic", None if e else bool(panic)))
        if quiet:
            fw.get_log_denied(lambda mode, e: put("log", None if e else mode))
        else:
            put("log", None)

    fw.connect_async(fw_ready)
    nm.get_active_connections(lambda conns, e: put("connections", None if e else conns))
    sd.ensure_connected(lambda e: put("sshd", None) if e else sshd("sshd.service", "ssh.service"))


# Finding key prefixes with a fix: Fedora Firewall GUI's hardening rules wide-open-high-ports and samba-client-enabled
FIXABLE = {"wide-open", "samba-client"}


def _settled(error):
    """firewalld saying it's already that way (in the runtime or the permanent copy) means done, not failed."""
    return error is not None and any(code in str(error) for code in ("NOT_ENABLED", "ALREADY_ENABLED"))


def _finished(done, error):
    """firewalld's answer to a change: a closed or failed password prompt, another failure, or done."""
    from firewall_gui.backend.errors import PolkitAuthCancelled

    if isinstance(error, PolkitAuthCancelled):
        return done(error=Error("cancelled", NO_PASSWORD))
    if error is not None:
        return done(error=Error("failed", str(error) or type(error).__name__))
    done({"changed": True, "partial": False})


def _in_turn(done, steps, ports=False):
    """Each change after the last, so the password is asked once and then kept (auth_admin_keep), stopping at the first
    refusal. What changed before a refusal is still reported, so it can be undone. Already that way (firewalld says
    NOT_ENABLED / ALREADY_ENABLED) is skipped; nothing changed at all is {"changed": false}."""
    made, state = [], {"partial": False}

    def report(error=None):
        if not made:
            return _finished(done, error) if error is not None else done({"changed": False, "partial": False})
        extra = {"ports": made} if ports else {}
        if error is not None:
            extra["problem"] = str(error) or type(error).__name__
        done({"changed": True, "partial": state["partial"] or error is not None, **extra})

    def run(i):
        if i == len(steps):
            return report()
        name, step = steps[i]

        def one(ok, error, partial=False):
            if ok:
                made.append(name)
                state["partial"] = state["partial"] or (partial and not _settled(error))
            elif not _settled(error):
                return report(error)
            run(i + 1)
        step(one)
    run(0)


def _firewall_change(params, done, undo):
    """Fix one firewall finding, or undo that fix, through firewalld's own D-Bus API (its polkit asks for the
    password). Only a finding key is taken (and, to undo 1025-65535, which of its two ranges were closed): the zone
    must be one firewalld has, and only what the rule names is changed, so nothing else in the zone is touched.
    The zone's settings aren't read first: where reading them needs a password of its own (firewalld's server policy),
    that would be a second prompt. firewalld's answer says what was there instead: closing 1025-65535 reports the
    ranges it closed (Fedora Firewall GUI's fix removes both, and fails halfway when one isn't open), so undo opens
    exactly those again."""
    from firewall_gui.backend.firewalld import FirewalldClient
    from firewall_gui.data.hardening_rules import WIDE_OPEN_HIGH_PORTS

    key = params.get("key")
    if not isinstance(key, str) or len(key) > 200:
        return done(error=Error("bad-request", "a finding key is required"))
    kind, _, zone = key.partition(":")
    ranges = {f"{p}/{pr}": (p, pr) for p, pr in WIDE_OPEN_HIGH_PORTS}
    asked = params.get("ports")
    if undo and kind == "wide-open" and not (isinstance(asked, list) and asked and all(a in ranges for a in asked)):
        return done(error=Error("bad-request", "which of 1025-65535/tcp and /udp to open again"))
    fw = FirewalldClient()

    def finished(error):
        _finished(done, error)

    def in_turn(steps, ports=False):
        _in_turn(done, steps, ports)

    def change():
        # Already that way: firewalld says NOT_ENABLED / ALREADY_ENABLED, and in_turn skips it.
        # ponytail: runtime and permanent drift isn't handled. A range open only until restart comes back permanently on
        # undo; one open only in the permanent config survives the fix (firewalld skips the permanent write once the
        # runtime one says NOT_ENABLED). Read the permanent settings (config.info) where reading is free if it matters.
        if kind == "wide-open":
            step = fw.add_port if undo else fw.remove_port
            return in_turn([(r, lambda cb, r=r: step(zone, *ranges[r], cb)) for r in (asked if undo else ranges)], ports=True)
        in_turn([("samba-client", lambda cb: (fw.add_service if undo else fw.remove_service)(zone, "samba-client", cb))])

    def ready(error):
        if error:
            return done(error=Error("unavailable", str(error)))
        if key == "logging-off":
            return fw.set_log_denied("off" if undo else "unicast", lambda ok, e: finished(None if _settled(e) else e))
        if kind not in FIXABLE or not zone:
            return done(error=Error("bad-request", f"no fix for {key!r}"))
        fw.get_zones(lambda zones, e: finished(e) if e else change() if zone in (zones or []) else
                     done(error=Error("bad-request", f"firewalld has no zone {zone!r}")))

    fw.connect_async(ready)


PORT_SPEC = re.compile(r"^(\d{1,5})(?:-(\d{1,5}))?/(tcp|udp|sctp|dccp)$")
SERVICE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.+-]{0,63}$")


@method("firewall.change")
def firewall_change(params, done):
    """Allow, or stop allowing, one service or one port in one zone, now and after restarts (the Firewall page). The
    zone must be one firewalld has and the service one it defines; a port is a number or range with its protocol."""
    from firewall_gui.backend.firewalld import FirewalldClient

    zone, op, service, port = params.get("zone"), params.get("op"), params.get("service"), params.get("port")
    if not isinstance(zone, str) or not SERVICE_NAME.match(zone) or op not in ("add", "remove") or (service is None) == (port is None):
        return done(error=Error("bad-request", "a zone, add or remove, and one service or port"))
    if service is not None and not (isinstance(service, str) and SERVICE_NAME.match(service)):
        return done(error=Error("bad-request", "not a service name"))
    m = PORT_SPEC.match(port) if isinstance(port, str) else None
    if port is not None and not (m and 1 <= int(m[1]) <= int(m[2] or m[1]) <= 65535):
        return done(error=Error("bad-request", "a port is 1-65535, or a range, with tcp, udp, sctp or dccp"))
    fw = FirewalldClient()

    def change():
        if service is not None:
            call = fw.add_service if op == "add" else fw.remove_service
            return _in_turn(done, [(service, lambda cb: call(zone, service, cb))])
        number, proto = port.split("/")
        call = fw.add_port if op == "add" else fw.remove_port
        _in_turn(done, [(port, lambda cb: call(zone, number, proto, cb))])

    def known(names, error, what, then):
        if error:
            return _finished(done, error)
        if what not in (names or []):
            return done(error=Error("bad-request", f"firewalld has no {'zone' if what == zone else 'service'} {what!r}"))
        then()

    def ready(error):
        if error:
            return done(error=Error("unavailable", str(error)))
        fw.get_zones(lambda zones, e: known(zones, e, zone, lambda: fw.list_all_services(
            lambda names, e2: known(names, e2, service, change)) if service is not None else change()))

    fw.connect_async(ready)


@method("firewall.default_zone")
def firewall_default_zone(params, done):
    """The zone for networks that aren't given one of their own, now and after restarts (firewalld's setDefaultZone)."""
    from firewall_gui.backend.firewalld import FirewalldClient

    zone = params.get("zone")
    if not (isinstance(zone, str) and SERVICE_NAME.match(zone)):
        return done(error=Error("bad-request", "a zone name"))
    fw = FirewalldClient()

    def ready(error):
        if error:
            return done(error=Error("unavailable", str(error)))
        fw.get_zones(lambda zones, e: _finished(done, e) if e else known(zones))

    def known(zones):
        if zone not in zones:
            return done(error=Error("bad-request", f"firewalld has no zone {zone!r}"))
        fw.get_default_zone(lambda previous, e: _finished(done, e) if e else change(previous))

    def change(previous):
        if previous == zone:
            return done({"changed": False, "partial": False, "previous": previous})
        fw._call(fw._root_proxy, "setDefaultZone", GLib.Variant("(s)", (zone,)),
                 lambda _r, e: _finished(done, e) if e else done({"changed": True, "partial": False, "previous": previous}))

    fw.connect_async(ready)


@method("firewall.panic")
def firewall_panic(params, done):
    """Turn firewalld's panic mode on (every packet in and out dropped) or off. Runtime only: a firewalld restart or
    a reboot ends it; a reload keeps it (firewall-cmd(1), firewall/core/fw.py)."""
    from firewall_gui.backend.firewalld import FirewalldClient

    on = params.get("on")
    if not isinstance(on, bool):
        return done(error=Error("bad-request", "on: true or false"))
    fw = FirewalldClient()

    def ready(error):
        if error:
            return done(error=Error("unavailable", str(error)))
        fw.set_panic_mode(on, lambda ok, e: done({"changed": False, "partial": False}) if _settled(e) else _finished(done, e))

    fw.connect_async(ready)


NM_UUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


def _with(settings, edits):
    """A connection's settings (a{sa{sv}}, as GetSettings gave them) with some keys replaced, or removed where the new
    value is None; a setting group that isn't there is added. The rest goes back as it came, with its D-Bus types;
    NetworkManager keeps the secrets it isn't sent."""
    def group(name, props):
        e = edits.get(name, {})
        kept = [props.get_child_value(j) for j in range(props.n_children()) if props.get_child_value(j).get_child_value(0).get_string() not in e] if props else []
        kept += [GLib.Variant.new_dict_entry(GLib.Variant("s", k), GLib.Variant("v", v)) for k, v in e.items() if v is not None]
        return GLib.Variant.new_array(GLib.VariantType("{sv}"), kept)
    out, seen = [], set()
    for i in range(settings.n_children()):
        entry = settings.get_child_value(i)
        name = entry.get_child_value(0).get_string()
        seen.add(name)
        out.append(GLib.Variant.new_dict_entry(entry.get_child_value(0), group(name, entry.get_child_value(1))))
    for name in sorted(edits.keys() - seen):
        out.append(GLib.Variant.new_dict_entry(GLib.Variant("s", name), group(name, None)))
    return GLib.Variant.new_array(GLib.VariantType("{sa{sv}}"), out)


class _NM:
    """NetworkManager's D-Bus API, from this process: polkit then keeps a password it asked (auth_admin_keep) for the
    next change, such as the revert a minute later. A failure becomes the request's answer, or goes to fail(message)
    where one is given: after a save, so what was saved can still be undone."""

    def __init__(self, done):
        from gi.repository import Gio

        self.Gio, self.done = Gio, done
        self.bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)

    def call(self, path, iface, name, args, reply, then, interactive=False, fail=None):
        def got(conn, res):
            try:
                r = conn.call_finish(res)
            except GLib.Error as e:
                if fail:
                    return fail(e.message)
                if "PermissionDenied" in e.message or "NotAuthorized" in e.message:
                    return self.done(error=Error("cancelled", NO_PASSWORD))
                if "InvalidConnection" in e.message:
                    return self.done(error=Error("bad-request", "NetworkManager has no such connection"))
                if "dns-data" in e.message:
                    return self.done(error=Error("unsupported", "This NetworkManager is too old for Simple Manager to set DNS servers (it has no dns-data), so nothing changed."))
                return self.done(error=Error("failed", e.message))
            then(r)
        flags = self.Gio.DBusCallFlags.ALLOW_INTERACTIVE_AUTHORIZATION if interactive else self.Gio.DBusCallFlags.NONE
        self.bus.call("org.freedesktop.NetworkManager", path, "org.freedesktop.NetworkManager" + iface, name, args,
                      GLib.VariantType(reply), flags, 180_000, None, got)

    def settings(self, uuid, then):
        """then(path, settings): a connection's object path and its settings (a{sa{sv}})."""
        self.call("/org/freedesktop/NetworkManager/Settings", ".Settings", "GetConnectionByUuid", GLib.Variant("(s)", (uuid,)), "(o)",
                  lambda r: self.call(r.unpack()[0], ".Settings.Connection", "GetSettings", None, "(a{sa{sv}})",
                                      lambda s: then(r.unpack()[0], s.get_child_value(0))))

    def save(self, path, settings, then):
        """Saved to disk, as nmcli connection modify does (Update2 flag 0x1)."""
        self.call(path, ".Settings.Connection", "Update2", GLib.Variant.new_tuple(settings, GLib.Variant("u", 1), GLib.Variant("a{sv}", {})),
                  "(a{sv})", lambda _r: then(), interactive=True)

    def devices(self, uuid, then):
        """then(names): the interfaces this connection is active on now."""
        from firewall_gui.backend.networkmanager import NetworkManagerClient

        NetworkManagerClient().get_active_connections(
            lambda conns, e: then([] if e else sorted({c["device"] for c in conns or [] if c["uuid"] == uuid and c["device"]})))

    def reapply(self, devices, then, fail):
        """Applies the saved settings to each active interface now (network-control: free at the computer); then(applied
        settings of the last one, or None), or fail(message)."""
        if not devices:
            return then(None)
        dev, rest = devices[0], devices[1:]
        self.call("/org/freedesktop/NetworkManager", "", "GetDeviceByIpIface", GLib.Variant("(s)", (dev,)), "(o)", lambda r: self.call(
            r.unpack()[0], ".Device", "Reapply", GLib.Variant("(a{sa{sv}}tu)", ({}, 0, 0)), "()", lambda _x: self.call(
                r.unpack()[0], ".Device", "GetAppliedConnection", GLib.Variant("(u)", (0,)), "(a{sa{sv}}t)",
                lambda a: then(a.get_child_value(0)) if not rest else self.reapply(rest, then, fail), fail=fail), interactive=True, fail=fail), fail=fail)


@method("network.zone")
def network_zone(params, done):
    """Put a NetworkManager connection in a firewalld zone, or "" for firewalld's default zone, saved with the connection
    (Fedora Firewall GUI's zone assignment). Through NetworkManager's D-Bus API rather than nmcli, so the password it
    may ask (settings.modify.system: free for administrators at the computer) is kept for this process and the revert
    a minute later asks for none. NetworkManager moves the network's interfaces itself; this checks that it did."""
    from firewall_gui.backend.firewalld import FirewalldClient

    uuid, zone = params.get("uuid"), params.get("zone")
    if not (isinstance(uuid, str) and NM_UUID.match(uuid) and isinstance(zone, str) and (zone == "" or SERVICE_NAME.match(zone))):
        return done(error=Error("bad-request", 'a connection UUID, and a zone or "" for the default zone'))
    fw, nm = FirewalldClient(), _NM(done)
    state = {"tries": 0}

    def ready(error):
        if error:
            return done(error=Error("unavailable", str(error)))
        fw.get_default_zone(lambda default, e: _finished(done, e) if e else fw.get_zones(lambda zones, e2: known(default, zones, e2)))

    def known(default, zones, error):
        if error:
            return _finished(done, error)
        if zone and zone not in zones:
            return done(error=Error("bad-request", f"firewalld has no zone {zone!r}"))
        state["want"] = zone or default
        nm.settings(uuid, got)

    def got(path, settings):
        con = settings.lookup_value("connection", GLib.VariantType("a{sv}"))
        was = con.lookup_value("zone", GLib.VariantType("s")) if con else None
        state["previous"] = was.get_string() if was else ""
        if state["previous"] == zone:
            return done({"changed": False, "partial": False, "previous": zone})
        if state["previous"] and not SERVICE_NAME.match(state["previous"]):
            return done(error=Error("failed", "The network's current zone has a name Simple Manager couldn't put back, so nothing changed."))
        nm.save(path, _with(settings, {"connection": {"zone": GLib.Variant("s", zone) if zone else None}}), lambda: nm.devices(uuid, moved))

    def moved(devices):
        if not devices:
            return done({"changed": True, "partial": False, "previous": state["previous"]})
        left = {}

        def check():
            left.clear()
            for d in devices:
                fw.get_zone_of_interface(d, lambda a, e, d=d: one(d, a, e))
            return False

        def one(dev, actual, e):
            left[dev] = None if not e and (actual == state["want"] or (not zone and actual == "")) else actual or "no zone"
            if len(left) < len(devices):
                return
            wrong = {d: z for d, z in left.items() if z}
            if not wrong:
                return done({"changed": True, "partial": False, "previous": state["previous"]})
            # NetworkManager tells firewalld a moment after it saves
            state["tries"] += 1
            if state["tries"] < 10:
                return GLib.timeout_add(300, check)
            done({"changed": True, "partial": True, "previous": state["previous"],
                  "problem": "Saved for this network, but firewalld still has " + ", ".join(f"{d} in “{z}”" for d, z in wrong.items()) + ": it applies when the network next connects."})
        check()

    fw.connect_async(ready)


PORTAL = (("devices", "camera"), ("devices", "microphone"), ("location", "location"), ("background", "background"))


@method("privacy.permissions")
def privacy_permissions(params, done):
    """Which apps the desktop portal let use the camera, the microphone or location, or run in the background, and which
    it refused, as the portal's permission store keeps them (on the session bus; no password). {kind: {app: values}}; a
    kind is None where the store couldn't be read, {} where it has no answers yet."""
    from gi.repository import Gio

    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    except GLib.Error as e:
        return done(error=Error("unavailable", e.message))
    out = {}

    def got(kind, conn, res):
        try:
            out[kind] = {str(app)[:200]: [str(v)[:40] for v in values][:4] for app, values in conn.call_finish(res).get_child_value(0).unpack().items()}
        except GLib.Error as e:
            out[kind] = {} if "NotFound" in e.message else None
        if len(out) == len(PORTAL):
            done(out)

    for table, kind in PORTAL:
        bus.call("org.freedesktop.impl.portal.PermissionStore", "/org/freedesktop/impl/portal/PermissionStore", "org.freedesktop.impl.portal.PermissionStore",
                 "Lookup", GLib.Variant("(ss)", (table, kind)), GLib.VariantType("(a{sas}v)"), Gio.DBusCallFlags.NONE, 5000, None,
                 lambda c, r, k=kind: got(k, c, r))


# The connection types a DNS choice is made for. VPN, WireGuard, the dummy and bridge connections VPN apps make for
# their kill switch and leak protection (Proton's pvpn-killswitch-ipv6 holds DNS ::1 on purpose), loopback: never.
DNS_TYPES = ("802-11-wireless", "802-3-ethernet", "gsm", "cdma", "pppoe")


def _resolved_link(device):
    """systemd-resolved's view of one interface, which is what lookups actually use: {"servers": [addresses], "dot": str},
    or None when resolved isn't running or doesn't know the interface."""
    import socket

    from gi.repository import Gio

    try:
        bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
        path = bus.call_sync("org.freedesktop.resolve1", "/org/freedesktop/resolve1", "org.freedesktop.resolve1.Manager", "GetLink",
                             GLib.Variant("(i)", (socket.if_nametoindex(device),)), GLib.VariantType("(o)"), Gio.DBusCallFlags.NO_AUTO_START, 5000, None).unpack()[0]
        p = bus.call_sync("org.freedesktop.resolve1", path, "org.freedesktop.DBus.Properties", "GetAll", GLib.Variant("(s)", ("org.freedesktop.resolve1.Link",)),
                          GLib.VariantType("(a{sv})"), Gio.DBusCallFlags.NO_AUTO_START, 5000, None).unpack()[0]
    except (GLib.Error, OSError):
        return None
    return {"servers": [a for a in (_address(f, raw) for f, raw in p.get("DNS") or []) if a], "dot": str(p.get("DNSOverTLS", ""))}


def resolved_agrees(want, link):
    """Whether resolved uses what was asked for on an interface: the chosen servers (only them, when the network's own
    are ignored) and the same DNS over TLS setting ("" there means the default)."""
    if link is None:
        return False
    chosen = {x.partition("#")[0] for name in ("ipv4", "ipv6") for x in want[name]["servers"]}
    ignored = want["ipv4"]["ignore_auto"] and (want["ipv6"]["ignore_auto"] or not want["ipv6"]["servers"])
    servers = set(link["servers"]) == chosen if ignored and chosen else chosen <= set(link["servers"])
    return servers and (link["dot"] or "default") == want["dot"]


HOSTNAME = re.compile(r"^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$")
DOT = {"default": -1, "no": 0, "opportunistic": 1, "yes": 2}


def _servers(v, family):
    """A list of DNS servers as NetworkManager's dns-data holds them, "address" or "address#server-name", or None."""
    import socket

    if not isinstance(v, list) or len(v) > 8:
        return None
    for x in v:
        if not isinstance(x, str):
            return None
        address, _, name = x.partition("#")
        try:
            socket.inet_pton(family, address)
        except OSError:
            return None
        if "#" in x and not HOSTNAME.match(name):
            return None
    return v


def _dns_of(settings):
    """A connection's DNS settings, in network.dns's own form."""
    import socket
    import struct

    out = {}
    for family, name in ((socket.AF_INET, "ipv4"), (socket.AF_INET6, "ipv6")):
        g = settings.lookup_value(name, GLib.VariantType("a{sv}"))
        data = g.lookup_value("dns-data", GLib.VariantType("as")) if g else None
        old = g.lookup_value("dns", None) if g else None
        if data is not None:
            servers = list(data.unpack())
        elif old is not None and family == socket.AF_INET:  # au, network byte order
            servers = [socket.inet_ntoa(struct.pack("=I", n)) for n in old.unpack()]
        elif old is not None:  # aay
            servers = [socket.inet_ntop(family, bytes(b)) for b in old.unpack()]
        else:
            servers = []
        auto = g.lookup_value("ignore-auto-dns", GLib.VariantType("b")) if g else None
        out[name] = {"servers": servers, "ignore_auto": bool(auto and auto.get_boolean())}
    con = settings.lookup_value("connection", GLib.VariantType("a{sv}"))
    dot = con.lookup_value("dns-over-tls", GLib.VariantType("i")) if con else None
    out["dot"] = {v: k for k, v in DOT.items()}.get(dot.get_int32() if dot else -1, "default")
    return out


@method("network.dns")
def network_dns(params, done):
    """A NetworkManager connection's own DNS: servers for IPv4 and IPv6 (instead of, or after, the network's own) and
    DNS over TLS, saved with the connection and applied to its interfaces now; read back from what NetworkManager
    applied. Returns what it was before, in the same form, for undoing. Fedora Firewall GUI's provider pinning."""
    import socket

    uuid, dot = params.get("uuid"), params.get("dot")
    want = {}
    for family, name in ((socket.AF_INET, "ipv4"), (socket.AF_INET6, "ipv6")):
        p = params.get(name)
        servers = _servers(p.get("servers"), family) if isinstance(p, dict) else None
        if servers is None or not isinstance(p.get("ignore_auto"), bool):
            return done(error=Error("bad-request", f"{name}: up to 8 servers (address, or address#name) and ignore_auto"))
        want[name] = {"servers": servers, "ignore_auto": p["ignore_auto"]}
    if not (isinstance(uuid, str) and NM_UUID.match(uuid)) or dot not in DOT:
        return done(error=Error("bad-request", "a connection UUID, and dot: default, no, opportunistic or yes"))
    want["dot"] = dot
    nm = _NM(done)

    def got(path, settings):
        con = settings.lookup_value("connection", GLib.VariantType("a{sv}"))
        kind = con.lookup_value("type", GLib.VariantType("s")) if con else None
        if not kind or kind.get_string() not in DNS_TYPES:
            return done(error=Error("bad-request", "Simple Manager sets DNS only for Wi-Fi, wired and mobile broadband networks, never for a VPN or the connections VPN apps make for themselves."))
        before = _dns_of(settings)
        for name in ("ipv4", "ipv6"):
            g = settings.lookup_value(name, GLib.VariantType("a{sv}"))
            method = g.lookup_value("method", GLib.VariantType("s")) if g else None
            if method and method.get_string() in ("disabled", "ignore"):
                want[name] = before[name]  # that IP version is off on this network: its servers don't matter
        if before == want:
            return done({"changed": False, "partial": False, "previous": before})
        edits = {name: {"dns-data": GLib.Variant("as", want[name]["servers"]), "dns": None, "ignore-auto-dns": GLib.Variant("b", want[name]["ignore_auto"])}
                 for name in ("ipv4", "ipv6") if want[name] != before[name]}
        edits["connection"] = {"dns-over-tls": GLib.Variant("i", DOT[dot])}
        # saved from here on: every answer carries what it was, so it can be put back
        unapplied = lambda message: done({"changed": True, "partial": True, "previous": before,
                                          "problem": f"Saved for this network, but applying it now failed ({message[:200]}); it takes effect when the network next connects."})
        nm.save(path, _with(settings, edits), lambda: nm.devices(uuid, lambda devs: nm.reapply(devs, lambda applied: check(before, applied, devs), unapplied)))

    def check(before, applied, devices):
        if applied is None:
            return done({"changed": True, "partial": False, "previous": before})
        now = _dns_of(applied)
        # NetworkManager's applied copy can lag behind what it handed systemd-resolved: resolved's is the one lookups use
        if now == want or all(resolved_agrees(want, _resolved_link(d)) for d in devices):
            return done({"changed": True, "partial": False, "previous": before})
        done({"changed": True, "partial": True, "previous": before, "problem": "Saved for this network, but NetworkManager applied something else; it takes effect when the network next connects."})

    nm.settings(uuid, got)


@method("security.fix")
def security_fix(params, done):
    _firewall_change(params, done, undo=False)


@method("security.undo")
def security_undo(params, done):
    _firewall_change(params, done, undo=True)


def drive_health(drive, nvme, ata, attrs):
    """One udisks2 drive as main reads it. Temperatures are in kelvin (udisks's unit); 0 means not reported."""
    out = {"model": str(drive.get("Model", ""))[:120], "vendor": str(drive.get("Vendor", ""))[:60], "revision": str(drive.get("Revision", ""))[:40],
           "size": int(drive.get("Size", 0)), "rotation": int(drive.get("RotationRate", -1)), "removable": bool(drive.get("Removable")),
           "bus": str(drive.get("ConnectionBus", ""))[:20], "optical": bool(drive.get("Optical")), "kind": "nvme" if nvme is not None else "ata" if ata is not None else None, "smart": None}
    if nvme is not None and int(nvme.get("SmartUpdated", 0)):
        a = attrs or {}
        out["smart"] = {"updated": int(nvme["SmartUpdated"]), "temperature_k": int(nvme.get("SmartTemperature", 0)), "power_on_hours": int(nvme.get("SmartPowerOnHours", 0)),
                        "critical_warnings": [str(w)[:40] for w in nvme.get("SmartCriticalWarning") or []][:10], "selftest": str(nvme.get("SmartSelftestStatus", ""))[:40],
                        **{k: int(a[k]) for k in ("percent_used", "avail_spare", "spare_thresh", "media_errors", "unsafe_shutdowns", "num_err_log_entries", "total_data_written", "wctemp", "cctemp") if k in a}}
    elif ata is not None and ata.get("SmartSupported") and ata.get("SmartEnabled") and int(ata.get("SmartUpdated", 0)):
        out["smart"] = {"updated": int(ata["SmartUpdated"]), "temperature_k": round(float(ata.get("SmartTemperature", 0))), "power_on_hours": int(ata.get("SmartPowerOnSeconds", 0)) // 3600,
                        "failing": bool(ata.get("SmartFailing")), "bad_sectors": int(ata.get("SmartNumBadSectors", 0)), "attributes_failing": int(ata.get("SmartNumAttributesFailing", 0)),
                        "attributes_failed_before": int(ata.get("SmartNumAttributesFailedInThePast", 0)), "selftest": str(ata.get("SmartSelftestStatus", ""))[:40]}
    return out


@method("hardware.drives")
def hardware_drives(_params, done):
    """Each drive udisks2 knows, with the health data it already keeps. Read without a password: SmartUpdate and
    self-tests ask for one and are never called. udisks's object paths carry serial numbers, so they aren't returned;
    each drive is named by its device (/dev/nvme0n1) instead."""
    from gi.repository import Gio

    bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)

    def call(path, iface, name, args, reply):
        return bus.call_sync("org.freedesktop.UDisks2", path, iface, name, args, GLib.VariantType(reply), Gio.DBusCallFlags.NONE, 10000, None).unpack()[0]

    try:
        objects = call("/org/freedesktop/UDisks2", "org.freedesktop.DBus.ObjectManager", "GetManagedObjects", None, "(a{oa{sa{sv}}})")
    except GLib.Error as e:
        return done({"drives": None, "error": e.message[:200]})
    devices = {}
    for ifaces in objects.values():
        b = ifaces.get("org.freedesktop.UDisks2.Block")
        if b and "org.freedesktop.UDisks2.Partition" not in ifaces and b.get("Drive", "/") != "/":
            devices.setdefault(b["Drive"], bytes(b.get("PreferredDevice") or b.get("Device") or []).rstrip(b"\0").decode("utf-8", "replace"))
    drives = []
    for path, ifaces in sorted(objects.items()):
        drive = ifaces.get("org.freedesktop.UDisks2.Drive")
        if drive is None:
            continue
        nvme, ata, attrs = ifaces.get("org.freedesktop.UDisks2.NVMe.Controller"), ifaces.get("org.freedesktop.UDisks2.Drive.Ata"), None
        if nvme is not None:
            try:
                attrs = call(path, "org.freedesktop.UDisks2.NVMe.Controller", "SmartGetAttributes", GLib.Variant("(a{sv})", ({},)), "(a{sv})")
            except GLib.Error:
                pass
        drives.append({"device": devices.get(path, "")[:64], **drive_health(drive, nvme, ata, attrs)})
    done({"drives": drives, "error": None})


# power-profiles-daemon's interface, and the older name it still answers to (tuned-ppd answers to both).
POWER_PROFILES = (("org.freedesktop.UPower.PowerProfiles", "/org/freedesktop/UPower/PowerProfiles"), ("net.hadess.PowerProfiles", "/net/hadess/PowerProfiles"))
PROFILES = ("power-saver", "balanced", "performance")


def _power(bus, flags):
    """The first power-profiles service that answers: (name, path, properties), or None."""
    for name, path in POWER_PROFILES:
        try:
            r = bus.call_sync(name, path, "org.freedesktop.DBus.Properties", "GetAll", GLib.Variant("(s)", (name,)), GLib.VariantType("(a{sv})"), flags, 5000, None)
            return name, path, r.unpack()[0]
        except GLib.Error:
            continue
    return None


@method("power.profiles")
def power_profiles(_params, done):
    """The power profiles the system offers and the active one; null when no power-profiles service runs (it isn't
    started to ask)."""
    from gi.repository import Gio

    found = _power(Gio.bus_get_sync(Gio.BusType.SYSTEM, None), Gio.DBusCallFlags.NO_AUTO_START)
    if found is None:
        return done(None)
    p = found[2]
    done({"active": str(p.get("ActiveProfile", ""))[:40], "profiles": [str(x.get("Profile", ""))[:40] for x in p.get("Profiles") or []][:10],
          "degraded": str(p.get("PerformanceDegraded", ""))[:80]})


@method("power.set")
def power_set(params, done):
    """Switches the profile through the service (its polkit action lets the person at the computer do it), then reads
    it back."""
    from gi.repository import Gio

    profile = params.get("profile")
    if profile not in PROFILES:
        raise Error("bad-request", "no such profile")
    bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, None)
    found = _power(bus, Gio.DBusCallFlags.NO_AUTO_START)
    if found is None:
        raise Error("unavailable", "No power-profiles service is running.")
    name, path, props = found
    if profile not in [str(x.get("Profile", "")) for x in props.get("Profiles") or []]:
        raise Error("bad-request", "This system doesn't offer that profile.")
    try:
        bus.call_sync(name, path, "org.freedesktop.DBus.Properties", "Set", GLib.Variant("(ssv)", (name, "ActiveProfile", GLib.Variant("s", profile))),
                      None, Gio.DBusCallFlags.ALLOW_INTERACTIVE_AUTHORIZATION, 120000, None)
    except GLib.Error as e:
        if "NotAuthorized" in e.message or "AccessDenied" in e.message:
            raise Error("cancelled", "Not allowed: the system didn't authorize the change.")
        raise Error("failed", e.message[:300])
    now = _power(bus, Gio.DBusCallFlags.NO_AUTO_START)
    if now is None or str(now[2].get("ActiveProfile", "")) != profile:
        raise Error("failed", "The power-profiles service didn't switch to it.")
    done({"active": profile})


def _customize(params, done, name, *keys):
    """desktop.py's functions; what they refuse is said in words."""
    import desktop

    try:
        args = [params[k] for k in keys]
        done(getattr(desktop, name)(*args))
    except (ValueError, KeyError, PermissionError, desktop.Unavailable, OSError, GLib.Error) as exc:
        done(error=Error("refused", str(exc) or "That could not be done."))


for _name, _fn, _keys in (("draft", "draft", ("changes", "mode", "name")), ("look", "use_look", ("color", "accent", "wallpaper", "windows")),
                          ("look.undo", "undo_look", ()), ("look.top-up", "top_up_look", ()), ("look.colors", "wallpaper_colors", ()), ("state", "state", ()), ("set", "set_value", ("id", "value")), ("reset", "reset", ("section",)),
                          ("preview", "preview", ("profile",)), ("keep", "keep", ()), ("revert", "revert", ()),
                          ("save", "save_profile", ("name",)), ("delete", "delete_profile", ("profile",)),
                          ("duplicate", "duplicate_profile", ("profile", "name")), ("rename", "rename_profile", ("profile", "name")),
                          ("export", "export_profile", ("profile", "path")), ("import", "import_profile", ("text",)),
                          ("prepare", "prepare", ()), ("shortcuts", "shortcuts_state", ()),
                          ("shortcut.set", "set_shortcut", ("schema", "key", "accelerator", "replace")),
                          ("shortcut.reset", "reset_shortcut", ("schema", "key")),
                          ("command.save", "save_command", ("name", "command", "binding", "path", "replace")),
                          ("command.remove", "remove_command", ("path",)), ("rules", "rules_state", ()),
                          ("rules.save", "save_rules", ("rules",))):
    method("desktop." + _name)(lambda params, done, fn=_fn, keys=_keys: _customize(params, done, fn, *keys))


def _launchers(params, done, name, *keys):
    """launchers.py's functions (desktop icons); what they refuse is said in words."""
    import launchers

    try:
        done(getattr(launchers, name)(*[params[k] for k in keys]))
    except (ValueError, KeyError, OSError, GLib.Error) as exc:
        done(error=Error("refused", str(exc) or "That could not be done."))


for _name, _keys in (("state", ()), ("add_app", ("app",)), ("add_launcher", ("name", "program", "icon", "terminal")), ("remove", ("file",)),
                     ("style_state", ()), ("style_set", ("changes",))):
    method("icons." + _name)(lambda params, done, fn=_name, keys=_keys: _launchers(params, done, fn, *keys))


def _folders(params, done, name, *keys):
    """folders.py's functions (folder colours, folder shortcuts); what they refuse is said in words."""
    import folders

    try:
        done(getattr(folders, name)(*[params[k] for k in keys]))
    except (ValueError, KeyError, TypeError, OSError, GLib.Error) as exc:
        done(error=Error("refused", str(exc) or "That could not be done."))


for _name, _keys in (("state", ()), ("apply", ("path", "color")), ("reset", ("uri",)), ("forget", ("uri",)),
                     ("relocate", ("uri", "path")), ("shortcut", ("uri", "on")), ("repoint", ("old", "new"))):
    method("folders." + _name)(lambda params, done, fn=_name, keys=_keys: _folders(params, done, fn, *keys))


def _widgets(params, done, name, *keys):
    """widgets.py's functions; what they refuse is said in words."""
    import widgets

    try:
        args = [params[k] for k in keys]
        done(getattr(widgets, name)(*args))
    except (ValueError, KeyError, TypeError, OSError, GLib.Error) as exc:
        done(error=Error("refused", str(exc) or "That could not be done."))


method("widgets.state")(lambda params, done: _widgets(params, done, "state"))
method("widgets.change")(lambda params, done: _widgets(params, done, "change", "op", "params"))
method("widgets.edit")(lambda params, done: _widgets(params, done, "edit_on_desktop"))
method("widgets.export")(lambda params, done: _widgets(params, done, "export"))


def _end_preview():
    """A preset being tried goes back when the app quits."""
    desktop = sys.modules.get("desktop")
    if desktop:
        desktop.revert()


def dispatch(line):
    try:
        req = json.loads(line)
        rid = req["id"]
    except (ValueError, KeyError, TypeError):
        return send({"id": None, "error": {"code": "bad-request", "message": "not a request"}})
    finished = []
    STATE["in_flight"] += 1

    def done(result=None, error=None):
        if finished:
            return
        finished.append(True)
        if error is None:
            send({"id": rid, "result": result})
        else:
            err = {"code": getattr(error, "code", "failed"), "message": str(error)}
            if getattr(error, "data", None) is not None:
                err["data"] = error.data
            send({"id": rid, "error": err})
        STATE["in_flight"] -= 1
        if STATE["eof"] and STATE["in_flight"] == 0 and STATE["loop"]:
            STATE["loop"].quit()

    fn = METHODS.get(req.get("method"))
    if fn is None:
        return done(error=Error("unknown-method", f"no method {req.get('method')!r}"))
    if GLib is None and fn is not hello:
        return done(error=Error("missing-dependency", "python3-gobject is not installed"))
    params = req.get("params") or {}
    if not isinstance(params, dict):
        return done(error=Error("bad-request", "params must be an object"))
    try:
        fn(params, done)
    except Exception as e:  # a bug in one method must not take the sidecar down
        done(error=e if isinstance(getattr(e, "code", None), str) else Error("failed", f"{type(e).__name__}: {e}"))


def main():
    if GLib is None:
        for line in sys.stdin:
            dispatch(line)
        return
    loop = STATE["loop"] = GLib.MainLoop()
    buf = bytearray()

    def on_input(_channel, _cond):
        chunk = os.read(0, 65536)
        if not chunk:  # the app closed our stdin: finish what was asked, then exit
            STATE["eof"] = True
            _end_preview()
            if STATE["in_flight"] == 0:
                loop.quit()
            return False
        buf.extend(chunk)
        while b"\n" in buf:
            line, _, rest = bytes(buf).partition(b"\n")
            buf[:] = rest
            if line.strip():
                dispatch(line.decode("utf-8", "replace"))
        return True

    def on_term():
        _end_preview()
        loop.quit()
        return False

    # Never fatal: some PyGObject builds (Ubuntu 24.04 on ARM) have GLibUnix without signal_add, and GLib.unix_signal_add
    # is deprecated where GLibUnix has it. Without it, quitting by signal doesn't undo a preset being tried.
    try:
        import gi

        gi.require_version("GLibUnix", "2.0")
        from gi.repository import GLibUnix
    except (ImportError, ValueError):
        GLibUnix = None
    signal_add = getattr(GLibUnix, "signal_add", None) or getattr(GLib, "unix_signal_add", None)
    if signal_add:
        signal_add(GLib.PRIORITY_HIGH, signal.SIGTERM, on_term)
    GLib.io_add_watch(GLib.IOChannel.unix_new(0), GLib.PRIORITY_DEFAULT, GLib.IOCondition.IN | GLib.IOCondition.HUP, on_input)
    loop.run()


if __name__ == "__main__":
    main()
