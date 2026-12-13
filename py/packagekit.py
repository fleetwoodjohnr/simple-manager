"""System packages through PackageKit's D-Bus API (docs/PRIVILEGE_MODEL.md).

Simple Manager has no code of its own that removes system packages as root. PackageKit does the removal, and its own
polkit action asks the user for an administrator password. What it would remove is found first with PackageKit's
*simulate* flag, which needs no password, and shown in full. The removal itself runs only when a fresh simulation
gives exactly the plan the user approved, and nothing in it is protected.

Verified in Fedora 45 and Debian 13 containers (scripts/test-packagekit-container.sh):
- an ordinary user can resolve and simulate; the real removal asks polkit, and only when the call allows interaction;
- dnf5 answers a removal it refuses (dnf5, systemd, glibc…) with an *empty* plan and success, not an error, so a plan
  that leaves out a selected package is a refusal;
- Debian's apt backend refuses essential packages with an error.
"""
import os
import re
import subprocess

from gi.repository import Gio, GLib

PK = "org.freedesktop.PackageKit"
TX = PK + ".Transaction"

# PackageKit enums (pk-enum.h), as bit positions or values.
FILTER_INSTALLED = 1 << 2
FLAG_SIMULATE = 1 << 2
INFO_REMOVING = 13
EXIT_SUCCESS = 1
ERROR_NOT_AUTHORIZED = 48
READ_TIMEOUT = 300  # seconds, for resolving and simulating
MAX_LEVELS = 25  # of packages needing packages needing the selection

# A package name as package managers allow it: no spaces, no ';' (it separates package-id fields), no leading '-'.
NAME_RE = re.compile(r"^[A-Za-z0-9_+.@:][A-Za-z0-9_+.@:~-]{0,255}$")

DNF_PROTECTED = "/etc/dnf/protected.d"
DNF5_CONF_DIRS = ["/usr/share/dnf5/libdnf.conf.d", "/etc/dnf/libdnf.conf.d"]
DNF_CONF_FILES = ["/etc/dnf/dnf.conf"]


class Error(Exception):
    def __init__(self, code, message, data=None):
        super().__init__(message)
        self.code = code
        self.data = data


def split_id(package_id):
    """'name;version;arch;data' → dict."""
    parts = (package_id.split(";") + ["", "", "", ""])[:4]
    data = parts[3]
    repo = data.split(":", 1)[1] if ":" in data else data
    if re.fullmatch(r"[0-9a-f]{32,}", repo) or repo.startswith("@"):
        repo = ""
    return {"id": package_id, "name": parts[0], "version": parts[1], "arch": parts[2], "repo": repo}


def dnf_protected(root=DNF_PROTECTED, conf_dirs=DNF5_CONF_DIRS, conf_files=DNF_CONF_FILES):
    """Packages dnf protects: /etc/dnf/protected.d/*.conf (one name per line; from Package Center's
    dependency_graph._read_protected) and `protected_packages = a, b` in dnf5's libdnf.conf.d drop-ins and dnf.conf.
    PackageKit's dnf5 backend does not enforce these itself (it planned removing sudo), so this check must."""
    names = set()
    for f in _conf_files([root]):
        for line in _lines(f):
            entry = line.strip()
            if entry and not entry.startswith("#"):
                names.add(entry)
    for f in [*_conf_files(conf_dirs), *conf_files]:
        for line in _lines(f):
            key, sep, value = line.partition("=")
            if sep and key.strip() == "protected_packages":
                names.update(v for v in re.split(r"[\s,]+", value.strip()) if v)
    return names


def _conf_files(dirs):
    out = []
    for d in dirs:
        try:
            out += [os.path.join(d, f) for f in sorted(os.listdir(d)) if f.endswith(".conf")]
        except OSError:
            continue
    return out


def _lines(path):
    try:
        with open(path, encoding="utf-8") as fh:
            return fh.read().splitlines()
    except OSError:
        return []


def running_kernel_packages(packages, release=None):
    """Plan entries that are the kernel this computer is running (Fedora kernel*-<ver>-<rel>.<arch>, Debian
    linux-image-<release>)."""
    release = release or os.uname().release
    hits = set()
    for p in packages:
        if p["name"].startswith("kernel") and f"{p['version'].split(':')[-1]}.{p['arch']}" == release:
            hits.add(p["name"])
        elif p["name"] in (f"linux-image-{release}", f"linux-modules-{release}"):
            hits.add(p["name"])
    return hits


def parse_dpkg_status(text):
    """dpkg-query lines 'name<TAB>Essential<TAB>Protected<TAB>Priority' → the names Debian treats as essential."""
    out = set()
    for line in text.splitlines():
        parts = line.split("\t")
        if len(parts) == 4 and (parts[1] == "yes" or parts[2] == "yes" or parts[3] == "required"):
            out.add(parts[0])
    return out


def dpkg_essential(names):
    query = "/usr/bin/dpkg-query"
    if not names or not os.path.exists(query):
        return set()
    try:
        r = subprocess.run([query, "-W", "-f", "${Package}\t${Essential}\t${Protected}\t${Priority}\n", "--", *sorted(names)],
                           capture_output=True, text=True, timeout=30, env={"PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8"})
    except (OSError, subprocess.SubprocessError):
        return set()
    return parse_dpkg_status(r.stdout)


