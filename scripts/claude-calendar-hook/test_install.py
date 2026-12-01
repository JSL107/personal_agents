import json
import os
import plistlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import install as installer


class InstallTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name)
        claude = self.home / ".claude"
        claude.mkdir()
        self.settings_path = claude / "settings.json"
        self.original = {
            "permissions": {"allow": ["Read"]},
            "hooks": {"PostToolUse": [{"matcher": "Edit", "hooks": [{"type": "command", "command": "other-hook"}]}]},
        }
        self.settings_path.write_text(json.dumps(self.original))
        self.python = Path("/usr/bin/python3")
        if not self.python.exists():
            self.python = Path(os.sys.executable)

    def test_install_preserves_other_settings_and_is_idempotent(self):
        first = installer.install(self.home, str(self.python), run_launchctl=False)
        first_bytes = self.settings_path.read_bytes()
        second = installer.install(self.home, str(self.python), run_launchctl=False)
        self.assertEqual(first, second)
        self.assertEqual(self.settings_path.read_bytes(), first_bytes)
        settings = json.loads(first_bytes)
        self.assertEqual(settings["permissions"], self.original["permissions"])
        self.assertEqual(settings["hooks"]["PostToolUse"][0], self.original["hooks"]["PostToolUse"][0])
        for event in installer.EVENTS:
            entries = settings["hooks"][event]
            self.assertEqual(sum(installer.HOOK_NAME in str(entry) for entry in entries), 1)
        self.assertEqual(settings["hooks"]["PostToolUse"][-1]["matcher"], "CronCreate|CronDelete|RemoteTrigger")
        self.assertEqual(first[0].stat().st_mode & 0o777, 0o700)
        with first[2].open("rb") as stream:
            plist = plistlib.load(stream)
        self.assertEqual(plist["StartInterval"], 60)
        self.assertEqual(plist["ProgramArguments"][-1], "--drain")

    def test_existing_hook_entry_is_replaced_without_touching_sibling(self):
        old_path = self.home / ".claude" / "hooks" / installer.HOOK_NAME
        settings = json.loads(self.settings_path.read_text())
        settings["hooks"]["SessionStart"] = [{"matcher": "", "hooks": [{"type": "command", "command": f"python3 {old_path}"}, {"type": "command", "command": "sibling"}]}]
        self.settings_path.write_text(json.dumps(settings))
        installer.install(self.home, str(self.python), run_launchctl=False)
        updated = json.loads(self.settings_path.read_text())
        entries = updated["hooks"]["SessionStart"]
        self.assertEqual(entries[0]["hooks"], [{"type": "command", "command": "sibling"}])
        self.assertEqual(sum(installer.HOOK_NAME in str(entry) for entry in entries), 1)

    def test_launchctl_called_for_changed_plist(self):
        commands = []

        def launch_command(arguments, **_):
            commands.append(arguments)

            class Result:
                returncode = 1 if arguments[1] == "print" else 0

            return Result()

        with patch.object(installer.subprocess, "run", side_effect=launch_command):
            installer.install(self.home, str(self.python), run_launchctl=True)
        self.assertTrue(any(command[1] == "bootstrap" for command in commands))
        self.assertFalse(any(command[1] == "bootout" for command in commands))

    def test_malformed_settings_are_left_untouched(self):
        self.settings_path.write_text("{broken")
        with self.assertRaises(json.JSONDecodeError):
            installer.install(self.home, str(self.python), run_launchctl=False)
        self.assertEqual(self.settings_path.read_text(), "{broken")

    def test_private_config_survives_reinstall_without_secret_in_commands(self):
        environment = {"IDAERI_CALENDAR_BASE_URL": "http://localhost:3111", "IDAERI_CALENDAR_CONSOLE_TOKEN": "private-token"}
        with patch.dict(os.environ, environment, clear=True):
            hook_path, settings_path, plist_path = installer.install(self.home, str(self.python), run_launchctl=False)
        config_path = self.home / ".claude" / "idaeri-calendar-hook" / "config.json"
        self.assertEqual(config_path.parent.stat().st_mode & 0o777, 0o700)
        self.assertEqual(config_path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads(config_path.read_text()), {"baseUrl": "http://localhost:3111", "consoleToken": "private-token"})
        self.assertNotIn("private-token", settings_path.read_text())
        self.assertNotIn("private-token", plist_path.read_text())
        self.assertNotIn("private-token", hook_path.read_text())
        with patch.dict(os.environ, {}, clear=True):
            installer.install(self.home, str(self.python), run_launchctl=False)
        self.assertEqual(json.loads(config_path.read_text()), {"baseUrl": "http://localhost:3111", "consoleToken": "private-token"})

    def test_invalid_server_address_is_rejected_before_hook_changes(self):
        with patch.dict(os.environ, {"IDAERI_CALENDAR_BASE_URL": "http://example.com:3099"}, clear=True), self.assertRaises(ValueError):
            installer.install(self.home, str(self.python), run_launchctl=False)
        self.assertFalse((self.home / ".claude" / "hooks" / installer.HOOK_NAME).exists())
        self.assertEqual(json.loads(self.settings_path.read_text()), self.original)


if __name__ == "__main__":
    unittest.main()
