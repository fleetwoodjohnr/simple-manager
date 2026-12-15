"""desktop.py through the sidecar, in a throwaway home with GSettings kept in a file there: your desktop is not read
or changed."""
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import unittest

SIDECAR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "sm_py.py")


def catches_sigterm():
    from gi.repository import GLib

    try:
        import gi

        gi.require_version("GLibUnix", "2.0")
        from gi.repository import GLibUnix
    except (ImportError, ValueError):
        GLibUnix = None
    return hasattr(GLibUnix, "signal_add") or hasattr(GLib, "unix_signal_add")


class DesktopTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = directory.name
        # Simple Manager's extension as installed, for the schema its keyboard shortcuts live in
        schemas = self.home + "/data/gnome-shell/extensions/simple-manager@fleetwoodjohnr.github.io/schemas"
        os.makedirs(schemas)
        shutil.copy(os.path.join(os.path.dirname(SIDECAR), "..", "packaging", "gnome-extension", "schemas", "gschemas.compiled"), schemas)
        self.env = {"HOME": self.home, "XDG_CONFIG_HOME": self.home + "/config", "XDG_DATA_HOME": self.home + "/data",
                    "PATH": "/usr/bin", "GSETTINGS_BACKEND": "keyfile", "XDG_CURRENT_DESKTOP": "GNOME"}
        self.process = self.start()

    def start(self):
        process = subprocess.Popen([sys.executable, "-I", "-B", SIDECAR], env=self.env, stdin=subprocess.PIPE,
                                   stdout=subprocess.PIPE, text=True)

        def end():
            process.kill()
            process.wait()
            for pipe in (process.stdin, process.stdout):
                if pipe and not pipe.closed:
                    pipe.close()

        self.addCleanup(end)
        return process

    def ask(self, method, **params):
        self.process.stdin.write(json.dumps({"id": 1, "method": "desktop." + method, "params": params}) + "\n")
        self.process.stdin.flush()
        return json.loads(self.process.stdout.readline())

    def value(self, setting_id):
        return next(s["value"] for s in self.ask("state")["result"]["settings"] if s["id"] == setting_id)

    def stored(self):
        with open(self.home + "/config/desktop-studio/desktop.json") as handle:
            return json.load(handle)

    def test_a_setting_is_written_where_desktop_studio_reads_it(self):
        self.assertNotIn("error", self.ask("set", id="windows.corner_radius", value=12))
        self.assertEqual(self.stored()["windows"]["corner_radius"], 12)
        self.assertEqual(self.value("windows.corner_radius"), 12)

    def test_refusals(self):
        self.assertEqual(self.ask("set", id="nope", value=1)["error"]["code"], "refused")
        self.assertIn("on or off", self.ask("set", id="tiling.enabled", value="yes")["error"]["message"])
        self.assertIn("cannot be deleted", self.ask("delete", profile="preset-minimal")["error"]["message"])
        self.assertIn("error", self.ask("keep"))
        self.assertIn("error", self.ask("delete", profile="../escape"))

    def test_a_preset_is_tried_then_undone_or_kept(self):
        self.assertEqual(self.ask("preview", profile="preset-hyprland")["result"], {"seconds": 20, "problems": []})
        self.assertTrue(self.value("tiling.enabled"))
        self.assertIn("error", self.ask("set", id="windows.corner_radius", value=3))
        self.ask("revert")
        self.assertFalse(self.value("tiling.enabled"))

        self.ask("preview", profile="preset-hyprland")
        self.assertNotIn("error", self.ask("keep"))
        state = self.ask("state")["result"]
        self.assertIsNone(state["pending"])
        self.assertEqual([p["id"] for p in state["profiles"] if p["active"]], ["preset-hyprland"])

    def test_saved_profiles(self):
        self.ask("set", id="windows.corner_radius", value=18)
        self.assertNotIn("error", self.ask("save", name="Mine"))
        mine = next(p for p in self.ask("state")["result"]["profiles"] if p["name"] == "Mine")
        self.assertEqual((mine["builtin"], mine["active"], mine["changed"]), (False, True, 0))
        self.ask("delete", profile=mine["id"])
        self.assertNotIn("Mine", [p["name"] for p in self.ask("state")["result"]["profiles"]])

    def test_quitting_undoes_a_preview(self):
        # the signal path needs a PyGObject with GLibUnix.signal_add; the closed input always works
        for how in ("closed input", "SIGTERM"):
            with self.subTest(how):
                if how == "SIGTERM" and not catches_sigterm():
                    self.skipTest("this PyGObject cannot catch a signal in the main loop")
                self.process = self.start()
                self.ask("preview", profile="preset-hyprland")
                if how == "SIGTERM":
                    self.process.send_signal(signal.SIGTERM)
                else:
                    self.process.stdin.close()
                self.process.wait(20)
                self.assertFalse(self.stored()["tiling"]["enabled"])

    # -- keyboard shortcuts

    def keys(self, label):
        for group in self.ask("shortcuts")["result"]["groups"]:
            for item in group["items"]:
                if item["label"] == label:
                    return item["keys"]

    def set_key(self, key, accelerator, replace=False, schema="org.gnome.shell.extensions.desktop-studio"):
        return self.ask("shortcut.set", schema=schema, key=key, accelerator=accelerator, replace=replace)

    def test_shortcuts_are_listed_set_and_reset(self):
        state = self.ask("shortcuts")["result"]
        self.assertEqual(state["groups"][0]["title"], "Tiling and the desktop")
        self.assertNotIn("Open CLIVE", [i["label"] for g in state["groups"] for i in g["items"]])
        self.assertEqual(self.keys("Turn tiling on or off"), [])
        self.assertEqual(self.set_key("toggle-tiling", "<Super><Alt>t")["result"]["applied"], True)
        self.assertEqual(self.keys("Turn tiling on or off"), ["<Super><Alt>t"])
        self.assertNotIn("error", self.ask("shortcut.reset", schema="org.gnome.shell.extensions.desktop-studio", key="toggle-tiling"))
        self.assertEqual(self.keys("Turn tiling on or off"), [])
        self.assertNotIn("error", self.set_key("toggle-tiling", "<Super><Alt>t"))
        self.assertEqual(self.set_key("toggle-tiling", "")["result"]["applied"], True)
        self.assertEqual(self.keys("Turn tiling on or off"), [])

    def test_a_clash_asks_first_and_replaces_only_when_told(self):
        self.set_key("toggle-tiling", "<Super>u")
        asked = self.set_key("next-layout", "<super>U")["result"]
        self.assertEqual((asked["applied"], asked["clashes"]), (False, ["Turn tiling on or off"]))
        self.assertEqual((self.keys("Next tiling layout"), self.keys("Turn tiling on or off")), ([], ["<Super>u"]))
        done = self.set_key("next-layout", "<super>U", replace=True)["result"]
        self.assertEqual(done["applied"], True)
        self.assertEqual((self.keys("Next tiling layout"), self.keys("Turn tiling on or off")), (["<super>U"], []))

    def test_shortcut_refusals(self):
        self.assertIn("not a shortcut", self.set_key("not-a-key", "<Super>a")["error"]["message"])
        self.assertIn("not a shortcut", self.set_key("close", "<Super>a", schema="org.example.Nope")["error"]["message"])
        self.assertIn("Include Super", self.set_key("toggle-tiling", "a")["error"]["message"])
        self.assertIn("not a key", self.set_key("toggle-tiling", "<Super>a; rm")["error"]["message"])

    def test_commands(self):
        if not self.ask("shortcuts")["result"]["customAvailable"]:
            self.skipTest("GNOME Settings Daemon's schemas are not installed")
        saved = self.ask("command.save", name="Files", command="nautilus", binding="<Super>e", path=None, replace=False)
        self.assertEqual(saved["result"]["applied"], True)
        entry = self.ask("shortcuts")["result"]["custom"][0]
        self.assertEqual((entry["name"], entry["command"], entry["binding"]), ("Files", "nautilus", "<Super>e"))
        # the same combination for something else asks first
        self.assertEqual(self.set_key("toggle-tiling", "<Super>e")["result"]["clashes"], ["Files"])
        for bad in ("/etc/passwd", "/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/custom99/"):
            self.assertIn("not one of your", self.ask("command.save", name="x", command="y", binding="", path=bad, replace=False)["error"]["message"])
            self.assertIn("not one of your", self.ask("command.remove", path=bad)["error"]["message"])
        self.assertIn("too long", self.ask("command.save", name="x", command="a\nb", binding="", path=None, replace=False)["error"]["message"])
        self.ask("command.save", name="Files", command="nautilus -w", binding="<Super>e", path=entry["path"], replace=False)
        self.assertEqual(self.ask("shortcuts")["result"]["custom"][0]["command"], "nautilus -w")
        self.assertNotIn("error", self.ask("command.remove", path=entry["path"]))
        self.assertEqual(self.ask("shortcuts")["result"]["custom"], [])

    # -- window rules

    def test_window_rules_are_checked_saved_and_read_back(self):
        self.assertEqual(self.ask("rules")["result"]["rules"], [])
        rule = {"name": "Chat", "enabled": True, "match": {"app": "org.example.Chat.desktop", "type": "normal"},
                "actions": {"mode": "float", "workspace": 2, "opacity": 0.9, "center": True}}
        self.assertNotIn("error", self.ask("rules.save", rules=[rule]))
        saved = self.ask("rules")["result"]["rules"]
        self.assertEqual(len(saved), 1)
        self.assertEqual(saved[0]["actions"]["workspace"], 2)
        self.assertEqual(saved[0]["summary"], "org.example.Chat · floating, workspace 2, centered, 90% opaque")
        with open(self.home + "/config/desktop-studio/desktop.json") as handle:
            self.assertEqual(json.load(handle)["rules"]["list"][0]["match"]["app"], "org.example.Chat.desktop")

    def test_a_bad_rule_stops_the_save_and_leaves_the_old_rules(self):
        good = {"match": {"title": "Calculator"}, "actions": {"mode": "float"}}
        self.ask("rules.save", rules=[good])
        for bad in ({"match": {}, "actions": {}}, {"match": {"title": "(", "title_regex": True}}, "x"):
            self.assertIn("error", self.ask("rules.save", rules=[good, bad]))
        self.assertIn("error", self.ask("rules.save", rules="all"))
        self.assertIn("error", self.ask("rules.save", rules=[good] * 101))
        self.assertEqual(len(self.ask("rules")["result"]["rules"]), 1)
        self.ask("preview", profile="preset-hyprland")
        self.assertIn("Keep or undo", self.ask("rules.save", rules=[])["error"]["message"])


if __name__ == "__main__":
    unittest.main()
