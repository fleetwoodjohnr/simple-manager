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

Updates work the same way: the list, its details and a simulation need no password; the update runs only if a fresh
simulation matches the reviewed one, with PackageKit's only-trusted flag. That flag is not enough on its own: dnf5's
backend installed a package from a repository with `gpgcheck=0`, and apt's from one marked `[trusted=yes]`, so updates
are refused here unless the repository's settings (dnf5's effective configuration; apt's sources and options) show that
signatures are checked.
dnf5 also reports every update as plain "available", without bugfix/security types: security is then *unknown*
unless the advisory lists CVEs.
"""
import configparser
import os
import re
import subprocess
import time

from gi.repository import Gio, GLib

PK = "org.freedesktop.PackageKit"
TX = PK + ".Transaction"

# PackageKit enums (pk-enum.h), as bit positions or values.
FILTER_INSTALLED = 1 << 2
FILTER_NOT_INSTALLED = 1 << 3
FILTER_NEWEST = 1 << 16
FILTER_ARCH = 1 << 18
FLAG_ONLY_TRUSTED = 1 << 1
FLAG_SIMULATE = 1 << 2
INFO_AVAILABLE = 2
INFO_SECURITY = 8
INFO_UPDATING = 11
INFO_INSTALLING = 12
INFO_REMOVING = 13
INFO_OBSOLETING = 15
INFO_DOWNGRADING = 20
RESTART = {2: "app", 3: "session", 4: "system", 5: "session", 6: "system"}
EXIT_SUCCESS = 1
ERROR_NOT_AUTHORIZED = 48
READ_TIMEOUT = 300  # seconds, for resolving and simulating
DETAIL_BUDGET = 20  # seconds of release notes while listing updates
MAX_LEVELS = 25  # of packages needing packages needing the selection

# A package name as package managers allow it: no spaces, no ';' (it separates package-id fields), no leading '-'.
NAME_RE = re.compile(r"^[A-Za-z0-9_+.@:][A-Za-z0-9_+.@:~-]{0,255}$")

DNF_PROTECTED = "/etc/dnf/protected.d"
DNF5_CONF_DIRS = ["/usr/share/dnf5/libdnf.conf.d", "/etc/dnf/libdnf.conf.d"]
DNF_CONF_FILES = ["/etc/dnf/dnf.conf"]
APT_GET = "/usr/bin/apt-get"
APT_CONFIG = "/usr/bin/apt-config"
APT_CACHE = "/usr/bin/apt-cache"
DNF5 = "/usr/bin/dnf5"
# A package-id PackageKit gave us: name;version;arch;data
ID_RE = re.compile(r"^[A-Za-z0-9_+.@:][A-Za-z0-9_+.@:~-]{0,255};[A-Za-z0-9_.+:~^-]{1,128};[A-Za-z0-9_]{0,32};[A-Za-z0-9_.:@+-]{0,256}$")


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
        elif name == "Details":
            out.setdefault("about", []).append(v[0])
        elif name == "UpdateDetail":
            out.setdefault("details", []).append(v)
        elif name == "RequireRestart":
            out.setdefault("restart", []).append(v)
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


WAIT = "wait"


def drive(gen, done):
    """Runs a generator that yields (method, signature, args, interactive) and receives each transaction's result, or
    (WAIT, seconds) to pause without holding up other requests."""
    def step(value=None, error=None):
        try:
            req = gen.throw(error) if error else gen.send(value)
        except StopIteration as stop:
            return done(stop.value)
        except Error as e:
            return done(error=e)
        except Exception as e:  # runs inside GLib callbacks, which would swallow it and leave the request hanging
            return done(error=Error("failed", f"{type(e).__name__}: {e}"))
        if req[0] == WAIT:
            GLib.timeout_add(int(req[1] * 1000), lambda: step() and False)  # falsy: runs once
            return
        try:
            transaction(*req, step)
        except Error as e:
            step(error=e)
    step()


def check_name(params):
    name = params.get("name")
    if not isinstance(name, str) or not NAME_RE.fullmatch(name):
        raise Error("bad-request", "not a package name")
    return name


def check_names(params):
    """`name` (one package), or `names` (up to 200, as Packages nothing needs removes them together)."""
    if "names" not in params:
        return [check_name(params)]
    names = params.get("names")
    if not isinstance(names, list) or not 1 <= len(names) <= 200 or len(set(map(str, names))) != len(names) or \
            not all(isinstance(n, str) and NAME_RE.fullmatch(n) for n in names):
        raise Error("bad-request", "not a list of package names")
    return sorted(names)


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
    """The plan for removing a package, or several (a list of names) in one transaction."""
    wanted = [name] if isinstance(name, str) else list(name)
    r = yield ("Resolve", "(tas)", (FILTER_INSTALLED, wanted), False)
    selected = sorted({pid for _info, pid, _s in r["packages"] if split_id(pid)["name"] in wanted})
    missing = sorted(set(wanted) - {split_id(pid)["name"] for pid in selected})
    if missing:
        raise Error("not-installed", f"{', '.join(missing)} {'is' if len(missing) == 1 else 'are'} not installed.")
    sim = yield ("RemovePackages", "(tasbb)", (FLAG_SIMULATE, selected, True, False), False)
    names = {split_id(pid)["name"] for _i, pid, _s in sim["packages"]} | set(wanted)
    # How the others relate to the selection, for grouping the plan: what needs it (and goes with it) and what it
    # needed (and nothing else does now). Anything neither walk reaches is shown without a reason.
    required_by, uses = set(), set()
    if not sim["error"] and len(names) > 1:
        required_by = yield from _within_plan("RequiredBy", selected, names, set(wanted))
        uses = yield from _within_plan("DependsOn", selected, names, set(wanted))
    needed_by = ()
    if not sim["error"] and not set(selected) & {pid for _i, pid, _s in sim["packages"]}:
        req = yield ("RequiredBy", "(tasb)", (FILTER_INSTALLED, selected, False), False)
        needed_by = {split_id(pid)["name"] for _i, pid, _s in req["packages"]}
    result = assess(selected, sim["packages"], required_by, uses, sim["error"], dnf_protected(), dpkg_essential(names), needed_by)
    result["selected"] = selected
    # What it leaves: the packages it uses that nothing needs afterwards (the backend's autoremove, kept to what this
    # removal frees: dnf5's also takes packages that were unneeded before), and the rest of what it uses directly.
    result["left_unused"], result["stays"] = [], []
    if not sim["error"]:
        removed = sorted(set(selected) | {pid for _i, pid, _s in sim["packages"]})
        auto = yield ("RemovePackages", "(tasbb)", (FLAG_SIMULATE, selected, True, True), False)
        if not auto["error"]:
            freed = yield from _within_plan("DependsOn", removed, {split_id(pid)["name"] for _i, pid, _s in auto["packages"]} - names, names)
            result["left_unused"] = sorted(freed or ())
        dep = yield ("DependsOn", "(tasb)", (FILTER_INSTALLED, selected, False), False)
        if not dep["error"]:
            result["stays"] = sorted({split_id(pid)["name"] for _i, pid, _s in dep["packages"]} - names - set(result["left_unused"]))
    return result


def plan_remove(params, done):
    names = check_names(params)
    drive(_plan(names[0] if "names" not in params else names), done)


# dnf5 refuses a change outright, rather than waiting, while another process reads its database: "Failed to acquire
# system repo lock for writing". GNOME Software, dnf itself and app scans hold that read lock for seconds at a time;
# dnf-automatic, installing the day's updates, for many minutes. So a change waits up to ten minutes for it.
DNF_LOCK = "/var/lib/dnf/system-repo.lock"
LOCK_WAIT = 600  # seconds
LOCK_MESSAGE = ("Nothing changed: another program (dnf-automatic, GNOME Software or dnf) kept the package database busy "
                "for ten minutes. Try again when it has finished.")
ERROR_CANNOT_GET_LOCK, ERROR_LOCK_REQUIRED = 26, 67
LOCK_WORD_RE = re.compile(r"\block(ed)?\b", re.I)  # not "blocked"
LOCK_LINE_RE = re.compile(r"^\d+: (?:-> )?\S+\s+\S+\s+\S+\s+(-?\d+) [0-9a-f]+:[0-9a-f]+:(\d+) ")


def dnf_lock_holders(path=DNF_LOCK, locks="/proc/locks", proc="/proc"):
    """The processes holding dnf5's database lock, PackageKit's own daemon left out (a lock never blocks its own
    process). Matched by inode alone: on btrfs, stat gives the subvolume's device and /proc/locks the filesystem's."""
    try:
        ino = os.stat(path).st_ino
        with open(locks) as f:
            lines = f.read().splitlines()
    except OSError:
        return []
    out = []
    for line in lines:
        m = LOCK_LINE_RE.match(line)
        if not m or int(m.group(2)) != ino:
            continue
        try:
            with open(f"{proc}/{m.group(1)}/comm") as f:
                comm = f.read().strip()
        except OSError:
            comm = ""
        if comm != "packagekitd":
            out.append(int(m.group(1)))
    return out


def lock_refused(error):
    return bool(error) and (error[0] in (ERROR_CANNOT_GET_LOCK, ERROR_LOCK_REQUIRED) or bool(LOCK_WORD_RE.search(error[1] or "")))


def _reviewed(planned, expect, changed, request):
    """Plans again, refuses anything blocked or different from the reviewed plan, then runs `request(plan)` (a
    transaction that changes packages) once no other program holds dnf5's lock (waiting up to LOCK_WAIT). If the lock
    was taken meanwhile (the password prompt can take a while), the plan is checked again and it is tried once more."""
    for attempt in (1, 2):
        plan = yield from planned()
        if plan["blocked"]:
            raise Error("blocked", " ".join(plan["blocked"]), plan)
        if sorted(p["id"] for p in plan["plan"]) != sorted(expect):
            raise Error("changed", changed, plan)
        for _ in range(LOCK_WAIT * 2):
            if not dnf_lock_holders():
                break
            yield (WAIT, 0.5)
        r = yield request(plan)
        if not lock_refused(r["error"]):
            return plan, r
    r["error"] = (r["error"][0], LOCK_MESSAGE)
    return plan, r


def _remove(name, expect):
    _, r = yield from _reviewed(lambda: _plan(name), expect, "What this removal would do has changed since you reviewed it. Review it again.",
                                lambda plan: ("RemovePackages", "(tasbb)", (0, plan["selected"], True, False), True))
    if r["error"] and r["error"][0] == ERROR_NOT_AUTHORIZED:
        raise Error("not-authorized", "Not removed: the administrator password was not given.")
    wanted = [name] if isinstance(name, str) else list(name)
    after = yield ("Resolve", "(tas)", (FILTER_INSTALLED, wanted), False)
    still = sorted(pid for _i, pid, _s in after["packages"] if split_id(pid)["name"] in wanted)
    return {
        "error": r["error"][1].strip() if r["error"] else None,
        "success": r["exit"] == EXIT_SUCCESS and not r["error"],
        "still_installed": bool(still),
    }


def remove(params, done):
    expect = params.get("expect")
    if not isinstance(expect, list) or not expect or not all(isinstance(x, str) for x in expect):
        raise Error("bad-request", "expect must list the package-ids of the reviewed plan")
    names = check_names(params)
    drive(_remove(names[0] if "names" not in params else names, expect), done)


# Updates


def _on(value):
    return str(value).strip().lower() in ("1", "true", "yes", "on")


def parse_dnf5_repo_dump(text):
    """`dnf5 --dump-repo-config='*'` → {repo id: whether package signatures are checked} (dnf5's effective settings,
    wherever the repository is defined: /etc/yum.repos.d, /etc/distro.repos.d, /usr/share/dnf5/repos.d…)."""
    out, repo = {}, None
    for line in text.splitlines():
        m = re.match(r'^=+ "(.+)" repository configuration: =+$', line)
        if m:
            repo = m.group(1)
            out[repo] = False
            continue
        key, sep, value = line.partition("=")
        if repo and sep and key.strip() == "pkg_gpgcheck":
            out[repo] = _on(value)
    return out


def dnf5_repo_signing():
    try:
        r = subprocess.run([DNF5, "--dump-repo-config=*"], capture_output=True, text=True, timeout=60,
                           env={"PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8"})
    except (OSError, subprocess.SubprocessError):
        return {}
    return parse_dnf5_repo_dump(r.stdout) if r.returncode == 0 else {}


def parse_apt_config(text):
    """`apt-config dump` lines (`Key "value";`) → dict."""
    out = {}
    for line in text.splitlines():
        m = re.match(r'^(\S+) "(.*)";$', line)
        if m:
            out[m.group(1)] = m.group(2)
    return out


def parse_apt_sources(files):
    """URIs of apt sources whose signatures apt doesn't check: `deb [trusted=yes] uri …` lines and deb822 stanzas with
    `Trusted: yes`."""
    uris = []
    for path, text in files:
        if path.endswith(".sources"):
            for stanza in re.split(r"\n\s*\n", text):
                fields = {}
                for line in stanza.splitlines():
                    key, sep, value = line.partition(":")
                    if sep and not line.startswith(("#", " ", "\t")):
                        fields[key.strip().lower()] = value.strip()
                if _on(fields.get("trusted", "")) and _on(fields.get("enabled", "yes")):
                    uris += fields.get("uris", "").split()
        else:
            for line in text.splitlines():
                m = re.match(r"^\s*deb\s+\[([^\]]*)\]\s+(\S+)", line)
                if m and any(o.strip() == "trusted=yes" for o in re.split(r"\s+", m.group(1))):
                    uris.append(m.group(2))
    return [u.rstrip("/") for u in uris]


def apt_source_paths(config):
    """Where apt reads its sources, from `apt-config dump` (default /etc/apt/sources.list and sources.list.d)."""
    root = os.path.join(config.get("Dir", "/"), config.get("Dir::Etc", "etc/apt"))
    return [os.path.join(root, config.get("Dir::Etc::sourcelist", "sources.list")), os.path.join(root, config.get("Dir::Etc::sourceparts", "sources.list.d"))]


def apt_source_files(paths):
    out = []
    for p in paths:
        files = [p] if os.path.isfile(p) else [os.path.join(p, f) for f in sorted(os.listdir(p)) if f.endswith((".list", ".sources"))] if os.path.isdir(p) else []
        out += [(f, "\n".join(_lines(f))) for f in files]
    return out


def parse_print_uris(text):
    """`apt-get download --print-uris` lines → {file name: URI}."""
    out = {}
    for line in text.splitlines():
        m = re.match(r"^'([^']+)'\s+(\S+)\s", line)
        if m:
            out[m.group(2)] = m.group(1)
    return out


def apt_unverified(packages, untrusted):
    """{package-id: source URI} for plan packages apt would fetch from an unchecked source. Raises Error if apt can't
    say where they come from."""
    if not untrusted or not packages:
        return {}
    try:
        r = subprocess.run([APT_GET, "download", "--print-uris", "--", *[f"{p['name']}={p['version']}" for p in packages]],
                           capture_output=True, text=True, timeout=60, cwd="/", env={"PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8"})
    except (OSError, subprocess.SubprocessError) as e:
        raise Error("failed", f"Couldn't check where the packages come from: {e}")
    if r.returncode != 0:
        raise Error("failed", f"Couldn't check where the packages come from: {(r.stderr or r.stdout).strip()[:300]}")
    out = {}
    for name, uri in parse_print_uris(r.stdout).items():
        base = next((u for u in untrusted if uri == u or uri.startswith(u + "/")), None)
        p = next((p for p in packages if name.startswith(p["name"] + "_")), None)
        if base and p:
            out[p["id"]] = base
    return out


INSECURE_APT = ("APT::Get::AllowUnauthenticated", "Acquire::AllowInsecureRepositories", "Acquire::AllowDowngradeToInsecureRepositories")


def unverified_sources(plan):
    """{package-id: (source, why)} for what the plan would install without a signature check Simple Manager can
    confirm. Fails closed: a repository whose settings can't be found, or a package manager this doesn't know how to
    ask, counts as unverified."""
    fetched = [p for p in plan if p["action"] in ("update", "install")]
    if not fetched:
        return {}
    if os.path.exists(APT_GET) and os.path.exists(APT_CONFIG):
        try:
            r = subprocess.run([APT_CONFIG, "dump"], capture_output=True, text=True, timeout=30, env={"PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8"})
            config = parse_apt_config(r.stdout) if r.returncode == 0 else None
        except (OSError, subprocess.SubprocessError):
            config = None
        if config is None:
            return {p["id"]: ("apt", "unknown") for p in fetched}
        if any(_on(config.get(k, "")) for k in INSECURE_APT):
            return {p["id"]: ("apt", "off") for p in fetched}
        return {pid: (uri, "off") for pid, uri in apt_unverified(fetched, parse_apt_sources(apt_source_files(apt_source_paths(config)))).items()}
    if os.path.exists(DNF5):
        signing = dnf5_repo_signing()
        return {p["id"]: (p["repo"] or "an unnamed repository", "unknown" if p["repo"] not in signing else "off")
                for p in fetched if not signing.get(p["repo"])}
    return {p["id"]: (p["repo"] or "this system's package manager", "unknown") for p in fetched}


def security_of(info, cves):
    """'yes' when the package manager says so or the advisory lists CVEs; 'no' only when it gave the update a type
    that isn't security; otherwise 'unknown' (dnf5 gives none)."""
    if info == INFO_SECURITY or cves:
        return "yes"
    return "unknown" if info == INFO_AVAILABLE else "no"


