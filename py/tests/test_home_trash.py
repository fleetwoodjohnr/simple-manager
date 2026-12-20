"""home_trash.py (Empty the Trash) against things put in its way, in a throwaway home: nothing outside the Trash
is ever deleted, and anything changed after the review refuses the lot."""
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import home_trash  # noqa: E402


class HomeTrashTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = directory.name
        env = mock.patch.dict(os.environ, {"HOME": self.home, "XDG_DATA_HOME": self.home + "/.local/share"})
        env.start()
        self.addCleanup(env.stop)
        self.trash = self.home + "/.local/share/Trash"
        os.makedirs(self.trash + "/files")
        os.makedirs(self.trash + "/info")
        self.keep = self.home + "/Documents"
        os.makedirs(self.keep)
        self.write(self.keep + "/thesis.pdf", "mine")

    def write(self, path, text):
        with open(path, "w") as handle:
            handle.write(text)

    def trashed(self, name, *, link=None, text="old"):
        path = self.trash + "/files/" + name
        if link:
            os.symlink(link, path)
        else:
            self.write(path, text)
        self.write(self.trash + "/info/" + name + ".trashinfo", "[Trash Info]\nPath=/x\n")

    def empty(self):
        review = home_trash.inspect_trash()
        return home_trash.inspect_trash(review["review"])

    def test_links_in_the_trash_go_and_what_they_point_to_stays(self):
        self.trashed("to-file", link=self.keep + "/thesis.pdf")
        self.trashed("to-folder", link=self.keep)
        os.makedirs(self.trash + "/files/folder")
        os.symlink(self.keep, self.trash + "/files/folder/inside")
        self.write(self.trash + "/info/folder.trashinfo", "[Trash Info]\nPath=/x\n")
        self.assertEqual(self.empty(), {"items": 0, "bytes": 0})
        self.assertEqual(os.listdir(self.trash + "/files"), [])
        with open(self.keep + "/thesis.pdf") as handle:
            self.assertEqual(handle.read(), "mine")

    def test_a_trash_folder_swapped_for_a_link_is_refused(self):
        self.trashed("a")
        os.rename(self.trash + "/files", self.home + "/elsewhere")
        os.symlink(self.keep, self.trash + "/files")
        with self.assertRaises((home_trash.Refused, OSError)):
            home_trash.inspect_trash()
        os.remove(self.trash + "/files")
        # the data folder itself a link: still never followed
        os.rename(self.home + "/.local/share", self.home + "/share-real")
        os.symlink(self.keep, self.home + "/.local/share")
        with self.assertRaises((home_trash.Refused, OSError)):
            home_trash.inspect_trash()
        self.assertTrue(os.path.exists(self.keep + "/thesis.pdf"))

    def test_anything_changed_after_the_review_refuses_the_lot(self):
        self.trashed("a")
        self.trashed("b")
        for change in (lambda: self.write(self.trash + "/files/a", "changed"),
                       lambda: self.trashed("c"),
                       lambda: (os.remove(self.trash + "/files/b"), os.symlink(self.keep + "/thesis.pdf", self.trash + "/files/b"))):
            review = home_trash.inspect_trash()["review"]
            change()
            with self.assertRaises(home_trash.Refused):
                home_trash.inspect_trash(review)
            self.assertTrue(os.path.lexists(self.trash + "/files/a"), "nothing removed")
        self.assertTrue(os.path.exists(self.keep + "/thesis.pdf"))

    def test_a_review_digest_made_up_is_refused(self):
        self.trashed("a")
        with self.assertRaises(home_trash.Refused):
            home_trash.inspect_trash("0" * 64)
        self.assertTrue(os.path.exists(self.trash + "/files/a"))

    def test_xdg_data_home_outside_home_is_refused(self):
        with mock.patch.dict(os.environ, {"XDG_DATA_HOME": "/etc"}), self.assertRaises((home_trash.Refused, ValueError)):
            home_trash.inspect_trash()


if __name__ == "__main__":
    unittest.main()
