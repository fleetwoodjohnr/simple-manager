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
        for bad in ("-rf", "a b", "x;y", "", "../etc", "a\nb", "x" * 300, "cowsay\n"):
            self.assertFalse(packagekit.NAME_RE.fullmatch(bad), bad)
            with self.assertRaises(packagekit.Error):
                packagekit.check_name({"name": bad})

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


TZ = "tzdata;2026f-1.fc45;noarch;updates"
# GetUpdateDetail as seen from Fedora 45's dnf5 backend (container probe)
TZ_DETAIL = (TZ, [], [], [], ["https://bugzilla.redhat.com/show_bug.cgi?id=2562623"], [], 1, "Update to tzdata-2026f", "", 1, "2026-11-07", "2026-11-07")


@unittest.skipIf(packagekit is None, "python3-gobject is not installed")
class UpdateTests(unittest.TestCase):
    def test_security_is_unknown_when_untyped(self):
        self.assertEqual(packagekit.security_of(2, []), "unknown")  # dnf5: no type at all
        self.assertEqual(packagekit.security_of(2, ["https://cve/1"]), "yes")
        self.assertEqual(packagekit.security_of(8, []), "yes")
        self.assertEqual(packagekit.security_of(6, []), "no")  # a bugfix, as typed by the package manager

    def test_describe(self):
        u = packagekit.describe_updates([(2, TZ, "Timezone data")], [TZ_DETAIL], {("tzdata", "noarch"): "2026c-2.fc45"})[0]
        self.assertEqual((u["name"], u["version"], u["installed"], u["repo"], u["security"], u["restart"], u["issued"]),
                         ("tzdata", "2026f-1.fc45", "2026c-2.fc45", "updates", "unknown", None, "2026-11-07"))
        self.assertEqual(u["notes"], "Update to tzdata-2026f")

    def test_update_plan_blocks(self):
        none = packagekit.assess_update([TZ], [(11, TZ, "tz")], None, set(), set())
        self.assertEqual((none["blocked"], [p["action"] for p in none["plan"]]), ([], ["update"]))
        b = packagekit.assess_update([TZ], [(11, TZ, "tz"), (15, "sudo;1;x86_64;installed:fedora", "s")], None, {"sudo"}, set())["blocked"]
        self.assertTrue(any("protects: sudo" in x for x in b), b)
        b = packagekit.assess_update(["x;2;noarch;smtest"], [(11, "x;2;noarch;smtest", "x")], None, set(), set(), lambda plan: {p["id"]: (p["repo"], "off") for p in plan})["blocked"]
        self.assertIn("Signature checking is turned off for smtest, so x can't be verified.", b)
        b = packagekit.assess_update([TZ], [], None, set(), set())["blocked"]
        self.assertEqual(b, ["The package manager won't update tzdata now."])
        b = packagekit.assess_update([TZ], [(20, TZ, "tz")], None, set(), set())["blocked"]
        self.assertIn("It would downgrade packages.", b)

    def test_dnf5_repo_dump(self):
        dump = ('======== "updates" repository configuration: ========\nbaseurl = \ngpgcheck = 1\npkg_gpgcheck = 1\n'
                '======== "smtest" repository configuration: ========\npkg_gpgcheck = 0\n'
                '======== "odd" repository configuration: ========\nname = no setting at all\n')
        self.assertEqual(packagekit.parse_dnf5_repo_dump(dump), {"updates": True, "smtest": False, "odd": False})

    def test_apt_config(self):
        c = packagekit.parse_apt_config('Dir "/";\nDir::Etc "etc/apt";\nDir::Etc::sourcelist "sources.list";\nDir::Etc::sourceparts "sources.list.d";\nAcquire::AllowInsecureRepositories "0";\n')
        self.assertEqual(packagekit.apt_source_paths(c), ["/etc/apt/sources.list", "/etc/apt/sources.list.d"])
        self.assertFalse(any(packagekit._on(c.get(k, "")) for k in packagekit.INSECURE_APT))

    def test_package_files(self):
        a = lambda pkgs, err=None, unv=lambda plan: {}: packagekit.assess_file("sm-gh", pkgs, err, {"sudo"}, set(), unv)["blocked"]
        self.assertEqual(a([(11, "sm-gh;2-1;noarch;@commandline", "t")]), [])
        self.assertEqual(a([(11, "sm-gh;2;all;local", "t"), (12, "cowsay;3;all;+auto:debian-stable-main", "c")]), [])
        # A release holding another package: never, whatever it is.
        self.assertIn("The file holds sudo, not sm-gh, so it isn't installed.", a([(11, "sudo;99-1;noarch;@commandline", "evil")]))
        # apt: a file whose package isn't installed is "+manual:local"; a local-folder repository is "local" too.
        self.assertEqual(a([(12, "sudo;99;all;+manual:local", "evil")], unv=lambda plan: 1 / 0), ["The file holds sudo, not sm-gh, so it isn't installed."])
        self.assertEqual(a([(11, "sm-gh;3;all;local", "t"), (12, "dep;1;all;local", "d")], unv=lambda plan: {p["id"]: ("file:/r", "off") for p in plan})[-1:],
                         ["The file holds dep, sm-gh, not sm-gh, so it isn't installed."])
        self.assertIn("It would downgrade packages.", a([(20, "sm-gh;1-1;noarch;@commandline", "t")]))
        self.assertIn("It wouldn't update the installed sm-gh.", a([(12, "sm-gh;2-1;x86_64;@commandline", "t")]))
        self.assertIn("It would remove other packages: other.", a([(11, "sm-gh;2-1;noarch;@commandline", "t"), (15, "other;1;noarch;installed:fedora", "o")]))
        # Dependencies from repositories are checked like any update; the file itself was checked by its checksum.
        seen = []
        b = a([(11, "sm-gh;2;all;local", "t"), (12, "dep;1;all;+auto:x", "d")], unv=lambda plan: seen.extend(p["name"] for p in plan) or {p["id"]: ("x", "off") for p in plan})
        self.assertEqual(seen, ["dep"])
        self.assertEqual(b, ["Signature checking is turned off for x, so dep can't be verified."])
        self.assertEqual(a([], (50, "Local packages cannot be authenticated")), ["The package manager refused: Local packages cannot be authenticated"])
        for bad in ({"path": "rel/x.rpm", "name": "a"}, {"path": "/x.rpm\n", "name": "a"}, {"path": "/a/../x.rpm", "name": "a"}, {"path": "/x.tar.gz", "name": "a"}, {"path": "/etc/hostname", "name": "a"}):
            with self.assertRaises(packagekit.Error):
                packagekit.check_file(bad)

    def test_new_files(self):
        a = lambda pkgs, installed=(), err=None, unv=lambda plan: {}: packagekit.assess_new_file(pkgs, err, {"sudo"}, set(), unv, installed=installed)
        ok = a([(12, "sm-new;1-1;noarch;@commandline", "t"), (12, "dep;1;noarch;fedora", "d")])
        self.assertEqual((ok["blocked"], ok["name"]), ([], "sm-new"))
        self.assertEqual(a([(12, "sm-new;1;all;+manual:local", "t")])["blocked"], [])  # apt
        # A "new" file naming an installed package: an update, a downgrade or a reinstall, never a fresh install
        evil = "sudo is already installed, so this file isn't installed. Update it from Updates instead."
        self.assertIn(evil, a([(11, "sudo;99-1;noarch;@commandline", "evil")], installed={"sudo"})["blocked"])
        self.assertIn(evil, a([(19, "sudo;1.9-1;x86_64;@commandline", "evil")], installed={"sudo"})["blocked"])  # a reinstall
        self.assertIn("It would downgrade packages.", a([(20, "sm-gh;1-1;noarch;@commandline", "t")], installed={"sm-gh"})["blocked"])
        # Not installed, but the distribution provides it: not from a release file
        self.assertEqual(packagekit.assess_new_file([(12, "sudo;99;all;+manual:local", "evil")], None, set(), set(), offered=["http://deb.debian.org/debian trixie/main amd64 Packages"])["blocked"],
                         ["sudo is offered by http://deb.debian.org/debian trixie/main amd64 Packages, so this file isn't installed. Install it from there."])
        self.assertIn("It would remove other packages: other.", a([(12, "sm-new;1;noarch;@commandline", "t"), (15, "other;1;noarch;installed:fedora", "o")])["blocked"])
        self.assertIn("The file holds a, b: Simple Manager installs files that hold one package.", a([(12, "a;1;noarch;@commandline", "t"), (12, "b;1;noarch;@commandline", "t")])["blocked"])
        # Dependencies from repositories are checked like any update
        seen = []
        b = a([(12, "sm-new;1;all;local", "t"), (11, "sm-unsigned;2;all;+auto:x", "d")], unv=lambda plan: seen.extend(p["name"] for p in plan) or {p["id"]: ("x", "off") for p in plan})
        self.assertEqual((seen, b["blocked"]), (["sm-unsigned"], ["Signature checking is turned off for x, so sm-unsigned can't be verified."]))

    def test_details_later(self):
        pkgs = [(2, "a;2;noarch;updates", "a"), (8, "b;2;noarch;updates", "b")]
        d = ("a;2;noarch;updates", [], [], [], [], ["CVE-2026-1"], 0, "Fixes", "", 0, "2026-12-01", "")
        a, b = packagekit.describe_updates(pkgs, [d], {}, {"a;2;noarch;updates"})
        self.assertEqual((a["name"], a["later"], a["security"], a["notes"]), ("a", False, "yes", "Fixes"))
        self.assertEqual((b["name"], b["later"], b["security"]), ("b", True, "yes"))  # still known from the package's own type
        self.assertFalse(packagekit.describe_updates(pkgs, [], {})[0]["later"])

    def test_namesakes(self):
        # Fedora 45: its simple-mail is a Qt library; the app Simple Mail, installed from a file, has the same name
        home = {"simple-mail;0.1.3-1;x86_64;installed": "https://github.com/fleetwoodjohnr/simple-mail", "simple-mail;3.1.0-5.fc45;x86_64;fedora": "https://github.com/cutelyst/simple-mail",
                "tool;1;x86_64;installed": "https://github.com/a/tool", "tool;2;x86_64;fedora": "https://GitHub.com/A/tool.git"}

        def ask(installed, offered):
            gen = packagekit._namesakes(installed, offered)
            try:
                req = next(gen)
                gen.send({"about": [{"package-id": p, "url": u} for p, u in home.items() if any(q.startswith(p) for q in req[2][0])]})
            except StopIteration as stop:
                return stop.value
        offered = ["simple-mail;3.1.0-5.fc45;x86_64;fedora", "tool;2;x86_64;fedora", "bash;6;x86_64;fedora"]
        self.assertEqual(ask(["simple-mail;0.1.3-1;x86_64;installed:@commandline", "tool;1;x86_64;installed:@commandline", "bash;5;x86_64;installed:fedora"], offered),
                         {"simple-mail;3.1.0-5.fc45;x86_64;fedora": "https://github.com/cutelyst/simple-mail"})
        self.assertEqual(ask(["simple-mail;3.0;x86_64;installed:fedora"], offered), {})  # from the repository itself: its own update
        for a, b in ((None, "https://github.com/a/b"), ("https://www.gnu.org/software/bash", "https://github.com/a/b"), ("https://github.com/a/b/", "http://github.com/a/b#readme")):
            self.assertFalse(packagekit.other_project(a, b))

    def test_apt_policy(self):
        policy = lambda *table: "hello:\n  Installed: 0.1\n  Candidate: 2.10-5\n  Version table:\n" + "\n".join(table) + "\n"
        # Debian 13 container: a deb installed from a file, and one that shadows an archive package
        self.assertEqual(packagekit.parse_apt_policy(policy(" *** 2 100", "        100 /var/lib/dpkg/status")), [])
        self.assertEqual(packagekit.parse_apt_policy(policy("     2.10-5 500", "        500 http://deb.debian.org/debian trixie/main amd64 Packages", " *** 0.1 100", "        100 /var/lib/dpkg/status")),
                         ["http://deb.debian.org/debian trixie/main amd64 Packages"])
        self.assertEqual(packagekit.parse_apt_policy(policy("     2 500", "        500 file:/unsigned ./ Packages", " *** 1 100", "        100 /var/lib/dpkg/status")), ["file:/unsigned ./ Packages"])

    def test_unverified_messages(self):
        b = packagekit.assess_update(["x;2;noarch;gone"], [(11, "x;2;noarch;gone", "x")], None, set(), set(), lambda plan: {p["id"]: (p["repo"], "unknown") for p in plan})["blocked"]
        self.assertEqual(b, ["Simple Manager couldn't confirm that gone checks signatures, so x can't be verified."])

    def test_apt_sources(self):
        files = [
            ("/etc/apt/sources.list.d/a.list", "deb [trusted=yes] file:/repo ./\n# deb [trusted=yes] http://x/\ndeb [arch=amd64 signed-by=/k.gpg] https://ok/ x main\n"),
            ("/etc/apt/sources.list.d/b.sources", "Types: deb\nURIs: http://deb.debian.org/debian\nSuites: trixie\nSigned-By: /k\n\nTypes: deb\nURIs: https://bad.example/ https://bad2.example\nTrusted: yes\n\nURIs: https://off.example\nTrusted: yes\nEnabled: no\n"),
        ]
        self.assertEqual(packagekit.parse_apt_sources(files), ["file:/repo", "https://bad.example", "https://bad2.example"])
        uris = packagekit.parse_print_uris("'file:/repo/./sm-unsigned_2_all.deb' sm-unsigned_2_all.deb 652 SHA256:4c05\n'http://deb.debian.org/debian-security/pool/x/libzstd1_1.5.7_amd64.deb' libzstd1_1.5.7_amd64.deb 1 SHA256:aa\n")
        self.assertEqual(uris["sm-unsigned_2_all.deb"], "file:/repo/./sm-unsigned_2_all.deb")

    def test_ids(self):
        self.assertEqual(packagekit.check_ids({"ids": [TZ, TZ]}), [TZ])
        for bad in ([], ["tzdata"], ["-x;1;noarch;r"], ["a;1;x86_64;r;extra"], [TZ + "\n"], "x"):
            with self.assertRaises(packagekit.Error, msg=repr(bad)):
                packagekit.check_ids({"ids": bad})