def assess(selected, packages, required_by, uses, error, protected, essential, needed_by=(), kernel=None):
    """The plan shown to the user and every reason it must not run.

    selected: package-ids the user chose; packages: (info, id, summary) from the simulation; required_by / uses: names
    in the plan that need the selection / that it needs (None when the backend can't say); error: PackageKit's
    (code, text) or None; needed_by:
    installed packages that need the selection, asked for when the backend refused; kernel: the running kernel's
    release (default: this computer's).
    """
    chosen = {split_id(i)["name"] for i in selected}
    plan, blocked, seen = [], [], set()
    for info, pid, summary in packages:
        if pid in seen:
            continue
        seen.add(pid)
        p = split_id(pid)
        if pid in selected:
            role = "selected"
        elif p["name"] in (required_by or ()):
            role = "dependent"
        elif p["name"] in (uses or ()):
            role = "unused"
        else:
            role = "other"
        p.update(summary=summary, role=role, action="remove" if info == INFO_REMOVING else "change")
        plan.append(p)
    if error:
        blocked.append(f"The package manager refused: {error[1].strip()}")
    missing = sorted(chosen - {p["name"] for p in plan if p["role"] == "selected"})
    if missing and not error:
        # dnf5's PackageKit backend answers this way, with an empty plan, when other packages need the selection
        # (where the dnf5 command would remove them too) and when the system protects it.
        need = sorted(set(needed_by) - chosen)
        if need:
            more = f" and {len(need) - 8} more" if len(need) > 8 else ""
            blocked.append(f"The package manager won't remove {', '.join(missing)}: other installed packages need it ({', '.join(need[:8])}{more}). Remove those first.")
        else:
            blocked.append(f"The package manager won't remove {', '.join(missing)}. The system may protect it.")
    changes = [p["name"] for p in plan if p["action"] != "remove"]
    if changes:
        blocked.append(f"Removing it would also install or change other packages ({', '.join(sorted(set(changes)))}).")
    names = {p["name"] for p in plan} | chosen
    hits = sorted(names & protected)
    if hits:
        blocked.append(f"Protected by the system's package manager: {', '.join(hits)}.")
    hits = sorted(names & essential)
    if hits:
        blocked.append(f"Essential to the operating system: {', '.join(hits)}.")
    hits = sorted(running_kernel_packages(plan, kernel))
    if hits:
        blocked.append(f"The kernel this computer is running now: {', '.join(hits)}.")
    order = {"selected": 0, "dependent": 1, "other": 2, "unused": 3}
    plan.sort(key=lambda p: (order[p["role"]], p["name"], p["arch"]))
    return {"plan": plan, "blocked": blocked}


def _bus():
    try:
        return Gio.bus_get_sync(Gio.BusType.SYSTEM)
    except GLib.Error as e:
        raise Error("unavailable", f"The system bus is not available: {e.message}")


def transaction(method, signature, args, interactive, on_done):
    """One PackageKit transaction; on_done({'packages': [(info, id, summary)], 'error': (code, text)|None, 'exit': n})."""
    bus = _bus()
    out = {"packages": [], "error": None, "exit": None}
    state = {"sub": None, "done": False, "timer": None, "path": None}

    def finish(result=None, error=None):
        if state["done"]:
            return
        state["done"] = True
        if state["sub"] is not None:
            bus.signal_unsubscribe(state["sub"])
        if state["timer"] is not None:
            GLib.source_remove(state["timer"])
        on_done(result, error)

    def too_slow():
        state["timer"] = None
        if state["path"]:
            bus.call(PK, state["path"], TX, "Cancel", None, None, Gio.DBusCallFlags.NONE, -1, None, None)
        finish(error=Error("timeout", f"PackageKit did not answer within {READ_TIMEOUT // 60} minutes."))
        return False

    if not interactive:  # a removal waits as long as the password prompt and the package manager take
        state["timer"] = GLib.timeout_add_seconds(READ_TIMEOUT, too_slow)

    def on_signal(_conn, _sender, _path, _iface, name, params):
        v = params.unpack()
        if name == "Package":
            out["packages"].append(v)
        elif name == "ErrorCode":
            out["error"] = v
        elif name == "Finished":
            out["exit"] = v[0]
            finish(out)

    def called(source, res):
        try:
            source.call_finish(res)
        except GLib.Error as e:
            finish(error=Error("failed", e.message))

    def hinted(source, res, path):
        try:
            source.call_finish(res)
        except GLib.Error as e:
            return finish(error=Error("failed", e.message))
        flags = Gio.DBusCallFlags.ALLOW_INTERACTIVE_AUTHORIZATION if interactive else Gio.DBusCallFlags.NONE
        # No timeout: a removal waits for the password prompt and then for the package manager.
        bus.call(PK, path, TX, method, GLib.Variant(signature, args), None, flags, GLib.MAXINT, None, called)

    def created(source, res):
        try:
            path = source.call_finish(res).unpack()[0]
        except GLib.Error as e:
            if "ServiceUnknown" in e.message or "not provided" in e.message:
                return finish(error=Error("unavailable", "PackageKit is not installed, so Simple Manager can't change system packages on this computer."))
            return finish(error=Error("failed", e.message))
        state["path"] = path
        state["sub"] = bus.signal_subscribe(PK, TX, None, path, None, Gio.DBusSignalFlags.NONE, on_signal)
        hints = ["interactive=true" if interactive else "interactive=false", "background=false"]
        bus.call(PK, path, TX, "SetHints", GLib.Variant("(as)", (hints,)), None, Gio.DBusCallFlags.NONE, -1, None,
                 lambda s, r: hinted(s, r, path))

    bus.call(PK, "/org/freedesktop/PackageKit", PK, "CreateTransaction", None, GLib.VariantType("(o)"),
             Gio.DBusCallFlags.NONE, -1, None, created)


