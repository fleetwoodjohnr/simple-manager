"""The desktop's widgets for sm_py.py: which are on the desktop, their options and look, and saved arrangements.

Read and written where Desktop Studio keeps them (config.json, vendor/desktop_studio/config.py), so the Shell extension and
Desktop Studio's service see the change at once. Nothing is held here: every change loads the file, changes one thing
and writes it back, so positions the extension wrote while the page was open are kept. The options each widget type has
are the table below, and the page is drawn from it; a request names a widget and a key in that table.
"""
import copy
import json
import os
import re
from urllib.parse import urlsplit

from desktop_studio import config
from gi.repository import Gio, GLib

TOPICS = [[p["id"], p["label"]] for p in config.NEWS_TOPIC_PRESETS]
SYMBOL = re.compile(r"^[A-Z0-9.^=\-]{1,12}$")


def _f(scope, key, label, kind, default, about="", **extra):
    return {"scope": scope, "key": key, "label": label, "kind": kind, "default": default, "about": about, **extra}


# widget type -> its options. scope "widget" is this widget's own; "provider" is shared by every widget of the type.
# `factor`: stored in seconds, shown in minutes.
FIELDS = {
    "clock": [_f("widget", "twelve_hour", "12-hour clock", "bool", True), _f("widget", "show_seconds", "Show seconds", "bool", False)],
    "weather": [
        _f("provider", "place", "Place", "place", "", "Search for a town or city; the weather comes from Open-Meteo."),
        _f("provider", "units", "Units", "enum", "celsius", choices=[["celsius", "Celsius"], ["fahrenheit", "Fahrenheit"]]),
        _f("provider", "forecast_mode", "Forecast", "enum", "hourly", choices=[["hourly", "Hours ahead"], ["daily", "Days ahead"], ["both", "Hours and days"]]),
        _f("provider", "interval", "Update every", "int", 300, "Minutes between weather updates.", min=1, max=60, factor=60, unit="min"),
    ],
    "stocks": [
        _f("provider", "symbols", "Symbols", "words", ["AAPL", "MSFT", "GOOGL"], "Ticker symbols, separated by commas.", limit=20),
        _f("provider", "interval", "Update every", "int", 300, "", min=1, max=60, factor=60, unit="min"),
    ],
    "calendar": [
        _f("provider", "days_ahead", "Days to show", "int", 14, "", min=1, max=60, unit="days"),
        _f("provider", "max_events", "Most events to show", "int", 8, "", min=1, max=30),
    ],
    "news": [
        _f("provider", "topic_presets", "Topics", "checks", config.NEWS_TOPIC_IDS, "Headlines about none of these are left out.", choices=TOPICS),
        _f("provider", "topics", "Your own topics", "words", [], "Extra words to look for, separated by commas.", limit=30),
        _f("provider", "feeds", "News feeds", "lines", config.DEFAULT_NEWS_FEEDS, "One web address (https) per line.", limit=30),
        _f("provider", "interval", "Update every", "int", 900, "", min=5, max=240, factor=60, unit="min"),
        _f("provider", "max_items", "Most headlines kept", "int", 40, "", min=5, max=200),
    ],
    "system": [
        _f("provider", "disk_path", "Disk to monitor", "text", "/", "A folder on the disk, such as / or /home."),
        _f("widget", "show_thermals", "Show temperatures", "bool", False, "CPU, graphics and drive temperatures, coloured when they run hot."),
        _f("widget", "thermal_sensors", "Temperature sensors", "enum", "main", choices=[["main", "CPU, graphics and drive"], ["all", "Every sensor"]], requires="show_thermals"),
        _f("widget", "temperature_unit", "Temperature unit", "enum", "celsius", choices=[["celsius", "Celsius"], ["fahrenheit", "Fahrenheit"]], requires="show_thermals"),
        _f("widget", "show_network", "Show network details", "bool", False, "Connection name, Wi-Fi signal, VPN and live download and upload rates."),
        _f("widget", "show_ip", "Show IP address", "bool", True, requires="show_network"),
    ],
}
# a system card grows when a section is switched on, so nothing is cut off
SYSTEM_BASE_HEIGHT, SYSTEM_EXTRA = 190, {"show_thermals": 70, "show_network": 62}

