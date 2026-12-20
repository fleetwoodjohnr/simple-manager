"""Flatpak runtimes and extensions that no installed app uses, as libflatpak itself decides (`list_unused_refs`, the
list `flatpak uninstall --unused` removes; pinned runtimes are kept). Read-only: main removes the reviewed refs with
`flatpak uninstall`, after asking for this list again and keeping only refs still on it."""
import gi

gi.require_version("Flatpak", "1.0")
from gi.repository import Flatpak  # noqa: E402


def _installations():
    yield "user", Flatpak.Installation.new_user(None)
    for inst in Flatpak.get_system_installations(None):
        if inst.get_id() == "default":  # other system installations: not offered (flatpak needs --installation=)
            yield "system", inst


def unused():
    refs = []
    for scope, inst in _installations():
        for r in inst.list_unused_refs(None, None):
            refs.append({"ref": r.format_ref(), "scope": scope, "name": r.get_name(), "branch": r.get_branch(),
                         "bytes": r.get_installed_size()})
    return {"refs": sorted(refs, key=lambda r: (-r["bytes"], r["ref"]))}
