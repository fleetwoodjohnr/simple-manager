"""looks.py and the app colors: readable for every color a person can pick."""
import os
import sys
import unittest

PY = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [PY, os.path.join(PY, "vendor")]

import looks  # noqa: E402
from desktop_studio.customize.backends import app_colors, contrast, mix  # noqa: E402

EXTREME = ["#ffffff", "#000000", "#ff0000", "#00ff00", "#0000ff", "#ffff00", "#808080", "#ffe5f1"]


class LooksTests(unittest.TestCase):
    def test_app_windows_are_readable_in_every_color(self):
        for color in [s["color"] for s in looks.SETS] + EXTREME:
            for accent in [s["accent"] for s in looks.SETS] + EXTREME:
                for dark, text in ((True, "#ffffff"), (False, mix(app_colors(color, accent, False)["--window-bg-color"], "#000006", 0.8))):
                    colors = app_colors(color, accent, dark)
                    for name, value in colors.items():
                        if "accent" not in name:
                            self.assertGreaterEqual(contrast(value, text), 7, (color, dark, name, value))
                    self.assertGreaterEqual(contrast(colors["--accent-bg-color"], colors["--accent-fg-color"]), 4.5, accent)

    def test_the_nearest_system_accent(self):
        for color, name in (("#2ce5ee", "teal"), ("#3584e4", "blue"), ("#7ee787", "green"), ("#ff8fb8", "pink"), ("#e62d42", "red"),
                            ("#dfe5ee", "slate"), ("#ff0004", "red"), ("#9141ac", "purple")):
            self.assertEqual(looks.system_accent(color), name, color)

    def test_colors_from_a_picture(self):
        dusk = looks.pick([(60, 40, 110)] * 3000 + [(240, 150, 130)] * 700 + [(20, 20, 25)] * 400)
        self.assertGreater(int(dusk["color"][5:], 16), int(dusk["color"][3:5], 16), "violet stays violet")
        self.assertGreater(int(dusk["accent"][1:3], 16), 200, "the sunset is the highlight")
        self.assertEqual(looks.pick([(90, 90, 90)] * 50), {"color": "#26282e", "accent": "#dfe5ee"})
        for pixels in ([(255, 0, 0)], [(0, 0, 0)] * 9 + [(0, 0, 255)], [(255, 255, 0)] * 5):
            got = looks.pick(pixels)
            self.assertGreaterEqual(contrast(got["accent"], got["color"]), 4.5)
            self.assertGreaterEqual(contrast("#ffffff", got["color"]), 4.5)

    def test_the_hills_in_another_color(self):
        with open(os.path.join(looks.ASSETS, "island-dark.svg"), encoding="utf-8") as handle:
            svg = handle.read()
        gray, blue = looks.recolor(svg, "#262626"), looks.recolor(svg, "#12304d")
        for match in looks.re.findall(r"#([0-9a-f]{6})\b", gray):
            self.assertEqual(len({match[:2], match[2:4], match[4:]}), 1)
        self.assertEqual(len(blue.splitlines()), len(svg.splitlines()))
        self.assertNotEqual(blue, svg)


if __name__ == "__main__":
    unittest.main()
