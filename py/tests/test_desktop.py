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
        with open(self.home + "/config/simple-manager-desktop/desktop.json") as handle:
            return json.load(handle)

    def test_a_setting_is_written_where_desktop_studio_reads_it(self):
        self.assertNotIn("error", self.ask("set", id="windows.corner_radius", value=12))
        self.assertEqual(self.stored()["windows"]["corner_radius"], 12)
        self.assertEqual(self.value("windows.corner_radius"), 12)

    def test_drafts_are_preflighted_and_reversible(self):
        def batch(mode, changes):
            return self.ask("draft", mode=mode, changes=changes, name="Draft")
        radius = {"id": "windows.corner_radius", "before": 0, "value": 18}
        tile = {"id": "tiling.enabled", "before": False, "value": True}
        for invalid in [dict(tile, before=True), dict(tile, value=1), dict(tile, id="bad"), radius]:
            self.assertIn("error", batch("apply", [radius, invalid]))
            self.assertEqual(self.value(radius["id"]), 0)
        self.assertNotIn("error", batch("save", [radius]))
        self.assertEqual(self.value(radius["id"]), 0)
        self.assertNotIn("error", batch("try", [radius, tile]))
        self.assertEqual(self.value(radius["id"]), 18)
        self.assertIn("error", batch("apply", [radius]))
        self.ask("revert")
        self.assertEqual(self.value(radius["id"]), 0)
        self.assertFalse(self.value(tile["id"]))
        self.assertNotIn("error", batch("apply", [radius, tile]))
        self.assertEqual(self.value(radius["id"]), 18)
        self.assertIsNone(self.ask("state")["result"]["pending"])

    def everything(self):
        """Every value there is, and the files the look writes to, to compare before and after."""
        files = {}
        for path in ("config/gtk-3.0/gtk.css", "config/gtk-4.0/gtk.css"):
            try:
                with open(f"{self.home}/{path}") as handle:
                    files[path] = handle.read()
            except FileNotFoundError:
                files[path] = None
        return {s["id"]: s["value"] for s in self.ask("state")["result"]["settings"]}, files

    def test_the_modern_look_and_the_way_back(self):
        from gi.repository import Gio
        css = self.home + "/config/gtk-4.0/gtk.css"
        os.makedirs(os.path.dirname(css))
        with open(css, "w") as handle:
            handle.write("/* mine */\nwindow { color: red; }\n")
        for key, value in (("windows.corner_radius", 7), ("snap.gaps", 4), ("look.accent", "#112233"), ("wallpaper.blur", 12)):
            self.assertNotIn("error", self.ask("set", id=key, value=value))
        self.ask("save", name="Mine")
        before = self.everything()
        look = dict(color="#12304D", accent="#5cc8ff", wallpaper=True, windows=True)
        for bad in (dict(look, color="blue"), dict(look, accent="#5cc8ff; }"), dict(look, windows="yes")):
            self.assertIn("error", self.ask("look", **bad))
        self.assertEqual(self.everything(), before)
        self.assertIn("error", self.ask("look.undo"))

        self.assertNotIn("error", self.ask("look", **look))
        now, files = self.everything()
        self.assertEqual((now["look.color"], now["look.accent"]), ("#12304d", "#5cc8ff"))
        if Gio.SettingsSchemaSource.get_default().lookup("org.gnome.desktop.interface", True).has_key("accent-color"):  # GNOME 47 and later
            self.assertEqual(now["look.system_accent"], "teal")
        self.assertTrue(now["top_bar.island"] and now["dock.status"] and now["dock.tiles"] and now["look.glass_overview"])
        self.assertEqual(now["snap.gaps"], 4, "how windows snap is not the look's business")
        self.assertTrue(files["config/gtk-4.0/gtk.css"].startswith("/* mine */\nwindow { color: red; }\n"))
        self.assertIn("--accent-bg-color: #5cc8ff", files["config/gtk-4.0/gtk.css"])
        self.assertNotIn("--accent", files["config/gtk-3.0/gtk.css"])
        hills = self.home + "/data/backgrounds/simple-manager-hills-12304d-dark.svg"
        self.assertTrue(os.path.exists(hills))
        state = self.ask("state")["result"]
        self.assertEqual((state["look"]["on"], state["look"]["before"], state["pending"]), (True, True, None))
        self.assertIn("My desktop before", [p["name"] for p in state["profiles"]])
        # other colors, twice: what was saved is still the desktop from before the look
        self.assertNotIn("error", self.ask("look", **dict(look, color="#45203a", wallpaper=False)))
        self.assertNotIn("error", self.ask("look", **dict(look, color="#26282e", windows=False)))
        self.assertNotIn("--accent", self.everything()[1]["config/gtk-4.0/gtk.css"])
        self.assertEqual([p["name"] for p in self.ask("state")["result"]["profiles"]].count("My desktop before"), 1)

        self.assertNotIn("error", self.ask("look.undo"))
        self.assertEqual(self.everything(), before)
        state = self.ask("state")["result"]
        self.assertEqual([p["name"] for p in state["profiles"] if p["active"]], ["Mine"])
        self.assertEqual((state["look"]["on"], state["look"]["before"]), (False, False))
        self.assertIn("error", self.ask("look.undo"))

    def test_an_update_brings_the_look_its_new_settings(self):
        if next(s["problem"] for s in self.ask("state")["result"]["settings"] if s["id"] == "dock.push"):
            self.skipTest("no Dash to Dock here")
        push, full = self.value("dock.push"), self.value("dock.over_fullscreen")
        saved = self.home + "/config/simple-manager-desktop/before-look.json"

        def as_by_an_older_version(**now):
            """The look as 1.3.0 left it: without these two, neither set nor saved."""
            with open(saved) as handle:
                data = json.load(handle)
            for key in ("dock.push", "dock.over_fullscreen"):
                data["values"].pop(key, None)
            with open(saved, "w") as handle:
                json.dump(data, handle)
            self.ask("set", id="dock.push", value=now.get("push", push))
            self.ask("set", id="dock.over_fullscreen", value=full)

        before = self.everything()
        self.assertEqual(self.ask("look.top-up")["result"], {"changed": []})
        self.assertEqual(self.everything(), before, "without the look nothing changes")
        self.assertNotIn("error", self.ask("look", color="#12304d", accent="#5cc8ff", wallpaper=False, windows=False))
        with_look = self.everything()
        as_by_an_older_version()
        self.assertEqual(self.ask("look.top-up")["result"], {"changed": ["dock.over_fullscreen", "dock.push"]})
        self.assertEqual(self.everything(), with_look)
        self.ask("set", id="dock.push", value=60.0)
        self.assertEqual(self.ask("look.top-up")["result"], {"changed": []}, "only once: changed since, it stays")
        self.assertEqual(self.value("dock.push"), 60.0)
        as_by_an_older_version(push=45.0)
        self.assertEqual(self.ask("look.top-up")["result"], {"changed": ["dock.over_fullscreen"]}, "the person's own value stays")
        self.assertEqual(self.value("dock.push"), 45.0)
        as_by_an_older_version()
        self.ask("look.top-up")
        self.assertNotIn("error", self.ask("look.undo"))
        self.assertEqual(self.everything(), before)

    def test_refusals(self):
        self.assertEqual(self.ask("set", id="nope", value=1)["error"]["code"], "refused")
        self.assertIn("on or off", self.ask("set", id="tiling.enabled", value="yes")["error"]["message"])
        self.assertIn("cannot be deleted", self.ask("delete", profile="preset-minimal")["error"]["message"])
        self.assertIn("error", self.ask("keep"))
        self.assertIn("error", self.ask("delete", profile="../escape"))

    def test_a_preset_is_tried_then_undone_or_kept(self):
        self.assertEqual(self.ask("preview", profile="preset-hyprland")["result"], {"seconds": 20, "problems": []})
        self.assertTrue(self.value("tiling.enabled"))
        self.assertIn("Tile windows automatically", self.ask("state")["result"]["pending"]["changed"])
        self.assertIn("error", self.ask("set", id="windows.corner_radius", value=3))
        self.ask("revert")
        self.assertFalse(self.value("tiling.enabled"))

        self.ask("preview", profile="preset-hyprland")
        self.assertNotIn("error", self.ask("keep"))
        state = self.ask("state")["result"]
        self.assertIsNone(state["pending"])
        self.assertEqual([p["id"] for p in state["profiles"] if p["active"]], ["preset-hyprland"])

    def test_in_use_is_the_profile_the_desktop_matches(self):
        def profiles():
            return {p["id"]: p for p in self.ask("state")["result"]["profiles"]}
        self.ask("preview", profile="preset-productivity")
        self.ask("keep")
        # as on a desktop changed since by hand to match another: the stored one is no longer what it looks like
        with open(self.home + "/config/simple-manager-desktop/profiles/state.json", "w") as handle:
            json.dump({"active": "preset-compact"}, handle)
        now = profiles()
        self.assertEqual([i for i, p in now.items() if p["active"]], ["preset-productivity"])
        self.assertEqual((now["preset-productivity"]["differences"], now["preset-productivity"]["changed"]), (0, 0))
        self.assertGreater(now["preset-compact"]["differences"], 0)
        # matching none: the stored one, and how far the desktop moved from it
        self.ask("set", id="windows.corner_radius", value=3)
        now = profiles()
        self.assertEqual([i for i, p in now.items() if p["active"]], ["preset-compact"])
        self.assertEqual(now["preset-compact"]["changed"], now["preset-compact"]["differences"])
        self.assertEqual(now["preset-productivity"]["differences"], 1)

    def test_saved_profiles(self):
        self.ask("set", id="windows.corner_radius", value=18)
        self.assertNotIn("error", self.ask("save", name="Mine"))
        mine = next(p for p in self.ask("state")["result"]["profiles"] if p["name"] == "Mine")
        self.assertEqual((mine["builtin"], mine["active"], mine["changed"]), (False, True, 0))
        self.ask("delete", profile=mine["id"])
        self.assertNotIn("Mine", [p["name"] for p in self.ask("state")["result"]["profiles"]])

    def test_desktop_studios_folder_is_used_while_it_holds_the_data(self):
        os.makedirs(self.home + "/config/desktop-studio")
        with open(self.home + "/config/desktop-studio/desktop.json", "w") as handle:
            json.dump({"version": 1, "windows": {"corner_radius": 7}}, handle)
        self.assertEqual(self.value("windows.corner_radius"), 7)
        self.ask("set", id="windows.corner_radius", value=9)
        with open(self.home + "/config/desktop-studio/desktop.json") as handle:
            self.assertEqual(json.load(handle)["windows"]["corner_radius"], 9)
        self.assertFalse(os.path.exists(self.home + "/config/simple-manager-desktop"))

    def test_profiles_are_copied_renamed_exported_and_imported_with_checks(self):
        self.ask("set", id="windows.corner_radius", value=18)
        self.ask("save", name="Mine")
        profiles = lambda: {p["name"]: p for p in self.ask("state")["result"]["profiles"]}
        mine = profiles()["Mine"]
        self.assertNotIn("error", self.ask("duplicate", profile=mine["id"], name="Mine again"))
        self.assertEqual(profiles()["Mine again"]["values"]["windows.corner_radius"], 18)
        builtin = next(p for p in profiles().values() if p["builtin"])
        self.assertIn("error", self.ask("rename", profile=builtin["id"], name="x"))
        self.assertIn("error", self.ask("rename", profile=mine["id"], name="  "))
        self.assertNotIn("error", self.ask("rename", profile=mine["id"], name="Work"))
        self.assertIn("Work", profiles())
        for bad in ("relative.json", self.home + "/x.txt", 5):
            self.assertIn("error", self.ask("export", profile=mine["id"], path=bad))
        out = self.home + "/work.json"
        self.assertNotIn("error", self.ask("export", profile=mine["id"], path=out))
        with open(out) as handle:
            text = handle.read()
        self.assertIn("18", text)
        # a shared file: unknown keys are left out, values out of range brought into it, nothing run
        shared = json.loads(text)
        shared["name"] = "Shared"
        shared["values"]["windows.corner_radius"] = 10_000
        shared["values"]["evil.command"] = "rm -rf ~"
        r = self.ask("import", text=json.dumps(shared))["result"]
        self.assertEqual(r["name"], "Shared")
        self.assertIn("evil.command", " ".join(r["dropped"]))
        self.assertTrue(r["clamped"])
        self.assertLessEqual(profiles()["Shared"]["values"]["windows.corner_radius"], 100)
        self.assertEqual(self.value("windows.corner_radius"), 18, "importing applies nothing")
        for bad in ("not json", "[]", json.dumps({"values": "x"})):
            self.assertIn("error", self.ask("import", text=bad))
        # crafted files: each refused, or imported with only known settings of the right type, and a plain name
        before = set(profiles())
        for text in (json.dumps({"name": "x" * 10_000, "values": {}}), json.dumps({"name": "a\nb\x1b[2J", "values": {}}),
                     json.dumps({"name": "T1", "values": {"windows.corner_radius": "18; rm -rf ~"}}),
                     json.dumps({"name": "T2", "values": {"windows.corner_radius": None, "windows.focus_new": "yes"}}),
                     '{"name": "T3", "values": {"windows.corner_radius": NaN}}', "[" * 5000 + "]" * 5000,
                     json.dumps({"name": "T4", "values": {"../../x": 1, "__proto__": {"a": 1}, "": 2}}),
                     json.dumps({"name": ["T5"], "values": {}}), json.dumps({"name": "T6", "values": [1, 2]})):
            r = self.ask("import", text=text)
            self.assertIn("error" if "error" in r else "result", r, text[:60])
        known = {s["id"]: s for s in self.ask("state")["result"]["settings"]}
        for name, p in profiles().items():
            if name in before:
                continue
            self.assertTrue(len(name) <= 80 and name.isprintable(), name[:40])
            for key, value in p["values"].items():
                self.assertIn(key, known)
                if key == "windows.corner_radius":
                    self.assertTrue(isinstance(value, int) and 0 <= value <= 100, value)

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
        with open(self.home + "/config/simple-manager-desktop/desktop.json") as handle:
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

    # -- widgets

    def widgets(self):
        return self.ask("widgets.state")["result"] if False else self.raw("widgets.state")["result"]

    def raw(self, method, **params):
        self.process.stdin.write(json.dumps({"id": 1, "method": method, "params": params}) + "\n")
        self.process.stdin.flush()
        return json.loads(self.process.stdout.readline())

    def change(self, op, **params):
        return self.raw("widgets.change", op=op, params=params)

    def stored_widgets(self):
        with open(self.home + "/config/simple-manager-desktop/config.json") as handle:
            return json.load(handle)

    def test_widgets_start_with_a_clock_and_a_system_monitor_and_can_be_added_and_removed(self):
        state = self.widgets()
        self.assertEqual([w["type"] for w in state["widgets"]], ["clock", "system"])
        self.assertEqual(self.widgets()["widgets"][0]["id"], state["widgets"][0]["id"])  # the same on every read
        self.assertFalse(os.path.exists(self.home + "/config/simple-manager-desktop/config.json"), "reading must not write")
        self.assertNotIn("error", self.change("add", type="weather"))
        weather = self.widgets()["widgets"][-1]
        self.assertEqual(weather["type"], "weather")
        self.assertIn("error", self.change("add", type="nope"))
        self.assertNotIn("error", self.change("enable", id=weather["id"], on=False))
        self.assertFalse(self.widgets()["widgets"][-1]["enabled"])
        self.assertIn("error", self.change("enable", id=weather["id"], on="yes"))
        self.assertNotIn("error", self.change("remove", id=weather["id"]))
        self.assertEqual(len(self.widgets()["widgets"]), 2)
        self.assertIn("no longer on the desktop", self.change("remove", id="gone")["error"]["message"])

    def test_widgets_are_copied_locked_ordered_and_shared_as_checked_files(self):
        clock, system = self.widgets()["widgets"]
        self.assertNotIn("error", self.change("duplicate", id=clock["id"]))
        copy = self.widgets()["widgets"][-1]
        self.assertEqual((copy["type"], copy["x"], copy["y"]), ("clock", clock["x"] + 30, clock["y"] + 30))
        self.assertNotEqual(copy["id"], clock["id"])
        self.assertNotIn("error", self.change("lock", id=copy["id"], on=True))
        self.assertTrue(self.widgets()["widgets"][-1]["locked"])
        self.assertIn("error", self.change("lock", id=copy["id"], on=1))
        self.assertNotIn("error", self.change("order", id=copy["id"], where="back"))
        self.assertEqual(self.widgets()["widgets"][0]["id"], copy["id"])
        self.assertIn("error", self.change("order", id=copy["id"], where="top"))
        # export: no weather place, nothing but widget options
        self.change("field", id=system["id"], scope="widget", key="show_network", value=True)
        shared = json.loads(self.raw("widgets.export")["result"]["text"])
        self.assertEqual(shared["format"], "simple-manager-widgets")
        self.assertEqual([w["type"] for w in shared["widgets"]], ["clock", "clock", "system"])
        self.assertNotIn("latitude", json.dumps(shared))
        # import: kinds, places and options checked; the rest left out and said
        shared["widgets"] += [{"type": "clive", "x": 0, "y": 0, "width": 300, "height": 200},
                              {"type": "clock", "x": -5, "y": 0, "width": 300, "height": 200},
                              {"type": "system", "x": 10, "y": 10, "width": 300, "height": 200, "options": {"command": "rm -rf ~", "show_network": "yes"}}]
        shared["style"] = {"radius": 999, "nope": 1}
        r = self.change("import", text=json.dumps(shared))["result"]
        self.assertEqual(r["added"], 4)
        self.assertEqual(len(r["dropped"]), 6, r["dropped"])
        added = self.stored_widgets()["widgets"][-1]
        self.assertEqual((added["type"], added["options"]), ("system", {}))
        self.assertIn("isn't a widget file", self.change("import", text='{"widgets": []}')["error"]["message"])
        self.assertIn("isn't a widget file", self.change("import", text="not json")["error"]["message"])
        self.assertIn("None of its widgets", self.change("import", text=json.dumps({"format": "simple-manager-widgets", "widgets": [{"type": "clive"}]}))["error"]["message"])

    def test_widget_layout_refuses_stale_and_partial_writes(self):
        w, other = self.widgets()["widgets"]
        def item(x):
            before = {key: x[key] for key in ("x", "y", "width", "height", "monitor")}
            return {"id": x["id"], "before": before, "after": dict(before, x=136, width=400)}
        first, second = item(w), item(other)
        for bad in (dict(second["after"], monitor="missing"), dict(second["after"], x=False),
                    dict(second["after"], width=0), dict(second["after"], command="bad")):
            self.assertIn("error", self.change("geometry", changes=[first, dict(second, after=bad)]))
            self.assertEqual(self.widgets()["widgets"][0]["x"], w["x"])
        self.assertNotIn("error", self.change("geometry", changes=[first]))
        self.assertEqual(self.stored_widgets()["widgets"][0]["width"], 400)
        self.assertIn("error", self.change("geometry", changes=[first]))

    def test_widget_options_are_checked_and_stored_where_desktop_studio_keeps_them(self):
        clock, system = self.widgets()["widgets"]
        self.assertNotIn("error", self.change("field", id=clock["id"], scope="widget", key="show_seconds", value=True))
        self.assertTrue(self.stored_widgets()["widgets"][0]["options"]["show_seconds"])
        # minutes are shown, seconds are stored
        self.change("add", type="weather")
        weather = self.widgets()["widgets"][-1]
        self.assertNotIn("error", self.change("field", id=weather["id"], scope="provider", key="interval", value=10))
        self.assertEqual(self.stored_widgets()["providers"]["weather"]["interval"], 600)
        self.assertEqual(next(f for f in self.widgets()["widgets"][-1]["fields"] if f["key"] == "interval")["value"], 10)
        for bad in (dict(key="interval", value=0), dict(key="interval", value="5"), dict(key="units", value="kelvin"), dict(key="nope", value=1)):
            self.assertIn("error", self.change("field", id=weather["id"], scope="provider", **bad))
        # a section switched on makes the system card tall enough
        self.change("field", id=system["id"], scope="widget", key="show_thermals", value=True)
        self.change("field", id=system["id"], scope="widget", key="show_network", value=True)
        self.assertGreaterEqual(self.stored_widgets()["widgets"][1]["height"], 190 + 70 + 62)

    def test_news_feeds_symbols_and_a_place(self):
        self.change("add", type="news")
        self.change("add", type="stocks")
        self.change("add", type="weather")
        news, stocks, weather = self.widgets()["widgets"][-3:]
        ok = lambda w, key, value, scope="provider": self.change("field", id=w["id"], scope=scope, key=key, value=value)
        self.assertNotIn("error", ok(news, "feeds", ["https://example.org/feed.xml", "https://example.org/feed.xml"]))
        self.assertEqual(self.stored_widgets()["providers"]["news"]["feeds"], ["https://example.org/feed.xml"])
        for bad in (["http://example.org/x"], ["https://user:pw@example.org/x"], ["file:///etc/passwd"], ["x"] * 31):
            self.assertIn("error", ok(news, "feeds", bad))
        self.assertIn("error", ok(news, "topic_presets", ["not-a-topic"]))
        self.assertNotIn("error", ok(stocks, "symbols", ["aapl", " msft "]))
        self.assertEqual(self.stored_widgets()["providers"]["stocks"]["symbols"], ["AAPL", "MSFT"])
        self.assertIn("error", ok(stocks, "symbols", ["AAPL; rm"]))
        place = {"place": "Paris, France", "latitude": 48.85, "longitude": 2.35}
        self.assertNotIn("error", ok(weather, "place", place))
        self.assertEqual(self.stored_widgets()["providers"]["weather"]["latitude"], 48.85)
        self.assertIn("error", ok(weather, "place", dict(place, latitude=99)))
        self.assertIn("error", ok(weather, "place", "Paris"))

    def test_look_layouts_and_displays(self):
        self.assertNotIn("error", self.change("style", key="corner_radius", value=12))
        self.assertEqual(self.widgets()["style"]["corner_radius"], 12)
        self.change("style", key="accent", value="#112233")
        self.assertEqual(self.widgets()["style"]["accent"], "#112233")
        self.change("style", key="accent", value="")
        self.assertNotIn("accent", self.stored_widgets()["style"])
        for bad in (dict(key="opacity", value=5), dict(key="accent", value="red"), dict(key="theme_mode", value="pink"), dict(key="evil", value=1)):
            self.assertIn("error", self.change("style", **bad))
        clock = self.widgets()["widgets"][0]
        self.assertNotIn("error", self.change("layout-save", name="Work"))
        self.change("enable", id=clock["id"], on=False)
        self.assertNotIn("error", self.change("layout-use", name="Work"))
        self.assertTrue(self.widgets()["widgets"][0]["enabled"])
        self.assertEqual(self.widgets()["layouts"], [{"name": "Work", "shown": 2}])
        self.assertIn("error", self.change("layout-use", name="Missing"))
        self.change("layout-delete", name="Work")
        self.assertEqual(self.widgets()["layouts"], [])
        # no display service here, so only "follow the primary display" can be chosen
        self.assertIn("not connected", self.change("monitor", id=clock["id"], value="HDMI-1")["error"]["message"])
        self.assertNotIn("error", self.change("monitor", id=clock["id"], value=0))


if __name__ == "__main__":
    unittest.main()