def describe_updates(packages, details, installed, asked=None):
    """GetUpdates' packages + GetUpdateDetail's details + installed versions ({(name, arch): version}) → the list.
    `asked`: the ids whose details were asked for (default: all); the others are marked `later`."""
    by_id = {d[0]: d for d in details}
    out = []
    for info, pid, summary in packages:
        p = split_id(pid)
        d = by_id.get(pid)
        cves = list(d[5]) if d else []
        out.append({
            "later": asked is not None and pid not in asked,
            **p,
            "summary": summary,
            "installed": installed.get((p["name"], p["arch"])),
            "security": security_of(info, cves),
            "cves": cves,
            "bugs": list(d[4]) if d else [],
            "restart": RESTART.get(d[6]) if d else None,
            "notes": (d[7] or d[8] or "").strip()[:4000] if d else "",
            "issued": d[10] if d else "",
        })
    out.sort(key=lambda u: (u["security"] != "yes", u["name"], u["arch"]))
    return out


PROJECT_RE = re.compile(r"^https?://(?:www\.)?((?:github|gitlab|codeberg)\.[a-z]+/[^/\s]+/[^/\s?#]+)", re.I)


def other_project(mine, theirs):
    """Whether two packages of one name come from different projects: both home pages are code projects, and differ.
    Anything less sure counts as the same program."""
    a, b = PROJECT_RE.match(mine or ""), PROJECT_RE.match(theirs or "")
    same = lambda m: m[1].lower().removesuffix(".git")  # noqa: E731
    return bool(a and b) and same(a) != same(b)


