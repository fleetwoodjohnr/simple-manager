import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "vendor"))
try:
    import flatpak_perms
except ImportError:  # no python3-gobject: the sidecar refuses these methods anyway
    flatpak_perms = None

# `flatpak info --show-metadata` (trimmed) and a user override, in Flatpak's own keyfile dialect
METADATA = """[Application]
name=org.example.App
runtime=org.gnome.Platform/x86_64/48

[Context]
shared=network;ipc;
sockets=x11;wayland;pulseaudio;
devices=dri;
filesystems=home;xdg-download:ro;

[Session Bus Policy]
org.freedesktop.Notifications=talk
"""
OVERRIDE = """[Context]
sockets=!x11;
filesystems=!home;

[Environment]
GDK_BACKEND=x11
"""
EFFECTIVE = """[Context]
shared=network;ipc;
sockets=wayland;pulseaudio;!x11;
devices=dri;
filesystems=xdg-download:ro;!home;
"""


@unittest.skipIf(flatpak_perms is None, "python3-gobject is not installed")
class FlatpakPermissionTests(unittest.TestCase):
    def state(self):
        parse = flatpak_perms.parse_context_text
        return {
            "effective": flatpak_perms.to_json(parse(EFFECTIVE, "org.example.App")),
            "baseline": flatpak_perms.to_json(parse(METADATA, "org.example.App")),
            "yours": flatpak_perms.to_json(parse(OVERRIDE, "org.example.App")),
            "has_yours": True,
        }

    def test_parsed_with_package_centers_parser(self):
        s = self.state()
        self.assertEqual(s["baseline"]["sockets"], {"granted": ["pulseaudio", "wayland", "x11"], "revoked": []})
        self.assertEqual(s["baseline"]["filesystems"]["granted"], ["home", "xdg-download:ro"])
        self.assertEqual(s["baseline"]["session_bus"], {"org.freedesktop.Notifications": "talk"})
        self.assertEqual(s["yours"]["sockets"]["revoked"], ["x11"])
        self.assertEqual(s["yours"]["environment"], {"GDK_BACKEND": "x11"})
        self.assertEqual(s["effective"]["filesystems"], {"granted": ["xdg-download:ro"], "revoked": ["home"]})

    def test_take_away(self):
        argv = flatpak_perms.change_argv(self.state(), "org.example.App", "sockets", "wayland", False)
        self.assertEqual(argv, ["/usr/bin/flatpak", "override", "--user", "--nosocket=wayland", "--", "org.example.App"])
        argv = flatpak_perms.change_argv(self.state(), "org.example.App", "filesystems", "xdg-download:ro", False)
        self.assertEqual(argv[3], "--nofilesystem=xdg-download")

    def test_give_back_only_what_you_took(self):
        argv = flatpak_perms.change_argv(self.state(), "org.example.App", "sockets", "x11", True)
        self.assertEqual(argv[3], "--socket=x11")
        argv = flatpak_perms.change_argv(self.state(), "org.example.App", "filesystems", "home", True)
        self.assertEqual(argv[3], "--filesystem=home")
        for cat, item in (("filesystems", "host"), ("devices", "all"), ("sockets", "system-bus"), ("shared", "network")):
            with self.assertRaises(flatpak_perms.Error, msg=f"{cat} {item}"):
                flatpak_perms.change_argv(self.state(), "org.example.App", cat, item, True)
        # Your override took away something the app never had: giving it "back" would be a new grant
        s = self.state()
        s["yours"]["sockets"]["revoked"].append("ssh-auth")
        with self.assertRaises(flatpak_perms.Error):
            flatpak_perms.change_argv(s, "org.example.App", "sockets", "ssh-auth", True)

    def test_refuses_bad_input(self):
        for cat, item, allow in (("sockets", "x11", False), ("nope", "x", False), ("sockets", "--evil", False), ("filesystems", "home;host", False), ("sockets", "a b", False), ("sockets", "x11\n", False)):
            with self.assertRaises(flatpak_perms.Error, msg=f"{cat} {item}"):
                flatpak_perms.change_argv(self.state(), "org.example.App", cat, item, allow)
        for bad in ("org.example", "-org.x.y", "org.x.y;rm", "../../x.y.z", "", "org.x.y\n"):
            with self.assertRaises(flatpak_perms.Error, msg=bad):
                flatpak_perms.check_app_id({"app_id": bad})
        self.assertEqual(flatpak_perms.check_app_id({"app_id": "com.brave.Browser"}), "com.brave.Browser")

    def test_new_access(self):
        parse = flatpak_perms.parse_context_text
        old = flatpak_perms.to_json(parse(METADATA, "a"))
        new = flatpak_perms.to_json(parse(METADATA.replace("devices=dri;", "devices=dri;all;").replace("filesystems=home;xdg-download:ro;", "filesystems=home;xdg-download;!host;")
                                          .replace("org.freedesktop.Notifications=talk", "org.freedesktop.Notifications=own\norg.freedesktop.secrets=talk"), "a"))
        self.assertEqual(flatpak_perms.new_access(old, new), {
            "devices": ["all"], "filesystems": ["xdg-download"],
            "session_bus": ["org.freedesktop.Notifications (own)", "org.freedesktop.secrets (talk)"]})
        self.assertEqual(flatpak_perms.new_access(new, old), {})  # less access is not listed
        for bad in ({"scope": "both", "remote": "r", "ref": "app/a.b.c/x86_64/stable"}, {"scope": "user", "remote": "-r", "ref": "app/a.b.c/x86_64/stable"},
                    {"scope": "user", "remote": "r", "ref": "app/a.b.c/x86_64/stable\n"}, {"scope": "user", "remote": "r", "ref": "a.b.c"}):
            with self.assertRaises(flatpak_perms.Error):
                flatpak_perms.update_check(bad, lambda r: None)


if __name__ == "__main__":
    unittest.main()