def drive(gen, done):
    """Runs a generator that yields (method, signature, args, interactive) and receives each transaction's result."""
    def step(value=None, error=None):
        try:
            req = gen.throw(error) if error else gen.send(value)
        except StopIteration as stop:
            return done(stop.value)
        except Error as e:
            return done(error=e)
        except Exception as e:  # runs inside GLib callbacks, which would swallow it and leave the request hanging
            return done(error=Error("failed", f"{type(e).__name__}: {e}"))
        try:
            transaction(*req, step)
        except Error as e:
            step(error=e)
    step()


def check_name(params):
    name = params.get("name")
    if not isinstance(name, str) or not NAME_RE.match(name):
        raise Error("bad-request", "not a package name")
    return name


def _within_plan(method, start, names, exclude):
    """Names in the plan reached from `start` through RequiredBy or DependsOn, one level at a time; None if the
    backend can't say. Never the backends' own recursive mode: dnf5's spins forever on RequiredBy for some packages
    (a perl module in Fedora 45) and blocks every later transaction, GNOME Software's included."""
    found, frontier = set(), start
    for _ in range(MAX_LEVELS):
        r = yield (method, "(tasb)", (FILTER_INSTALLED, frontier, False), False)
        if r["error"]:
            return None
        frontier = sorted({pid for _i, pid, _s in r["packages"] if split_id(pid)["name"] in names - found - exclude})
        if not frontier:
            return found
        found |= {split_id(pid)["name"] for pid in frontier}
    return None


def _plan(name):
    r = yield ("Resolve", "(tas)", (FILTER_INSTALLED, [name]), False)
    selected = sorted({pid for _info, pid, _s in r["packages"] if split_id(pid)["name"] == name})
    if not selected:
        raise Error("not-installed", f"{name} is not installed.")
    sim = yield ("RemovePackages", "(tasbb)", (FLAG_SIMULATE, selected, True, False), False)
    names = {split_id(pid)["name"] for _i, pid, _s in sim["packages"]} | {name}
    # How the others relate to the selection, for grouping the plan: what needs it (and goes with it) and what it
    # needed (and nothing else does now). Anything neither walk reaches is shown without a reason.
    required_by, uses = set(), set()
    if not sim["error"] and len(names) > 1:
        required_by = yield from _within_plan("RequiredBy", selected, names, {name})
        uses = yield from _within_plan("DependsOn", selected, names, {name})
    needed_by = ()
    if not sim["error"] and not set(selected) & {pid for _i, pid, _s in sim["packages"]}:
        req = yield ("RequiredBy", "(tasb)", (FILTER_INSTALLED, selected, False), False)
        needed_by = {split_id(pid)["name"] for _i, pid, _s in req["packages"]}
    result = assess(selected, sim["packages"], required_by, uses, sim["error"], dnf_protected(), dpkg_essential(names), needed_by)
    result["selected"] = selected
    return result


def plan_remove(params, done):
    drive(_plan(check_name(params)), done)


def _remove(name, expect):
    plan = yield from _plan(name)
    if plan["blocked"]:
        raise Error("blocked", " ".join(plan["blocked"]), plan)
    if sorted(p["id"] for p in plan["plan"]) != sorted(expect):
        raise Error("changed", "What this removal would do has changed since you reviewed it. Review it again.", plan)
    r = yield ("RemovePackages", "(tasbb)", (0, plan["selected"], True, False), True)
    if r["error"] and r["error"][0] == ERROR_NOT_AUTHORIZED:
        raise Error("not-authorized", "Not removed: the administrator password was not given.")
    after = yield ("Resolve", "(tas)", (FILTER_INSTALLED, [name]), False)
    still = sorted(pid for _i, pid, _s in after["packages"] if split_id(pid)["name"] == name)
    return {
        "error": r["error"][1].strip() if r["error"] else None,
        "success": r["exit"] == EXIT_SUCCESS and not r["error"],
        "still_installed": bool(still),
    }


def remove(params, done):
    expect = params.get("expect")
    if not isinstance(expect, list) or not expect or not all(isinstance(x, str) for x in expect):
        raise Error("bad-request", "expect must list the package-ids of the reviewed plan")
    drive(_remove(check_name(params), expect), done)