def _namesakes(installed, offered):
    """Which of the offered package-ids are another program that only shares its name with a package installed from a
    file: {id: its home page} (seen: Fedora's simple-mail, a Qt library, offered as an update of the app Simple Mail).
    ponytail: rpm and PackageKit only; apt's policy path has no home pages at hand."""
    mine = {split_id(p)["name"]: p for p in installed if _from_file(p)}
    theirs = [p for p in offered if split_id(p)["name"] in mine]
    if not theirs:
        return {}
    r = yield ("GetDetails", "(as)", (sorted({mine[split_id(p)["name"]] for p in theirs}) + theirs,), False)
    key = lambda pid: pid.split(":", 1)[0]  # noqa: E731  # Details says "installed" where Resolve said "installed:@commandline"
    url = {key(d.get("package-id", "")): d.get("url") for d in r.get("about", [])}
    return {p: url[key(p)] for p in theirs if other_project(url.get(key(mine[split_id(p)["name"]])), url.get(key(p)))}


def _updates(force):
    # force: download fresh lists even if the cached ones haven't expired (a repository's metadata can be a day or
    # two old by its own settings: seen with a third-party repository whose new build the dnf command already saw).
    ref = yield ("RefreshCache", "(b)", (force,), False)
    refresh = None
    if ref["error"]:
        why = "it needs an administrator password here" if ref["error"][0] == ERROR_NOT_AUTHORIZED else ref["error"][1].strip()
        refresh = f"Couldn't download fresh package lists ({why}), so this is what the system downloaded last."
    r = yield ("GetUpdates", "(t)", (0,), False)
    if r["error"]:
        raise Error("failed", r["error"][1].strip())
    ids = [pid for _i, pid, _s in r["packages"]]
    # Release notes within a time budget: apt's backend downloads each changelog (about 2 s a package on Ubuntu), so
    # with many updates the rest are read when the update is opened (packages.update_detail).
    details, asked, n, start = [], set(), 10, time.monotonic()
    while len(asked) < len(ids) and time.monotonic() - start < DETAIL_BUDGET:
        chunk, t = ids[len(asked):len(asked) + n], time.monotonic()
        d = yield ("GetUpdateDetail", "(as)", (chunk,), False)
        details += d.get("details", [])
        asked.update(chunk)
        n = min(n * 4, 200) if time.monotonic() - t < 2 else n
    names = sorted({split_id(pid)["name"] for pid in ids})
    installed, namesakes = {}, {}
    if names:
        inst = yield ("Resolve", "(tas)", (FILTER_INSTALLED, names), False)
        installed = {(split_id(pid)["name"], split_id(pid)["arch"]): split_id(pid)["version"] for _i, pid, _s in inst["packages"]}
        namesakes = yield from _namesakes([pid for _i, pid, _s in inst["packages"]], ids)
    listed = describe_updates(r["packages"], details, installed, asked)
    return {"updates": [{**u, "other_project": namesakes.get(u["id"])} for u in listed], "refresh_problem": refresh}


