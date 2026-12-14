"""sm-py: Simple Manager's Linux sidecar.

Runs as the signed-in user (never root), started by the main process as `python3 -I sm_py.py`. It hosts the Python
backends reused from Fedora Firewall GUI (vendor/, copied unchanged at a pinned commit; docs/CODE_REUSE.md) on a GLib
main loop, because they are asynchronous GLib/D-Bus clients.

Protocol: one JSON object per line. Request {"id": n, "method": "...", "params": {...}}; reply {"id": n, "result": ...}
or {"id": n, "error": {"code": "...", "message": "..."}}. `hello` returns PROTOCOL; the main process refuses a sidecar
whose protocol differs from its own. Methods only read, except `packages.remove`, which asks PackageKit (and through
it the user's administrator password) to remove what the user reviewed (packagekit.py), and `flatpak.change` /
`flatpak.reset`, which write the user's own Flatpak overrides and can only take permissions away (flatpak_perms.py).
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


@method("firewall.summary")
def firewall_summary(_params, done):
    """firewalld: default zone, panic mode, and for each active zone its interfaces, sources, services and ports."""
    from firewall_gui.backend.firewalld import FirewalldClient

    client = FirewalldClient()
    out = {"zones": {}}
    pending = {"n": 0, "failed": False}

    def fail(error):
        if not pending["failed"]:
            pending["failed"] = True
            done(error=Error("unavailable", str(error) or type(error).__name__))

    def step(key=None, zone=None):
        def cb(value, error):
            if pending["failed"]:
                return
            if error:
                return fail(error)
            if zone is not None:
                out["zones"][zone].update(
                    target=value.get("target"),
                    services=sorted(value.get("services", [])),
                    ports=sorted(f"{p}/{proto}" for p, proto in value.get("ports", [])),
                    protocols=sorted(value.get("protocols", [])),
                    source_ports=sorted(f"{p}/{proto}" for p, proto in value.get("source_ports", [])),
                    forward_ports=sorted(f"{fp[0]}/{fp[1]}" for fp in value.get("forward_ports", [])),
                    rich_rules=len(value.get("rich_rules", [])),
                )
            elif key == "active":
                for name, members in value.items():
                    out["zones"][name] = {"interfaces": sorted(members.get("interfaces", [])), "sources": sorted(members.get("sources", []))}
                    pending["n"] += 1
                    client.get_zone_settings(name, step(zone=name))
            else:
                out[key] = value
            pending["n"] -= 1
            if pending["n"] == 0:
                done(out)
        return cb

    def connected(error):
        if error:
            return fail(error)
        pending["n"] = 3
        client.get_default_zone(step("default_zone"))
        client.query_panic_mode(step("panic_mode"))
        client.get_active_zones(step("active"))

    client.connect_async(connected)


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


@method("flatpak.update_check")
def flatpak_update_check(params, done):
    """The exact commit an update would install, and any access it adds."""
    import flatpak_perms

    flatpak_perms.update_check(params, done)


@method("flatpak.reset")
def flatpak_reset(params, done):
    """Removes your overrides for one app."""
    import flatpak_perms

    flatpak_perms.reset(params, done)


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

    GLib.io_add_watch(GLib.IOChannel.unix_new(0), GLib.PRIORITY_DEFAULT, GLib.IOCondition.IN | GLib.IOCondition.HUP, on_input)
    loop.run()


if __name__ == "__main__":
    main()
