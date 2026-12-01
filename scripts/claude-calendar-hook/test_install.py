import json
import os
import plistlib
import stat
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
        config_path = self.home / ".claude" / "idaeri-calendar-hook" / "config.json"
        self.assertEqual(json.loads(config_path.read_text()), {"baseUrl": "http://127.0.0.1:3099"})
        self.assertEqual(config_path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(config_path.parent.stat().st_mode & 0o777, 0o700)
        with first[2].open("rb") as stream:
            plist = plistlib.load(stream)
        self.assertEqual(plist["StartInterval"], 60)
        self.assertEqual(plist["ProgramArguments"][-1], "--drain")

    def test_custom_loopback_url_survives_reinstall(self):
        config_path = self.home / ".claude" / "idaeri-calendar-hook" / "config.json"
        installer.install(self.home, str(self.python), run_launchctl=False, base_url="http://localhost:4012")
        installer.install(self.home, str(self.python), run_launchctl=False)
        self.assertEqual(json.loads(config_path.read_text())["baseUrl"], "http://localhost:4012")
        installer.install(self.home, str(self.python), run_launchctl=False, base_url="http://[::1]:4012")
        self.assertEqual(json.loads(config_path.read_text())["baseUrl"], "http://[::1]:4012")

    def test_console_token_is_saved_and_preserved_on_reinstall(self):
        config_path = self.home / ".claude" / "idaeri-calendar-hook" / "config.json"
        installer.install(self.home, str(self.python), run_launchctl=False, console_token="test-console-token")
        self.assertEqual(json.loads(config_path.read_text())["consoleToken"], "test-console-token")
        os.chmod(config_path.parent, 0o755)
        os.chmod(config_path, 0o644)
        installer.install(self.home, str(self.python), run_launchctl=False)
        self.assertEqual(json.loads(config_path.read_text())["consoleToken"], "test-console-token")
        self.assertEqual(stat.S_IMODE(config_path.parent.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(config_path.stat().st_mode), 0o600)

    def test_explicit_empty_console_token_clears_saved_token(self):
        config_path = self.home / ".claude" / "idaeri-calendar-hook" / "config.json"
        installer.install(self.home, str(self.python), run_launchctl=False, console_token="test-console-token")
        installer.install(self.home, str(self.python), run_launchctl=False, console_token="")
        self.assertNotIn("consoleToken", json.loads(config_path.read_text()))

    def test_invalid_console_token_rejected_without_installing_hook(self):
        for token in ("bad\nheader", "bad token", "bad\x7fvalue", "한글"):
            with self.subTest(token=repr(token)), self.assertRaises(ValueError):
                installer.install(self.home, str(self.python), run_launchctl=False, console_token=token)
        self.assertFalse((self.home / ".claude" / "hooks" / installer.HOOK_NAME).exists())

    def test_main_accepts_environment_url(self):
        arguments = ["install.py", "--home", str(self.home), "--python", str(self.python), "--no-launchctl"]
        with patch.object(os.sys, "argv", arguments), patch.dict(os.environ, {"IDAERI_CALENDAR_BASE_URL": "http://127.0.0.1:4012"}):
            installer.main()
        config_path = self.home / ".claude" / "idaeri-calendar-hook" / "config.json"
        self.assertEqual(json.loads(config_path.read_text())["baseUrl"], "http://127.0.0.1:4012")

    def test_main_reads_environment_token_and_empty_value_clears_it(self):
        arguments = ["install.py", "--home", str(self.home), "--python", str(self.python), "--no-launchctl"]
        config_path = self.home / ".claude" / "idaeri-calendar-hook" / "config.json"
        with patch.object(os.sys, "argv", arguments), patch.dict(os.environ, {"IDAERI_CONSOLE_TOKEN": "test-console-token"}):
            installer.main()
        self.assertEqual(json.loads(config_path.read_text())["consoleToken"], "test-console-token")
        with patch.object(os.sys, "argv", arguments), patch.dict(os.environ, {"IDAERI_CONSOLE_TOKEN": ""}):
            installer.main()
        self.assertNotIn("consoleToken", json.loads(config_path.read_text()))

    def test_non_loopback_url_rejected_without_installing_hook(self):
        for url in ("http://example.com:3099", "http://127.0.0.2:3099", "https://localhost:3099", "http://localhost:3099/path", "http://localhost:3099@evil.test:3099", "http://localhost:0", "http://localhost:3099 "):
            with self.subTest(url=url), self.assertRaises(ValueError):
                installer.install(self.home, str(self.python), run_launchctl=False, base_url=url)
        self.assertFalse((self.home / ".claude" / "hooks" / installer.HOOK_NAME).exists())

    def test_existing_invalid_config_is_not_reset(self):
        config_path = self.home / ".claude" / "idaeri-calendar-hook" / "config.json"
        config_path.parent.mkdir()
        config_path.write_text(json.dumps({"baseUrl": "http://example.com:3099"}))
        with self.assertRaises(ValueError):
            installer.install(self.home, str(self.python), run_launchctl=False)
        self.assertEqual(json.loads(config_path.read_text())["baseUrl"], "http://example.com:3099")

    def test_explicit_url_and_token_recover_malformed_config(self):
        config_path = self.home / ".claude" / "idaeri-calendar-hook" / "config.json"
        config_path.parent.mkdir()
        config_path.write_text("{broken")
        installer.install(self.home, str(self.python), run_launchctl=False, base_url="http://127.0.0.1:4012", console_token="test-console-token")
        self.assertEqual(json.loads(config_path.read_text()), {"baseUrl": "http://127.0.0.1:4012", "consoleToken": "test-console-token"})
        self.assertEqual(stat.S_IMODE(config_path.stat().st_mode), 0o600)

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


if __name__ == "__main__":
    unittest.main()
