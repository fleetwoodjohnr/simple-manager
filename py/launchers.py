"""Desktop icons for sm_py.py: an installed app, or a program the person chose, put on the desktop as a launcher that
Desktop Icons NG shows, and taken off again (to the Trash). The launcher is written by Desktop Studio's desktop_entry.py
(vendored, unchanged). Nothing here runs a program, and nothing outside the Desktop folder is written or removed.
"""
import os
import re
import stat

from gi.repository import Gio, GLib
from desktop_studio.backend import desktop_entry as entry

MAX_ICON = 256 * 1024
PICTURES = (".png", ".svg", ".jpg", ".jpeg", ".xpm")
# The program is always quoted on the Exec line; inside quotes these would still need escaping (the desktop entry spec),
# and % starts a field code
UNSAFE_PATH = re.compile(r'[\x00-\x1f\x7f"`$\\%]')
SIZES = ("48x48", "64x64", "scalable", "128x128", "256x256", "32x32", "512x512")


def _icon_roots():
    data = [GLib.get_user_data_dir(), *GLib.get_system_data_dirs(), "/var/lib/flatpak/exports/share",
            os.path.join(GLib.get_user_data_dir(), "flatpak/exports/share")]
    return [os.path.join(d, "icons") for d in dict.fromkeys(data)]


def icon_file(icon):
    """A picture file for an icon name (hicolor, then pixmaps) or path, small enough to show; None otherwise."""
    if not icon:
        return None
    candidates = []
    if os.path.isabs(icon):
        candidates.append(icon)
    elif "/" not in icon:
        for root in _icon_roots():
            for size in SIZES:
                for ext in (".png", ".svg"):
                    candidates.append(os.path.join(root, "hicolor", size, "apps", icon + ext))
        candidates += [os.path.join("/usr/share/pixmaps", icon + ext) for ext in (".png", ".svg", ".xpm")]
    for path in candidates:
        try:
            st = os.stat(path)
        except OSError:
            continue
        if stat.S_ISREG(st.st_mode) and st.st_size <= MAX_ICON and path.lower().endswith((".png", ".svg")):
            return path
    return None


def _icon_of(info):
    icon = info.get_icon()
    if isinstance(icon, Gio.ThemedIcon):
        names = icon.get_names()
        return next((p for p in map(icon_file, names) if p), None)
    if isinstance(icon, Gio.FileIcon):
        return icon_file(icon.get_file().get_path() or "")
    return None


def _desktop():
    return entry.desktop_dir()


def _trusted(path):
    try:
        info = Gio.File.new_for_path(path).query_info("metadata::trusted", Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, None)
        return info.get_attribute_as_string("metadata::trusted") == "true"
    except GLib.Error:
        return False


def state():
    """The apps that can be put on the desktop, and the launchers already there."""
    apps = []
    for info in Gio.AppInfo.get_all():
        if not isinstance(info, Gio.DesktopAppInfo) or not info.should_show() or not info.get_filename():
            continue
        apps.append({"id": info.get_id(), "name": info.get_display_name()[:120], "about": (info.get_description() or "")[:200],
                     "icon": _icon_of(info)})
    apps.sort(key=lambda a: a["name"].casefold())
    icons = []
    desk = _desktop()
    try:
        entries = sorted(os.scandir(desk), key=lambda e: e.name.casefold())
    except OSError:
        entries = []
    for e in entries:
        if not e.name.endswith(".desktop") or not e.is_file(follow_symlinks=False):
            continue
        kf = entry.load_keyfile(e.path)
        if kf is None:
            continue
        name = entry.get_string(kf, "Name") or e.name[:-8]
        icons.append({"file": e.name, "name": name[:120], "icon": icon_file(entry.get_string(kf, "Icon")),
                      "trusted": _trusted(e.path)})
    return {"desktop": desk, "apps": apps[:1000], "icons": icons[:500]}


def _outcome(name, trusted):
    hint = "" if trusted else f" It may ask before it opens the first time: {entry.TRUST_HINT}"
    return {"label": f"Added {name} to the desktop.{hint}", "trusted": trusted}


def add_app(app_id):
    if not isinstance(app_id, str) or not app_id.endswith(".desktop") or "/" in app_id or len(app_id) > 255:
        raise ValueError("That isn't an installed app.")
    try:
        info = Gio.DesktopAppInfo.new(app_id)
    except TypeError:
        info = None
    if info is None or not info.should_show() or not info.get_filename():
        raise ValueError("That app isn't installed any more.")
    dest = os.path.join(_desktop(), os.path.basename(info.get_filename()))
    if os.path.lexists(dest):
        raise ValueError(f"{info.get_display_name()} is already on the desktop.")
    os.makedirs(_desktop(), exist_ok=True)
    _path, trusted = entry.copy_to_desktop(info.get_filename(), dest_dir=_desktop())
    return _outcome(info.get_display_name(), trusted)


