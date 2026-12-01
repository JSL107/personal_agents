#!/usr/bin/env python3
"""Install the local Claude-to-Idaeri calendar hook without replacing other hooks."""

import argparse
import fcntl
import json
import os
import plistlib
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path

from calendar_hook import BASE_URL, CONFIG_NAME, validated_base_url, validated_console_token

LABEL = "com.idaeri.claude-calendar-hook"
HOOK_NAME = "idaeri-calendar-hook.py"
HOOK_SOURCE = Path(__file__).with_name("calendar_hook.py")
EVENTS = ("SessionStart", "SessionEnd", "PostToolUse")
MATCHERS = {"SessionStart": "", "SessionEnd": "", "PostToolUse": "CronCreate|CronDelete|RemoteTrigger"}


def atomic_write(path, data, mode):
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, name = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(name, mode)
        os.replace(name, path)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def hook_entry(command, event):
    return {"matcher": MATCHERS[event], "hooks": [{"type": "command", "command": command, "timeout": 10}]}


def merge_settings(settings, command, hook_path):
    hooks = settings.setdefault("hooks", {})
    if not isinstance(hooks, dict):
        raise ValueError("settings.hooks must be an object")
    for event in EVENTS:
        entries = hooks.setdefault(event, [])
        if not isinstance(entries, list):
            raise ValueError(f"settings.hooks.{event} must be an array")
        preserved = []
        for entry in entries:
            if not isinstance(entry, dict) or not isinstance(entry.get("hooks"), list):
                preserved.append(entry)
                continue
            remaining = [item for item in entry["hooks"] if not (isinstance(item, dict) and hook_path in str(item.get("command", "")))]
            if remaining:
                if len(remaining) == len(entry["hooks"]):
                    preserved.append(entry)
                else:
                    preserved.append({**entry, "hooks": remaining})
        preserved.append(hook_entry(command, event))
        hooks[event] = preserved
    return settings


def plist_data(python_bin, hook_path):
    return plistlib.dumps({
        "Label": LABEL,
        "ProgramArguments": [python_bin, str(hook_path), "--drain"],
        "StartInterval": 60,
        "RunAtLoad": True,
        "StandardOutPath": "/dev/null",
        "StandardErrorPath": "/dev/null",
    })


def launch(plist_path):
    domain = f"gui/{os.getuid()}"
    target = f"{domain}/{LABEL}"
    status = subprocess.run(["launchctl", "print", target], capture_output=True, text=True)
    if status.returncode == 0:
        result = subprocess.run(["launchctl", "bootout", target], capture_output=True, text=True)
        if result.returncode != 0:
            raise RuntimeError("Unable to unload the previous calendar retry job")
    result = subprocess.run(["launchctl", "bootstrap", domain, str(plist_path)], capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError("Unable to load the calendar retry job")


def install(home, python_bin, run_launchctl=True, base_url=None, console_token=None):
    claude_dir = home / ".claude"
    hooks_dir = claude_dir / "hooks"
    settings_path = claude_dir / "settings.json"
    hook_path = hooks_dir / HOOK_NAME
    plist_path = home / "Library" / "LaunchAgents" / f"{LABEL}.plist"
    config_path = claude_dir / "idaeri-calendar-hook" / CONFIG_NAME
    if not HOOK_SOURCE.is_file():
        raise FileNotFoundError(HOOK_SOURCE)
    if not Path(python_bin).is_file():
        raise FileNotFoundError(python_bin)
    claude_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    lock_path = claude_dir / ".idaeri-calendar-install.lock"
    lock_fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX)
        replacing_config = base_url is not None and console_token is not None
        try:
            configured = json.loads(config_path.read_text()) if config_path.exists() else {"baseUrl": BASE_URL}
        except json.JSONDecodeError:
            if not replacing_config:
                raise
            configured = {}
        if not isinstance(configured, dict) and replacing_config:
            configured = {}
        if not isinstance(configured, dict) or ("baseUrl" not in configured and base_url is None):
            raise ValueError("Calendar hook config must contain baseUrl")
        base_url = validated_base_url(configured["baseUrl"] if base_url is None else base_url)
        token = validated_console_token(configured.get("consoleToken") if console_token is None else console_token)
        settings = json.loads(settings_path.read_text()) if settings_path.exists() else {}
        if not isinstance(settings, dict):
            raise ValueError("Claude settings must be an object")
        command = f"{shlex.quote(python_bin)} {shlex.quote(str(hook_path))}"
        merged = merge_settings(settings, command, str(hook_path))
        encoded = (json.dumps(merged, ensure_ascii=False, indent=2) + "\n").encode()
        existing = settings_path.read_bytes() if settings_path.exists() else None
        hook_bytes = HOOK_SOURCE.read_bytes()
        plist_bytes = plist_data(python_bin, hook_path)
        config = {"baseUrl": base_url}
        if token is not None:
            config["consoleToken"] = token
        config_bytes = (json.dumps(config, indent=2) + "\n").encode()
        config_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        os.chmod(config_path.parent, 0o700)
        if not config_path.exists() or config_path.read_bytes() != config_bytes:
            atomic_write(config_path, config_bytes, 0o600)
        else:
            os.chmod(config_path, 0o600)
        settings_mode = settings_path.stat().st_mode & 0o777 if settings_path.exists() else 0o600
        if not hook_path.exists() or hook_path.read_bytes() != hook_bytes:
            atomic_write(hook_path, hook_bytes, 0o700)
        if existing != encoded:
            atomic_write(settings_path, encoded, settings_mode)
        plist_changed = not plist_path.exists() or plist_path.read_bytes() != plist_bytes
        if plist_changed:
            atomic_write(plist_path, plist_bytes, 0o644)
        if run_launchctl and (plist_changed or subprocess.run(["launchctl", "print", f"gui/{os.getuid()}/{LABEL}"], capture_output=True).returncode != 0):
            launch(plist_path)
    finally:
        os.close(lock_fd)
    return hook_path, settings_path, plist_path


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--home", type=Path, default=Path.home())
    parser.add_argument("--python", default=sys.executable)
    parser.add_argument("--no-launchctl", action="store_true")
    parser.add_argument("--url", help="HTTP loopback URL of the Idaeri server (overrides IDAERI_CALENDAR_BASE_URL)")
    args = parser.parse_args()
    try:
        base_url = args.url if args.url is not None else os.environ.get("IDAERI_CALENDAR_BASE_URL")
        console_token = os.environ.get("IDAERI_CONSOLE_TOKEN")
        paths = install(args.home, args.python, not args.no_launchctl, base_url, console_token)
    except (OSError, ValueError, RuntimeError, json.JSONDecodeError) as error:
        print(f"Calendar hook install failed: {error}", file=sys.stderr)
        raise SystemExit(1)
    print(f"Installed calendar hook: {paths[0]}")


if __name__ == "__main__":
    main()
