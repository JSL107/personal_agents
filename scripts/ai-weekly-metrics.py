#!/usr/bin/env python3
from __future__ import annotations

import argparse
import collections
import datetime as dt
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

INJECTED = re.compile(r'<(browser_instruction|ide_opened_file|ide_selection|system-reminder)>.*?</\1>', re.S)
SKIP_PREFIX = ('Another Claude session', '<command-', '<local-command', '<system-reminder', '<task-notification', 'Caveat:', '<cross-session-message', '[Request interrupted', 'This session is being continued')
UNCLEAR = re.compile(r'이해를? 못|무슨 ?말|쉽게 (풀어|설명)|뭔 ?소리|결론이 뭐')
VERIFY = [re.compile(pattern) for pattern in (r'\b(pnpm|npm|yarn|npx|nx)\b[^|;&]*\b(test|jest|vitest|test:e2e|test:int\w*)\b|\bpytest\b|\bswift test\b', r'\b(pnpm|npm|yarn|nx)\b[^|;&]*\bbuild\b|\btsc\b|\bswift build\b', r'\b(pnpm|npm|yarn|nx)\b[^|;&]*\blint\b|\beslint\b', r'\btypecheck\b|check:di|check:invariants')]
PIPED = re.compile(r'\|\s*(tail|head|grep|sed|awk|cut|wc)\b')
REVERT = re.compile(r'^Revert "|\brevert\b', re.I)
ORG = re.compile(r'^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$')
NAME = re.compile(r'^[A-Za-z0-9:_.-]{1,80}$')
MODEL = re.compile(r'^[A-Za-z0-9:_.\[\]-]{1,80}$')
SCOPES = ('company', 'personal', 'unknown')
# 주간 0회는 한 주 쉰 것과 안 쓰는 것을 못 가른다. 이 기간 동안 0회여야 '안 쓴다'로 본다.
DORMANT_DAYS = 30
GIT_LOCATION_ENV = ('GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_PREFIX')

class BadArgs(Exception):
    pass

class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise BadArgs()

def parse_date(value):
    try:
        result = dt.datetime.fromisoformat(value.replace('Z', '+00:00'))
        if result.utcoffset() is None:
            raise ValueError()
        return result
    except (ValueError, TypeError, AttributeError):
        raise BadArgs() from None

def empty_scope():
    return {'tokens': {}, 'reverts': 0, 'verify': {'total': 0, 'piped': 0}, 'clarify': {'humanTurns': 0, 'matched': 0}}

def invoke(command, timeout=10, env=None, raise_timeout=False):
    # git 훅 안에서 돌면 GIT_DIR 등이 상속돼 -C 대상 대신 훅을 부른 레포를 읽고 쓴다.
    env = {key: value for key, value in (os.environ if env is None else env).items() if key not in GIT_LOCATION_ENV}
    try:
        result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=timeout, env=env, check=True)
        return result.stdout.decode('utf-8', errors='replace')
    except subprocess.TimeoutExpired:
        if raise_timeout:
            raise
        return None
    except (OSError, subprocess.SubprocessError):
        return None

class Git:
    # 회사 판정 기준은 호출자가 넘긴다(공개 저장소라 조직명을 코드에 두지 않는다). 조직명이 없으면
    # 회사로 가르지 않는다 — 경로 키워드도 함께 끈다(한쪽만 회사로 세면 PR·세션 수치가 어긋난다).
    # 키워드가 없으면 remote 없는 경로를 회사로 추정하지 않는다.
    def __init__(self, company_org=None, path_keywords=()):
        self.company_remote = re.compile(r'github\.com[^/:]*[:/]' + re.escape(company_org) + '/', re.I) if company_org else None
        self.path_keywords = tuple(keyword.lower() for keyword in path_keywords) if company_org else ()
        self.cache = {}
        self.deadline = time.monotonic() + 60
        self.failed = False

    def run(self, cwd, *args):
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            self.failed = True
            return None
        try:
            result = invoke(['git', '-C', cwd, *args], min(10, remaining), raise_timeout=True)
        except subprocess.TimeoutExpired:
            # 시간 초과만 수집 실패다. 오류 종료(레포 아님·망가진 레포)는 다시 돌려도 못 읽으니 건너뛴다.
            self.failed = True
            return None
        if time.monotonic() >= self.deadline:
            self.failed = True
        return result

    def scope(self, cwd):
        if cwd in self.cache:
            return self.cache[cwd]
        remote = self.run(cwd, 'remote', 'get-url', 'origin') if cwd else None
        if not cwd:
            result = ('unknown', False)
        elif remote:
            result = ('company' if self.company_remote and self.company_remote.search(remote) else 'personal', False)
        else:
            lower = cwd.lower() if cwd else ''
            if any(part in lower for part in self.path_keywords):
                result = ('company', True)
            elif cwd and cwd.startswith(str(Path.home() / 'worktrees') + os.sep):
                result = ('personal', True)
            else:
                result = ('unknown', True)
        self.cache[cwd] = result
        return result

