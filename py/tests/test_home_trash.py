"""home_trash.py (Empty the Trash) against things put in its way, in a throwaway home: nothing outside the Trash
is ever deleted, and an item changed or added after the review stays in the Trash, named with the reason."""
import json
import os
import socket
import stat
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

    def files(self):
        return sorted(os.listdir(self.trash + "/files"))

    def empty(self):
        return home_trash.empty(home_trash.review())

    def test_links_in_the_trash_go_and_what_they_point_to_stays(self):
        self.trashed("to-file", link=self.keep + "/thesis.pdf")
        self.trashed("to-folder", link=self.keep)
        os.makedirs(self.trash + "/files/folder")
        os.symlink(self.keep, self.trash + "/files/folder/inside")
        self.write(self.trash + "/info/folder.trashinfo", "[Trash Info]\nPath=/x\n")
        self.assertEqual(home_trash.count(), {"items": 3})
        result = self.empty()
        self.assertEqual((result["removed"], result["left"]), (3, []))
        self.assertEqual(self.files(), [])
        self.assertEqual(os.listdir(self.trash + "/info"), [])
        with open(self.keep + "/thesis.pdf") as handle:
            self.assertEqual(handle.read(), "mine")

    def test_a_trash_folder_swapped_for_a_link_is_refused(self):
        self.trashed("a")
        os.rename(self.trash + "/files", self.home + "/elsewhere")
        os.symlink(self.keep, self.trash + "/files")
        for step in (home_trash.count, home_trash.review):
            with self.assertRaises((home_trash.Refused, OSError)):
                step()
        os.remove(self.trash + "/files")
        # the data folder itself a link: still never followed
        os.rename(self.home + "/.local/share", self.home + "/share-real")
        os.symlink(self.keep, self.home + "/.local/share")
        with self.assertRaises((home_trash.Refused, OSError)):
            home_trash.review()
        self.assertTrue(os.path.exists(self.keep + "/thesis.pdf"))

    def test_an_item_changed_or_added_after_the_review_stays(self):
        for change, kept in ((lambda: self.write(self.trash + "/files/a", "changed"), ["a"]),
                             (lambda: self.trashed("c"), ["c"]),
                             (lambda: (os.remove(self.trash + "/files/a"), os.symlink(self.keep + "/thesis.pdf", self.trash + "/files/a")), ["a"])):
            self.trashed("a")
            self.trashed("b")
            reviewed = home_trash.review()
            change()
            result = home_trash.empty(reviewed)
            self.assertEqual(self.files(), kept)
            if kept == ["a"]:
                self.assertEqual(result["left"], [["a", "it changed since the review"]])
            else:
                self.assertEqual(result["left"], [])  # never reviewed: not touched, not listed
            for name in self.files():
                os.remove(self.trash + "/files/" + name)
                os.remove(self.trash + "/info/" + name + ".trashinfo")
        self.assertTrue(os.path.exists(self.keep + "/thesis.pdf"))

    def test_a_review_made_up_or_altered_is_refused(self):
        self.trashed("a")
        reviewed = home_trash.review()
        for bad in ({**reviewed, "review": "0" * 64},
                    {**reviewed, "list": [["a", "0" * 64, 1]]},
                    {**reviewed, "list": [["../Documents", "0" * 64, 1]]},
                    {"review": home_trash.list_digest([["../x", "0" * 64, 1]]), "list": [["../x", "0" * 64, 1]]}):
            with self.assertRaises(home_trash.Refused):
                home_trash.empty(bad)
        self.assertEqual(self.files(), ["a"])
        # a list that matches its digest but names an item with a made-up digest: that item stays
        made_up = [["a", "0" * 64, 1]]
        self.assertEqual(home_trash.empty({"review": home_trash.list_digest(made_up), "list": made_up})["left"], [["a", "it changed since the review"]])
        self.assertEqual(self.files(), ["a"])

    def test_sockets_pipes_and_read_only_folders_go_too(self):
        # what a program that was still running, or Go, leaves in a folder: 1.4.0 kept the whole folder back
        folder = self.trash + "/files/app"
        os.makedirs(folder + "/mod")
        os.mkfifo(folder + "/fifo")
        with socket.socket(socket.AF_UNIX) as s:
            s.bind(folder + "/sock")
        self.write(folder + "/mod/a.go", "x")
        os.chmod(folder + "/mod", 0o500)
        self.write(self.trash + "/info/app.trashinfo", "[Trash Info]\nPath=/x\n")
        reviewed = home_trash.review()
        self.assertEqual((reviewed["items"], reviewed["left"]), (1, []))
        self.assertEqual(home_trash.empty(reviewed)["left"], [])
        self.assertEqual(self.files(), [])

    def test_an_odd_entry_keeps_only_its_own_item_back(self):
        self.trashed("fine")
        self.trashed("dev")
        os.makedirs(self.trash + "/files/no-info")
        # a device file can't be made without root: the check itself stands in for one
        real = home_trash.removable
        odd = os.stat(self.trash + "/files/dev").st_mode ^ 0o1000
        os.chmod(self.trash + "/files/dev", odd & 0o7777)
        with mock.patch.object(home_trash, "removable", lambda mode: mode != odd and real(mode)):
            reviewed = home_trash.review()
            self.assertEqual(reviewed["items"], 1)
            self.assertEqual(sorted(reviewed["left"]), [["dev", "there's a device file in it"], ["no-info", "it has no Trash information file"]])
            self.assertEqual(home_trash.empty(reviewed)["removed"], 1)
        self.assertEqual(self.files(), ["dev", "no-info"])
        self.assertFalse(any(home_trash.removable(kind | 0o600) for kind in (stat.S_IFCHR, stat.S_IFBLK, stat.S_IFDIR)))

    def test_sixty_thousand_files_are_reviewed_and_emptied(self):
        for d in range(60):
            folder = f"{self.trash}/files/target/d{d}"
            os.makedirs(folder)
            for f in range(1000):
                open(f"{folder}/{f}", "w").close()
        self.write(self.trash + "/info/target.trashinfo", "[Trash Info]\nPath=/x\n")
        progress = []

        class Out:
            def write(self, s):
                progress.extend(json.loads(line) for line in s.splitlines() if line)

            def flush(self):
                pass

        reviewed = home_trash.review(Out())
        self.assertEqual(reviewed["items"], 1)
        self.assertGreater(len([p for p in progress if "progress" in p]), 10)
        result = home_trash.empty(reviewed, Out())
        self.assertEqual((result["removed"], result["left"]), (1, []))
        self.assertEqual(self.files(), [])

    def test_xdg_data_home_outside_home_is_refused(self):
        with mock.patch.dict(os.environ, {"XDG_DATA_HOME": "/etc"}), self.assertRaises((home_trash.Refused, ValueError)):
            home_trash.review()

    def test_a_build_folder_deleted_for_good_never_following_links(self):
        target = self.home + "/project/app/target"
        os.makedirs(target + "/debug/deps")
        for n in range(30):
            self.write(f"{target}/debug/deps/{n}.o", "x")
        os.symlink(self.keep, target + "/debug/docs")
        os.symlink(self.keep + "/thesis.pdf", target + "/thesis")
        os.mkfifo(target + "/debug/pipe")
        self.assertEqual(home_trash.delete(target)["deleted"], 36)
        self.assertFalse(os.path.lexists(target))
        self.assertTrue(os.path.isdir(self.home + "/project/app"))
        with open(self.keep + "/thesis.pdf") as handle:
            self.assertEqual(handle.read(), "mine")

    def test_deleting_is_refused_outside_home_through_a_link_or_over_a_mount(self):
        os.makedirs(self.home + "/project/target/x")
        for bad in ("/etc", self.home, self.home + "/../x", "relative/target"):
            with self.assertRaises((home_trash.Refused, ValueError)):
                home_trash.delete(bad)
        # a folder on the way swapped for a link to Documents
        os.symlink(self.keep, self.home + "/linked")
        with self.assertRaises((home_trash.Refused, OSError)):
            home_trash.delete(self.home + "/linked/thesis.pdf")
        self.assertTrue(os.path.exists(self.keep + "/thesis.pdf"))
        # another drive mounted inside: refused before anything goes
        with mock.patch.object(home_trash, "mount_points", return_value=iter([self.home + "/project/target/x"])):
            with self.assertRaises(home_trash.Refused):
                home_trash.delete(self.home + "/project/target")
        self.assertTrue(os.path.isdir(self.home + "/project/target/x"))

    def test_mount_points_undo_the_octal_escapes(self):
        with mock.patch("builtins.open", mock.mock_open(read_data="36 35 98:0 / /mnt/my\\040drive rw - ext4 /dev/x rw\n")):
            self.assertEqual(list(home_trash.mount_points()), ["/mnt/my drive"])

    def test_no_trash_yet(self):
        os.rename(self.trash, self.home + "/old-trash")
        self.assertEqual(home_trash.count(), {"items": 0})
        self.assertEqual(home_trash.review()["items"], 0)


if __name__ == "__main__":
    unittest.main()