@unittest.skipIf(packagekit is None, "python3-gobject is not installed")
class LockTests(unittest.TestCase):
    def test_holders(self):
        with tempfile.TemporaryDirectory() as d:
            lock = os.path.join(d, "system-repo.lock")
            open(lock, "w").close()
            ino = os.stat(lock).st_ino
            for pid, comm in ((100, "dnf5"), (200, "packagekitd")):
                os.makedirs(os.path.join(d, "proc", str(pid)))
                with open(os.path.join(d, "proc", str(pid), "comm"), "w") as f:
                    f.write(comm + "\n")
            with open(os.path.join(d, "locks"), "w") as f:
                f.write(f"1: POSIX  ADVISORY  READ 100 00:27:{ino} 0 EOF\n"
                        f"2: POSIX  ADVISORY  READ 200 00:27:{ino} 0 EOF\n"  # PackageKit's own: never blocks itself
                        f"3: POSIX  ADVISORY  READ 300 00:27:{ino + 1} 0 EOF\n"  # another file
                        f"4: OFDLCK ADVISORY  READ -1 00:2a:{ino} 0 EOF\n"
                        f"4: -> POSIX  ADVISORY  WRITE 400 00:27:{ino} 0 EOF\n")
            held = packagekit.dnf_lock_holders(lock, os.path.join(d, "locks"), os.path.join(d, "proc"))
            self.assertEqual(held, [100, -1, 400])
            self.assertEqual(packagekit.dnf_lock_holders(os.path.join(d, "none"), os.path.join(d, "locks")), [])

    def test_refused(self):
        msg = 'Failed to acquire system repo lock for writing, lock located at "/var/lib/dnf/system-repo.lock"'
        self.assertTrue(packagekit.lock_refused((16, msg)))
        self.assertTrue(packagekit.lock_refused((26, "")))
        self.assertFalse(packagekit.lock_refused((16, "The package is blocked by a rule")))
        self.assertFalse(packagekit.lock_refused(None))

    def test_waits_then_retries_once_with_a_fresh_plan(self):
        lock = (16, "Failed to acquire system repo lock for writing")
        plans, held = [], [[7], []]
        real = packagekit.dnf_lock_holders
        packagekit.dnf_lock_holders = lambda: held.pop(0) if held else []
        try:
            def planned():
                yield ("Resolve", "(tas)", (), False)
                plans.append(1)
                return {"plan": [{"id": "a"}], "blocked": []}

            def run(results):
                gen = packagekit._reviewed(planned, ["a"], "changed", lambda plan: ("InstallFiles", "(tas)", (0, ["/f.rpm"]), True))
                seen, value = [], None
                try:
                    while True:
                        req = gen.send(value)
                        seen.append(req[0])
                        value = results.pop(0) if req[0] == "InstallFiles" else None
                except StopIteration as stop:
                    return stop.value[1], seen

            r, seen = run([{"error": lock}, {"error": None}])
            self.assertEqual(seen, ["Resolve", packagekit.WAIT, "InstallFiles", "Resolve", "InstallFiles"])
            self.assertEqual((r["error"], len(plans)), (None, 2))
            r, seen = run([{"error": lock}, {"error": lock}])
            self.assertEqual(r["error"], (16, packagekit.LOCK_MESSAGE))
            self.assertEqual(seen.count("InstallFiles"), 2)
        finally:
            packagekit.dnf_lock_holders = real