def list_updates(params, done):
    drive(_updates(params.get("force") is True), done)


def _update_detail(pid):
    d = yield ("GetUpdateDetail", "(as)", ([pid],), False)
    found = [x for x in d.get("details", []) if x[0] == pid]
    if not found:
        return None
    x = found[0]
    return {"cves": list(x[5]), "bugs": list(x[4]), "restart": RESTART.get(x[6]), "notes": (x[7] or x[8] or "").strip()[:4000], "issued": x[10]}


def update_detail(params, done):
    pid = params.get("id")
    if not isinstance(pid, str) or not ID_RE.fullmatch(pid):
        raise Error("bad-request", "not a package-id")
    drive(_update_detail(pid), done)


def assess_update(selected, packages, error, protected, essential, unverified=lambda plan: {}, kernel=None):
    """The update plan and every reason it must not run: what the package manager refused, removals of protected or
    essential packages or of the running kernel, and anything from a repository without signature checks."""
    plan, blocked, seen = [], [], set()
    actions = {INFO_UPDATING: "update", INFO_INSTALLING: "install", INFO_REMOVING: "remove", INFO_OBSOLETING: "remove", INFO_DOWNGRADING: "downgrade"}
    for info, pid, summary in packages:
        if pid in seen or info not in actions:
            continue
        seen.add(pid)
        p = split_id(pid)
        p.update(summary=summary, action=actions[info], role="selected" if pid in selected else "other")
        plan.append(p)
    if error:
        blocked.append(f"The package manager refused: {error[1].strip()}")
    missing = sorted(set(selected) - {p["id"] for p in plan})
    if missing and not error:
        blocked.append(f"The package manager won't update {', '.join(split_id(i)['name'] for i in missing)} now.")
    gone = {p["name"] for p in plan if p["action"] == "remove"}
    hits = sorted(gone & protected)
    if hits:
        blocked.append(f"It would remove packages the system's package manager protects: {', '.join(hits)}.")
    hits = sorted(gone & essential)
    if hits:
        blocked.append(f"It would remove packages essential to the operating system: {', '.join(hits)}.")
    hits = sorted(running_kernel_packages([p for p in plan if p["action"] == "remove"], kernel))
    if hits:
        blocked.append(f"It would remove the kernel this computer is running now: {', '.join(hits)}.")
    if any(p["action"] == "downgrade" for p in plan):
        blocked.append("It would downgrade packages.")
    bad = unverified(plan)
    for why, text in (("off", "Signature checking is turned off for {src}, so {names} can't be verified."),
                      ("unknown", "Simple Manager couldn't confirm that {src} checks signatures, so {names} can't be verified.")):
        hits = {pid: src for pid, (src, w) in bad.items() if w == why}
        if hits:
            blocked.append(text.format(src=", ".join(sorted(set(hits.values()))), names=", ".join(sorted({split_id(i)["name"] for i in hits}))))
    plan.sort(key=lambda p: (p["role"] != "selected", p["action"] != "update", p["name"], p["arch"]))
    return {"plan": plan, "blocked": blocked}


