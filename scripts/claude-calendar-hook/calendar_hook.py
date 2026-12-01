#!/usr/bin/env python3
"""Mirror Claude Code scheduled tasks to the local Idaeri calendar."""

import datetime as dt
import fcntl
import json
import os
import re
import sqlite3
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

DEFAULT_BASE_URL = "http://127.0.0.1:3099"
STATE_DIR = Path.home() / ".claude" / "idaeri-calendar-hook"
DB_PATH = STATE_DIR / "events.sqlite3"
CONFIG_PATH = STATE_DIR / "config.json"
class NoCalendarRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, next_url):
        return None


# A calendar request may contain the console token; keep it on loopback.
HTTP_OPEN = urllib.request.build_opener(
    urllib.request.ProxyHandler({}), NoCalendarRedirect()
).open
SESSION_SOURCE = "session"
CLOUD_SOURCE = "cloud"
# The server rejected the request itself. Retrying cannot succeed and would block every later event.
PERMANENT_STATUSES = {400, 409, 410, 413, 414, 422}


def connect():
    STATE_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(STATE_DIR, 0o700)
    connection = sqlite3.connect(DB_PATH, timeout=2)
    os.chmod(DB_PATH, 0o600)
    connection.execute("PRAGMA busy_timeout=2000")
    connection.execute("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, method TEXT NOT NULL, path TEXT NOT NULL, body TEXT)")
    connection.execute("CREATE TABLE IF NOT EXISTS sessions (session_id TEXT PRIMARY KEY, pid INTEGER, started_at TEXT)")
    connection.execute("CREATE TABLE IF NOT EXISTS dropped_events (id INTEGER PRIMARY KEY, method TEXT NOT NULL, path TEXT NOT NULL, body TEXT, status INTEGER NOT NULL)")
    connection.commit()
    return connection


def queue(connection, method, path, body=None):
    connection.execute("INSERT INTO events (method, path, body) VALUES (?, ?, ?)", (method, path, json.dumps(body, ensure_ascii=False) if body else None))
    connection.commit()


def validate_base_url(value):
    if not isinstance(value, str):
        raise ValueError("Calendar server URL must be a string")
    parsed = urllib.parse.urlsplit(value)
    try:
        port = parsed.port
    except ValueError as error:
        raise ValueError("Calendar server URL needs a valid port") from error
    if (parsed.scheme != "http" or parsed.hostname not in {"127.0.0.1", "localhost", "::1"}
            or parsed.username is not None or parsed.password is not None or parsed.path
            or parsed.query or parsed.fragment or not port or parsed.netloc != parsed.netloc.lower()):
        raise ValueError("Calendar server URL must be an HTTP loopback origin with a port")
    return value


def load_config():
    if not CONFIG_PATH.exists():
        return DEFAULT_BASE_URL, None
    if CONFIG_PATH.stat().st_mode & 0o077:
        raise PermissionError("Calendar hook config must be private")
    config = json.loads(CONFIG_PATH.read_text())
    if not isinstance(config, dict):
        raise ValueError("Calendar hook config must be an object")
    base_url = validate_base_url(config.get("baseUrl", DEFAULT_BASE_URL))
    token = config.get("consoleToken")
    if token is not None and (not isinstance(token, str) or not re.fullmatch(r"[!-~]+", token)):
        raise ValueError("Calendar hook token is invalid")
    return base_url, token


def drain(connection):
    base_url, token = load_config()
    lock_path = STATE_DIR / "drain.lock"
    lock_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    lock_fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        for event_id, method, path, body in connection.execute("SELECT id, method, path, body FROM events ORDER BY id LIMIT 3").fetchall():
            request = urllib.request.Request(base_url + path, data=body.encode() if body else None, method=method)
            if token:
                request.add_unredirected_header("X-Console-Token", token)
            if body:
                request.add_header("Content-Type", "application/json")
            try:
                with HTTP_OPEN(request, timeout=0.6) as response:
                    if response.status < 200 or response.status >= 300:
                        break
            except urllib.error.HTTPError as error:
                if error.code not in PERMANENT_STATUSES:
                    break
                connection.execute("INSERT INTO dropped_events (method, path, body, status) VALUES (?, ?, ?, ?)", (method, path, body, error.code))
            except (urllib.error.URLError, TimeoutError, OSError):
                break
            connection.execute("DELETE FROM events WHERE id=?", (event_id,))
            connection.commit()
    finally:
        os.close(lock_fd)


