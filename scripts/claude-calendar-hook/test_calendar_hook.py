import datetime as dt
import json
import os
import sqlite3
import subprocess
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch

import calendar_hook as hook


def remote_response(data, status=200):
    return {"status": status, "json": json.dumps(data)}


class CalendarHookTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name)
        state_patch = patch.object(hook, "STATE_DIR", self.path)
        state_patch.start()
        self.addCleanup(state_patch.stop)
        self.connection = sqlite3.connect(self.path / "events.sqlite3")
        self.addCleanup(self.connection.close)
        self.connection.execute("CREATE TABLE events (id INTEGER PRIMARY KEY, method TEXT NOT NULL, path TEXT NOT NULL, body TEXT)")
        self.connection.execute("CREATE TABLE sessions (session_id TEXT PRIMARY KEY, pid INTEGER, started_at TEXT)")
        self.connection.execute("CREATE TABLE dropped_events (id INTEGER PRIMARY KEY, method TEXT NOT NULL, path TEXT NOT NULL, body TEXT, status INTEGER NOT NULL)")

    def events(self):
        return list(self.connection.execute("SELECT method, path, body FROM events ORDER BY id"))

    def test_cron_create_and_delete_preserve_requested_time_and_identifiers(self):
        start = dt.datetime(2026, 12, 1, 8, 0).astimezone()
        shifted_fire_time = start.replace(hour=9, minute=17).isoformat()
        with patch.object(hook.dt, "datetime", wraps=dt.datetime) as datetime_mock, patch.object(hook, "github_remote", return_value="https://github.com/schoolbell-e/repo"):
            datetime_mock.now.return_value = start
            with patch.dict(os.environ, {"CLAUDE_HOOK_EVENT": "PostToolUse"}):
                hook.handle({"session_id": "session-1", "cwd": "/repo", "tool_name": "CronCreate", "tool_input": {"cron": "0 9 * * *", "prompt": "배포 확인", "recurring": True}, "tool_response": {"id": "abc12345", "durable": False, "recurring": True, "nextFireAt": shifted_fire_time}}, self.connection)
                hook.handle({"session_id": "session-1", "tool_name": "CronDelete", "tool_input": {"id": "abc12345"}, "tool_response": {"id": "abc12345"}}, self.connection)
        events = self.events()
        self.assertEqual([event[0] for event in events], ["PUT", "DELETE"])
        body = json.loads(events[0][2])
        self.assertEqual(body["taskId"], "abc12345")
        self.assertEqual(body["dueDate"], "2026-12-01")
        self.assertEqual(body["dueTime"], "09:00")
        self.assertEqual(body["repoRemote"], "https://github.com/schoolbell-e/repo")
        self.assertIn("7일", body["memo"])

    def test_multiple_times_per_day_are_excluded(self):
        now = dt.datetime(2026, 12, 1, 8, 0, tzinfo=dt.timezone.utc)
        self.assertIsNone(hook.next_run("*/5 * * * *", now))
        self.assertIsNone(hook.next_run("0/1 9 * * *", now))
        self.assertIsNone(hook.next_run("0 9/1 * * *", now))
        self.assertIsNotNone(hook.next_run("59/1 9 * * *", now))
        self.assertIsNone(hook.next_run("0 9,18 * * *", now))
        self.assertIsNotNone(hook.next_run("0 9 * * *", now))
        self.assertIsNotNone(hook.next_run("CRON_TZ=Asia/Seoul 0 9 * * *", now))

    def test_remote_token_is_not_sent_to_backend(self):
        result = subprocess.CompletedProcess([], 0, stdout="https://secret-token@github.com/schoolbell-e/repo.git\n")
        with patch.object(hook.subprocess, "run", return_value=result):
            remote = hook.github_remote("/repo")
        self.assertEqual(remote, "https://github.com/schoolbell-e/repo")
        result.stdout = "https://evilgithub.com/schoolbell-e/repo.git\n"
        with patch.object(hook.subprocess, "run", return_value=result):
            self.assertIsNone(hook.github_remote("/repo"))

    def test_cloud_create_response_uses_trigger_id_and_utc_time(self):
        with patch.object(hook, "github_remote", return_value=None):
            body = hook.cloud_body({"body": {"name": "배포 확인"}}, remote_response({"outcome": "CREATE_TRIGGER_OUTCOME_CREATED", "trigger": {"id": "trigger-1", "name": "배포 확인", "run_once_at": "2030-01-01T00:30:00Z", "cron_expression": ""}}), "/repo")
        self.assertEqual(body["taskId"], "trigger-1")
        self.assertEqual(body["kind"], "cloud")
        self.assertNotIn("repoRemote", body)

    def test_cloud_update_without_outcome_refreshes_the_same_trigger(self):
        trigger = {
            "id": "trig_test",
            "name": "배포 확인 수정",
            "run_once_at": "2030-01-01T07:00:00Z",
            "next_run_at": "2030-01-01T07:00:00Z",
            "cron_expression": "",
            "enabled": True,
        }
        hook.handle({
            "hook_event_name": "PostToolUse",
            "tool_name": "RemoteTrigger",
            "tool_input": {"action": "update", "trigger_id": "trig_test"},
            "tool_response": remote_response({"trigger": trigger}),
        }, self.connection)
        (method, path, encoded), = self.events()
        self.assertEqual((method, path), ("PUT", "/v1/console/claude-schedules"))
        body = json.loads(encoded)
        self.assertEqual(body["taskId"], "trig_test")
        self.assertEqual(body["title"], "🤖 배포 확인 수정")

    def test_cloud_failure_does_not_mutate_calendar(self):
        trigger = {"id": "trig_test", "enabled": False}
        hook.handle({
            "hook_event_name": "PostToolUse",
            "tool_name": "RemoteTrigger",
            "tool_input": {"action": "update", "trigger_id": "trig_test"},
            "tool_response": remote_response({"trigger": trigger}, status=400),
        }, self.connection)
        self.assertEqual(self.events(), [])

    def test_non_successful_create_is_not_queued(self):
        with patch.dict(os.environ, {"CLAUDE_HOOK_EVENT": "PostToolUse"}):
            hook.handle({"session_id": "session-1", "tool_name": "CronCreate", "tool_input": {"cron": "0 9 * * *", "prompt": "배포 확인", "recurring": False}, "tool_response": "Failed to create task"}, self.connection)
        self.assertEqual(self.events(), [])

    def test_empty_prompt_uses_default_title(self):
        self.assertEqual(hook.title("  \n"), "🤖 Claude 예약")

    def test_disabled_cloud_update_deletes_entry(self):
        with patch.dict(os.environ, {"CLAUDE_HOOK_EVENT": "PostToolUse"}):
            hook.handle({"tool_name": "RemoteTrigger", "tool_input": {"action": "update", "trigger_id": "trigger-1", "body": {"enabled": False}}, "tool_response": remote_response({"trigger": {"id": "trigger-1", "enabled": False}})}, self.connection)
        self.assertEqual(self.events()[0][:2], ("DELETE", "/v1/console/claude-schedules?kind=cloud&taskId=trigger-1"))

    def test_dead_session_cleanup_queues_delete(self):
        self.connection.execute("INSERT INTO sessions (session_id, pid) VALUES ('old-session', 12345)")
        self.connection.commit()
        with patch.object(hook, "session_record", return_value=None), patch.object(hook.os, "kill", side_effect=ProcessLookupError), patch.dict(os.environ, {"CLAUDE_HOOK_EVENT": "SessionStart"}):
            hook.handle({"session_id": "new-session"}, self.connection)
        self.assertEqual(self.events()[0][:2], ("DELETE", "/v1/console/claude-sessions/old-session"))

    def test_reused_pid_is_not_treated_as_live_session(self):
        self.connection.execute("INSERT INTO sessions (session_id, pid, started_at) VALUES ('old-session', 12345, 'Mon Nov 30 09:00:00 2026')")
        self.connection.commit()
        with patch.object(hook, "session_record", return_value=None), patch.object(hook.os, "kill"), patch.object(hook, "process_start", return_value="Tue Dec  1 09:00:00 2026"):
            self.assertIs(hook.session_alive(self.connection, "old-session"), False)

    def test_process_start_lookup_failure_defers_cleanup(self):
        self.connection.execute("INSERT INTO sessions (session_id, pid, started_at) VALUES ('old-session', 12345, 'Mon Nov 30 09:00:00 2026')")
        self.connection.commit()
        with patch.object(hook, "session_record", return_value=None), patch.object(hook.os, "kill"), patch.object(hook, "process_start", return_value=None):
            self.assertIsNone(hook.session_alive(self.connection, "old-session"))

    def test_same_pid_and_start_remain_live(self):
        self.connection.execute("INSERT INTO sessions (session_id, pid, started_at) VALUES ('live-session', 12345, 'Mon Nov 30 09:00:00 2026')")
        self.connection.commit()
        with patch.object(hook, "session_record", return_value=None), patch.object(hook.os, "kill"), patch.object(hook, "process_start", return_value="Mon Nov 30 09:00:00 2026"):
            self.assertIs(hook.session_alive(self.connection, "live-session"), True)

    def test_drain_uses_configured_loopback_url(self):
        (self.path / hook.CONFIG_NAME).write_text(json.dumps({"baseUrl": "http://127.0.0.1:4012"}))
        hook.queue(self.connection, "DELETE", "/v1/console/claude-schedules?taskId=one")

        class Response:
            status = 200

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

        with patch.object(hook.CALENDAR_HTTP, "open", return_value=Response()) as send:
            hook.drain(self.connection)
        self.assertEqual(send.call_args.args[0].full_url, "http://127.0.0.1:4012/v1/console/claude-schedules?taskId=one")

    def test_console_token_authenticates_put_and_delete(self):
        token = "test-console-token"
        config = {"baseUrl": hook.BASE_URL, "consoleToken": token}
        (self.path / hook.CONFIG_NAME).write_text(json.dumps(config))
        hook.queue(self.connection, "PUT", "/v1/console/claude-schedules", {"taskId": "one"})
        hook.queue(self.connection, "DELETE", "/v1/console/claude-schedules?taskId=one")

        with patch.object(hook.CALENDAR_HTTP, "open") as send:
            send.return_value.__enter__.return_value.status = 204
            hook.drain(self.connection)

        requests = [call.args[0] for call in send.call_args_list]
        self.assertEqual([request.get_method() for request in requests], ["PUT", "DELETE"])
        self.assertEqual([request.get_header("X-console-token") for request in requests], [token, token])
        self.assertEqual(self.events(), [])

    def test_invalid_runtime_config_retains_queue_without_sending(self):
        config_path = self.path / hook.CONFIG_NAME
        hook.queue(self.connection, "DELETE", "/v1/console/claude-schedules?taskId=one")
        for config in (
            {"baseUrl": "http://example.com:3099"},
            {"baseUrl": hook.BASE_URL, "consoleToken": "bad\nheader"},
        ):
            with self.subTest(config=config):
                config_path.write_text(json.dumps(config))
                with patch.object(hook.CALENDAR_HTTP, "open") as send:
                    hook.drain(self.connection)
                send.assert_not_called()
                self.assertEqual(len(self.events()), 1)

    def test_missing_config_uses_default(self):
        self.assertEqual(hook.configured_destination(), (hook.BASE_URL, None))

    def test_failed_send_stays_in_queue_then_retries_in_order(self):
        hook.queue(self.connection, "PUT", "/v1/console/claude-schedules", {"taskId": "one"})
        hook.queue(self.connection, "DELETE", "/v1/console/claude-schedules?taskId=one")
        with patch.object(hook.CALENDAR_HTTP, "open", side_effect=urllib.error.HTTPError("http://127.0.0.1:3099", 404, "missing API", {}, None)):
            hook.drain(self.connection)
        self.assertEqual(len(self.events()), 2)

        class Response:
            status = 200

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

        requests = []

        def send(request, timeout):
            requests.append((request.get_method(), request.full_url))
            return Response()

        with patch.object(hook.CALENDAR_HTTP, "open", side_effect=send):
            hook.drain(self.connection)
        self.assertEqual([method for method, _ in requests], ["PUT", "DELETE"])
        self.assertEqual(self.events(), [])

    def test_rejected_request_is_set_aside_so_later_events_still_send(self):
        hook.queue(self.connection, "PUT", "/v1/console/claude-schedules", {"taskId": "bad"})
        hook.queue(self.connection, "DELETE", "/v1/console/claude-sessions/one")
        sent = []

        def send(request, timeout):
            sent.append(request.get_method())
            if request.get_method() == "PUT":
                raise urllib.error.HTTPError(request.full_url, 400, "bad request", {}, None)
            response = unittest.mock.MagicMock()
            response.__enter__.return_value.status = 204
            return response

        with patch.object(hook.CALENDAR_HTTP, "open", side_effect=send):
            hook.drain(self.connection)
        self.assertEqual(sent, ["PUT", "DELETE"])
        self.assertEqual(self.events(), [])
        self.assertEqual(list(self.connection.execute("SELECT method, status FROM dropped_events")), [("PUT", 400)])


if __name__ == "__main__":
    unittest.main()
