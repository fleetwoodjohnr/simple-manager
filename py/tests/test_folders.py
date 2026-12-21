"""folders.py (folder colours and folder shortcuts) in a throwaway folder: GNOME's metadata is a dictionary here, and your
desktop and folders are not read or changed."""
import json
import os
import shutil
import tempfile
import unittest
from unittest.mock import patch

from gi.repository import Gio

import folders
from desktop_studio.backend.folder_colors import FolderColors


class FolderTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = directory.name
        self.data = os.path.join(self.root, "data")
        self.desk = os.path.join(self.root, "Desktop")
        self.photos = os.path.join(self.root, "Photos")
        os.makedirs(self.photos)
        self.meta = {}
        for p in (
            patch.dict(os.environ, {"XDG_DATA_HOME": self.data}),
            patch.object(folders, "_desktop", lambda: self.desk),
            patch.object(folders, "_set_icon", lambda path, icon: self.meta.__setitem__(path, icon)),
            patch.object(FolderColors, "_read_icon", staticmethod(lambda f: self.meta.get(f.get_path()))),
            patch.object(FolderColors, "_write_icon", staticmethod(lambda f, icon: self.meta.__setitem__(f.get_path(), icon))),
        ):
            p.start()
            self.addCleanup(p.stop)

    def uri(self, path):
        return Gio.File.new_for_path(path).get_uri()

    def test_colour_and_a_shortcut_that_follows_it(self):
        folders.apply(self.photos, "#33A65C")
        (f,) = folders.state()["folders"]
        self.assertEqual((f["name"], f["color"], f["exists"], f["shortcut"]), ("Photos", "#33a65c", True, False))
        self.assertTrue(self.meta[self.photos].endswith("/simple-manager-desktop/folder-icons/folder-33a65c.svg"))
        folders.shortcut(f["uri"], True)
        link = os.path.join(self.desk, "Photos")
        self.assertEqual(os.readlink(link), self.photos)
        self.assertEqual(self.meta[link], self.meta[self.photos])
        self.assertTrue(folders.state()["folders"][0]["shortcut"])
        folders.apply(self.photos, "#e35151")
        self.assertTrue(self.meta[link].endswith("folder-e35151.svg"))  # the shortcut changed colour too
        folders.shortcut(f["uri"], False)
        self.assertFalse(os.path.lexists(link))
        self.assertTrue(os.path.isdir(self.photos))

    def test_a_shortcut_never_replaces_or_removes_something_else(self):
        folders.apply(self.photos, "#3584e4")
        uri = folders.state()["folders"][0]["uri"]
        os.makedirs(self.desk)
        with open(os.path.join(self.desk, "Photos"), "w") as handle:
            handle.write("mine")
        with self.assertRaisesRegex(ValueError, "already on the desktop"):
            folders.shortcut(uri, True)
        folders.shortcut(uri, False)
        with open(os.path.join(self.desk, "Photos")) as handle:
            self.assertEqual(handle.read(), "mine")

    def test_reset_puts_the_previous_icon_back(self):
        self.meta[self.photos] = "file:///usr/share/icons/mine.svg"
        folders.apply(self.photos, "#9462c9")
        folders.reset(self.uri(self.photos))
        self.assertEqual(self.meta[self.photos], "file:///usr/share/icons/mine.svg")
        self.assertEqual(folders.state()["folders"], [])

    def test_a_moved_folder_is_located_or_forgotten(self):
        folders.apply(self.photos, "#ed8733")
        uri = self.uri(self.photos)
        moved = os.path.join(self.root, "Pictures")
        os.rename(self.photos, moved)
        self.assertFalse(folders.state()["folders"][0]["exists"])
        with self.assertRaisesRegex(ValueError, "locate it, or forget it"):
            folders.reset(uri)
        folders.relocate(uri, moved)
        (f,) = folders.state()["folders"]
        self.assertEqual((f["path"], f["exists"]), (moved, True))
        shutil.rmtree(moved)
        folders.forget(f["uri"])
        self.assertEqual(folders.state()["folders"], [])

    def test_records_pointing_outside_the_colour_icons_are_refused(self):
        folders.apply(self.photos, "#2190a4")
        store = os.path.join(self.data, "simple-manager-desktop", "folder-colors.json")
        with open(store) as handle:
            saved = json.load(handle)
        saved["folders"][0]["icon_uri"] = "file:///etc/passwd"
        with open(store, "w") as handle:
            json.dump(saved, handle)
        with self.assertRaisesRegex(ValueError, "Could not read saved folder colors"):
            folders.state()
        with self.assertRaisesRegex(ValueError, "Could not read saved folder colors"):
            folders.shortcut(self.uri(self.photos), True)

    def test_carried_over_from_desktop_studio(self):
        old = os.path.join(self.data, "desktop-studio")
        os.makedirs(old)
        studio = FolderColors(old)
        studio.apply(self.uri(self.photos), "#e5b52f")
        music = os.path.join(self.root, "Music")
        os.makedirs(music)
        studio.apply(self.uri(music), "#df69a0")
        self.meta[music] = "file:///usr/share/icons/changed-since.svg"  # changed in Files since
        new = os.path.join(self.data, "simple-manager-desktop")
        shutil.copytree(old, new)
        self.assertEqual(folders.repoint(old, new), {"moved": 1, "kept": 1})
        self.assertEqual(self.meta[self.photos], self.uri(os.path.join(new, "folder-icons", "folder-e5b52f.svg")))
        self.assertEqual(self.meta[music], "file:///usr/share/icons/changed-since.svg")
        shutil.rmtree(old)  # as when Desktop Studio's folder goes to the Trash
        colours = {f["name"]: f["color"] for f in folders.state()["folders"]}
        self.assertEqual(colours, {"Photos": "#e5b52f", "Music": "#df69a0"})
        folders.reset(self.uri(music))
        self.assertEqual(self.meta[music], "file:///usr/share/icons/changed-since.svg")

    def test_desktop_studio_records_through_its_old_folder_name(self):
        # As on a real laptop: the records name ~/.local/share/desktop-forge/folder-icons/…, and desktop-forge holds
        # links into desktop-studio (its old name)
        old = os.path.join(self.data, "desktop-studio")
        os.makedirs(old)
        FolderColors(old).apply(self.uri(self.photos), "#e5b52f")
        forge = os.path.join(self.data, "desktop-forge")
        os.makedirs(forge)
        os.symlink(os.path.join(old, "folder-icons"), os.path.join(forge, "folder-icons"))
        store = os.path.join(old, "folder-colors.json")
        with open(store) as handle:
            saved = json.load(handle)
        via = self.uri(os.path.join(forge, "folder-icons", "folder-e5b52f.svg"))
        saved["folders"][0]["icon_uri"] = via
        with open(store, "w") as handle:
            json.dump(saved, handle)
        self.meta[self.photos] = via
        self.assertEqual([f["color"] for f in folders.state()["folders"]], ["#e5b52f"])
        folders.apply(self.photos, "#33a65c")  # its colour can be changed
        folders.apply(self.photos, "#e5b52f")
        saved["folders"][0]["icon_uri"] = via
        with open(store, "w") as handle:
            json.dump(saved, handle)
        self.meta[self.photos] = via
        # Copied by a Remove Desktop Studio that stopped before repointing (1.0.0): the copy is listed and changeable
        new = os.path.join(self.data, "simple-manager-desktop")
        shutil.copytree(old, new)
        self.assertEqual([f["color"] for f in folders.state()["folders"]], ["#e5b52f"])
        music = os.path.join(self.root, "Music")
        os.makedirs(music)
        folders.apply(music, "#df69a0")
        self.assertEqual(folders.repoint(old, new), {"moved": 1, "kept": 0})
        self.assertEqual(self.meta[self.photos], self.uri(os.path.join(new, "folder-icons", "folder-e5b52f.svg")))
        shutil.rmtree(old)
        self.assertEqual(sorted(f["color"] for f in folders.state()["folders"]), ["#df69a0", "#e5b52f"])


if __name__ == "__main__":
    unittest.main()