def cron_values(field, minimum, maximum):
    values = set()
    for part in field.split(","):
        step = 1
        has_step = "/" in part
        if has_step:
            part, step_text = part.split("/", 1)
            step = int(step_text)
        if step < 1:
            raise ValueError("invalid cron step")
        if part == "*":
            start, end = minimum, maximum
        elif "-" in part:
            start, end = (int(value) for value in part.split("-", 1))
        else:
            start = int(part)
            end = maximum if has_step else start
        if start < minimum or end > maximum or end < start:
            raise ValueError("invalid cron range")
        values.update(range(start, end + 1, step))
    return values


def parse_cron(cron):
    fields = cron.split()
    timezone = None
    if fields and fields[0].startswith("CRON_TZ="):
        timezone_name = fields[0].partition("=")[2]
        try:
            timezone = ZoneInfo(timezone_name)
        except ZoneInfoNotFoundError:
            return None
        fields = fields[1:]
    if len(fields) != 5:
        return None
    try:
        values = [cron_values(value, *bounds) for value, bounds in zip(fields, ((0, 59), (0, 23), (1, 31), (1, 12), (0, 7)))]
    except ValueError:
        return None
    return fields, values, timezone


def has_multiple_daily_runs(cron):
    parsed = parse_cron(cron)
    if parsed is None:
        return False
    _, values, _ = parsed
    multiple_daily_runs = len(values[0]) != 1 or len(values[1]) != 1
    return multiple_daily_runs


def next_run(cron, now):
    parsed = parse_cron(cron)
    if parsed is None:
        return None
    fields, values, timezone = parsed
    if timezone is not None:
        now = now.astimezone(timezone)
    minute, hour, day, month, weekday = values
    # Multiple daily executions are intentionally excluded, even on weekly schedules.
    if len(minute) != 1 or len(hour) != 1:
        return None
    scheduled_time = dt.time(next(iter(hour)), next(iter(minute)))
    start_date = now.date()
    # A skipped century leap day can put the next February 29 almost eight years away.
    for offset in range(8 * 366):
        date = start_date + dt.timedelta(days=offset)
        cron_weekday = (date.weekday() + 1) % 7
        day_matches = date.day in day
        weekday_matches = cron_weekday in weekday or (cron_weekday == 0 and 7 in weekday)
        if fields[2] != "*" and fields[4] != "*":
            matches = day_matches or weekday_matches
        else:
            matches = day_matches and weekday_matches
        if date.month not in month or not matches:
            continue
        candidate = dt.datetime.combine(date, scheduled_time, tzinfo=now.tzinfo)
        if candidate > now:
            return candidate.astimezone()
    return None


def github_remote(cwd):
    try:
        result = subprocess.run(["git", "-C", cwd, "remote", "get-url", "origin"], capture_output=True, text=True, timeout=1, check=True)
    except (OSError, subprocess.SubprocessError):
        return None
    remote = result.stdout.strip()
    if remote.startswith("git@github.com:"):
        path = remote.split(":", 1)[1]
    else:
        parsed = urllib.parse.urlparse(remote)
        if parsed.hostname != "github.com":
            return None
        path = parsed.path.lstrip("/")
    match = re.fullmatch(r"([^/]+)/([^/]+?)(?:\.git)?", path)
    if not match:
        return None
    owner, repository = match.groups()
    if not re.fullmatch(r"[A-Za-z0-9-]+", owner) or not re.fullmatch(r"[A-Za-z0-9_.-]+", repository):
        return None
    return f"https://github.com/{owner}/{repository}"


def title(prompt):
    lines = str(prompt).strip().splitlines()
    line = lines[0][:120] if lines else ""
    return "🤖 " + (line or "Claude 예약")


def parse_run_at(value):
    try:
        if isinstance(value, (int, float)):
            seconds = value / 1000 if value > 10_000_000_000 else value
            instant = dt.datetime.fromtimestamp(seconds, tz=dt.timezone.utc)
            return instant.astimezone()
        if isinstance(value, str):
            normalized_value = value.replace("Z", "+00:00")
            instant = dt.datetime.fromisoformat(normalized_value)
            return instant.astimezone()
    except (ValueError, OverflowError):
        pass
    return None


