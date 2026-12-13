import importlib.machinery
import importlib.util
import json
import os
import subprocess
import sys
import unittest

PY = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOT = os.path.dirname(PY)


def ask(*lines):
    out = subprocess.run([sys.executable, "-I", os.path.join(PY, "sm_py.py")], input="".join(l + "\n" for l in lines), capture_output=True, text=True, timeout=30)
    return [json.loads(l) for l in out.stdout.splitlines()]


class SidecarProtocolTests(unittest.TestCase):
    def test_hello_and_errors(self):
        hello, unknown, bad, not_obj = ask('{"id":1,"method":"hello"}', '{"id":2,"method":"rm -rf"}', "garbage", '{"id":3,"method":"hello","params":[1]}')
        self.assertEqual(hello["result"]["protocol"], 1)
        self.assertIn("firewall.summary", hello["result"]["methods"])
        self.assertEqual(unknown, {"id": 2, "error": {"code": "unknown-method", "message": "no method 'rm -rf'"}})
        self.assertEqual(bad["error"]["code"], "bad-request")
        self.assertEqual(not_obj["error"]["code"], "bad-request")

    def test_exits_when_stdin_closes(self):
        self.assertEqual(ask(), [])


def load_helper():
    path = os.path.join(ROOT, "packaging", "helper", "simple-manager-helper")
    loader = importlib.machinery.SourceFileLoader("sm_helper", path)
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
    loader.exec_module(module)
    return module


class HelperTests(unittest.TestCase):
    helper = load_helper()

    def test_ruleset_summary(self):
        ruleset = {"nftables": [
            {"metainfo": {"version": "1.1"}},
            {"table": {"family": "inet", "name": "filter"}},
            {"chain": {"family": "inet", "table": "filter", "name": "input", "type": "filter", "hook": "input", "policy": "drop"}},
            {"chain": {"family": "inet", "table": "filter", "name": "out", "type": "filter", "hook": "output", "policy": "accept"}},
            {"chain": {"family": "ip", "table": "nat", "name": "in", "type": "nat", "hook": "input"}},
            {"chain": {"family": "inet", "table": "filter", "name": "x" * 500, "type": "filter", "hook": "input"}},
            "junk",
        ]}
        s = self.helper.summarize_ruleset(ruleset)
        self.assertEqual(s["tables"], 1)
        self.assertEqual([c["policy"] for c in s["input_chains"]], ["drop", "accept"])
        self.assertEqual(len(s["input_chains"][1]["name"]), 64)
        self.assertEqual(self.helper.summarize_ruleset([]), {"tables": 0, "input_chains": []})

    def test_cli_refuses_without_root_and_bad_arguments(self):
        h = os.path.join(ROOT, "packaging", "helper", "simple-manager-helper")
        self.assertEqual(json.loads(subprocess.run([h, "version"], capture_output=True, text=True).stdout), {"protocol": 1})
        if os.geteuid() != 0:
            r = subprocess.run([h, "nft-state"], capture_output=True, text=True)
            self.assertEqual(r.returncode, 2)
        r = subprocess.run([h, "version", "extra"], capture_output=True, text=True)
        self.assertEqual(r.returncode, 2)


if __name__ == "__main__":
    unittest.main()