# the look shared by every widget; "" for a colour means the adaptive default
STYLE = {
    "theme_mode": ("enum", [["system", "Follow GNOME"], ["light", "Light"], ["dark", "Dark"]]),
    "colorful_accents": ("bool", None),
    "opacity": ("float", (0.1, 1.0)),
    "corner_radius": ("int", (0, 40)),
    "blur_radius": ("int", (0, 64)),
    "font_scale": ("float", (0.7, 2.0)),
    "accent": ("color", None),
    "background": ("color", None),
    "text_color": ("color", None),
}
PRESET_STYLE = {"theme_mode": "system", "colorful_accents": True}


def _load():
    """The saved config. With none yet, the starting one, with ids that stay the same from one read to the next: reading
    changes nothing, and the first change writes the file."""
    cfg = config.load()
    if not os.path.exists(config.CONFIG_PATH):
        for i, w in enumerate(cfg.widgets, 1):
            w.id = f"{w.type}-{i}"
    return cfg


def _field(type_, key, scope):
    for f in FIELDS.get(type_, []):
        if (f["scope"], f["key"]) == (scope, key):
            return f
    raise ValueError("That is not an option of this widget.")


def _widget(cfg, widget_id):
    for w in cfg.widgets:
        if w.id == widget_id:
            return w
    raise ValueError("That widget is no longer on the desktop.")


def _read(cfg, widget, f):
    store = widget.options if f["scope"] == "widget" else cfg.provider_options(widget.type)
    value = store.get(f["key"], f["default"])
    if f["kind"] == "place":
        return {"place": value or "", "latitude": cfg.provider_options("weather").get("latitude"),
                "longitude": cfg.provider_options("weather").get("longitude")}
    if f.get("factor"):
        return max(f["min"], min(f["max"], round(int(value) / f["factor"])))
    return value


def monitors():
    """Connector names of the displays, from GNOME Shell's display service."""
    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        r = bus.call_sync("org.gnome.Mutter.DisplayConfig", "/org/gnome/Mutter/DisplayConfig", "org.gnome.Mutter.DisplayConfig",
                          "GetCurrentState", None, None, Gio.DBusCallFlags.NONE, 3000, None).unpack()
        return sorted({m[0][0] for m in r[1] if m[0] and m[0][0]})
    except GLib.Error:
        return []


# Desktop Studio's CLIVE card stays Desktop Studio's: Simple Manager neither offers it nor draws it
OFFERED = {t: s for t, s in config.WIDGET_TYPES.items() if t != "clive"}


def state():
    cfg = _load()
    shown = []
    for w in cfg.widgets:
        spec = config.WIDGET_TYPES[w.type]
        fields = [{k: v for k, v in f.items() if k not in ("default", "scope")} | {"scope": f["scope"], "value": _read(cfg, w, f)}
                  for f in FIELDS.get(w.type, [])]
        shown.append({"id": w.id, "type": w.type, "title": spec["title"], "enabled": w.enabled, "monitor": w.monitor,
                      "x": w.x, "y": w.y, "width": w.width, "height": w.height, "locked": w.locked, "fields": fields})
    style = dict(config.DEFAULT_STYLE) | {k: v for k, v in cfg.style.items() if k in STYLE}
    style["colorful_accents"] = cfg.style.get("colorful_accents", "accent" not in cfg.style)
    return {"widgets": shown, "types": [[t, s["title"]] for t, s in OFFERED.items()],
            "monitors": monitors(), "style": {k: style.get(k, "") for k in STYLE},
            "styleSpec": {k: {"kind": kind, "range": rng} for k, (kind, rng) in STYLE.items()},
            "layouts": [{"name": n, "shown": sum(1 for e in es if e.get("enabled", True))} for n, es in cfg.layouts.items()]}


