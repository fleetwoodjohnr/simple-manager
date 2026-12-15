import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import clive_insights as local


class LocalTools(unittest.TestCase):
    def test_tools_are_read_only_and_take_no_arguments(self):
        self.assertFalse(local.MANAGER.writes)
        for tool in local.TOOLS.values():
            self.assertEqual(tool.capability_for({}), "summary")
            self.assertFalse(tool.spec()["function"]["parameters"]["additionalProperties"])
            self.assertEqual(tool.parameters, {})
        for params in [
            {"tool": "execute", "context": {}}, {"tool": "submit", "context": {}},
            {"tool": "system", "context": {"path": "/tmp"}},
            {"tool": "desktop", "context": {}, "command": "anything"},
            {"tool": "cleanup", "context": {"at": 1, "safe": True, "regenerable": 1, "review": 1, "blocked": 0}},
        ]:
            with self.assertRaises(ValueError):
                local.inspect(params)

    def test_desktop_names_and_content_stay_private(self):
        with tempfile.TemporaryDirectory() as tmp, patch("widgets.monitors", return_value=["DP-1"]):
            path = Path(tmp) / "config.json"
            path.write_text(json.dumps({"version": 5, "widgets": [
                {"type": "system", "monitor": "HDMI-2", "options": {"text": "private"}},
                {"type": "clock", "monitor": "DP-1"},
                {"type": "clock", "monitor": "HDMI-2", "enabled": False},
            ]}))
            before = path.read_bytes()
            with patch.object(local.config, "CONFIG_PATH", str(path)):
                self.assertEqual(local.inspect({"tool": "desktop", "context": {}}), {
                    "kind": "desktop", "widgets": 2, "displays": 1, "missing": 1, "saved": True,
                })
                with patch("widgets.monitors", return_value=[]):
                    self.assertIsNone(local.desktop({}, {})["missing"])
            self.assertEqual(path.read_bytes(), before)

    def test_rejects_extra_fields_and_inconsistent_counts(self):
        data = dict(at=42, findings=3, security=2, critical=1, limitations=0, fixable=0)
        self.assertEqual(local.inspect({"tool": "health", "context": data}), dict(data, kind="health"))
        for invalid in [dict(data, path="private"), dict(data, critical=3), dict(data, at=-1)]:
            with self.assertRaises(ValueError):
                local.inspect({"tool": "health", "context": invalid})