def add_launcher(name, program, icon, terminal):
    """A launcher for a program, script or AppImage the person chose in the system's file dialog. It must already be a
    file they can run: this never changes its permissions."""
    name = name.strip() if isinstance(name, str) else ""
    if not name or len(name) > 80 or re.search(r"[\x00-\x1f\x7f]", name):
        raise ValueError("Give the icon a name (up to 80 characters).")
    if not isinstance(program, str) or not os.path.isabs(program) or len(program) > 1024:
        raise ValueError("Choose the program the icon opens.")
    if UNSAFE_PATH.search(program):
        raise ValueError("The program's name or folder has characters a launcher can't hold safely: \\, \", `, $ or %."
                         " Rename it or move it to a plain folder, then try again.")
    try:
        st = os.stat(program)
    except OSError:
        raise ValueError(f"{program} isn't there any more.") from None
    if not stat.S_ISREG(st.st_mode):
        raise ValueError("Choose a program file, not a folder.")
    if not os.access(program, os.X_OK):
        raise ValueError(f"{os.path.basename(program)} isn't marked as a program you can run. In Files, open its Properties"
                         " and turn on “Executable as Program”, then try again.")
    if icon:
        if not isinstance(icon, str) or not os.path.isabs(icon) or not icon.lower().endswith(PICTURES) or UNSAFE_PATH.search(icon):
            raise ValueError("Choose a PNG, SVG, JPEG or XPM picture for the icon.")
        try:
            if not stat.S_ISREG(os.stat(icon).st_mode):
                raise OSError
        except OSError:
            raise ValueError("That picture isn't there any more.") from None
    if not isinstance(terminal, bool):
        raise ValueError("Say whether it opens in a terminal.")
    spec = entry.LauncherSpec(name=name, exec_line=f'"{program}"', icon=icon or "application-x-executable",
                              terminal=terminal)
    os.makedirs(_desktop(), exist_ok=True)
    trusted = entry.write_entry(entry.build_keyfile(spec), entry.unique_path(_desktop(), spec.filename()))
    return _outcome(name, trusted)


def remove(file):
    """Only a launcher directly in the Desktop folder, and it goes to the Trash."""
    if not isinstance(file, str) or "/" in file or file.startswith(".") or not file.endswith(".desktop"):
        raise ValueError("That isn't an icon on the desktop.")
    path = os.path.join(_desktop(), file)
    try:
        st = os.lstat(path)
    except OSError:
        raise ValueError("It isn't on the desktop any more.") from None
    if not stat.S_ISREG(st.st_mode):
        raise ValueError("That isn't an icon on the desktop.")
    kf = entry.load_keyfile(path)
    name = entry.get_string(kf, "Name") if kf else file
    Gio.File.new_for_path(path).trash(None)
    return {"label": f"Moved {name} from the desktop to the Trash"}


# -- how desktop icons look: their size and icon theme (GNOME's own settings, as Desktop Icons NG and GNOME read them)
# and the glass behind them (a stylesheet scoped to Desktop Icons NG's window, desktop_icons.py from Desktop Studio).

STYLE = {
    "material": lambda v: v in ("system", "solid", "frosted", "liquid"),
    "artwork": lambda v: v in ("original", "monochrome"),
    "foreground_mode": lambda v: v in ("auto", "custom"),
    "tint": lambda v: isinstance(v, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", v) is not None,
    "foreground": lambda v: isinstance(v, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", v) is not None,
    "opacity": lambda v: isinstance(v, (int, float)) and not isinstance(v, bool) and 0.05 <= v <= 1,
}


def style_state():
    from desktop_studio import config
    from desktop_studio.backend.desktop_icons import ICON_SIZES, DesktopIcons
    from desktop_studio.customize import Customizer

    icons = DesktopIcons.find()
    # Simple Manager's GNOME extension sets the spacing, in its desktop parts (their switch: simple-manager-shell/desktop).
    spaced = icons.ding_available and os.path.exists(os.path.join(GLib.get_user_config_dir(), "simple-manager-shell", "desktop"))
    return {"style": config.load().desktop_icon_options(), "size": icons.icon_size() if icons.ding_available else None,
            "spacing": Customizer().get("desktop.icon_spacing") if spaced else None,
            "sizes": list(ICON_SIZES), "theme": icons.icon_theme(), "defaultTheme": icons.default_icon_theme(),
            "themes": [{"id": t.identifier, "name": t.name[:80]} for t in icons.themes()][:300]}


def style_set(changes):
    """Each change checked first; nothing is written if one is wrong. Desktop Icons NG is reloaded only when its
    stylesheet changed (it reads it when it starts); size and theme apply at once."""
    from desktop_studio import config
    from desktop_studio.backend.desktop_icons import ICON_SIZES, DesktopIcons, restart_ding, sync_stylesheet
    from desktop_studio.customize import BY_ID, Customizer

    if not isinstance(changes, dict) or not changes:
        raise ValueError("Nothing to change.")
    icons = DesktopIcons.find()
    for key, value in changes.items():
        if key == "size":
            if value not in ICON_SIZES or not icons.ding_available:
                raise ValueError("That icon size can't be used here.")
        elif key == "spacing":
            if value not in dict(BY_ID["desktop.icon_spacing"].choices):
                raise ValueError("That spacing can't be used here.")
        elif key == "theme":
            if value != "" and value not in [t.identifier for t in icons.themes()]:
                raise ValueError("That icon theme isn't installed.")
        elif key not in STYLE or not STYLE[key](value):
            raise ValueError("That isn't a desktop icon style.")
    if "size" in changes:
        icons.set_icon_size(changes["size"])
    if "spacing" in changes:
        Customizer().set("desktop.icon_spacing", changes["spacing"])
    if "theme" in changes:
        icons.set_icon_theme(changes["theme"] or None)
    style = {k: v for k, v in changes.items() if k in STYLE}
    if style:
        cfg = config.load()
        cfg.desktop_icons = {**(cfg.desktop_icons if isinstance(cfg.desktop_icons, dict) else {}), **style}
        config.save(cfg)
        if sync_stylesheet(cfg.desktop_icon_options()) and not restart_ding():
            return {"problems": ["Desktop Icons NG couldn’t be restarted: the new look shows after you log in again."]}
    return {"problems": []}
