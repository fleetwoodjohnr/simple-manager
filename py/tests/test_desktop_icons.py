"""How desktop icons look (launchers.style_*, vendor desktop_icons.py): in a throwaway home, with GSettings kept in a
file there and no session bus, so your desktop and Desktop Icons NG are never read or changed."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SIDECAR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "sm_py.py")


class StylesheetTests(unittest.TestCase):
    def setUp(self):
        from desktop_studio import config
        from desktop_studio.backend import desktop_icons

        self.config, self.icons = config, desktop_icons
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.gtk_css = Path(directory.name) / "gtk-4.0" / "gtk.css"
        self.generated = Path(directory.name) / "simple-manager-desktop" / "desktop-icons.css"
        for name, value in (("GTK_CSS_PATH", self.gtk_css), ("GENERATED_CSS_PATH", self.generated)):
            patcher = patch.object(desktop_icons, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def options(self, **style):
        return self.config.Config(desktop_icons=style).desktop_icon_options()

    def test_each_material_is_scoped_to_the_desktop_window(self):
        for material, mark in (("solid", "box-shadow: 0 3px"), ("frosted", "to bottom right"), ("liquid", "145deg")):
            css = self.icons.render_stylesheet(self.options(material=material, tint="#336699"))
            self.assertIn(mark, css)
            self.assertIn("51,102,153", css)
            self.assertTrue(all(line.startswith(("window.desktopwindow", " ", "}", "/*", "\n")) or not line
                                for line in css.splitlines()), css)
        self.assertIn("grayscale(1)", self.icons.render_stylesheet(self.options(artwork="monochrome")))

    def test_the_block_keeps_your_own_css_is_replaced_not_doubled_and_goes_on_reset(self):
        self.gtk_css.parent.mkdir(parents=True)
        mine = "button { color: rebeccapurple; }\n"
        self.gtk_css.write_text(mine)
        self.assertTrue(self.icons.sync_stylesheet(self.options(material="frosted")))
        self.assertFalse(self.icons.sync_stylesheet(self.options(material="frosted")))
        self.assertTrue(self.icons.sync_stylesheet(self.options(material="liquid", tint="#ff3366")))
        installed = self.gtk_css.read_text()
        self.assertEqual(installed.count(self.icons.START_MARKER), 1)
        self.assertIn(mine, installed)
        self.assertIn(self.generated.as_uri(), installed)
        self.assertIn("255,51,102", self.generated.read_text())
        self.assertTrue(self.icons.sync_stylesheet(self.options()))  # System and Original: nothing to draw
        self.assertEqual(self.gtk_css.read_text(), mine)
        self.assertFalse(self.generated.exists())


class SidecarTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = directory.name
        # no session bus: restarting Desktop Icons NG fails here instead of reaching a real desktop
        env = {"HOME": self.home, "XDG_CONFIG_HOME": self.home + "/config", "XDG_DATA_HOME": self.home + "/data",
               "PATH": "/usr/bin", "GSETTINGS_BACKEND": "keyfile", "DBUS_SESSION_BUS_ADDRESS": "unix:path=/nonexistent"}
        os.makedirs(self.home + "/config/simple-manager-desktop")
        self.process = subprocess.Popen([sys.executable, "-I", "-B", SIDECAR], env=env, stdin=subprocess.PIPE,
                                        stdout=subprocess.PIPE, text=True)

        def end():
            self.process.kill()
            self.process.wait()
            self.process.stdin.close()
            self.process.stdout.close()
        self.addCleanup(end)

    def ask(self, method, **params):
        self.process.stdin.write(json.dumps({"id": 1, "method": "icons." + method, "params": params}) + "\n")
        self.process.stdin.flush()
        return json.loads(self.process.stdout.readline())

    def test_a_style_is_saved_drawn_and_read_back(self):
        state = self.ask("style_state")["result"]
        self.assertEqual(state["style"]["material"], "system")
        self.assertIsNone(state["size"])  # no Desktop Icons NG in this home
        changed = self.ask("style_set", changes={"material": "liquid", "tint": "#f9f06b", "opacity": 0.4})
        self.assertIn("log in again", changed["result"]["problems"][0])  # no session bus here to restart it on
        self.assertEqual(self.ask("style_state")["result"]["style"]["material"], "liquid")
        with open(self.home + "/config/simple-manager-desktop/config.json") as handle:
            self.assertEqual(json.load(handle)["desktop_icons"], {"material": "liquid", "tint": "#f9f06b", "opacity": 0.4})
        self.assertIn("249,240,107", Path(self.home + "/config/simple-manager-desktop/desktop-icons.css").read_text())
        self.assertIn("simple-manager-desktop/desktop-icons.css", Path(self.home + "/config/gtk-4.0/gtk.css").read_text())

    def test_the_spacing_is_saved_for_the_extension(self):
        self.assertIsNone(self.ask("style_state")["result"]["spacing"])  # no Desktop Icons NG, no desktop parts
        self.assertEqual(self.ask("style_set", changes={"spacing": "much-closer"})["result"]["problems"], [])
        with open(self.home + "/config/simple-manager-desktop/desktop.json") as handle:
            self.assertEqual(json.load(handle)["desktop"]["icon_spacing"], "much-closer")
        self.assertEqual(self.ask("style_set", changes={"spacing": "none"})["error"]["code"], "refused")

    def test_refusals_change_nothing(self):
        for changes in ({"material": "glass"}, {"tint": "red"}, {"opacity": 2}, {"opacity": True}, {"theme": "Nope"},
                        {"size": "large"}, {"material": "solid", "artwork": "sepia"}, {"command": "rm"}, {}):
            self.assertEqual(self.ask("style_set", changes=changes)["error"]["code"], "refused", changes)
        self.assertFalse(os.path.exists(self.home + "/config/simple-manager-desktop/config.json"))
        self.assertFalse(os.path.exists(self.home + "/config/gtk-4.0/gtk.css"))


if __name__ == "__main__":
    unittest.main()