def _words(value, f):
    if not isinstance(value, list) or len(value) > f["limit"] or not all(isinstance(v, str) for v in value):
        raise ValueError(f"{f['label']}: too many, or not text.")
    return [v.strip() for v in value if v.strip()]


def _check(f, value):
    kind = f["kind"]
    if kind == "bool":
        if not isinstance(value, bool):
            raise ValueError(f"{f['label']}: on or off.")
        return value
    if kind == "enum":
        if value not in [c[0] for c in f["choices"]]:
            raise ValueError(f"{f['label']}: not one of the choices.")
        return value
    if kind == "int":
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not f["min"] <= value <= f["max"]:
            raise ValueError(f"{f['label']}: a number from {f['min']} to {f['max']}.")
        return int(value) * f.get("factor", 1)
    if kind == "text":
        if not isinstance(value, str) or not value.strip() or len(value) > 255 or "\n" in value:
            raise ValueError(f"{f['label']}: enter a path.")
        return value.strip()
    if kind == "checks":
        if not isinstance(value, list) or not all(v in [c[0] for c in f["choices"]] for v in value):
            raise ValueError(f"{f['label']}: not one of the choices.")
        return list(dict.fromkeys(value))
    if kind == "lines":
        urls = _words(value, f)
        for u in urls:
            parts = urlsplit(u)
            if parts.scheme != "https" or not parts.hostname or len(u) > 500 or parts.username:
                raise ValueError(f"{f['label']}: only https addresses, such as https://example.com/feed.xml")
        return list(dict.fromkeys(urls))
    if kind == "words":
        words = _words(value, f)
        if f["key"] == "symbols":
            words = [w.upper() for w in words]
            if not all(SYMBOL.match(w) for w in words):
                raise ValueError("Symbols: letters, digits and . ^ = - only.")
        elif any(len(w) > 60 for w in words):
            raise ValueError(f"{f['label']}: each is a short word or phrase.")
        return list(dict.fromkeys(words))
    raise ValueError("That cannot be changed here.")


def _grow(w):
    if w.type == "system":
        needed = SYSTEM_BASE_HEIGHT + sum(extra for k, extra in SYSTEM_EXTRA.items() if w.options.get(k))
        w.height = max(w.height, needed)


