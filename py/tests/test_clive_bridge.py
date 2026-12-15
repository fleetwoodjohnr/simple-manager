"""clive_bridge: what may be asked of CLIVE, and a conversation with a stand-in service on a private bus."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)
import clive_bridge  # noqa: E402


class RequestTests(unittest.TestCase):
    def test_a_chat_is_the_only_thing_that_can_be_asked(self):
        self.assertEqual(clive_bridge.request("state", {}), {"op": "state"})
        self.assertEqual(clive_bridge.request("submit", {"message": "hi"}), {"op": "submit", "message": "hi", "conversation": "", "attachments": []})
        self.assertEqual(clive_bridge.request("approve", {"id": "a", "version": 2}), {"op": "approve", "id": "a", "version": 2})
        self.assertEqual(clive_bridge.request("confirm", {"id": "a:1:0", "approved": False}), {"op": "confirm", "id": "a:1:0", "approved": False})
        for op in ("configure", "access_set", "settings", "mail_account_add", "validate", "draft_add", "usage_clear", "", None):
            with self.subTest(op):
                with self.assertRaises(ValueError):
                    clive_bridge.request(op, {})

    def test_bad_values_are_refused(self):
        for op, params in (("submit", {"message": ""}), ("submit", {"message": "x" * 8001}), ("submit", {"message": 5}),
                           ("submit", {"message": "hi", "conversation": 5}), ("approve", {"id": "a", "version": True}),
                           ("approve", {"id": "", "version": 1}), ("confirm", {"id": "a", "approved": "yes"}),
                           ("view", {}), ("delete", {"conversation": "x" * 101})):
            with self.subTest(op=op, params=params):
                with self.assertRaises(ValueError):
                    clive_bridge.request(op, params)
        self.assertEqual(clive_bridge.request("view", {"conversation": ""}), {"op": "view", "conversation": ""})
        # attachments and a staged draft are never passed on, whatever the page sends
        self.assertEqual(clive_bridge.request("submit", {"message": "hi", "attachments": ["/etc/passwd"], "use_draft": True})["attachments"], [])


STAND_IN = textwrap.dedent('''
    import json, sys
    from gi.repository import Gio, GLib
    XML = '<node><interface name="org.jrf.DesktopStudio.Clive1"><method name="Call"><arg name="request" type="s" direction="in"/><arg name="response" type="s" direction="out"/></method></interface></node>'
    seen = open(sys.argv[1], "a")
    def call(conn, sender, path, iface, method, params, inv):
        req = json.loads(params.unpack()[0])
        seen.write(json.dumps(req) + "\\n"); seen.flush()
        out = {"ok": False, "error": "no"} if req["op"] == "cancel" else {"ok": True, "result": {"status": "idle", "messages": []}}
        inv.return_value(GLib.Variant("(s)", (json.dumps(out),)))
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    bus.register_object("/org/jrf/DesktopStudio/Clive", Gio.DBusNodeInfo.new_for_xml(XML).interfaces[0], call, None, None)
    Gio.bus_own_name_on_connection(bus, "org.jrf.DesktopStudio.Clive", Gio.BusNameOwnerFlags.NONE, None, None)
    print("ready", flush=True)
    GLib.MainLoop().run()
''')

ASK = textwrap.dedent('''
    import json, sys
    sys.path.insert(0, sys.argv[1])
    from gi.repository import GLib
    import clive_bridge
    loop = GLib.MainLoop(); out = []
    def done(r): out.append(["ok", r]); loop.quit()
    def err(m): out.append(["error", m]); loop.quit()
    clive_bridge.call(sys.argv[2], json.loads(sys.argv[3]), done, err)
    GLib.timeout_add_seconds(10, loop.quit)
    loop.run()
    print(json.dumps(out))
''')


@unittest.skipUnless(shutil.which("dbus-run-session"), "needs dbus-run-session")
class BusTests(unittest.TestCase):
    def run_session(self, script):
        return subprocess.run(["dbus-run-session", "--", sys.executable, "-I", "-c", script], capture_output=True, text=True, timeout=60,
                              env={"PATH": os.environ["PATH"], "HOME": tempfile.gettempdir()})

    def test_a_stand_in_service_is_asked_and_its_errors_come_back_as_words(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = os.path.join(tmp, "seen")
            script = textwrap.dedent(f'''
                import json, subprocess, sys, time
                svc = subprocess.Popen([sys.executable, "-I", "-c", {STAND_IN!r}, {log!r}], stdout=subprocess.PIPE, text=True)
                svc.stdout.readline()
                def ask(op, params):
                    r = subprocess.run([sys.executable, "-I", "-c", {ASK!r}, {HERE!r}, op, json.dumps(params)], capture_output=True, text=True, timeout=30)
                    return json.loads(r.stdout)
                print(json.dumps([ask("state", {{}}), ask("cancel", {{}}), ask("submit", {{"message": "hello"}}), ask("configure", {{}})]))
                svc.kill()
            ''')
            r = self.run_session(script)
            answers = json.loads(r.stdout.strip().splitlines()[-1])
            self.assertEqual(answers[0], [["ok", {"status": "idle", "messages": []}]])
            self.assertEqual(answers[1], [["error", "no"]])
            self.assertEqual(answers[2][0][0], "ok")
            self.assertEqual(answers[3][0][0], "error")  # refused before it reached the bus
            with open(log) as handle:
                seen = [json.loads(line)["op"] for line in handle]
            self.assertEqual(seen, ["state", "cancel", "submit"])

    def test_not_running_says_so_and_does_not_start_it(self):
        script = textwrap.dedent(f'''
            import json, subprocess, sys
            r = subprocess.run([sys.executable, "-I", "-c", {ASK!r}, {HERE!r}, "state", "{{}}"], capture_output=True, text=True, timeout=30)
            print(r.stdout)
        ''')
        out = json.loads(self.run_session(script).stdout.strip().splitlines()[-1])
        self.assertEqual(out[0][0], "error")
        self.assertIn("isn’t running", out[0][1])


if __name__ == "__main__":
    unittest.main()