def content_text(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return '\n'.join(block.get('text', '') for block in content if isinstance(block, dict) and block.get('type') == 'text' and isinstance(block.get('text'), str))
    return ''

def used_names(content):
    names = set()
    if isinstance(content, list):
        for block in content:
            if not isinstance(block, dict) or block.get('type') != 'tool_use':
                continue
            name = block.get('name', '')
            data = block.get('input') if isinstance(block.get('input'), dict) else {}
            for key in ('skill', 'subagent_type'):
                if isinstance(data.get(key), str):
                    names.add(data[key])
            if isinstance(name, str) and name.startswith('mcp__'):
                names.add(name)
    names.update(re.findall(r'<command-name>/?([^<]+)</command-name>', content_text(content)))
    return names

def collect_claude(root, since, until, output, git):
    projects = root / 'projects'
    if not root.exists():
        return 'missing', set(), set(), set()
    used = set()
    recent = set()
    cwd_set = set()
    dormant_since = min(since - dt.timedelta(days=7), until - dt.timedelta(days=DORMANT_DAYS))
    try:
        if not projects.exists():
            return 'missing', used, recent, cwd_set
        paths = list(projects.rglob('*.jsonl'))
        for path in paths:
            if path.stat().st_mtime < dormant_since.timestamp():
                continue
            records = []
            with path.open(encoding='utf-8', errors='replace') as stream:
                for line in stream:
                    if '\ufffd' in line:
                        output['corrupt'] += 1
                        continue
                    try:
                        record = json.loads(line)
                        if isinstance(record, dict):
                            records.append(record)
                        else:
                            output['corrupt'] += 1
                    except (ValueError, UnicodeError):
                        output['corrupt'] += 1
            counts = collections.Counter(record.get('cwd') for record in records if isinstance(record.get('cwd'), str))
            cwd = counts.most_common(1)[0][0] if counts else ''
            scope, inferred = git.scope(cwd)
            if cwd:
                cwd_set.add(cwd)
            weeks = set()
            seen = set()
            for record in records:
                try:
                    timestamp = parse_date(record.get('timestamp'))
                except BadArgs:
                    continue
                week = 'thisWeek' if since <= timestamp < until else 'prevWeek' if since - dt.timedelta(days=7) <= timestamp < since else None
                message = record.get('message') if isinstance(record.get('message'), dict) else {}
                content = message.get('content', record.get('content'))
                if until - dt.timedelta(days=DORMANT_DAYS) <= timestamp < until:
                    names = used_names(content)
                    recent.update(names)
                    if week == 'thisWeek':
                        used.update(names)
                if week is None:
                    continue
                weeks.add(week)
                if record.get('type') == 'assistant' and message.get('model') != '<synthetic>' and record.get('error') != 'rate_limit' and not record.get('isApiErrorMessage'):
                    usage = message.get('usage')
                    key = message.get('id') or record.get('requestId') or record.get('uuid')
                    if isinstance(usage, dict) and (not key or key not in seen):
                        if key:
                            seen.add(key)
                        model = message.get('model')
                        if not isinstance(model, str) or not MODEL.fullmatch(model):
                            model = 'other'
                        total = sum(value for name in ('input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens') if isinstance((value := usage.get(name)), int) and value >= 0)
                        tokens = output['tokens']['claude'][week]
                        tokens[model] = tokens.get(model, 0) + total
                        if week == 'thisWeek':
                            scope_tokens = output['scopes'][scope]['tokens']
                            scope_tokens[model] = scope_tokens.get(model, 0) + total
                if week != 'thisWeek':
                    continue
                if record.get('type') == 'user' and not record.get('isMeta') and not record.get('isSidechain') and 'subagents' not in path.parts:
                    text = INJECTED.sub('', content_text(content)).strip()
                    if text and not text.startswith(SKIP_PREFIX):
                        for target in (output, output['scopes'][scope]):
                            target['clarify']['humanTurns'] += 1
                            target['clarify']['matched'] += int(bool(UNCLEAR.search(text)))
                if isinstance(content, list):
                    for block in content:
                        if not isinstance(block, dict) or block.get('type') != 'tool_use':
                            continue
                        name = block.get('name', '')
                        data = block.get('input') if isinstance(block.get('input'), dict) else {}
                        if name == 'Bash' and isinstance(data.get('command'), str):
                            command = data['command']
                            if any(pattern.search(command) for pattern in VERIFY):
                                for target in (output, output['scopes'][scope]):
                                    target['verify']['total'] += 1
                                    target['verify']['piped'] += int(bool(PIPED.search(command)))
            if inferred and weeks:
                output['inferredSessions'] += 1
        return 'ok', used, recent, cwd_set
    except (OSError, UnicodeError):
        return 'error', used, recent, cwd_set

def make_output(since, until):
    previous = since - dt.timedelta(days=7)
    return {'version': 1, 'period': {'since': since.isoformat(), 'until': until.isoformat(), 'prevSince': previous.isoformat()}, 'scope_rule': 'origin remote and path inference', 'sources': dict.fromkeys(('claude', 'codex', 'git', 'inventory', 'hooks'), 'missing'), 'scopes': {scope: empty_scope() for scope in SCOPES}, 'inferredSessions': 0, 'tokens': {'claude': {'thisWeek': {}, 'prevWeek': {}}, 'codex': {'thisWeek': 0, 'prevWeek': 0, 'zstSkipped': 0}}, 'reverts': 0, 'verify': {'total': 0, 'piped': 0}, 'clarify': {'humanTurns': 0, 'matched': 0}, 'inventory': {name: {'total': 0, 'added': 0, 'unused': [], 'dormant': [], 'hookDriven': []} for name in ('skills', 'plugins', 'agents')} | {'hooks': {'total': 0}}, 'hooks': {'hooks': []}, 'corrupt': 0}

def collect_codex(root, since, until, output, no_zstd, git):
    if not root.exists():
        return 'missing'
    try:
        sessions = root / 'sessions'
        if not sessions.exists():
            return 'missing'
        previous = since - dt.timedelta(days=7)
        # 날짜 폴더는 세션 생성일이라 이어 쓴 세션을 놓친다. 기간은 mtime 과 레코드 timestamp 로 가린다.
        for path in sessions.rglob('rollout-*.jsonl*'):
            if path.stat().st_mtime < previous.timestamp():
                continue
            if path.name.endswith('.zst'):
                if no_zstd:
                    output['tokens']['codex']['zstSkipped'] += 1
                    continue
                text = invoke(['zstdcat', str(path)], 30)
                if text is None:
                    output['tokens']['codex']['zstSkipped'] += 1
                    continue
                lines = text.splitlines()
            elif path.name.endswith('.jsonl'):
                lines = path.read_text(encoding='utf-8', errors='replace').splitlines()
            else:
                continue
            last_total = 0
            scope, inferred = 'unknown', False
            this_week = 0
            for line in lines:
                try:
                    record = json.loads(line)
                    payload = record.get('payload', {})
                    if record.get('type') == 'session_meta' and isinstance(payload.get('cwd'), str):
                        scope, inferred = git.scope(payload['cwd'])
                        continue
                    if record.get('type') != 'event_msg' or payload.get('type') != 'token_count':
                        continue
                    value = payload.get('info', {}).get('total_token_usage', {}).get('total_tokens')
                    if not (isinstance(value, int) and value >= 0):
                        continue
                    # 누적값이라 직전 값과의 차이가 그 시각의 사용량이다. 값이 줄면 새로 센 것으로 본다.
                    used = value - last_total if value >= last_total else value
                    last_total = value
                    moment = parse_date(record.get('timestamp'))
                    if since <= moment < until:
                        this_week += used
                    elif previous <= moment < since:
                        output['tokens']['codex']['prevWeek'] += used
                except (ValueError, AttributeError, TypeError, BadArgs):
                    output['corrupt'] += 1
            if this_week == 0:
                continue
            output['tokens']['codex']['thisWeek'] += this_week
            scope_tokens = output['scopes'][scope]['tokens']
            scope_tokens['codex'] = scope_tokens.get('codex', 0) + this_week
            if inferred:
                output['inferredSessions'] += 1
        return 'ok'
    except (OSError, UnicodeError):
        return 'error'

def plugin_used(name, used):
    return any(tool.startswith(name + ':') or tool.startswith('mcp__plugin_' + name + '_') for tool in used)

def has_hooks(installations):
    # 훅으로만 일하는 플러그인(세션 시작 주입 등)은 호출 기록이 안 남아 0회로 보인다.
    for installation in installations if isinstance(installations, list) else []:
        install_path = installation.get('installPath') if isinstance(installation, dict) else None
        if not isinstance(install_path, str):
            continue
        base = Path(install_path)
        if (base / 'hooks' / 'hooks.json').is_file():
            return True
        manifest = base / '.claude-plugin' / 'plugin.json'
        if manifest.is_file():
            # 플러그인 하나의 깨진 매니페스트로 설치 목록 전체를 실패시키지 않는다.
            try:
                data = json.loads(manifest.read_text(encoding='utf-8'))
            except (OSError, UnicodeError, ValueError):
                continue
            if isinstance(data, dict) and 'hooks' in data:
                return True
    return False

def collect_inventory(root, since, until, used, recent, output):
    if not root.exists():
        return 'missing'
    try:
        inventory = output['inventory']
        if not (root / 'settings.json').is_file() or not (root / 'plugins' / 'installed_plugins.json').is_file() or not (root / 'skills').is_dir() or not (root / 'agents').is_dir():
            return 'missing'
        names = set()
        for category in ('skills', 'agents'):
            directory = root / category
            entries = list(directory.iterdir()) if directory.exists() else []
            if category == 'skills':
                entries = [entry for entry in entries if entry.is_dir() and not entry.name.startswith(('.', '_')) and (entry / 'SKILL.md').is_file()]
            else:
                entries = [entry for entry in entries if entry.is_file() and entry.suffix == '.md']
            valid = {entry.name if category == 'skills' else entry.stem for entry in entries}
            valid = {name for name in valid if NAME.fullmatch(name)}
            names.update(valid)
            inventory[category]['total'] = len(entries)
            inventory[category]['unused'] = sorted(valid - used)
            inventory[category]['dormant'] = sorted(valid - recent)
            inventory[category]['added'] = sum(1 for entry in entries if since.timestamp() <= getattr(entry.stat(), 'st_birthtime', entry.stat().st_ctime) < until.timestamp())
        settings_path = root / 'settings.json'
        settings = json.loads(settings_path.read_text(encoding='utf-8'))
        plugins_path = root / 'plugins' / 'installed_plugins.json'
        if plugins_path.exists():
            data = json.loads(plugins_path.read_text(encoding='utf-8'))
            plugins = data.get('plugins', {})
            if not isinstance(plugins, dict):
                raise ValueError()
            enabled = settings.get('enabledPlugins')
            if enabled is not None and not isinstance(enabled, dict):
                raise ValueError()
            plugin_keys = {key for key, value in enabled.items() if value is True} if enabled is not None else set(plugins)
            inventory['plugins']['total'] = len(plugin_keys)
            valid = {key.split('@', 1)[0] for key in plugin_keys}
            valid = {name for name in valid if NAME.fullmatch(name)}
            names.update(valid)
            inventory['plugins']['unused'] = sorted(name for name in valid if not plugin_used(name, used))
            inventory['plugins']['dormant'] = sorted(name for name in valid if not plugin_used(name, recent))
            inventory['plugins']['hookDriven'] = sorted(key.split('@', 1)[0] for key in plugin_keys if key.split('@', 1)[0] in valid and has_hooks(plugins.get(key)))
            for key in plugin_keys:
                installations = plugins.get(key, [])
                for installation in installations if isinstance(installations, list) else []:
                    try:
                        installed = parse_date(installation.get('installedAt'))
                        if since <= installed < until:
                            inventory['plugins']['added'] += 1
                            break
                    except (BadArgs, AttributeError):
                        continue
        hooks = settings.get('hooks', {})
        if not isinstance(hooks, dict):
            raise ValueError()
        inventory['hooks']['total'] = sum(len(item.get('hooks', [])) for groups in hooks.values() if isinstance(groups, list) for item in groups if isinstance(item, dict) and isinstance(item.get('hooks', []), list))
        inventory['other'] = len(used - names)
        return 'ok'
    except (OSError, UnicodeError, ValueError, TypeError, AttributeError):
        return 'error'

def collect_hooks(path, since, until, output):
    if not path.exists():
        return 'missing'
    raw = invoke(['python3', '-I', str(path), '--since', since.date().isoformat(), '--until', (until.date() - dt.timedelta(days=1)).isoformat()], 30)
    if raw is None:
        return 'error'
    try:
        data = json.loads(raw)
        if any(not isinstance(data.get(key), str) for key in ('since', 'until', 'scope_rule')):
            return 'error'
        hooks = data['hooks']
        scopes = data['by_scope']
        if not isinstance(hooks, list) or not isinstance(scopes, dict) or any(not isinstance(scopes.get(scope), list) for scope in SCOPES):
            return 'error'
        scoped_hooks = [hook for scope in SCOPES for hook in scopes[scope]]
        for hook in scoped_hooks:
            if not isinstance(hook, dict) or not isinstance(hook.get('name'), str) or any(not isinstance(hook.get(key), int) or isinstance(hook.get(key), bool) or hook[key] < 0 for key in ('fired', 'delivered', 'blocked')):
                return 'error'
        clean = []
        for hook in hooks:
            if not isinstance(hook, dict) or not isinstance(hook.get('name'), str) or any(not isinstance(hook.get(key), int) or isinstance(hook.get(key), bool) or hook[key] < 0 for key in ('fired', 'delivered', 'blocked')):
                return 'error'
            if NAME.fullmatch(hook['name']):
                clean.append({key: hook[key] for key in ('name', 'fired', 'delivered', 'blocked')})
        output['hooks']['hooks'] = clean
        return 'ok'
    except (ValueError, TypeError, KeyError):
        return 'error'

def collect_reverts(cwds, git, since, until, output):
    repositories = set()
    for cwd in cwds:
        common = git.run(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir')
        if not common:
            continue
        key = common.strip()
        if key in repositories:
            continue
        repositories.add(key)
        ref = 'origin/HEAD' if git.run(cwd, 'rev-parse', '--verify', 'origin/HEAD') else 'HEAD'
        subjects = git.run(cwd, 'log', ref, '--since=' + since.isoformat(), '--until=' + until.isoformat(), '--no-merges', '--format=%s')
        if subjects is None:
            # 시간 초과는 git.run 이 이미 실패로 표시했다. 커밋 없는 레포·깨진 객체 같은 오류 종료는 건너뛴다.
            continue
        count = sum(bool(REVERT.search(line)) for line in subjects.splitlines())
        scope, _ = git.scope(cwd)
        output['reverts'] += count
        output['scopes'][scope]['reverts'] += count
    return 'error' if git.failed else 'ok'

def collect(args):
    since, until = parse_date(args.since), parse_date(args.until)
    if since >= until:
        raise BadArgs()
    output = make_output(since, until)
    git = Git(args.company_org, args.company_path_keyword)
    output['sources']['claude'], used, recent, cwd_set = collect_claude(Path(args.claude_dir), since, until, output, git)
    output['sources']['codex'] = collect_codex(Path(args.codex_dir), since, until, output, args.no_zstd, git)
    output['sources']['inventory'] = collect_inventory(Path(args.claude_dir), since, until, used, recent, output)
    output['sources']['hooks'] = collect_hooks(Path(args.hook_audit), since, until, output)
    if output['sources']['claude'] == 'ok':
        output['sources']['git'] = collect_reverts(cwd_set, git, since, until, output)
    else:
        output['sources']['git'] = output['sources']['claude']
    return output

def self_check():
    import contextlib
    import io
    import tempfile
    from unittest import mock

    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        projects = root / 'claude' / 'projects'
        projects.mkdir(parents=True)
        marker = 'PII_MARKER_7f3a'
        company = root / ('company-' + marker)
        company.mkdir()
        environment = dict(os.environ, GIT_CONFIG_GLOBAL='/dev/null', GIT_CONFIG_NOSYSTEM='1', GIT_COMMITTER_DATE='2026-11-03T12:00:00+09:00')
        def git_fixture(*arguments):
            result = invoke(['git', *arguments], 10, environment)
            if result is None:
                raise RuntimeError('fixture git failed')
        git_fixture('init', str(company))
        git_fixture('-C', str(company), 'remote', 'add', 'origin', 'git@github.com-work:acme-corp/x.git')
        git_fixture('-C', str(company), '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'Revert ' + marker, '--date=2026-11-03T12:00:00+09:00')
        linked = root / 'linked'
        git_fixture('-C', str(company), 'worktree', 'add', '-b', 'fixture-linked', str(linked))
        personal = root / 'personal'
        personal.mkdir()
        git_fixture('init', str(personal))
        git_fixture('-C', str(personal), 'remote', 'add', 'origin', 'https://github.com/someone/y')
        git_fixture('-C', str(personal), '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'initial')
        records = [{'type': 'user', 'timestamp': '2026-11-03T00:00:00+09:00', 'cwd': str(root / ('acme-' + marker)), 'message': {'content': marker + ' 이해 못'}}]
        records.extend([
            {'type': 'assistant', 'timestamp': '2026-11-03T00:00:00+09:00', 'cwd': str(company), 'message': {'id': 'one', 'model': 'opus', 'usage': {'input_tokens': 5}, 'content': [{'type': 'tool_use', 'name': 'Bash', 'input': {'command': 'pnpm test | tail ' + marker}}, {'type': 'tool_use', 'name': 'Skill', 'input': {'skill': 'a'}}]}},
            {'type': 'assistant', 'timestamp': '2026-11-03T01:00:00+09:00', 'cwd': str(company), 'message': {'id': 'one', 'model': 'opus', 'usage': {'input_tokens': 5}, 'content': [{'type': 'tool_use', 'name': 'Bash', 'input': {'command': 'pnpm build'}}]}},
            {'type': 'assistant', 'timestamp': '2026-10-28T00:00:00+09:00', 'cwd': str(company), 'message': {'id': 'old', 'model': 'opus', 'usage': {'output_tokens': 7}}},
        ])
        (projects / 'linked.jsonl').write_text(json.dumps({'type': 'user', 'timestamp': '2026-11-03T00:00:00+09:00', 'cwd': str(linked), 'message': {'content': 'hello'}}), encoding='utf-8')
        (projects / 'unknown.jsonl').write_text(json.dumps({'type': 'assistant', 'timestamp': '2026-11-03T00:00:00+09:00', 'message': {}}), encoding='utf-8')
        (projects / 'gone.jsonl').write_text(json.dumps({'type': 'assistant', 'timestamp': '2026-11-03T00:00:00+09:00', 'cwd': str(root / 'acme-gone'), 'message': {}}), encoding='utf-8')
        (projects / 'personal.jsonl').write_text(json.dumps({'type': 'user', 'timestamp': '2026-11-03T00:00:00+09:00', 'cwd': str(personal), 'message': {'content': 'hello'}}), encoding='utf-8')
        # 커밋이 없는 새 레포: rev-parse 는 되지만 git log HEAD 가 실패한다. 건너뛰어야 한다.
        unborn = root / 'unborn'
        unborn.mkdir()
        git_fixture('init', str(unborn))
        git_fixture('-C', str(unborn), 'remote', 'add', 'origin', 'https://github.com/someone/z')
        (projects / 'unborn.jsonl').write_text(json.dumps({'type': 'assistant', 'timestamp': '2026-11-03T00:00:00+09:00', 'cwd': str(unborn), 'message': {}}), encoding='utf-8')
        plain = root / 'plain-directory'
        plain.mkdir()
        (projects / 'plain.jsonl').write_text(json.dumps({'type': 'assistant', 'timestamp': '2026-11-03T00:00:00+09:00', 'cwd': str(plain), 'message': {}}), encoding='utf-8')
        subagents = projects / 'subagents'
        subagents.mkdir()
        (subagents / 'x.jsonl').write_text(json.dumps({'type': 'user', 'timestamp': '2026-11-03T00:00:00+09:00', 'cwd': str(company), 'message': {'content': '이해 못'}}), encoding='utf-8')
        (projects / 'sidechain.jsonl').write_text(json.dumps({'type': 'user', 'isSidechain': True, 'timestamp': '2026-11-03T00:00:00+09:00', 'cwd': str(company), 'message': {'content': '이해 못'}}), encoding='utf-8')
        (projects / 'bad-bytes.jsonl').write_bytes(b'\xff\n')
        (projects / 'bad-string.jsonl').write_bytes(b'{"type":"user","timestamp":"2026-11-03T00:00:00+09:00","message":{"content":"\xff"}}\n')
        (projects / 'test.jsonl').write_text('\n'.join(json.dumps(record) for record in records), encoding='utf-8')
        args = argparse.Namespace(since='2026-11-02T00:00:00+09:00', until='2026-11-09T00:00:00+09:00', claude_dir=str(root / 'claude'), codex_dir=str(root / 'missing-codex'), hook_audit=str(root / 'missing-audit'), no_zstd=True, company_org='acme-corp', company_path_keyword=['ACME-'])
        result = collect(args)
        assert result['clarify'] == {'humanTurns': 3, 'matched': 1}
        assert result['corrupt'] == 2
        assert result['sources']['claude'] == 'ok'
        assert result['sources']['git'] == 'ok'
        assert result['tokens']['claude']['thisWeek'] == {'opus': 5}
        assert result['tokens']['claude']['prevWeek'] == {'opus': 7}
        assert result['verify'] == {'total': 2, 'piped': 1}
        assert result['reverts'] == 1
        assert result['scopes']['company']['clarify']['humanTurns'] == 2
        assert result['scopes']['personal']['clarify']['humanTurns'] == 1
        assert result['scopes']['unknown']['clarify']['humanTurns'] == 0
        assert result['inferredSessions'] == 2
        assert marker not in json.dumps(result)
        # 회사 기준이 없으면 회사로 가르지 않는다 — remote 는 개인, remote 없는 경로는 추정 안 함.
        assert Git().scope(str(company)) == ('personal', False)
        assert Git().scope(str(root / 'acme-gone')) == ('unknown', True)
        assert Git(None, ['acme-']).scope(str(root / 'acme-gone')) == ('unknown', True)
        codex = root / 'codex' / 'sessions' / '2026' / '11' / '03'
        codex.mkdir(parents=True)
        def token_line(timestamp, total):
            return json.dumps({'timestamp': timestamp, 'type': 'event_msg', 'payload': {'type': 'token_count', 'info': {'total_token_usage': {'total_tokens': total}}}})
        def meta_line(cwd):
            return json.dumps({'timestamp': '2026-10-01T03:00:00Z', 'type': 'session_meta', 'payload': {'cwd': cwd}})
        (codex / 'rollout-test.jsonl').write_text(meta_line(str(company)) + '\n' + token_line('2026-11-03T03:00:00Z', 17), encoding='utf-8')
        (codex / 'rollout-test.jsonl.zst').write_bytes(b'fixture')
        # 오래전에 시작해 지난주·이번 주·기간 뒤에 이어 쓴 세션: 누적값 차이를 사용 시각의 주로 나눈다.
        resumed = root / 'codex' / 'sessions' / '2026' / '10' / '01'
        resumed.mkdir(parents=True)
        (resumed / 'rollout-old.jsonl').write_text('\n'.join([meta_line(str(personal))] + [token_line(timestamp, total) for timestamp, total in (('2026-10-01T03:00:00Z', 100), ('2026-10-28T03:00:00Z', 120), ('2026-11-04T03:00:00Z', 170), ('2026-11-10T03:00:00Z', 200))]), encoding='utf-8')
        skills = root / 'claude' / 'skills'
        (skills / 'a').mkdir(parents=True)
        (skills / 'b').mkdir()
        for name in ('a', 'b'):
            (skills / name / 'SKILL.md').write_text('fixture', encoding='utf-8')
        for name in ('.trash', '_archive', 'synced'):
            (skills / name).mkdir()
        for name in ('.trash', '_archive'):
            (skills / name / 'SKILL.md').write_text('fixture', encoding='utf-8')
        plugins = root / 'claude' / 'plugins'
        plugins.mkdir()
        hooked = root / 'plugin-b-install'
        (hooked / 'hooks').mkdir(parents=True)
        (hooked / 'hooks' / 'hooks.json').write_text('{}', encoding='utf-8')
        broken = root / 'plugin-a-install' / '.claude-plugin'
        broken.mkdir(parents=True)
        (broken / 'plugin.json').write_text('{broken', encoding='utf-8')
        (plugins / 'installed_plugins.json').write_text(json.dumps({'plugins': {'plugin-a@m': [{'installedAt': '2026-11-03T00:00:00+09:00', 'installPath': str(root / 'plugin-a-install')}], 'plugin-b@m': [{'installedAt': '2026-10-03T00:00:00+09:00', 'installPath': str(hooked)}], 'plugin-c@m': []}}), encoding='utf-8')
        agents = root / 'claude' / 'agents'
        agents.mkdir()
        (agents / 'c.md').write_text('fixture', encoding='utf-8')
        (root / 'claude' / 'settings.json').write_text(json.dumps({'hooks': {'Stop': [{'hooks': [{}, {}, {}]}]}, 'enabledPlugins': {'plugin-a@m': True, 'plugin-b@m': True, 'plugin-c@m': False}}), encoding='utf-8')
        with (projects / 'test.jsonl').open('a', encoding='utf-8') as stream:
            stream.write('\n' + json.dumps({'type': 'assistant', 'timestamp': '2026-11-03T02:00:00+09:00', 'cwd': str(company), 'message': {'content': [{'type': 'tool_use', 'name': 'Skill', 'input': {'skill': 'plugin-a:x'}}]}}))
            # 지난주보다 앞이지만 30일 안: 이번 주 미사용이어도 '안 쓴다'에서는 빠진다.
            stream.write('\n' + json.dumps({'type': 'assistant', 'timestamp': '2026-10-20T02:00:00+09:00', 'cwd': str(company), 'message': {'content': [{'type': 'tool_use', 'name': 'Skill', 'input': {'skill': 'b'}}]}}))
        audit = root / 'audit.py'
        audit.write_text('import json; print(json.dumps({"hooks":[{"name":"test","runs":2,"fired":2,"delivered":1,"blocked":1}],"by_scope":{"company":[],"personal":[],"unknown":[]}}))', encoding='utf-8')
        args.codex_dir = str(root / 'codex')
        args.hook_audit = str(audit)
        args.no_zstd = True
        result = collect(args)
        assert result['tokens']['codex']['thisWeek'] == 17 + 50
        assert result['tokens']['codex']['prevWeek'] == 20
        # 범위별 토큰 표는 이번 주 Codex 사용량도 session_meta 의 cwd 로 나눠 담는다.
        assert result['scopes']['company']['tokens']['codex'] == 17
        assert result['scopes']['personal']['tokens']['codex'] == 50
        assert result['tokens']['codex']['zstSkipped'] == 1
        assert result['inventory']['hooks']['total'] == 3
        assert result['inventory']['plugins']['added'] == 1
        assert result['inventory']['plugins']['total'] == 2
        assert result['inventory']['plugins']['unused'] == ['plugin-b']
        assert result['inventory']['plugins']['dormant'] == ['plugin-b']
        assert result['inventory']['plugins']['hookDriven'] == ['plugin-b']
        assert result['inventory']['agents']['dormant'] == ['c']
        assert result['inventory']['agents']['total'] == 1
        assert result['sources']['hooks'] == 'error'
        audit.write_text('import json; print(json.dumps({"since":"2026-11-02","until":"2026-11-08","scope_rule":"fixture","hooks":[{"name":"test","runs":2,"fired":2,"delivered":1,"blocked":1}],"by_scope":{"company":[],"personal":[],"unknown":[]}}))', encoding='utf-8')
        assert collect(args)['sources']['hooks'] == 'ok'
        audit.write_text('import json; print(json.dumps({"since":"2026-11-02","until":"2026-11-08","scope_rule":"fixture","hooks":[{"name":"test","fired":2,"delivered":1,"blocked":1}],"by_scope":{"company":[{"name":"test","fired":2,"delivered":1,"blocked":1}],"personal":[],"unknown":[]}}))', encoding='utf-8')
        assert collect(args)['sources']['hooks'] == 'ok'
        assert result['inventory']['skills']['total'] == 2
        assert result['inventory']['skills']['unused'] == ['b']
        assert result['inventory']['skills']['dormant'] == []
        audit.write_text('print("invalid")', encoding='utf-8')
        assert collect(args)['sources']['hooks'] == 'error'
        args.hook_audit = str(root / 'missing-audit')
        assert collect(args)['sources']['hooks'] == 'missing'
        empty_codex = root / 'empty-codex'
        empty_codex.mkdir()
        args.codex_dir = str(empty_codex)
        assert collect(args)['sources']['codex'] == 'missing'
        args.codex_dir = str(root / 'missing-codex')
        assert collect(args)['sources']['codex'] == 'missing'
        empty_claude = root / 'empty-claude'
        empty_claude.mkdir()
        args.claude_dir = str(empty_claude)
        assert collect(args)['sources']['claude'] == 'missing'
        args.claude_dir = str(root / 'absent')
        assert collect(args)['sources']['claude'] == 'missing'
        assert collect(args)['sources']['git'] == 'missing'
        inaccessible = root / 'inaccessible'
        inaccessible.mkdir()
        inaccessible.chmod(0)
        try:
            if os.geteuid() != 0:
                args.claude_dir = str(inaccessible)
                assert collect(args)['sources']['claude'] == 'error'
        finally:
            inaccessible.chmod(0o700)
        broken = root / 'broken-git'
        broken.mkdir()
        (broken / '.git').mkdir()
        broken_child = broken / 'child'
        broken_child.mkdir()
        assert collect_reverts({str(broken_child)}, Git(), parse_date(args.since), parse_date(args.until), make_output(parse_date(args.since), parse_date(args.until))) == 'ok'
        timeout_git = Git()
        with mock.patch.object(subprocess, 'run', side_effect=subprocess.TimeoutExpired('git', 1)):
            assert collect_reverts({str(company)}, timeout_git, parse_date(args.since), parse_date(args.until), make_output(parse_date(args.since), parse_date(args.until))) == 'error'
        stale = root / 'stale-gitfile'
        stale.mkdir()
        (stale / '.git').write_text('gitdir: ' + str(root / 'pruned'), encoding='utf-8')
        assert collect_reverts({str(stale)}, Git(), parse_date(args.since), parse_date(args.until), make_output(parse_date(args.since), parse_date(args.until))) == 'ok'
        assert collect_reverts({str(company / 'deleted-worktree')}, Git(), parse_date(args.since), parse_date(args.until), make_output(parse_date(args.since), parse_date(args.until))) == 'ok'
        assert collect_reverts({str(plain)}, Git(), parse_date(args.since), parse_date(args.until), make_output(parse_date(args.since), parse_date(args.until))) == 'ok'
        failed_git = Git()
        failed_git.deadline = 0
        assert collect_reverts({str(company)}, failed_git, parse_date(args.since), parse_date(args.until), make_output(parse_date(args.since), parse_date(args.until))) == 'error'
        budget_git = Git()
        budget_git.deadline = 60
        with mock.patch(__name__ + '.invoke', return_value=None), mock.patch(__name__ + '.time.monotonic', side_effect=[0, 61]):
            assert budget_git.run(str(plain), 'rev-parse', '--git-common-dir') is None
        assert budget_git.failed
        error_output = io.StringIO()
        with mock.patch(__name__ + '.collect', side_effect=RuntimeError(marker)), contextlib.redirect_stderr(error_output), contextlib.redirect_stdout(io.StringIO()):
            assert main(['--since', args.since, '--until', args.until]) == 3
        assert error_output.getvalue() == 'AIWM_ERROR INTERNAL\n'

def main(argv):
    parser = Parser(add_help=False, exit_on_error=False)
    parser.add_argument('--self-check', action='store_true')
    parser.add_argument('--since')
    parser.add_argument('--until')
    parser.add_argument('--claude-dir', default=str(Path.home() / '.claude'))
    parser.add_argument('--codex-dir', default=str(Path.home() / '.codex'))
    parser.add_argument('--hook-audit', default=str(Path.home() / '.claude/scripts/hook-delivery-audit.py'))
    parser.add_argument('--no-zstd', action='store_true')
    parser.add_argument('--company-org')
    parser.add_argument('--company-path-keyword', action='append', default=[])
    try:
        args = parser.parse_args(argv)
        if args.company_org is not None and not ORG.match(args.company_org):
            raise BadArgs()
        if any(not keyword.strip() for keyword in args.company_path_keyword):
            raise BadArgs()
        if args.self_check:
            self_check()
            print('self-check ok')
        else:
            print(json.dumps(collect(args), ensure_ascii=False))
        return 0
    except (BadArgs, argparse.ArgumentError):
        print('AIWM_ERROR BAD_ARGS', file=sys.stderr)
        return 2
    except BaseException:
        print('AIWM_ERROR INTERNAL', file=sys.stderr)
        return 3

if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
