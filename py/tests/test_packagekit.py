import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
try:
    import packagekit
except ImportError:  # no python3-gobject: the sidecar refuses these methods anyway
    packagekit = None

R, F = 13, 18
SEL = "cowsay;3.8.4-6.fc45;noarch;installed:fedora"


@unittest.skipIf(packagekit is None, "python3-gobject is not installed")
class PackageKitTests(unittest.TestCase):
    def test_split_id(self):
        self.assertEqual(packagekit.split_id(SEL), {"id": SEL, "name": "cowsay", "version": "3.8.4-6.fc45", "arch": "noarch", "repo": "fedora"})
        self.assertEqual(packagekit.split_id("sudo;1.9;x86_64;installed:e27ff145d4ab4ee1a6b743d1536ff661")["repo"], "")
        self.assertEqual(packagekit.split_id("cowsay;3.03;all;manual:debian-stable-main")["repo"], "debian-stable-main")

    def test_names(self):
        for ok in ("cowsay", "perl-Text-Tabs+Wrap", "libstdc++", "python3.12", "gcc-c++"):
            self.assertTrue(packagekit.NAME_RE.match(ok), ok)
        for bad in ("-rf", "a b", "x;y", "", "../etc", "a\nb", "x" * 300):
            self.assertFalse(packagekit.NAME_RE.match(bad), bad)

    def test_roles_and_order(self):
        pkgs = [(R, "perl;5;x86_64;installed:fedora", "Perl"), (R, SEL, "cow"), (R, "cowthink;1;noarch;installed:fedora", "x"), (R, SEL, "cow")]
        out = packagekit.assess([SEL], pkgs, {"cowthink"}, {"perl"}, None, set(), set())
        self.assertEqual(out["blocked"], [])
        self.assertEqual([(p["name"], p["role"]) for p in out["plan"]], [("cowsay", "selected"), ("cowthink", "dependent"), ("perl", "unused")])
        unknown = packagekit.assess([SEL], pkgs, None, None, None, set(), set())
        self.assertEqual({p["role"] for p in unknown["plan"]}, {"selected", "other"})
        # Debian's RequiredBy didn't report that cowsay needs perl: unexplained, so not called unused
        out = packagekit.assess(["perl;5;amd64;auto:debian"], [(R, "perl;5;amd64;auto:debian", ""), (R, "cowsay;3;all;manual:debian", "")], set(), set(), None, set(), set())
        self.assertEqual([p["role"] for p in out["plan"]], ["selected", "other"])

    def test_empty_plan_is_a_refusal(self):
        # dnf5's PackageKit backend answers a removal it won't do with an empty plan and success
        out = packagekit.assess(["dnf5;5;x86_64;installed:fedora"], [], set(), set(), None, set(), set())
        self.assertEqual(out["blocked"], ["The package manager won't remove dnf5. The system may protect it."])
        need = [f"p{i}" for i in range(10)]
        out = packagekit.assess(["perl;5;x86_64;installed:fedora"], [], set(), set(), None, set(), set(), needed_by={"perl", *need})
        self.assertEqual(out["blocked"], ["The package manager won't remove perl: other installed packages need it (p0, p1, p2, p3, p4, p5, p6, p7 and 2 more). Remove those first."])

    def test_running_kernel(self):
        pkgs = [(R, "kernel-core;7.3.8-300.fc45;x86_64;installed:updates", ""), (R, "kernel-core;7.3.7-300.fc45;x86_64;installed:updates", "")]
        out = packagekit.assess(["kernel-core;7.3.8-300.fc45;x86_64;installed:updates"], pkgs, set(), set(), None, set(), set(), kernel="7.3.8-300.fc45.x86_64")
        self.assertEqual(out["blocked"], ["The kernel this computer is running now: kernel-core."])
        out = packagekit.assess(["kernel-core;7.3.7-300.fc45;x86_64;installed:updates"], pkgs[1:], set(), set(), None, set(), set(), kernel="7.3.8-300.fc45.x86_64")
        self.assertEqual(out["blocked"], [])
        deb = [(R, "linux-image-6.12.9-amd64;6.12.9-1;amd64;installed:debian", "")]
        out = packagekit.assess([deb[0][1]], deb, set(), set(), None, set(), set(), kernel="6.12.9-amd64")
        self.assertIn("running now: linux-image-6.12.9-amd64", out["blocked"][0])

    def test_blocks(self):
        pkgs = [(R, SEL, ""), (R, "sudo;1;x86_64;installed:fedora", ""), (12, "other;1;noarch;fedora", "")]
        out = packagekit.assess([SEL], pkgs, set(), set(), None, {"sudo"}, set())
        self.assertEqual(len(out["blocked"]), 2)
        self.assertIn("install or change other packages (other)", out["blocked"][0])
        self.assertIn("Protected by the system's package manager: sudo", out["blocked"][1])
        out = packagekit.assess(["bash;5;amd64;manual:debian"], [], set(), set(), (20, "essential packages: bash "), set(), {"bash"})
        self.assertEqual(out["blocked"], ["The package manager refused: essential packages: bash", "Essential to the operating system: bash."])
        out = packagekit.assess([SEL], [(R, SEL, ""), (R, "login;1;amd64;x", "")], set(), set(), None, set(), {"login"})
        self.assertEqual(out["blocked"], ["Essential to the operating system: login."])

    def test_protected_files(self):
        with tempfile.TemporaryDirectory() as d, tempfile.TemporaryDirectory() as libdnf:
            with open(os.path.join(d, "a.conf"), "w") as f:
                f.write("# comment\nsudo\n\n  systemd  \n")
            with open(os.path.join(d, "ignored.txt"), "w") as f:
                f.write("cowsay\n")
            with open(os.path.join(libdnf, "protect-systemd.conf"), "w") as f:
                f.write("[main]\nprotected_packages = systemd, systemd-udev\n")
            dnf_conf = os.path.join(libdnf, "dnf.conf.notadropin")
            with open(dnf_conf, "w") as f:
                f.write("[main]\nprotected_packages=grub2-pc shim-x64\ngpgcheck=True\n")
            self.assertEqual(packagekit.dnf_protected(d, [libdnf], [dnf_conf]), {"sudo", "systemd", "systemd-udev", "grub2-pc", "shim-x64"})
        self.assertEqual(packagekit.dnf_protected("/nonexistent", [], []), set())

    def test_dpkg_status(self):
        text = "bash\tyes\tno\trequired\napt\tno\tno\trequired\nlogin\tno\tyes\trequired\nsystemd\tno\tno\timportant\ncowsay\tno\tno\toptional\n"
        self.assertEqual(packagekit.parse_dpkg_status(text), {"bash", "apt", "login"})


if __name__ == "__main__":
    unittest.main()