def create_body(kind, task_id, session_id, cron, prompt, recurring, cwd):
    # Claude can shift the actual fire time. The calendar shows the requested time.
    run_at = next_run(cron, dt.datetime.now().astimezone())
    if not run_at:
        return None
    cron_fields = cron.split()
    if cron_fields and cron_fields[0].startswith("CRON_TZ="):
        cron_fields = cron_fields[1:]
    cadence = "매일" if cron_fields[2:] == ["*", "*", "*"] else "반복"
    recurrence = f"{cadence} {run_at:%H:%M} 반복" if recurring else "1회 예약"
    memo = f"Claude Code {recurrence}"
    if recurring and kind == SESSION_SOURCE:
        memo += "; 생성 후 7일에 자동 만료"
    body = {"kind": kind, "taskId": task_id, "title": title(prompt), "dueDate": run_at.date().isoformat(), "dueTime": run_at.strftime("%H:%M"), "memo": memo}
    remote = github_remote(cwd)
    if remote:
        body["repoRemote"] = remote
    if session_id and kind == SESSION_SOURCE:
        body["sessionId"] = session_id
    return body


def delete_task(connection, kind, task_id, session_id=None):
    params = {"kind": kind, "taskId": task_id}
    if session_id and kind == SESSION_SOURCE:
        params["sessionId"] = session_id
    queue(connection, "DELETE", "/v1/console/claude-schedules?" + urllib.parse.urlencode(params))


def response_text(response):
    if isinstance(response, str):
        return response
    if isinstance(response, dict):
        if isinstance(response.get("content"), list):
            return "\n".join(item.get("text", "") for item in response["content"] if isinstance(item, dict))
        return json.dumps(response, ensure_ascii=False)
    return ""


def cloud_response(response):
    if not isinstance(response, dict):
        return None
    status = response.get("status")
    if not isinstance(status, int) or not 200 <= status < 300:
        return None
    raw = response.get("json")
    if not isinstance(raw, str):
        return None
    try:
        result = json.loads(raw)
    except ValueError:
        return None
    return result if isinstance(result, dict) else None


def cloud_body(tool_input, response, cwd):
    result = cloud_response(response)
    if not result:
        return None
    outcome = result.get("outcome")
    if outcome is not None and outcome not in ("CREATE_TRIGGER_OUTCOME_CREATED", "UPDATE_TRIGGER_OUTCOME_UPDATED"):
        return None
    trigger = result.get("trigger")
    if not isinstance(trigger, dict) or not isinstance(trigger.get("id"), str):
        return None
    timestamp = trigger.get("next_run_at") or trigger.get("run_once_at")
    if not isinstance(timestamp, str):
        return None
    run_at = parse_run_at(timestamp)
    if not run_at:
        return None
    cron = trigger.get("cron_expression")
    if isinstance(cron, str) and cron.strip() and next_run(cron, dt.datetime.now().astimezone()) is None:
        return None
    name = trigger.get("name") or (tool_input.get("body") or {}).get("name") or "Claude 클라우드 예약"
    memo = "Claude Code 클라우드 예약"
    if isinstance(cron, str) and cron.strip():
        memo += f"; 반복 ({cron})"
    body = {"kind": CLOUD_SOURCE, "taskId": trigger["id"], "title": title(name), "dueDate": run_at.date().isoformat(), "dueTime": run_at.strftime("%H:%M"), "memo": memo}
    remote = github_remote(cwd)
    if remote:
        body["repoRemote"] = remote
    return body


def session_record(session_id):
    sessions_dir = Path.home() / ".claude" / "sessions"
    for file in sessions_dir.glob("*.json"):
        try:
            record = json.loads(file.read_text())
            if record.get("sessionId") == session_id:
                return record
        except (OSError, ValueError):
            continue
    return None


def process_start(pid):
    try:
        result = subprocess.run(["ps", "-p", str(pid), "-o", "lstart="], capture_output=True, text=True, timeout=1, check=True)
    except (OSError, subprocess.SubprocessError):
        return None
    return result.stdout.strip() or None


def remember_session(connection, session_id):
    record = session_record(session_id) or {}
    pid = record.get("pid") if isinstance(record.get("pid"), int) else None
    started_at = process_start(pid) if pid else None
    connection.execute("INSERT INTO sessions (session_id, pid, started_at) VALUES (?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET pid=COALESCE(excluded.pid, sessions.pid), started_at=CASE WHEN excluded.pid IS NOT NULL AND excluded.pid IS NOT sessions.pid THEN excluded.started_at ELSE COALESCE(excluded.started_at, sessions.started_at) END", (session_id, pid, started_at))
    connection.commit()


