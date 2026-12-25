"""Desktop customization for sm_py.py: Desktop Studio's settings, presets and profiles (vendor/desktop_studio),
read and written where Desktop Studio keeps them, so both apps see the same desktop.

A preset or profile is applied as a preview: it goes back by itself unless kept in time. The timer and the old values
live here, so closing the page changes nothing, and quitting the app puts them back.
"""
import os
import re

from gi.repository import Gio, GLib

from desktop_studio.customize import BY_ID, SECTIONS, SETTINGS, Customizer, PreviewSession, Unavailable
from desktop_studio.customize.profiles import PROFILE_IDS, ProfileStore

import looks

PREVIEW_SECONDS = 20
# Window rules need their own editor; Desktop Studio still has it.
SHOWN = [s for s in SETTINGS if s.kind != "list" or s.items == "string"]

_objects = {}
_preview = {"profile": "", "timer": 0, "deadline": 0.0, "changed": []}


def _get():
    if not _objects:
        customizer = Customizer()
        _objects.update(customizer=customizer, store=ProfileStore(), session=PreviewSession(customizer))
    return _objects["customizer"], _objects["store"], _objects["session"]


# -- the modern look: the Island preset, the person's own colors, the wallpaper and the colors of app windows in one step

OLD_DESKTOP = "My desktop before"


def _before_path():
    return os.path.join(os.path.dirname(_get()[1].directory), "before-look.json")


def _read_before():
    """What the look changed, as it was: {"values": {id: value}, "active": profile id}, or None without a look."""
    from desktop_studio import config
    data = config.read_json(_before_path())
    return data if isinstance(data, dict) and isinstance(data.get("values"), dict) else None


def _look_state(customizer):
    values = customizer.values(["look.color", "look.accent", "look.app_windows", "top_bar.island", "dock.status"])
    return {"sets": looks.SETS, "on": values["top_bar.island"] is True and values["dock.status"] is True,
            "color": values["look.color"], "accent": values["look.accent"], "windows": values["look.app_windows"],
            "before": _read_before() is not None, "dock": customizer.available(BY_ID["dock.position"])}


def _look_values(customizer, store):
    """The look's settings that can be set here. How windows snap and tile is about working, not looks: that stays as it is."""
    return {k: v for k, v in store.target(store.get("preset-island"), customizer.default).items()
            if not k.startswith(("tiling.", "snap.")) and customizer.available(BY_ID[k])}


def top_up_look():
    """After an update: a look that is on gets the settings it has gained since, once, unless the person chose their own."""
    from desktop_studio import config
    customizer, store, session = _get()
    saved = _read_before()
    if session.active or saved is None or not _look_state(customizer)["on"]:
        return {"changed": []}
    new = {i: v for i, v in _look_values(customizer, store).items() if i not in saved["values"]}
    now = {i: customizer.get(i) for i in new}
    wanted = {i: v for i, v in new.items() if now[i] != v and now[i] == customizer.default(i)}
    if new:  # first, so that the way back always knows them
        config.write_json(_before_path(), {**saved, "values": {**now, **saved["values"]}})
    _applied, problems = customizer.set_many(wanted)
    customizer.gsettings.sync()
    if problems:
        raise ValueError(" ".join(_problems(problems)))
    return {"changed": sorted(wanted)}


