"""Flatpak sandbox permissions: read them, take one away, give back one you took away, or reset (docs/PRIVILEGE_MODEL.md).

Writes only the user's own overrides (`flatpak override --user`), as the user. It never grants anything the app didn't
come with: a permission can be given back only if the user's own override is what removed it, so nothing that talks
to this sidecar can widen a sandbox. Parsing is Package Center's (vendor/pkgcenter, unchanged at 07e51ba).
"""
import os
import re
import subprocess

from pkgcenter.permissions.override_parser import parse_context_text

FLATPAK = "/usr/bin/flatpak"
APP_ID_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_-]*(\.[A-Za-z_][A-Za-z0-9_-]*){2,}$")
# Item names and paths as they appear in Flatpak metadata; never '=', ';', '!', spaces or a leading '-'.
ITEM_RE = re.compile(r"^[A-Za-z0-9_.~/@+][A-Za-z0-9_.~/@+:-]{0,199}$")
# category: (grant flag, revoke flag, granted attribute, revoked attribute) of pkgcenter's PermissionContext
CATEGORIES = {
    "shared": ("share", "unshare", "shared", "unshared"),
    "sockets": ("socket", "nosocket", "sockets", "nosockets"),
    "devices": ("device", "nodevice", "devices", "nodevices"),
    "features": ("allow", "disallow", "features", "disallowed_features"),
    "filesystems": ("filesystem", "nofilesystem", "filesystems", "nofilesystems"),
}