def check_ids(params):
    ids = params.get("ids")
    if not isinstance(ids, list) or not ids or len(ids) > 5000 or not all(isinstance(i, str) and ID_RE.fullmatch(i) for i in ids):
        raise Error("bad-request", "ids must list package-ids")
    return sorted(set(ids))


def _plan_update(ids):
    # Only what PackageKit itself lists as an update now can be chosen.
    r = yield ("GetUpdates", "(t)", (0,), False)
    offered = {pid for _i, pid, _s in r["packages"]}
    gone = [i for i in ids if i not in offered]
    if gone:
        raise Error("changed", f"{', '.join(split_id(i)['name'] for i in gone)}: no longer offered as an update. Check again.")
    sim = yield ("UpdatePackages", "(tas)", (FLAG_ONLY_TRUSTED | FLAG_SIMULATE, ids), False)
    names = {split_id(pid)["name"] for _i, pid, _s in sim["packages"]}
    result = assess_update(ids, sim["packages"], sim["error"], dnf_protected(), dpkg_essential(names), unverified_sources)
    result["selected"] = ids
    return result


def plan_update(params, done):
    drive(_plan_update(check_ids(params)), done)


def _update(ids, expect):
    _, r = yield from _reviewed(lambda: _plan_update(ids), expect, "What this update would do has changed since you reviewed it. Review it again.",
                                lambda plan: ("UpdatePackages", "(tas)", (FLAG_ONLY_TRUSTED, ids), True))
    if r["error"] and r["error"][0] == ERROR_NOT_AUTHORIZED:
        raise Error("not-authorized", "Not updated: the administrator password was not given.")
    names = sorted({split_id(i)["name"] for i in ids})
    after = yield ("Resolve", "(tas)", (FILTER_INSTALLED, names), False)
    now = {(split_id(pid)["name"], split_id(pid)["arch"]): split_id(pid)["version"] for _i, pid, _s in after["packages"]}
    ok = [i for i in ids if now.get((split_id(i)["name"], split_id(i)["arch"])) == split_id(i)["version"]]
    restart = sorted({RESTART[t] for t, _pid in r.get("restart", []) if t in RESTART})
    return {
        "updated": ok,
        "not_updated": [i for i in ids if i not in ok],
        "error": r["error"][1].strip() if r["error"] else None,
        "restart": restart,
    }


