"""desktop.py through the sidecar, in a throwaway home with GSettings kept in a file there: your desktop is not read
or changed."""
import json
import os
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


if __name__ == "__main__":
    unittest.main()