class Error(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def to_json(ctx):
    out = {}
    for cat, (_g, _r, pos, neg) in CATEGORIES.items():
        granted = getattr(ctx, pos)
        if cat == "filesystems":
            granted = [f"{p}:{m}" if m else p for p, m in sorted(granted.items())]
        out[cat] = {"granted": sorted(granted), "revoked": sorted(getattr(ctx, neg))}
    out["session_bus"] = dict(sorted(ctx.session_bus.items()))
    out["system_bus"] = dict(sorted(ctx.system_bus.items()))
    out["environment"] = dict(sorted(ctx.environment.items()))
    return out


def _path(item):
    """'xdg-download:ro' → 'xdg-download' (filesystem entries carry an access suffix)."""
    return item.rsplit(":", 1)[0] if item.endswith((":ro", ":rw", ":create")) else item


def check_app_id(params):
    app_id = params.get("app_id")
    if not isinstance(app_id, str) or not APP_ID_RE.fullmatch(app_id):
        raise Error("bad-request", "not a Flatpak app ID")
    return app_id


def _run(*args):
    try:
        return subprocess.run([FLATPAK, *args], capture_output=True, text=True, timeout=60)
    except FileNotFoundError:
        raise Error("missing-dependency", "Flatpak is not installed.")
    except subprocess.TimeoutExpired:
        raise Error("timeout", "Flatpak did not answer within a minute.")


def override_path(app_id):
    data = os.environ.get("XDG_DATA_HOME") or os.path.join(os.path.expanduser("~"), ".local", "share")
    return os.path.join(data, "flatpak", "overrides", app_id)


def read(app_id):
    effective = _run("info", "--show-permissions", "--", app_id)
    if effective.returncode != 0:
        raise Error("not-installed", f"{app_id} is not installed.")
    baseline = _run("info", "--show-metadata", "--", app_id)
    try:
        with open(override_path(app_id), encoding="utf-8") as fh:
            own = fh.read()
    except OSError:
        own = ""
    return {
        "effective": to_json(parse_context_text(effective.stdout, app_id)),
        "baseline": to_json(parse_context_text(baseline.stdout if baseline.returncode == 0 else "", app_id)),
        "yours": to_json(parse_context_text(own, app_id)),
        "has_yours": bool(own.strip()),
    }


def change_argv(state, app_id, category, item, allow):
    """The one `flatpak override --user` call for a change, or Error if it isn't allowed."""
    if category not in CATEGORIES or not isinstance(item, str) or not ITEM_RE.fullmatch(item):
        raise Error("bad-request", "not a permission")
    grant, revoke, _pos, _neg = CATEGORIES[category]
    granted = state["effective"][category]["granted"]
    if not allow:
        if item not in granted:
            raise Error("bad-request", "That permission isn't granted.")
        value = _path(item) if category == "filesystems" else item
        return [FLATPAK, "override", "--user", f"--{revoke}={value}", "--", app_id]
    if item not in state["yours"][category]["revoked"]:
        raise Error("bad-request", "Only permissions you removed can be given back.")
    # Given back as the app came with it (filesystems keep their :ro/:create), and only if it came with it.
    value = next((g for g in state["baseline"][category]["granted"] if _path(g) == item), None)
    if value is None:
        raise Error("bad-request", "The app didn't come with that permission.")
    return [FLATPAK, "override", "--user", f"--{grant}={value}", "--", app_id]


def _apply(argv):
    r = _run(*argv[1:])
    if r.returncode != 0:
        raise Error("failed", (r.stderr or r.stdout).strip().splitlines()[-1] if (r.stderr or r.stdout).strip() else "Flatpak refused the change.")


def permissions(params, done):
    done(read(check_app_id(params)))


def change(params, done):
    app_id = check_app_id(params)
    _apply(change_argv(read(app_id), app_id, params.get("category"), params.get("item"), params.get("allow") is True))
    done(read(app_id))


def reset(params, done):
    app_id = check_app_id(params)
    _apply([FLATPAK, "override", "--user", "--reset", "--", app_id])
    done(read(app_id))


# Updates: what an update would change about an app's access, and exactly which commit it is.
SCOPES = ("user", "system")
REMOTE_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$")
REF_RE = re.compile(r"^(app|runtime)/[A-Za-z0-9_.-]{1,255}/[A-Za-z0-9_]{1,32}/[A-Za-z0-9_.-]{1,64}$")
COMMIT_RE = re.compile(r"^[0-9a-f]{64}$")


def new_access(old, new):
    """Access the new metadata grants that the installed one doesn't: {category: [items]}, plus D-Bus names whose
    policy is new or wider. Less access (revocations) isn't listed."""
    out = {}
    level = {"ro": 1, "rw": 2, "": 2, "create": 3}  # a filesystem entry without a suffix is read-write

    def access(item):
        path = _path(item)
        return path, level.get(item[len(path) + 1:], 2)

    for cat in CATEGORIES:
        if cat == "filesystems":
            had = dict(access(i) for i in old[cat]["granted"])
            added = sorted(i for i in new[cat]["granted"] if access(i)[1] > had.get(access(i)[0], 0))
        else:
            added = sorted(set(new[cat]["granted"]) - set(old[cat]["granted"]))
        if added:
            out[cat] = added
    rank = {"see": 1, "talk": 2, "own": 3}
    for bus in ("session_bus", "system_bus"):
        added = sorted(f"{name} ({policy})" for name, policy in new[bus].items() if rank.get(policy, 0) > rank.get(old[bus].get(name), 0))
        if added:
            out[bus] = added
    return out


def update_check(params, done):
    scope, remote, ref = params.get("scope"), params.get("remote"), params.get("ref")
    if scope not in SCOPES or not isinstance(remote, str) or not REMOTE_RE.fullmatch(remote) or not isinstance(ref, str) or not REF_RE.fullmatch(ref):
        raise Error("bad-request", "not a Flatpak update")
    c = _run("remote-info", f"--{scope}", "--show-commit", "--", remote, ref)
    commit = c.stdout.strip()
    if c.returncode != 0 or not COMMIT_RE.fullmatch(commit):
        raise Error("failed", f"Couldn't read the update from {remote}: {(c.stderr or c.stdout).strip()[:300]}")
    new = _run("remote-info", f"--{scope}", "--show-metadata", f"--commit={commit}", "--", remote, ref)
    old = _run("info", f"--{scope}", "--show-metadata", "--", ref)
    if new.returncode != 0 or old.returncode != 0:
        raise Error("failed", f"Couldn't compare the update with what is installed: {(new.stderr or old.stderr).strip()[:300]}")
    done({"commit": commit, "added": new_access(to_json(parse_context_text(old.stdout, ref)), to_json(parse_context_text(new.stdout, ref)))})
