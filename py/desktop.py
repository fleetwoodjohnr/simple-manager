"""Desktop customization for sm_py.py: Desktop Studio's settings, presets and profiles (vendor/desktop_studio),
read and written where Desktop Studio keeps them, so both apps see the same desktop.

A preset or profile is applied as a preview: it goes back by itself unless kept in time. The timer and the old values
live here, so closing the page changes nothing, and quitting the app puts them back.
"""
from gi.repository import GLib

from desktop_studio.customize import BY_ID, SECTIONS, SETTINGS, Customizer, PreviewSession, Unavailable
from desktop_studio.customize.profiles import PROFILE_IDS, ProfileStore

PREVIEW_SECONDS = 20
# Window rules need their own editor; Desktop Studio still has it.
SHOWN = [s for s in SETTINGS if s.kind != "list" or s.items == "string"]

_objects = {}
_preview = {"profile": "", "timer": 0, "deadline": 0.0}


def _get():
    if not _objects:
        customizer = Customizer()
        _objects.update(customizer=customizer, store=ProfileStore(), session=PreviewSession(customizer))
    return _objects["customizer"], _objects["store"], _objects["session"]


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
        "kind": s.kind, "value": values.get(s.id, s.default), "min": s.minimum, "max": s.maximum, "step": s.step,
        "unit": s.unit, "choices": [list(c) for c in s.choices], "requires": s.requires, "problem": problems[s.id],
        "experimental": s.experimental,
    } for s in SHOWN]
    used = {s["section"] for s in settings}
    active = store.active()
    profiles = []
    for p in store.all():
        changed = 0
        if p.id == active:
            current = customizer.values(_available(customizer, PROFILE_IDS))
            changed = len(store.modified(p, current, customizer.default, expand=customizer.expand))
        profiles.append({"id": p.id, "name": p.name, "description": p.description, "builtin": p.builtin,
                         "active": p.id == active, "changed": changed})
    pending = None
    if session.active:
        pending = {"profile": _preview["profile"], "seconds": max(0, round(_preview["deadline"] - GLib.get_monotonic_time() / 1e6))}
    return {"sections": [{"id": i, "label": label} for i, label, _icon in SECTIONS if i in used],
            "settings": settings, "profiles": profiles, "pending": pending}


def _no_preview(session):
    if session.active:
        raise ValueError("Keep or undo the preset you are trying first.")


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
                    timer=GLib.timeout_add_seconds(PREVIEW_SECONDS, _expired))
    return {"seconds": PREVIEW_SECONDS, "problems": _problems(problems)}


def keep():
    _customizer, store, session = _get()
    if not session.active:
        raise ValueError("The preview had already been undone.")
    _stop_timer()
    session.keep()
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


def prepare():
    """Writes desktop.json complete, so the Shell extension has every value (Desktop Studio does this on start)."""
    customizer, _store, _session = _get()
    customizer.desktop.normalize()
