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
        config_patch = patch.object(hook, "CONFIG_PATH", self.path / "config.json")
        config_patch.start()
        self.addCleanup(config_patch.stop)
        self.connection = sqlite3.connect(self.path / "events.sqlite3")
        self.addCleanup(self.connection.close)
        self.connection.execute("CREATE TABLE events (id INTEGER PRIMARY KEY, method TEXT NOT NULL, path TEXT NOT NULL, body TEXT)")
        self.connection.execute("CREATE TABLE sessions (session_id TEXT PRIMARY KEY, pid INTEGER, started_at TEXT)")
        self.connection.execute("CREATE TABLE dropped_events (id INTEGER PRIMARY KEY, method TEXT NOT NULL, path TEXT NOT NULL, body TEXT, status INTEGER NOT NULL)")

    def events(self):
        return list(self.connection.execute("SELECT method, path, body FROM events ORDER BY id"))

    def test_cron_create_and_delete_preserve_requested_time_and_identifiers(self):
        start = dt.datetime(2026, 12, 1, 8, 0).astimezone()
        with patch.object(hook.dt, "datetime", wraps=dt.datetime) as datetime_mock, patch.object(hook, "github_remote", return_value="https://github.com/schoolbell-e/repo"):
            datetime_mock.now.return_value = start
            with patch.dict(os.environ, {"CLAUDE_HOOK_EVENT": "PostToolUse"}):
                hook.handle({"session_id": "session-1", "cwd": "/repo", "tool_name": "CronCreate", "tool_input": {"cron": "0 9 * * *", "prompt": "배포 확인", "recurring": True}, "tool_response": {"id": "abc12345", "durable": False, "recurring": True, "nextFireAt": "2026-12-01T00:17:00Z"}}, self.connection)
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
        self.assertIsNone(hook.next_run("0 9,18 * * *", now))
        self.assertIsNotNone(hook.next_run("0 9 * * *", now))
        self.assertIsNotNone(hook.next_run("CRON_TZ=Asia/Seoul 0 9 * * *", now))

    def test_single_start_step_one_is_excluded_when_it_runs_many_times_daily(self):
        now = dt.datetime(2026, 12, 1, 8, 0, tzinfo=dt.timezone.utc)
        self.assertIsNone(hook.next_run("0/1 9 * * *", now))
        self.assertIsNone(hook.next_run("0 0/1 * * *", now))

    def test_next_leap_day_is_found_across_non_leap_century(self):
        now = dt.datetime(2097, 3, 1, tzinfo=dt.timezone.utc)
        result = hook.next_run("0 9 29 2 *", now)
        self.assertIsNotNone(result)
        self.assertEqual(result.astimezone(dt.timezone.utc), dt.datetime(2104, 2, 29, 9, tzinfo=dt.timezone.utc))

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

    def test_cloud_leap_day_update_keeps_future_schedule(self):
        now = dt.datetime(2097, 3, 1, tzinfo=dt.timezone.utc)
        trigger = {"id": "leap-day", "name": "윤일 업무", "next_run_at": "2104-02-29T12:00:00Z", "cron_expression": "0 9 29 2 *", "enabled": True}
        with patch.object(hook.dt, "datetime", wraps=dt.datetime) as datetime_mock:
            datetime_mock.now.return_value = now
            hook.handle({"hook_event_name": "PostToolUse", "tool_name": "RemoteTrigger", "tool_input": {"action": "update", "trigger_id": "leap-day"}, "tool_response": remote_response({"trigger": trigger})}, self.connection)
        (method, path, encoded), = self.events()
        self.assertEqual((method, path), ("PUT", "/v1/console/claude-schedules"))
        local_date = dt.datetime(2104, 2, 29, 12, tzinfo=dt.timezone.utc).astimezone().date().isoformat()
        self.assertEqual(json.loads(encoded)["dueDate"], local_date)

    def test_unknown_cron_update_does_not_delete_existing_schedule(self):
        trigger = {"id": "unknown", "name": "기존 업무", "next_run_at": "2030-01-01T09:00:00Z", "cron_expression": "not a cron", "enabled": True}
        hook.handle({"hook_event_name": "PostToolUse", "tool_name": "RemoteTrigger", "tool_input": {"action": "update", "trigger_id": "unknown"}, "tool_response": remote_response({"trigger": trigger})}, self.connection)
        self.assertEqual(self.events(), [])

    def test_multiple_daily_runs_update_removes_calendar_entry(self):
        trigger = {"id": "too-often", "name": "잦은 업무", "next_run_at": "2030-01-01T09:00:00Z", "cron_expression": "0/1 9 * * *", "enabled": True}
        hook.handle({"hook_event_name": "PostToolUse", "tool_name": "RemoteTrigger", "tool_input": {"action": "update", "trigger_id": "too-often"}, "tool_response": remote_response({"trigger": trigger})}, self.connection)
        self.assertEqual(self.events()[0][:2], ("DELETE", "/v1/console/claude-schedules?kind=cloud&taskId=too-often"))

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

    def test_failed_send_stays_in_queue_then_retries_in_order(self):
        hook.queue(self.connection, "PUT", "/v1/console/claude-schedules", {"taskId": "one"})
        hook.queue(self.connection, "DELETE", "/v1/console/claude-schedules?taskId=one")
        with patch.object(hook, "HTTP_OPEN", side_effect=urllib.error.HTTPError("http://127.0.0.1:3099", 404, "missing API", {}, None)):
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

        with patch.object(hook, "HTTP_OPEN", side_effect=send):
            hook.drain(self.connection)
        self.assertEqual([method for method, _ in requests], ["PUT", "DELETE"])
        self.assertEqual(self.events(), [])

    def test_custom_loopback_server_and_token_apply_to_retry(self):
        hook.CONFIG_PATH.write_text(json.dumps({"baseUrl": "http://127.0.0.1:3105", "consoleToken": "private-token"}))
        hook.CONFIG_PATH.chmod(0o600)
        hook.queue(self.connection, "PUT", "/v1/console/claude-schedules", {"taskId": "one"})
        requests = []

        def fail(request, timeout):
            requests.append(request)
            raise urllib.error.HTTPError(request.full_url, 401, "unauthorized", {}, None)

        with patch.object(hook, "HTTP_OPEN", side_effect=fail):
            hook.drain(self.connection)
        self.assertEqual(len(self.events()), 1)
        self.assertEqual(requests[0].full_url, "http://127.0.0.1:3105/v1/console/claude-schedules")
        self.assertEqual(requests[0].get_header("X-console-token"), "private-token")
        self.assertIn("X-console-token", requests[0].unredirected_hdrs)

    def test_console_token_cannot_follow_http_redirect(self):
        self.assertTrue(any(
            isinstance(handler, hook.NoCalendarRedirect)
            for handler in hook.HTTP_OPEN.__self__.handlers
        ))
        redirect_handler = hook.NoCalendarRedirect()
        self.assertIsNone(redirect_handler.redirect_request(
            object(), None, 302, "redirect", {}, "http://example.com/"
        ))

    def test_invalid_token_format_retains_queue(self):
        hook.queue(self.connection, "DELETE", "/v1/console/claude-schedules?taskId=one")
        for token in ("bad token", "bad\nheader", "한글"):
            hook.CONFIG_PATH.write_text(json.dumps({"baseUrl": hook.DEFAULT_BASE_URL, "consoleToken": token}))
            hook.CONFIG_PATH.chmod(0o600)
            with self.subTest(token=repr(token)), patch.object(hook, "HTTP_OPEN") as send, self.assertRaises(ValueError):
                hook.drain(self.connection)
            send.assert_not_called()
        self.assertEqual(len(self.events()), 1)

    def test_non_loopback_or_public_config_does_not_send_queue(self):
        hook.queue(self.connection, "PUT", "/v1/console/claude-schedules", {"taskId": "one"})
        for base_url in ("http://example.com:3099", "http://127.0.0.1:3099@evil.test:3099", "https://127.0.0.1:3099"):
            hook.CONFIG_PATH.write_text(json.dumps({"baseUrl": base_url, "consoleToken": "private-token"}))
            hook.CONFIG_PATH.chmod(0o600)
            with patch.object(hook, "HTTP_OPEN") as send, self.assertRaises(ValueError):
                hook.drain(self.connection)
            send.assert_not_called()
        hook.CONFIG_PATH.write_text(json.dumps({"baseUrl": "http://127.0.0.1:3099", "consoleToken": "private-token"}))
        hook.CONFIG_PATH.chmod(0o644)
        with patch.object(hook, "HTTP_OPEN") as send, self.assertRaises(PermissionError):
            hook.drain(self.connection)
        send.assert_not_called()
        self.assertEqual(len(self.events()), 1)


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

        with patch.object(hook, "HTTP_OPEN", side_effect=send):
            hook.drain(self.connection)
        self.assertEqual(sent, ["PUT", "DELETE"])
        self.assertEqual(self.events(), [])
        self.assertEqual(list(self.connection.execute("SELECT method, status FROM dropped_events")), [("PUT", 400)])


if __name__ == "__main__":
    unittest.main()