# New packages from the system's own repositories: only what a feature of Simple Manager needs, never a name from outside.
ADDABLE = {"gnome-network-displays"}


def _plan_add(name):
    """What installing `name` would do. Only from repositories that check signatures, and nothing may be removed for it."""
    have = yield ("Resolve", "(tas)", (FILTER_INSTALLED, [name]), False)
    if any(split_id(pid)["name"] == name for _i, pid, _s in have["packages"]):
        return {"plan": [], "blocked": [f"{name} is already installed."]}
    r = yield ("Resolve", "(tas)", (FILTER_NOT_INSTALLED | FILTER_NEWEST | FILTER_ARCH, [name]), False)
    offers = [pid for _i, pid, _s in r["packages"] if split_id(pid)["name"] == name]
    if not offers:
        return {"plan": [], "blocked": [r["error"][1].strip() if r["error"] else f"Your system's repositories don't offer {name}."]}
    for pid in offers[:3]:  # more than one repository can offer the newest
        sim = yield ("InstallPackages", "(tas)", (FLAG_ONLY_TRUSTED | FLAG_SIMULATE, [pid]), False)
        names = {split_id(i)["name"] for _i, i, _s in sim["packages"]}
        # apt marks the one that was asked for: "+manual:debian-stable-main"
        packages = [(info, pid if i.split(";")[:3] == pid.split(";")[:3] else i, s) for info, i, s in sim["packages"]]
        result = assess_update([pid], packages, sim["error"], dnf_protected(), dpkg_essential(names), unverified_sources)
        gone = sorted({p["name"] for p in result["plan"] if p["action"] == "remove"})
        if gone:
            result["blocked"].append(f"It would remove other packages: {', '.join(gone)}.")
        result["selected"] = [pid]
        if not result["blocked"]:
            break
    return result


def _add(name, expect):
    _, r = yield from _reviewed(lambda: _plan_add(name), expect, "What this would install has changed since you reviewed it. Review it again.",
                                lambda plan: ("InstallPackages", "(tas)", (FLAG_ONLY_TRUSTED, plan["selected"]), True))
    if r["error"] and r["error"][0] == ERROR_NOT_AUTHORIZED:
        raise Error("not-authorized", "Nothing changed: the administrator password was not given.")
    after = yield ("Resolve", "(tas)", (FILTER_INSTALLED, [name]), False)
    return {"installed": any(split_id(pid)["name"] == name for _i, pid, _s in after["packages"]), "error": r["error"][1].strip() if r["error"] else None}


def _check_addable(params):
    name = check_name(params)
    if name not in ADDABLE:
        raise Error("bad-request", f"Simple Manager doesn't install {name}")
    return name


def plan_add(params, done):
    drive(_plan_add(_check_addable(params)), done)


def add(params, done):
    name, expect = _check_addable(params), params.get("expect")
    if not isinstance(expect, list) or not expect or not all(isinstance(x, str) for x in expect):
        raise Error("bad-request", "expect must list the package-ids of the reviewed plan")
    drive(_add(name, expect), done)


# Package files (a verified GitHub release download): `InstallFiles` installs whatever package the file names, so
# a release could hold "sudo 99". Only an update of the very package already installed is allowed.
FILE_DATA = {"@commandline", "local"}  # dnf5 and apt mark the file's own package with these (apt: "+manual:local" too)
FILE_RE = re.compile(r"^/[^\0-\x1f\x7f]{1,4000}\.(rpm|deb)$")


def _from_file(pid):
    return (pid.split(";") + ["", "", "", ""])[3].rsplit(":", 1)[-1] in FILE_DATA


def assess_file(name, packages, error, protected, essential, unverified=lambda plan: {}, kernel=None):
    """`name`: the installed package the file must update, or a list of them for several files in one transaction."""
    # apt also calls a repository in a local folder "local": only the package named like the installed one is taken to
    # be the file (checked by its checksum); everything else goes through the repository check.
    names = sorted(set(name)) if isinstance(name, list) else [name]
    files = [pid for _i, pid, _s in packages if _from_file(pid)]
    held = sorted({split_id(pid)["name"] for pid in files})
    check = (lambda plan: unverified([p for p in plan if not (_from_file(p["id"]) and p["name"] in names)])) if held == names else (lambda plan: {})
    result = assess_update(files, packages, error, protected, essential, check, kernel)
    if error:
        return result
    blocked = result["blocked"]
    if held != names:
        blocked.append(f"The file holds {', '.join(held) or 'no package'}, not {', '.join(names)}, so it isn't installed.")
    else:
        for n in names:
            if not any(p["action"] == "update" and _from_file(p["id"]) and p["name"] == n for p in result["plan"]):
                blocked.append(f"It wouldn't update the installed {n}.")
    gone = sorted({p["name"] for p in result["plan"] if p["action"] == "remove"})
    if gone:
        blocked.append(f"It would remove other packages: {', '.join(gone)}.")
    return result