def change(op, params):
    """One change to config.json. Returns {} (or {"label": ...} to name what changed in the activity log)."""
    cfg = _load()
    label = ""
    if op == "add":
        if params["type"] not in OFFERED:
            raise ValueError("That is not a kind of widget.")
        offset = 40 + 30 * len(cfg.widgets)
        cfg.widgets.append(config.Widget(type=params["type"], x=offset, y=offset))
        label = config.WIDGET_TYPES[params["type"]]["title"]
    elif op == "remove":
        w = _widget(cfg, params["id"])
        cfg.widgets = [x for x in cfg.widgets if x.id != w.id]
        label = config.WIDGET_TYPES[w.type]["title"]
    elif op == "enable":
        w = _widget(cfg, params["id"])
        if not isinstance(params["on"], bool):
            raise ValueError("On or off.")
        w.enabled = params["on"]
        label = config.WIDGET_TYPES[w.type]["title"]
    elif op == "geometry":
        # Reloaded above so unrelated settings and live extension edits survive.
        entries = params["changes"]
        if not isinstance(entries, list) or not 1 <= len(entries) <= 100:
            raise ValueError("Choose up to 100 widgets.")
        seen = set()
        keys = ("x", "y", "width", "height", "monitor")
        for entry in entries:
            w = _widget(cfg, entry["id"])
            if w.id in seen or entry["before"] != {key: getattr(w, key) for key in keys}:
                raise ValueError("The layout changed elsewhere. Review it again.")
            seen.add(w.id)
            rect = entry["after"]
            if not isinstance(rect, dict) or set(rect) != set(keys):
                raise ValueError("Invalid widget layout.")
            for key, minimum in zip(keys, (0, 0, 160, 90)):
                if type(rect[key]) is not int or not minimum <= rect[key] <= 65535:
                    raise ValueError("Invalid widget position or size.")
                setattr(w, key, rect[key])
            monitor = rect["monitor"]
            if monitor != w.monitor and monitor != 0 and monitor not in monitors():
                raise ValueError("That display is no longer connected.")
            w.monitor = monitor
        label = f"{len(entries)} widgets"
    elif op == "monitor":
        w = _widget(cfg, params["id"])
        value = params["value"]
        if value != 0 and value not in monitors():
            raise ValueError("That display is not connected.")
        w.monitor = value
        label = config.WIDGET_TYPES[w.type]["title"]
    elif op == "field":
        w = _widget(cfg, params["id"])
        f = _field(w.type, params["key"], params["scope"])
        if f["kind"] == "place":
            v = params["value"]
            if not isinstance(v, dict) or not isinstance(v.get("place"), str) or len(v["place"]) > 200:
                raise ValueError("Search for a place and choose one.")
            lat, lon = v.get("latitude"), v.get("longitude")
            if not all(isinstance(n, (int, float)) and not isinstance(n, bool) for n in (lat, lon)) or not (-90 <= lat <= 90 and -180 <= lon <= 180):
                raise ValueError("Search for a place and choose one.")
            cfg.providers.setdefault("weather", {}).update(place=v["place"], latitude=float(lat), longitude=float(lon))
        else:
            value = _check(f, params["value"])
            (w.options if f["scope"] == "widget" else cfg.providers.setdefault(w.type, {}))[f["key"]] = value
            _grow(w)
        label = f["label"]
    elif op == "style":
        key = params["key"]
        if key not in STYLE:
            raise ValueError("That is not a look setting.")
        kind, rng = STYLE[key]
        value = params["value"]
        if kind == "bool" and not isinstance(value, bool):
            raise ValueError("On or off.")
        if kind == "enum" and value not in [c[0] for c in rng]:
            raise ValueError("Not one of the choices.")
        if kind in ("int", "float") and (isinstance(value, bool) or not isinstance(value, (int, float)) or not rng[0] <= value <= rng[1]):
            raise ValueError(f"A number from {rng[0]} to {rng[1]}.")
        if kind == "color" and not (value == "" or (isinstance(value, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", value))):
            raise ValueError("A colour such as #3584e4, or empty for the default.")
        if value == "":
            cfg.style.pop(key, None)
        else:
            cfg.style[key] = int(value) if kind == "int" else float(value) if kind == "float" else value
        label = "the look of widgets"
    elif op == "duplicate":
        w = _widget(cfg, params["id"])
        if len(cfg.widgets) >= 60:
            raise ValueError("That's as many widgets as the desktop holds.")
        cfg.widgets.append(config.Widget(type=w.type, enabled=w.enabled, monitor=w.monitor, x=min(w.x + 30, 65535),
                                         y=min(w.y + 30, 65535), width=w.width, height=w.height, options=copy.deepcopy(w.options)))
        label = config.WIDGET_TYPES[w.type]["title"]
    elif op == "lock":
        w = _widget(cfg, params["id"])
        if not isinstance(params["on"], bool):
            raise ValueError("On or off.")
        w.locked = params["on"]
        label = config.WIDGET_TYPES[w.type]["title"]
    elif op == "order":
        # later in the list is drawn on top
        w = _widget(cfg, params["id"])
        if params["where"] not in ("front", "back"):
            raise ValueError("To the front or the back.")
        rest = [x for x in cfg.widgets if x.id != w.id]
        cfg.widgets = rest + [w] if params["where"] == "front" else [w] + rest
        label = config.WIDGET_TYPES[w.type]["title"]
    elif op == "import":
        return _import(cfg, params["text"])
    elif op == "layout-save":
        config.save_layout(cfg, str(params["name"]))
        label = str(params["name"]).strip()
    elif op == "layout-use":
        if not config.apply_layout(cfg, str(params["name"])):
            raise ValueError("There is no layout with that name.")
        label = str(params["name"])
    elif op == "layout-delete":
        config.delete_layout(cfg, str(params["name"]))
        label = str(params["name"])
    else:
        raise ValueError("That cannot be done here.")
    config.save(cfg)
    return {"label": label}


FORMAT = "simple-manager-widgets"


def export():
    """The widgets and their look as a file to share: positions, sizes and each widget's own options. Where you are
    (the weather's place) and other services' settings stay out."""
    cfg = _load()
    widgets = [{"type": w.type, "enabled": w.enabled, "x": w.x, "y": w.y, "width": w.width, "height": w.height,
                "options": {f["key"]: w.options[f["key"]] for f in FIELDS.get(w.type, []) if f["scope"] == "widget" and f["key"] in w.options}}
               for w in cfg.widgets]
    style = {k: v for k, v in cfg.style.items() if k in STYLE}
    return {"text": json.dumps({"format": FORMAT, "version": 1, "widgets": widgets, "style": style}, indent=2) + "\n"}


def _import(cfg, text):
    """Adds the widgets of a shared file. Each is one of the kinds offered here, with its place and size in range and only
    options this widget has, each checked like a change from the page; anything else is left out. Nothing runs."""
    if not isinstance(text, str) or len(text) > 256 * 1024:
        raise ValueError("That file is too large to be a widget file.")
    try:
        data = json.loads(text)
    except ValueError:
        raise ValueError("That isn't a widget file.") from None
    if not isinstance(data, dict) or data.get("format") != FORMAT or not isinstance(data.get("widgets"), list):
        raise ValueError("That isn't a widget file.")
    added, dropped = 0, []
    for i, item in enumerate(data["widgets"][:60]):
        if not isinstance(item, dict) or item.get("type") not in OFFERED:
            dropped.append(f"widget {i + 1}: not a kind offered here")
            continue
        geometry = {}
        for key, low in (("x", 0), ("y", 0), ("width", 160), ("height", 90)):
            v = item.get(key)
            geometry[key] = v if type(v) is int and low <= v <= 65535 else None
        if None in geometry.values():
            dropped.append(f"widget {i + 1}: its place or size is out of range")
            continue
        options = {}
        raw = item.get("options") if isinstance(item.get("options"), dict) else {}
        for key, value in raw.items():
            f = next((f for f in FIELDS.get(item["type"], []) if f["scope"] == "widget" and f["key"] == key), None)
            try:
                if f is None:
                    raise ValueError
                options[key] = _check(f, value)
            except (ValueError, TypeError, KeyError):
                dropped.append(f"widget {i + 1}: option {str(key)[:40]}")
        if len(cfg.widgets) >= 60:
            dropped.append(f"widget {i + 1}: the desktop holds no more")
            continue
        cfg.widgets.append(config.Widget(type=item["type"], enabled=item.get("enabled") is not False, options=options, **geometry))
        added += 1
    for key, value in (data.get("style") if isinstance(data.get("style"), dict) else {}).items():
        try:
            change_style = STYLE[key]
            kind, rng = change_style
            ok = (kind == "bool" and isinstance(value, bool)) or (kind == "enum" and value in [c[0] for c in rng]) or \
                 (kind in ("int", "float") and not isinstance(value, bool) and isinstance(value, (int, float)) and rng[0] <= value <= rng[1]) or \
                 (kind == "color" and isinstance(value, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", value))
            if not ok:
                raise ValueError
            cfg.style[key] = value
        except (KeyError, ValueError):
            dropped.append(f"look: {str(key)[:40]}")
    if not added and not data["widgets"] == []:
        raise ValueError("None of its widgets could be added: " + "; ".join(dropped[:5]))
    config.save(cfg)
    return {"label": f"{added} widget{'s' if added != 1 else ''}", "added": added, "dropped": dropped[:40]}


def edit_on_desktop():
    """Asks the extension to let widgets be dragged: the flag is written, and the extension clears it itself when the
    person finishes (as with Desktop Studio). Nothing running the desktop: it stays set until something does."""
    cfg = config.load()
    cfg.edit_layout = True
    config.save(cfg)