@unittest.skipIf(packagekit is None, "python3-gobject is not installed")
class FilesTogetherTests(unittest.TestCase):
    """Several GitHub release files in one transaction, so an unsigned-file password is asked once."""

    def drive(self, gen, answers):
        """Feeds each yielded transaction the next answer; returns (result, requests seen)."""
        seen, value = [], None
        try:
            while True:
                req = gen.send(value)
                seen.append(req)
                value = answers.pop(0) if req[0] != packagekit.WAIT else None
        except StopIteration as stop:
            return stop.value, seen

    def setUp(self):
        self.saved = packagekit.dnf_protected, packagekit.dpkg_essential, packagekit.unverified_sources, packagekit.dnf_lock_holders
        packagekit.dnf_protected = lambda: set()
        packagekit.dpkg_essential = lambda names: set()
        packagekit.unverified_sources = lambda plan: {}
        packagekit.dnf_lock_holders = lambda: []

    def tearDown(self):
        packagekit.dnf_protected, packagekit.dpkg_essential, packagekit.unverified_sources, packagekit.dnf_lock_holders = self.saved

    A, B = "sm-a;2-1;noarch;@commandline", "sm-b;5-1;noarch;@commandline"
    files = [("/f/sm-a-2.rpm", "sm-a"), ("/f/sm-b-5.rpm", "sm-b")]

    def sim(self, *ids):
        return {"packages": [(11, i, "") for i in ids], "error": None}

    def test_a_package_a_feature_needs(self):
        cast, lib = "gnome-network-displays;0.99.0-3.fc45;x86_64;fedora", "gstreamer1-rtsp-server;1.28-1;x86_64;fedora"
        none, offers = {"packages": [], "error": None}, {"packages": [(2, cast, ""), (2, "gnome-network-displays-devel;1;x86_64;fedora", "")], "error": None}
        sim = {"packages": [(12, cast, ""), (12, lib, "")], "error": None}
        plan, seen = self.drive(packagekit._plan_add("gnome-network-displays"), [none, offers, sim])
        self.assertEqual((plan["blocked"], plan["selected"], [(p["name"], p["action"], p["role"]) for p in plan["plan"]]),
                         ([], [cast], [("gnome-network-displays", "install", "selected"), ("gstreamer1-rtsp-server", "install", "other")]))
        self.assertEqual(seen[2][2], (packagekit.FLAG_ONLY_TRUSTED | packagekit.FLAG_SIMULATE, [cast]))
        # installed for real: signed packages only, and looked at afterwards
        have = {"packages": [(1, "gnome-network-displays;0.99.0-3.fc45;x86_64;installed:fedora", "")], "error": None}
        out, seen = self.drive(packagekit._add("gnome-network-displays", [cast, lib]), [none, offers, sim, {"error": None, "exit": 1}, have])
        self.assertEqual((out, seen[3][:1] + seen[3][2:]), ({"installed": True, "error": None}, ("InstallPackages", (packagekit.FLAG_ONLY_TRUSTED, [cast]), True)))
        # apt names the one that was asked for differently in its simulation
        apt = "gnome-network-displays;0.96.0-1;amd64;debian-stable-main"
        plan, _ = self.drive(packagekit._plan_add("gnome-network-displays"), [none, {"packages": [(2, apt, "")], "error": None},
                             {"packages": [(12, apt.replace(";debian", ";+manual:debian"), ""), (12, "libavahi;1;amd64;+auto:debian-stable-main", "")], "error": None}])
        self.assertEqual((plan["blocked"], [(p["id"], p["role"]) for p in plan["plan"]][0]), ([], (apt, "selected")))
        # nothing goes for it, it isn't there twice, and a plan that changed is refused
        plan, _ = self.drive(packagekit._plan_add("gnome-network-displays"), [none, offers, {"packages": [(12, cast, ""), (13, "vlc;1;x86_64;installed:x", "")], "error": None}])
        self.assertEqual(plan["blocked"], ["It would remove other packages: vlc."])
        self.assertEqual(self.drive(packagekit._plan_add("gnome-network-displays"), [have])[0]["blocked"], ["gnome-network-displays is already installed."])
        self.assertIn("don't offer", self.drive(packagekit._plan_add("gnome-network-displays"), [none, none])[0]["blocked"][0])
        with self.assertRaises(packagekit.Error):
            self.drive(packagekit._add("gnome-network-displays", [cast]), [none, offers, sim])
        for bad in ("sudo", "gnome-network-displays ", "", None):
            with self.assertRaises(packagekit.Error, msg=repr(bad)):
                packagekit.plan_add({"name": bad}, None)

    def test_several_packages_in_one_removal(self):
        self.assertEqual(packagekit.check_names({"names": ["sm-b", "sm-a"]}), ["sm-a", "sm-b"])
        self.assertEqual(packagekit.check_names({"name": "sm-a"}), ["sm-a"])
        for bad in ({"names": []}, {"names": ["a", "a"]}, {"names": ["a", "-rf"]}, {"names": "a"}, {"names": ["x"] * 201}, {"names": [1]}):
            with self.assertRaises(packagekit.Error, msg=repr(bad)):
                packagekit.check_names(bad)
        pid = lambda n: f"{n};1-1;x86_64;installed:fedora"
        pk = lambda *ns: {"packages": [(1, pid(n), "") for n in ns], "error": None}
        gone = lambda *ns: {"packages": [(packagekit.INFO_REMOVING, pid(n), "") for n in ns], "error": None}
        plan, seen = self.drive(packagekit._plan(["sm-a", "sm-b"]), [pk("sm-a", "sm-b"), gone("sm-a", "sm-b"), pk(), pk(), gone("sm-a", "sm-b"), pk(), pk("glibc")])
        self.assertEqual(seen[1][2][1], sorted(plan["selected"]))  # one simulated transaction for both
        self.assertEqual(sorted(plan["selected"]), [pid("sm-a"), pid("sm-b")])
        self.assertEqual((plan["blocked"], plan["stays"]), ([], ["glibc"]))
        # one of them gone since the list was read: refused, nothing planned
        with self.assertRaises(packagekit.Error):
            self.drive(packagekit._plan(["sm-a", "sm-b"]), [pk("sm-a")])

    def test_a_removal_names_what_it_leaves_unused_and_what_stays(self):
        # sm-app needs sm-lib (which needs sm-deep) and glibc; old-junk was unneeded before, and dnf5's autoremove
        # takes it too: not this removal's doing
        pid = lambda n: f"{n};1-1;x86_64;installed:fedora"
        pk = lambda *ns: {"packages": [(1, pid(n), "") for n in ns], "error": None}
        answers = [pk("sm-app"), pk("sm-app"), pk("sm-app", "sm-lib", "sm-deep", "old-junk"),
                   pk("sm-lib", "glibc"), pk("sm-deep", "glibc"), pk("glibc"), pk("sm-lib", "glibc")]
        plan, seen = self.drive(packagekit._plan("sm-app"), answers)
        self.assertEqual((plan["left_unused"], plan["stays"]), (["sm-deep", "sm-lib"], ["glibc"]))
        self.assertEqual([r[0] for r in seen], ["Resolve", "RemovePackages", "RemovePackages", "DependsOn", "DependsOn", "DependsOn", "DependsOn"])

    def test_each_file_then_together(self):
        plan, seen = self.drive(packagekit._plan_files(self.files), [self.sim(self.A), self.sim(self.B), self.sim(self.A, self.B)])
        self.assertEqual([r[2][1] for r in seen], [["/f/sm-a-2.rpm"], ["/f/sm-b-5.rpm"], ["/f/sm-a-2.rpm", "/f/sm-b-5.rpm"]])
        self.assertEqual((plan["blocked"], sorted(p["id"] for p in plan["plan"])), ([], [self.A, self.B]))

    def test_a_file_holding_the_other_apps_package_is_refused_before_the_combined_plan(self):
        # sm-a's release file holds sm-b: together the names would still match, so each file is checked alone
        plan, seen = self.drive(packagekit._plan_files(self.files), [self.sim(self.B), self.sim(self.A)])
        self.assertEqual(len(seen), 2)
        self.assertIn("sm-a: The file holds sm-b, not sm-a, so it isn't installed.", plan["blocked"])

    def test_combined_must_update_every_name(self):
        r = packagekit.assess_file(["sm-a", "sm-b"], [(11, self.A, ""), (12, "sm-b;5-1;noarch;@commandline", "")], None, set(), set())
        self.assertEqual(r["blocked"], ["It wouldn't update the installed sm-b."])
        r = packagekit.assess_file(["sm-a", "sm-b"], [(11, self.A, "")], None, set(), set())
        self.assertEqual(r["blocked"], ["The file holds sm-a, not sm-a, sm-b, so it isn't installed."])

    def test_one_install_transaction_then_each_version_checked(self):
        sims = [self.sim(self.A), self.sim(self.B), self.sim(self.A, self.B)]
        installed = {"packages": [(1, "sm-a;2-1;noarch;installed:@commandline", ""), (1, "sm-b;4-1;noarch;installed:@commandline", "")], "error": None}
        out, seen = self.drive(packagekit._install_files(self.files, [self.A, self.B]), sims + [{"error": None, "exit": 1}, installed])
        installs = [r for r in seen if r[0] == "InstallFiles" and r[3]]
        self.assertEqual([(r[2][0], r[2][1]) for r in installs], [(0, ["/f/sm-a-2.rpm", "/f/sm-b-5.rpm"])])
        self.assertEqual(out["updated"], {"sm-a": True, "sm-b": False})

    def test_requests(self):
        with tempfile.TemporaryDirectory() as d:
            a, b = os.path.join(d, "a.rpm"), os.path.join(d, "b.rpm")
            open(a, "w").close()
            open(b, "w").close()
            self.assertEqual(packagekit.check_files({"files": [{"path": a, "name": "x"}, {"path": b, "name": "y"}]}), [(a, "x"), (b, "y")])
            for bad in ({}, {"files": []}, {"files": [{"path": a, "name": "x"}, {"path": a, "name": "y"}]},
                        {"files": [{"path": a, "name": "x"}, {"path": b, "name": "x"}]},
                        {"files": [{"path": a, "name": "x"}] * 65}, {"files": ["x"]}, {"files": [{"path": "/etc/hostname", "name": "x"}]}):
                with self.assertRaises(packagekit.Error, msg=repr(bad)):
                    packagekit.check_files(bad)