def assess_new_file(packages, error, protected, essential, unverified=lambda plan: {}, kernel=None, installed=(), offered=()):
    """A fresh install from a file: it must hold one package that isn't installed (a "new" file can name an installed
    one, as a file calling itself sudo 99 does), and the plan may remove or downgrade nothing."""
    files = [pid for _i, pid, _s in packages if _from_file(pid)]
    held = sorted({split_id(pid)["name"] for pid in files})
    name = held[0] if len(held) == 1 else None
    check = (lambda plan: unverified([p for p in plan if not (_from_file(p["id"]) and p["name"] == name)])) if name else (lambda plan: {})
    result = assess_update(files, packages, error, protected, essential, check, kernel)
    result["name"] = name
    if error:
        return result
    blocked = result["blocked"]
    if not name:
        blocked.append(f"The file holds {', '.join(held) or 'no package'}: Simple Manager installs files that hold one package.")
    elif name in installed or not any(p["action"] == "install" and p["name"] == name and _from_file(p["id"]) for p in result["plan"]):
        blocked.append(f"{name} is already installed, so this file isn't installed. Update it from Updates instead.")
    elif offered:
        # A release file doesn't take a name the distribution provides (a file calling itself sudo), and the two would
        # fight over updates
        blocked.append(f"{name} is offered by {'; '.join(offered[:3])}, so this file isn't installed. Install it from there.")
    gone = sorted({p["name"] for p in result["plan"] if p["action"] == "remove"})
    if gone:
        blocked.append(f"It would remove other packages: {', '.join(gone)}.")
    return result


def parse_apt_policy(text):
    """`apt-cache policy <name>` → the sources offering it besides dpkg's status file (what is installed)."""
    out, table = set(), False
    for line in text.splitlines():
        if line.strip() == "Version table:":
            table = True
            continue
        m = re.match(r"^\s{6,}\d+ (.+)$", line) if table else None  # source lines are indented deeper than versions
        if m and m.group(1).strip() != "/var/lib/dpkg/status":
            out.add(m.group(1).strip())
    return sorted(out)


def _offered(name):
    """The repositories offering `name`, whether or not it is installed: apt's own policy (empty when apt doesn't know
    it), or PackageKit's Resolve with the not-installed filter (with no filter, dnf hides a repository's copy of the very
    version installed: bash gave [])."""
    if os.path.exists(APT_CACHE):
        try:
            r = subprocess.run([APT_CACHE, "policy", "--", name], capture_output=True, text=True, timeout=60, env={"PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8"})
        except (OSError, subprocess.SubprocessError) as e:
            raise Error("failed", f"Couldn't ask apt where {name} comes from: {e}")
        if r.returncode != 0:
            raise Error("failed", f"Couldn't ask apt where {name} comes from.")
        return parse_apt_policy(r.stdout)
    return sorted({split_id(pid)["repo"] or pid.split(";")[3] for pid in (yield from _offers(name))})


def _offers(name):
    r = yield ("Resolve", "(tas)", (FILTER_NOT_INSTALLED, [name]), False)
    if r["error"]:
        raise Error("failed", r["error"][1].strip())
    return [pid for _i, pid, _s in r["packages"]]


def _origin(name):
    # Who else offers this package: a release file may replace it only when no repository does (else the package
    # manager would update it too, and the two would fight).
    r = yield ("Resolve", "(tas)", (FILTER_INSTALLED, [name]), False)
    if r["error"] or not r["packages"]:
        raise Error("failed", r["error"][1].strip() if r["error"] else f"{name} isn't installed.")
    if os.path.exists(APT_CACHE):
        return {"offered_by": (yield from _offered(name))}
    offers = yield from _offers(name)
    namesakes = yield from _namesakes([pid for _i, pid, _s in r["packages"]], offers)
    return {"offered_by": sorted({split_id(pid)["repo"] or pid.split(";")[3] for pid in offers if pid not in namesakes})}


def origin(params, done):
    name = params.get("name")
    if not isinstance(name, str) or not NAME_RE.fullmatch(name):
        raise Error("bad-request", "not a package name")
    drive(_origin(name), done)  # a generator either way: apt's answer returns without a PackageKit transaction


def check_file(params, new=False):
    path, name = params.get("path"), params.get("name")
    if not isinstance(path, str) or not FILE_RE.fullmatch(path) or ".." in path.split("/") or not os.path.isfile(path):
        raise Error("bad-request", "not a package file")
    if new:
        return path, None
    if not isinstance(name, str) or not NAME_RE.fullmatch(name):
        raise Error("bad-request", "not a package name")
    return path, name


def _plan_file(path, name):
    sim = yield ("InstallFiles", "(tas)", (FLAG_SIMULATE, [path]), False)
    names = {split_id(pid)["name"] for _i, pid, _s in sim["packages"]}
    return assess_file(name, sim["packages"], sim["error"], dnf_protected(), dpkg_essential(names), unverified_sources)


def plan_file(params, done):
    drive(_plan_file(*check_file(params)), done)


