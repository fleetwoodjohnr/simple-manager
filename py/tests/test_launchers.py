"""launchers.py (desktop icons) through the sidecar, in a throwaway home: your desktop is not read or changed."""
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest

SIDECAR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "sm_py.py")


class LauncherTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = directory.name
        self.desk = self.home + "/Desktop"
        apps = self.home + "/data/applications"
        os.makedirs(apps)
        with open(apps + "/sm-test-app.desktop", "w") as handle:
            handle.write("[Desktop Entry]\nType=Application\nName=Test App\nExec=/usr/bin/true\nIcon=sm-test-icon\n")
        icons = self.home + "/data/icons/hicolor/48x48/apps"
        os.makedirs(icons)
        with open(icons + "/sm-test-icon.png", "wb") as handle:
            handle.write(b"\x89PNG\r\n")
        env = {"HOME": self.home, "XDG_CONFIG_HOME": self.home + "/config", "XDG_DATA_HOME": self.home + "/data",
               "XDG_DATA_DIRS": self.home + "/none", "PATH": "/usr/bin"}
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

    def test_an_installed_app_goes_on_the_desktop_once(self):
        app = next(a for a in self.ask("state")["result"]["apps"] if a["id"] == "sm-test-app.desktop")
        self.assertEqual((app["name"], app["icon"]), ("Test App", self.home + "/data/icons/hicolor/48x48/apps/sm-test-icon.png"))
        self.assertNotIn("error", self.ask("add_app", app="sm-test-app.desktop"))
        made = self.desk + "/sm-test-app.desktop"
        self.assertEqual(os.stat(made).st_mode & 0o777, 0o755)
        self.assertIn("already", self.ask("add_app", app="sm-test-app.desktop")["error"]["message"])
        for bad in ("../x.desktop", "missing.desktop", "x", 3):
            self.assertIn("error", self.ask("add_app", app=bad))
        self.assertEqual([i["name"] for i in self.ask("state")["result"]["icons"]], ["Test App"])

    def test_your_own_launcher_is_checked_and_never_changes_the_program(self):
        script = self.home + "/My Tool (1).sh"
        with open(script, "w") as handle:
            handle.write("#!/bin/sh\n")
        r = self.ask("add_launcher", name="My tool", program=script, icon="", terminal=False)
        self.assertIn("Executable as Program", r["error"]["message"])
        self.assertEqual(os.stat(script).st_mode & 0o111, 0, "the program's permissions are never changed")
        os.chmod(script, 0o755)
        self.assertNotIn("error", self.ask("add_launcher", name="My tool", program=script, icon="", terminal=True))
        with open(self.desk + "/my-tool.desktop") as handle:
            text = handle.read()
        self.assertIn(f'Exec="{script}"', text)
        self.assertIn("Terminal=true", text)
        self.assertNotIn("error", self.ask("add_launcher", name="My tool", program=script, icon="", terminal=False))
        self.assertTrue(os.path.exists(self.desk + "/my-tool-2.desktop"), "a second one never replaces the first")
        dollar = self.home + "/$HOME.sh"
        os.symlink(script, dollar)
        for name, program, icon in (("", script, ""), ("x" * 81, script, ""), ("a\nb", script, ""), ("x", "rel.sh", ""),
                                    ("x", dollar, ""), ("x", self.home, ""), ("x", script, "/etc/passwd"),
                                    ("x", script, self.home + "/none.png")):
            self.assertIn("error", self.ask("add_launcher", name=name, program=program, icon=icon, terminal=False), (name, program, icon))
        self.assertIn("error", self.ask("add_launcher", name="x", program=script, icon="", terminal="yes"))

    def test_only_a_launcher_on_the_desktop_is_removed_and_it_goes_to_the_trash(self):
        self.ask("add_app", app="sm-test-app.desktop")
        os.makedirs(self.desk + "/folder.desktop")
        outside = self.home + "/outside.desktop"
        open(outside, "w").close()
        os.symlink(outside, self.desk + "/link.desktop")
        for bad in ("../outside.desktop", "folder.desktop", "link.desktop", ".hidden.desktop", "notes.txt", None):
            self.assertIn("error", self.ask("remove", file=bad))
        self.assertTrue(os.path.exists(outside))
        self.assertNotIn("error", self.ask("remove", file="sm-test-app.desktop"))
        self.assertFalse(os.path.exists(self.desk + "/sm-test-app.desktop"))
        self.assertTrue(os.path.exists(self.home + "/data/Trash/files/sm-test-app.desktop"))


if __name__ == "__main__":
    unittest.main()
