"""The colors of the modern look: ready-made sets, colors taken from a picture, and the hills wallpaper in any color."""
import colorsys
import os
import re

from desktop_studio.customize.backends import _atomic_text, contrast, mix
from desktop_studio.customize.registry import GNOME_ACCENTS

SETS = [
    {"id": "dusk", "name": "Dusk", "color": "#2a2344", "accent": "#2ce5ee"},
    {"id": "ocean", "name": "Ocean", "color": "#12304d", "accent": "#5cc8ff"},
    {"id": "forest", "name": "Forest", "color": "#17372b", "accent": "#7ee787"},
    {"id": "rose", "name": "Rose", "color": "#45203a", "accent": "#ff8fb8"},
    {"id": "graphite", "name": "Graphite", "color": "#26282e", "accent": "#dfe5ee"},
]
ASSETS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "vendor", "desktop_studio", "assets")


def _hsv(color):
    return colorsys.rgb_to_hsv(*(int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)))


def _hex(h, s, v):
    return "#" + "".join(f"{round(c * 255):02x}" for c in colorsys.hsv_to_rgb(h % 1, min(1, max(0, s)), min(1, max(0, v))))


def _apart(a, b):
    """How far two hues are apart, -0.5 to 0.5."""
    return (a - b + 0.5) % 1 - 0.5


def system_accent(accent):
    """The nearest of the nine accent colors GNOME lets apps have."""
    h, s, _v = _hsv(accent)
    if s < 0.2:
        return "slate"
    return min((n for n in GNOME_ACCENTS if n != "slate"), key=lambda n: abs(_apart(_hsv(GNOME_ACCENTS[n])[0], h)))


def recolor(svg, color):
    """The hills, drawn in violet, in another color: its hue in the middle, theirs closer around it."""
    base, (hue, saturation, _v) = _hsv(SETS[0]["color"]), _hsv(color)
    strength = min(0.9, saturation / base[1])

    def one(match):
        h, s, v = _hsv(match[0])
        return _hex(hue + _apart(h, base[0]) * 0.45, s * strength, v)
    return re.sub(r"#[0-9a-fA-F]{6}\b", one, svg)


def wallpapers(color, folder):
    """Writes the hills in `color` for the light and the dark style; returns their addresses."""
    from pathlib import Path
    uris = []
    own = color == SETS[0]["color"]
    for style in ("light", "dark"):
        with open(os.path.join(ASSETS, f"island-{style}.svg"), encoding="utf-8") as f:
            svg = f.read()
        path = Path(folder, f"simple-manager-hills-{'dusk' if own else color[1:]}-{style}.svg")
        path.parent.mkdir(parents=True, exist_ok=True)
        _atomic_text(path, svg if own else recolor(svg, color))
        uris.append(path.as_uri())
    return uris


def pick(pixels):
    """A glass color and a highlight for a picture, from its (r, g, b) pixels."""
    bins = {}
    for r, g, b in pixels:
        h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
        entry = bins.setdefault(int(h * 24) % 24, [0.0, 0.0, 0.0, 0.0])
        weight = s * v  # gray and black have no color of their own
        for i, x in enumerate((weight, h * weight, s * weight, 1)):
            entry[i] += x
    total = sum(b[3] for b in bins.values())
    vivid = {k: b for k, b in bins.items() if b[0] / total > 0.004}
    if not vivid:
        return {"color": SETS[-1]["color"], "accent": SETS[-1]["accent"]}
    main = max(vivid.values(), key=lambda b: b[0])
    hue, strength = main[1] / main[0], main[2] / main[0]
    # The highlight is the strongest color far enough from the glass, or else the glass's own, bright.
    others = [b for b in vivid.values() if abs(_apart(b[1] / b[0], hue)) > 0.09]
    other = max(others, key=lambda b: b[0], default=main)
    color = _hex(hue, min(0.62, max(0.25, strength)), 0.27)
    accent = _hex(other[1] / other[0], min(0.8, max(0.35, other[2] / other[0])), 0.95)
    while contrast(accent, color) < 4.5:
        accent = mix(accent, "#ffffff", 0.1)
    return {"color": color, "accent": accent}


def from_picture(path):
    import gi
    gi.require_version("GdkPixbuf", "2.0")
    from gi.repository import GdkPixbuf, GLib
    try:
        p = GdkPixbuf.Pixbuf.new_from_file_at_scale(path, 64, 64, True)
    except GLib.Error:
        raise ValueError("The colors of your wallpaper could not be read.") from None
    data, n, row = p.get_pixels(), p.get_n_channels(), p.get_rowstride()
    return pick([tuple(data[y * row + x * n:y * row + x * n + 3]) for y in range(p.get_height()) for x in range(p.get_width())])