def _plan_new_file(path):
    sim = yield ("InstallFiles", "(tas)", (FLAG_SIMULATE, [path]), False)
    names = {split_id(pid)["name"] for _i, pid, _s in sim["packages"]}
    held = sorted({split_id(pid)["name"] for _i, pid, _s in sim["packages"] if _from_file(pid)})
    installed = set()
    if held:
        r = yield ("Resolve", "(tas)", (FILTER_INSTALLED, held), False)
        installed = {split_id(pid)["name"] for _i, pid, _s in r["packages"]}
    offered = (yield from _offered(held[0])) if len(held) == 1 and held[0] not in installed else []
    return assess_new_file(sim["packages"], sim["error"], dnf_protected(), dpkg_essential(names), unverified_sources, installed=installed, offered=offered)


def plan_new_file(params, done):
    drive(_plan_new_file(check_file(params, new=True)[0]), done)


def _install_file(path, name, expect):
    """An update of `name` from a file, or (name None) a fresh install of the one package the file holds."""
    # Not only-trusted: a downloaded file has no repository signature (its checksum was verified instead), so
    # PackageKit asks for an administrator password every time.
    plan, r = yield from _reviewed(lambda: _plan_file(path, name) if name else _plan_new_file(path), expect,
                                   "What this update would do has changed since you reviewed it. Review it again.",
                                   lambda plan: ("InstallFiles", "(tas)", (0, [path]), True))
    name = name or plan["name"]
    version = next(p["version"] for p in plan["plan"] if _from_file(p["id"]) and p["name"] == name)
    if r["error"] and r["error"][0] == ERROR_NOT_AUTHORIZED:
        raise Error("not-authorized", "Nothing changed: the administrator password was not given.")
    after = yield ("Resolve", "(tas)", (FILTER_INSTALLED, [name]), False)
    now = {split_id(pid)["version"] for _i, pid, _s in after["packages"]}
    return {"updated": version in now, "name": name, "version": version, "error": r["error"][1].strip() if r["error"] else None,
            "restart": sorted({RESTART[t] for t, _pid in r.get("restart", []) if t in RESTART})}


def check_files(params):
    """[(path, name)] for several release files installed together: each must update its own installed package."""
    files = params.get("files")
    if not isinstance(files, list) or not 1 <= len(files) <= 64 or not all(isinstance(f, dict) for f in files):
        raise Error("bad-request", "files must list up to 64 {path, name}")
    out = [check_file(f) for f in files]
    if len({p for p, _n in out}) != len(out) or len({n for _p, n in out}) != len(out):
        raise Error("bad-request", "each file and each package name once")
    return out


def _plan_files(files):
    """Each file on its own first (so no file can stand in for another app's package), then all of them as the one
    transaction they are installed in. Simulations need no password."""
    blocked = []
    for path, name in files:
        one = yield from _plan_file(path, name)
        blocked += [f"{name}: {b}" for b in one["blocked"]]
    if blocked or len(files) == 1:
        return {**one, "blocked": blocked} if len(files) == 1 else {"plan": [], "blocked": blocked}
    paths = [p for p, _n in files]
    sim = yield ("InstallFiles", "(tas)", (FLAG_SIMULATE, paths), False)
    names = {split_id(pid)["name"] for _i, pid, _s in sim["packages"]}
    return assess_file([n for _p, n in files], sim["packages"], sim["error"], dnf_protected(), dpkg_essential(names), unverified_sources)


def plan_files(params, done):
    drive(_plan_files(check_files(params)), done)


def _install_files(files, expect):
    """Several verified release files in one PackageKit transaction: an unsigned file needs an administrator password
    every time (polkit's package-install-untrusted has no "keep"), so one transaction asks once for all of them."""
    plan, r = yield from _reviewed(lambda: _plan_files(files), expect, "What these updates would do has changed since you reviewed them. Review them again.",
                                   lambda plan: ("InstallFiles", "(tas)", (0, [p for p, _n in files]), True))
    if r["error"] and r["error"][0] == ERROR_NOT_AUTHORIZED:
        raise Error("not-authorized", "Nothing changed: the administrator password was not given.")
    names = [n for _p, n in files]
    want = {p["name"]: p["version"] for p in plan["plan"] if _from_file(p["id"]) and p["name"] in names}
    after = yield ("Resolve", "(tas)", (FILTER_INSTALLED, names), False)
    now = {(split_id(pid)["name"], split_id(pid)["version"]) for _i, pid, _s in after["packages"]}
    return {"updated": {n: (n, want.get(n)) in now for n in names}, "error": r["error"][1].strip() if r["error"] else None,
            "restart": sorted({RESTART[t] for t, _pid in r.get("restart", []) if t in RESTART})}


def install_files(params, done):
    files = check_files(params)
    expect = params.get("expect")
    if not isinstance(expect, list) or not expect or not all(isinstance(x, str) for x in expect):
        raise Error("bad-request", "expect must list the package-ids of the reviewed plan")
    drive(_install_files(files, expect), done)


def install_file(params, done):
    path, name = check_file(params, new=params.get("new") is True)
    expect = params.get("expect")
    if not isinstance(expect, list) or not expect or not all(isinstance(x, str) for x in expect):
        raise Error("bad-request", "expect must list the package-ids of the reviewed plan")
    drive(_install_file(path, name, expect), done)


def update(params, done):
    ids = check_ids(params)
    expect = params.get("expect")
    if not isinstance(expect, list) or not expect or not all(isinstance(x, str) for x in expect):
        raise Error("bad-request", "expect must list the package-ids of the reviewed plan")
    drive(_update(ids, expect), done)
