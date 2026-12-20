"""Exercise the installed entry point without a real session, desktop or network feed."""
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import unittest


@unittest.skipUnless(sys.platform == "linux" and os.geteuid() and importlib.util.find_spec("gi"),
                     "needs PyGObject in a non-root Linux session")
class WidgetService(unittest.TestCase):
    def test_headless_service(self):
        from gi.repository import Gio
        source = Gio.SettingsSchemaSource.get_default()
        background = source and source.lookup("org.gnome.desktop.background", True)
        with tempfile.TemporaryDirectory() as tmp, socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as notify:
            home = Path(tmp)
            directory = home / ".config/simple-manager-desktop"
            directory.mkdir(parents=True)
            picture = home / "example.png"
            picture.touch()
            (directory / "desktop.json").write_text(json.dumps({
                "version": 1, "wallpaper": {"slideshow": True, "folder": tmp}
            }))
            ready = str(home / "notify")
            notify.bind(ready)
            notify.settimeout(8)
            env = dict(HOME=tmp, NOTIFY_SOCKET=ready, GSETTINGS_BACKEND="keyfile",
                       DBUS_SESSION_BUS_ADDRESS=f"unix:path={tmp}/absent",
                       DBUS_SYSTEM_BUS_ADDRESS=f"unix:path={tmp}/absent")
            script = Path(__file__).resolve().parents[1] / "widget_service.py"
            with subprocess.Popen([sys.executable, "-I", "-B", script], env=env,
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as worker:
                try:
                    self.assertEqual(notify.recv(256), b"READY=1")
                    state = home / ".local/share/simple-manager-desktop/state"
                    system = state / "system.json"
                    slide = state / "slideshow.json"
                    for _ in range(60):
                        if system.exists() and (not background or slide.exists()):
                            break
                        time.sleep(.1)
                    self.assertTrue(json.loads(system.read_text())["ok"])
                    self.assertEqual(system.stat().st_mode & 0o077, 0)
                    if background:
                        self.assertEqual(json.loads(slide.read_text())["picture"], picture.as_uri())
                        self.assertIn(picture.as_uri(), (home / ".config/glib-2.0/settings/keyfile").read_text())
                finally:
                    worker.terminate()
                    output, _ = worker.communicate(timeout=8)
                    self.assertEqual(worker.returncode, 0, output)