def session_alive(connection, session_id):
    record = session_record(session_id)
    found = connection.execute("SELECT pid, started_at FROM sessions WHERE session_id=?", (session_id,)).fetchone()
    recorded_pid, recorded_start = found if found else (None, None)
    if record:
        pid = record.get("pid")
    else:
        pid = recorded_pid
    if not isinstance(pid, int) or pid < 1:
        return None
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return None
    current_start = process_start(pid)
    if not current_start:
        return None
    if recorded_pid == pid and recorded_start and re.match(r"^[A-Za-z]{3} ", recorded_start):
        return current_start == recorded_start
    if record and recorded_pid != pid:
        return True
    return None


def cleanup_dead_sessions(connection, current_session_id):
    for (session_id,) in connection.execute("SELECT session_id FROM sessions WHERE session_id != ?", (current_session_id,)):
        if session_alive(connection, session_id) is False:
            queue(connection, "DELETE", "/v1/console/claude-sessions/" + urllib.parse.quote(session_id, safe=""))
            connection.execute("DELETE FROM sessions WHERE session_id=?", (session_id,))
            connection.commit()


def handle(payload, connection):
    event = payload.get("hook_event_name") or os.environ.get("CLAUDE_HOOK_EVENT", "")
    session_id = payload.get("session_id")
    if event == "SessionEnd" and isinstance(session_id, str):
        queue(connection, "DELETE", "/v1/console/claude-sessions/" + urllib.parse.quote(session_id, safe=""))
        connection.execute("DELETE FROM sessions WHERE session_id=?", (session_id,))
        connection.commit()
        return
    if event == "SessionStart" and isinstance(session_id, str):
        remember_session(connection, session_id)
        cleanup_dead_sessions(connection, session_id)
        return
    if event != "PostToolUse":
        return
    tool_name = payload.get("tool_name")
    tool_input = payload.get("tool_input") or {}
    tool_response = payload.get("tool_response")
    if not isinstance(tool_input, dict):
        return
    if tool_name == "CronCreate":
        task_id = tool_response.get("id") if isinstance(tool_response, dict) else None
        if task_id is None:
            match = re.search(r"Scheduled (?:one-shot|recurring) task ([a-zA-Z0-9_-]+)", response_text(tool_response))
            task_id = match.group(1) if match else None
        if not isinstance(task_id, str) or not isinstance(session_id, str):
            return
        remember_session(connection, session_id)
        body = create_body(SESSION_SOURCE, task_id, session_id, tool_input.get("cron", ""), tool_input.get("prompt", ""), bool(tool_input.get("recurring")), payload.get("cwd", ""))
        if body:
            queue(connection, "PUT", "/v1/console/claude-schedules", body)
    elif tool_name == "CronDelete" and isinstance(session_id, str) and isinstance(tool_input.get("id"), str) and ((isinstance(tool_response, dict) and tool_response.get("id") == tool_input["id"]) or "Cancelled job" in response_text(tool_response)):
        delete_task(connection, SESSION_SOURCE, tool_input["id"], session_id)
    elif tool_name == "RemoteTrigger":
        action = tool_input.get("action")
        if action in ("create", "update"):
            result = cloud_response(tool_response)
            trigger = result.get("trigger") if result else None
            if action == "update" and isinstance(trigger, dict) and trigger.get("enabled") is False:
                task_id = trigger.get("id") or tool_input.get("trigger_id")
                if isinstance(task_id, str):
                    delete_task(connection, CLOUD_SOURCE, task_id)
                return
            body = cloud_body(tool_input, tool_response, payload.get("cwd", ""))
            if body:
                queue(connection, "PUT", "/v1/console/claude-schedules", body)
            elif action == "update" and isinstance(trigger, dict) and isinstance(trigger.get("id"), str) and isinstance(trigger.get("cron_expression"), str) and trigger["cron_expression"].strip():
                cron = trigger["cron_expression"]
                if has_multiple_daily_runs(cron):
                    delete_task(connection, CLOUD_SOURCE, trigger["id"])


def main():
    try:
        connection = connect()
        if "--drain" not in sys.argv:
            payload = json.load(sys.stdin)
            if isinstance(payload, dict):
                handle(payload, connection)
        drain(connection)
        connection.close()
    except Exception:
        pass  # A calendar outage must never interrupt Claude Code.


if __name__ == "__main__":
    main()
