"""Folder colours for sm_py.py: Desktop Studio's (py/vendor/desktop_studio/backend/folder_colors.py, unchanged), which
set a folder's icon the way Files does (`metadata::custom-icon`), plus a shortcut to the folder on the desktop. Its
records are checked before anything is done with them; nothing is run, and outside the Desktop folder only the chosen
folders' icons and Simple Manager's own data are written.
"""
import os
import re
from pathlib import Path

from gi.repository import Gio, GLib
from desktop_studio import config
from desktop_studio.backend import desktop_entry as entry
from desktop_studio.backend.folder_colors import CUSTOM_ICON, PRESETS, FolderColors

ICON_NAME = re.compile(r"folder-[0-9a-f]{6}\.svg")


def _store(data_dir=None):
    # Chosen on each call: Desktop Studio's folder until its data was moved to Simple Manager's
    return FolderColors(data_dir or config._folder("XDG_DATA_HOME", "~/.local/share"))


def _path(uri):
    return Gio.File.new_for_uri(uri).get_path()


def _same_dir(a, b):
    """The same folder once links are followed: Desktop Studio's records can name its icons through a link to its
    folder (~/.local/share/desktop-forge, its old name)."""
    return b is not None and os.path.realpath(a) == os.path.realpath(b)


def _studio_icons():
    return Path(os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share")) / "desktop-studio" / "folder-icons"


def _records(colors):
    """Desktop Studio's own checks (no folder listed twice among them), then: each icon one of this store's colour
    icons, or Desktop Studio's (records copied from it keep naming its icons until Remove Desktop Studio repoints
    them)."""
    records = colors.load()
    for r in records:
        icon = _path(r.icon_uri) if r.icon_uri.startswith("file://") else None
        if not icon or not (_same_dir(Path(icon).parent, colors.icon_dir) or _same_dir(Path(icon).parent, _studio_icons())) or not ICON_NAME.fullmatch(Path(icon).name):
            raise ValueError("Could not read saved folder colors. Your existing icons have been left in place.")
    return records


def _record(colors, uri):
    found = next((r for r in _records(colors) if r.uri == uri), None)
    if found is None:
        raise ValueError("That folder isn't in the list any more.")
    return found


def _desktop():
    return entry.desktop_dir()


def _shortcut(folder):
    """The link on the desktop that points at this folder, if there is one."""
    desktop = _desktop()
    try:
        names = os.listdir(desktop)
    except OSError:
        return None
    for name in names:
        link = os.path.join(desktop, name)
        if os.path.islink(link) and os.path.realpath(link) == folder:
            return link
    return None


def _set_icon(path, icon):
    info = Gio.FileInfo()
    info.set_attribute_string(CUSTOM_ICON, icon)
    Gio.File.new_for_path(path).set_attributes_from_info(info, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, None)


def state():
    colors = _store()
    folders = []
    for r in _records(colors):
        path = _path(r.uri)
        there = os.path.isdir(path)
        folders.append({"uri": r.uri, "path": path, "name": os.path.basename(path) or path, "color": r.color, "exists": there,
                        "shortcut": bool(there and _shortcut(path))})
    return {"folders": folders, "presets": [{"name": n, "color": c} for n, c in PRESETS], "desktop": _desktop()}


def apply(path, color):
    if not isinstance(path, str) or not os.path.isabs(path):
        raise ValueError("Choose a folder.")
    colors = _store()
    _records(colors)
    done = colors.apply(Gio.File.new_for_path(path).get_uri(), color)
    link = _shortcut(_path(done.uri))
    if link:
        _set_icon(link, done.icon_uri)  # the shortcut on the desktop takes the new colour too
    return {"label": f"Coloured {os.path.basename(_path(done.uri))} {done.color}"}


def reset(uri):
    colors = _store()
    r = _record(colors, uri)
    path = _path(r.uri)
    if not os.path.isdir(path):
        raise ValueError("That folder isn't there any more: locate it, or forget it.")
    colors.reset(uri)
    return {"label": f"Reset the colour of {os.path.basename(path)}"}


def forget(uri):
    colors = _store()
    r = _record(colors, uri)
    colors.forget(r.uri)
    return {"label": f"Forgot the colour of {os.path.basename(_path(r.uri))}"}


def relocate(uri, path):
    if not isinstance(path, str) or not os.path.isabs(path):
        raise ValueError("Choose a folder.")
    colors = _store()
    r = _record(colors, uri)
    colors.relocate(r.uri, Gio.File.new_for_path(path).get_uri())
    return {"label": f"Found {os.path.basename(path)} again"}


def shortcut(uri, on):
    """On: a link to the folder in the Desktop folder, showing its colour. Off: only such a link, removed (the folder
    itself is never touched)."""
    colors = _store()
    r = _record(colors, uri)
    folder = _path(r.uri)
    if not os.path.isdir(folder):
        raise ValueError("That folder isn't there any more.")
    link = _shortcut(folder)
    name = os.path.basename(folder)
    if not on:
        if link:
            os.unlink(link)
        return {"label": f"Took {name} off the desktop"}
    if link:
        return {"label": f"{name} is on the desktop"}
    desktop = _desktop()
    os.makedirs(desktop, exist_ok=True)
    target = os.path.join(desktop, name)
    if os.path.lexists(target):
        raise ValueError(f"Something called {name} is already on the desktop.")
    os.symlink(folder, target)
    try:
        _set_icon(target, r.icon_uri)
    except GLib.Error:
        pass  # the link still opens the folder; GNOME shows it as a plain folder
    return {"label": f"Put {name} on the desktop"}


def repoint(old_dir, new_dir):
    """After Desktop Studio's data was copied to Simple Manager's folder: each folder still showing Desktop Studio's
    icon is pointed at the copy, and the copied records say so. A folder whose icon was changed since is left alone."""
    old, new = _store(old_dir), _store(new_dir)
    records = _records(new) if new.store_path.exists() else []
    moved, kept = 0, 0
    out = []
    for r in records:
        icon = Path(_path(r.icon_uri))
        if not _same_dir(icon.parent, old.icon_dir):
            out.append(r)
            continue
        copy = new.icon_dir / icon.name
        if not copy.is_file():
            raise ValueError(f"The copied icon {icon.name} is missing.")
        path = _path(r.uri)
        r2 = type(r)(r.uri, r.color, copy.as_uri(), r.previous_icon)
        if os.path.isdir(path):
            folder = Gio.File.new_for_path(path)
            if FolderColors._read_icon(folder) == r.icon_uri:
                FolderColors._write_icon(folder, r2.icon_uri)
                link = _shortcut(path)
                if link:
                    _set_icon(link, r2.icon_uri)
                moved += 1
            else:
                kept += 1
        out.append(r2)
    if records:
        new._save(out)
    return {"moved": moved, "kept": kept}