def use_look(color, accent, wallpaper, windows):
    """Everything at once, and kept: there is no countdown, because the old desktop is saved first and can be put back."""
    from desktop_studio import config
    customizer, store, session = _get()
    _no_preview(session)
    for c in (color, accent):
        if not isinstance(c, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", c):
            raise ValueError("Choose a color first.")
    if not isinstance(wallpaper, bool) or not isinstance(windows, bool):
        raise ValueError("Invalid look.")
    color, accent = color.lower(), accent.lower()
    wanted = _look_values(customizer, store)
    wanted.update({"look.color": color, "look.accent": accent, "look.system_accent": looks.system_accent(accent), "look.app_windows": windows})
    if wallpaper:
        light, dark = looks.wallpapers(color, os.path.join(GLib.get_user_data_dir(), "backgrounds"))
        wanted.update({"wallpaper.light": light, "wallpaper.dark": dark, "wallpaper.options": "zoom", "wallpaper.slideshow": False})
    wanted = {i: v for i, v in wanted.items() if customizer.available(BY_ID[i])}
    saved = _read_before()
    now = {i: customizer.get(i) for i in wanted}
    if saved is None or not _look_state(customizer)["on"]:
        # The look isn't on: this is the desktop to come back to.
        old = next((p for p in store.all() if not p.builtin and p.name == OLD_DESKTOP), None)
        current = customizer.values(_available(customizer, PROFILE_IDS))
        store.save_values(old.id, current) if old else store.create(OLD_DESKTOP, current)
        before = {"values": now, "active": store.active()}
    else:
        # Other colors for a look that is on: what is saved stays, and only what it lacks is added.
        before = {**saved, "values": {**now, **saved["values"]}}
    config.write_json(_before_path(), before)
    try:
        _, problems = session.apply(wanted)
        customizer.gsettings.sync()
        for key, value in wanted.items():
            if customizer.get(key) != value:
                problems.setdefault(key, "It did not take effect.")
        if problems:
            raise ValueError(" ".join(_problems(problems)))
    except Exception as error:
        failed = revert()
        if failed:  # what is saved stays, for another try at putting it back
            raise ValueError(f"{error} Could not restore: {' '.join(failed)}") from error
        if saved is None:
            os.unlink(_before_path())
        else:
            config.write_json(_before_path(), saved)
        raise
    session.keep()
    store.set_active("")
    return {}


def undo_look():
    customizer, store, session = _get()
    _no_preview(session)
    saved = _read_before()
    if saved is None:
        raise ValueError("There is no old desktop to put back.")
    _applied, problems = customizer.set_many({i: v for i, v in saved["values"].items() if i in BY_ID and customizer.available(BY_ID[i])})
    customizer.gsettings.sync()
    if problems:
        raise ValueError(" ".join(_problems(problems)))
    active = saved.get("active")
    store.set_active(active if isinstance(active, str) else "")
    os.unlink(_before_path())
    return {}


def wallpaper_colors():
    """Two colors that suit the wallpaper in use, for the pickers."""
    customizer, _store, _session = _get()
    dark = Gio.Settings.new("org.gnome.desktop.interface").get_string("color-scheme") == "prefer-dark"
    uri = customizer.get("wallpaper.dark" if dark else "wallpaper.light")
    path = Gio.File.new_for_uri(uri).get_path() if uri.startswith("file://") else uri
    if not path or not os.path.isfile(path):
        raise ValueError("Your wallpaper isn't a picture on this computer.")
    return looks.from_picture(path)


def _available(customizer, ids):
    return [i for i in ids if customizer.available(BY_ID[i])]


def _problems(problems):
    return [f"{BY_ID[i].label}: {why}" if i in BY_ID else why for i, why in problems.items()]


def state():
    customizer, store, session = _get()
    problems = {s.id: customizer.problem(s) for s in SHOWN}
    values = customizer.values(_available(customizer, [s.id for s in SHOWN]))
    settings = [{
        "id": s.id, "section": s.section, "group": s.group, "label": s.label, "description": s.description,
        "defaultValue": customizer.default(s.id), "profile": s.profile,
        "kind": s.kind, "value": values.get(s.id, s.default), "min": s.minimum, "max": s.maximum, "step": s.step,
        "unit": s.unit, "choices": [list(c) for c in s.choices], "requires": s.requires, "problem": problems[s.id],
        "experimental": s.experimental,
    } for s in SHOWN]
    used = {s["section"] for s in settings}
    # In use is what the desktop matches now: the one last kept if it still does, else one that does (your own
    # first). Matching none, the one last kept, with how far the desktop has moved from it.
    current = customizer.values(_available(customizer, PROFILE_IDS))
    every = store.all()
    differences = {p.id: len(store.modified(p, current, customizer.default, expand=customizer.expand)) for p in every}
    kept = store.active()
    active = kept if differences.get(kept) == 0 else next(
        (p.id for p in sorted(every, key=lambda p: p.builtin) if differences[p.id] == 0), kept)
    profiles = []
    for p in every:
        profiles.append({"id": p.id, "name": p.name, "description": p.description, "builtin": p.builtin,
                         "active": p.id == active, "changed": differences[p.id] if p.id == active else 0,
                         "differences": differences[p.id],
                         "values": {k: v for k, v in store.target(p, customizer.default).items() if k in values and k != "rules.list"}})
    pending = None
    if session.active:
        pending = {"profile": _preview["profile"], "seconds": max(0, round(_preview["deadline"] - GLib.get_monotonic_time() / 1e6)),
                   "changed": _preview["changed"]}
    return {"sections": [{"id": i, "label": label} for i, label, _icon in SECTIONS if i in used],
            "settings": settings, "profiles": profiles, "pending": pending, "look": _look_state(customizer)}


def _no_preview(session):
    if session.active:
        raise ValueError("Keep or undo the preset you are trying first.")


def draft(changes, mode, name):
    """Review a bounded batch against fresh state before any backend writes."""
    from desktop_studio.customize.registry import validate
    customizer, store, session = _get()
    _no_preview(session)
    if mode not in ("apply", "try", "save") or not isinstance(changes, list) or not 1 <= len(changes) <= len(SHOWN):
        raise ValueError("Invalid desktop draft.")
    wanted = {}
    for entry in changes:
        if not isinstance(entry, dict) or not isinstance(entry.get("id"), str):
            raise ValueError("Invalid desktop option.")
        key = entry["id"]
        setting = customizer.setting(key)
        if key in wanted or setting not in SHOWN or customizer.problem(setting):
            raise ValueError(f"{setting.label} is unavailable or repeated.")
        if customizer.get(key) != entry["before"]:
            raise ValueError(f"{setting.label} changed elsewhere. Refresh and review the changes again.")
        wanted[key] = validate(setting, entry["value"])
        if wanted[key] != entry["value"]:
            raise ValueError(f"Check the value of {setting.label}.")
    expanded = customizer.expand(wanted)
    if any(expanded[k] != v for k, v in wanted.items()):
        raise ValueError("GNOME edge snapping conflicts with tiling or custom snapping.")
    if {"dock.position", "chrome.top_bar.position"} & wanted.keys() and customizer.available(BY_ID["dock.position"]):
        if expanded.get("dock.position", customizer.get("dock.position")).lower() == expanded.get(
                "chrome.top_bar.position", customizer.get("chrome.top_bar.position")).lower():
            raise ValueError("The dock and top bar need different edges.")
    if mode == "save":
        if not isinstance(name, str) or not name.strip() or len(name) > 60 or any(i not in PROFILE_IDS for i in wanted):
            raise ValueError("Choose a name and only settings supported by desktop profiles.")
        store.create(name, {**customizer.values(_available(customizer, PROFILE_IDS)), **wanted})
        return {}
    for key in expanded:
        if customizer.problem(BY_ID[key]):
            raise ValueError(f"{BY_ID[key].label} cannot be changed here.")
        customizer.get(key)  # refuse changes without a readable rollback value
    try:
        _, problems = session.apply(expanded)
        customizer.gsettings.sync()
        for key, value in expanded.items():
            if customizer.get(key) != value:
                problems.setdefault(key, "The saved value did not match the preview.")
        if problems:
            raise ValueError(" ".join(_problems(problems)))
    except Exception as error:
        failed = revert()
        if failed:
            raise ValueError(f"{error} Could not restore: {' '.join(failed)}") from error
        raise
    if mode == "try":
        _preview.update(profile="", deadline=GLib.get_monotonic_time() / 1e6 + PREVIEW_SECONDS,
                        timer=GLib.timeout_add_seconds(PREVIEW_SECONDS, _expired), changed=_changed(session))
    else:
        session.keep()
    return {}


def set_value(setting_id, value):
    customizer, _store, session = _get()
    _no_preview(session)
    customizer.set(setting_id, value)
    customizer.gsettings.sync()
    return {"label": BY_ID[setting_id].label}


def reset(section):
    customizer, _store, session = _get()
    _no_preview(session)
    _applied, problems = customizer.reset(_available(customizer, [s.id for s in SHOWN if s.section == section]))
    customizer.gsettings.sync()
    return {"label": next((label for i, label, _icon in SECTIONS if i == section), section), "problems": _problems(problems)}


def _changed(session):
    """What a preview changed, in words, for the banner that offers to keep it."""
    return [BY_ID[i].label for i in session.changed() if i in BY_ID and i != "snap.gnome_edge_before"]


def _stop_timer():
    if _preview["timer"]:
        GLib.source_remove(_preview["timer"])
    _preview["timer"] = 0


def revert():
    if "session" not in _objects:
        return []
    customizer, _store, session = _get()
    _stop_timer()
    problems = session.revert()
    customizer.gsettings.sync()
    return _problems(problems)


def _expired():
    _preview["timer"] = 0  # this source ends by returning False
    revert()
    return False


def preview(profile_id):
    customizer, store, session = _get()
    target = store.target(store.get(profile_id), customizer.default)
    wanted = {i: v for i, v in target.items() if customizer.available(BY_ID[i])}
    _applied, problems = session.apply(wanted)
    customizer.gsettings.sync()
    _stop_timer()
    _preview.update(profile=profile_id, deadline=GLib.get_monotonic_time() / 1e6 + PREVIEW_SECONDS,
                    timer=GLib.timeout_add_seconds(PREVIEW_SECONDS, _expired), changed=_changed(session))
    return {"seconds": PREVIEW_SECONDS, "problems": _problems(problems)}


def keep():
    _customizer, store, session = _get()
    if not session.active:
        raise ValueError("The preview had already been undone.")
    _stop_timer()
    session.keep()
    if _preview["profile"]:
        store.set_active(_preview["profile"])


def save_profile(name):
    customizer, store, session = _get()
    _no_preview(session)
    if not str(name).strip():
        raise ValueError("Give the profile a name.")
    profile = store.create(name, customizer.values(_available(customizer, PROFILE_IDS)))
    store.set_active(profile.id)


def delete_profile(profile_id):
    _customizer, store, session = _get()
    _no_preview(session)
    if store.get(profile_id).builtin:
        raise ValueError("Built-in presets cannot be deleted.")
    store.delete(profile_id)


def duplicate_profile(profile_id, name):
    customizer, store, session = _get()
    _no_preview(session)
    copy = store.duplicate(profile_id, str(name).strip() or None, customizer.default)
    return {"label": f"Copied {store.get(profile_id).name} as {copy.name}"}


def rename_profile(profile_id, name):
    _customizer, store, session = _get()
    _no_preview(session)
    if store.get(profile_id).builtin:
        raise ValueError("Built-in presets keep their names. Copy one to name your own.")
    if not str(name).strip():
        raise ValueError("Give the profile a name.")
    return {"label": f"Renamed a profile to {store.rename(profile_id, name).name}"}


def export_profile(profile_id, path):
    """Writes a profile to the file the person chose (main asked for it in the system's save dialog)."""
    customizer, store, _session = _get()
    if not (isinstance(path, str) and os.path.isabs(path) and path.endswith(".json")):
        raise ValueError("Choose a .json file to save it in.")
    store.export(profile_id, path, customizer.default)
    return {"label": f"Exported {store.get(profile_id).name}"}


def import_profile(text):
    """A profile file someone shared: only registry settings that desktop profiles may hold, each checked against its
    type and range, become a new profile. Nothing is applied: Try shows it first. Nothing in a file is ever run."""
    _customizer, store, session = _get()
    _no_preview(session)
    if not isinstance(text, str):
        raise ValueError("That file could not be read")
    report = store.import_text(text)
    return {"label": f"Imported {report.profile.name}", "id": report.profile.id, "name": report.profile.name,
            "dropped": report.dropped[:40], "clamped": report.clamped[:40], "machine": report.machine[:40]}


def prepare():
    """Writes desktop.json complete, so the Shell extension has every value (Desktop Studio does this on start)."""
    customizer, _store, _session = _get()
    customizer.desktop.normalize()


# -- keyboard shortcuts (vendor/desktop_studio/customize/shortcuts.py). Imported when first used. The page sends a
# schema and key, which must be one in the lists there, and an accelerator, which is checked again here.

CUSTOM_PATH = re.compile(r"^/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/custom\d{1,6}/$")
MAX_COMMAND = 500


def _shortcuts():
    if "shortcuts" not in _objects:
        from desktop_studio.customize import shortcuts

        _objects["shortcuts"] = (shortcuts, shortcuts.ShortcutStore())
    return _objects["shortcuts"]


def _listed(logic, schema, key):
    for _title, _about, items in logic.GROUPS:
        for shortcut in items:
            if (shortcut.schema, shortcut.key) == (schema, key):
                return shortcut
    raise ValueError("That is not a shortcut Simple Manager changes.")


def shortcuts_state():
    logic, store = _shortcuts()
    groups = []
    for title, about, items in logic.GROUPS:
        rows = [{"schema": s.schema, "key": s.key, "label": s.label, "keys": store.get(s), "isDefault": store.is_default(s)}
                for s in items if store.available(s)]
        if rows:
            groups.append({"title": title, "about": about, "items": rows})
    return {"groups": groups, "custom": store.custom(), "customAvailable": store._schema(logic.CUSTOM) is not None}


def _free(logic, store, accelerator, exclude, replace):
    """The names of what already uses this combination. Without `replace` that stops the change; with it they let go."""
    problem = logic.acceptable(accelerator)
    if problem:
        raise ValueError(problem)
    clashes = store.conflicts(accelerator, exclude=exclude)
    if clashes and replace:
        for clash in clashes:
            store.release(clash, accelerator)
    return [c["label"] for c in clashes]


def set_shortcut(schema, key, accelerator, replace=False):
    logic, store = _shortcuts()
    shortcut = _listed(logic, schema, key)
    clashes = _free(logic, store, accelerator, (schema, key), replace) if accelerator else []
    if clashes and not replace:
        return {"label": shortcut.label, "applied": False, "clashes": clashes}
    store.set(shortcut, [accelerator] if accelerator else [])
    return {"label": shortcut.label, "applied": True, "clashes": []}


def reset_shortcut(schema, key):
    logic, store = _shortcuts()
    shortcut = _listed(logic, schema, key)
    store.reset(shortcut)
    return {"label": shortcut.label}


def save_command(name, command, binding, path=None, replace=False):
    logic, store = _shortcuts()
    if path is not None and (not CUSTOM_PATH.match(path) or path not in [c["path"] for c in store.custom()]):
        raise ValueError("That command is not one of your shortcuts.")
    if "\n" in command or "\n" in name or len(command) > MAX_COMMAND or len(name) > 80:
        raise ValueError("The name or command is too long, or runs over more than one line.")
    clashes = _free(logic, store, binding, (logic.CUSTOM, path), replace) if binding else []
    if clashes and not replace:
        return {"label": name, "applied": False, "clashes": clashes}
    store.save_custom(name, command, binding, path)
    return {"label": name, "applied": True, "clashes": []}


def remove_command(path):
    logic, store = _shortcuts()
    entry = next((c for c in store.custom() if c["path"] == path), None)
    if entry is None or not CUSTOM_PATH.match(path):
        raise ValueError("That command is not one of your shortcuts.")
    store.remove_custom(path)
    return {"label": entry["name"] or "a command"}


# -- window rules: which windows a rule matches and what it does to them (vendor/.../rules.py checks every rule; the
# list is saved as the "rules.list" setting, which the Shell extension reads from desktop.json)


def rules_state():
    from desktop_studio.customize import rules as logic

    customizer, _store, _session = _get()
    try:
        saved = logic.validate_rules(customizer.values(["rules.list"]).get("rules.list", []))
    except ValueError:
        saved = []
    apps = sorted(({"id": a.get_id() or "", "name": a.get_name() or ""} for a in Gio.AppInfo.get_all() if a.should_show() and a.get_id()),
                  key=lambda a: a["name"].casefold())
    return {"rules": [{**r, "summary": logic.describe(r)} for r in saved], "apps": apps, "max": logic.MAX_RULES}


def save_rules(rules):
    customizer, _store, session = _get()
    _no_preview(session)
    customizer.set("rules.list", rules)  # checked rule by rule; a bad one stops the whole save
    customizer.gsettings.sync()
    return {}
