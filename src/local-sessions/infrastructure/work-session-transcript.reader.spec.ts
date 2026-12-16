import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  WORK_SESSION_FILE_TAIL_BYTES,
  WORK_SESSION_MAX_FILES,
} from '../domain/work-session-digest';
import {
  readWorkSessionDigests,
  readWorkSessionDigestsAsync,
  readWorkSessionDigestsWithDiagnosticsAsync,
} from './work-session-transcript.reader';

describe('readWorkSessionDigests', () => {
  const since = new Date('2026-10-14T00:00:00.000Z');
  const sessionId = '11111111-1111-4111-8111-111111111111';
  let root: string;
  let claudeProjectsDir: string;
  let codexSessionsDir: string;

  const read = () =>
    readWorkSessionDigests({ claudeProjectsDir, codexSessionsDir, since });

  const claudeLine = (prompt: string) =>
    JSON.stringify({
      type: 'user',
      timestamp: '2026-10-14T10:00:00.000Z',
      origin: { kind: 'human' },
      message: { role: 'user', content: prompt },
      cwd: '/repo/personal_agents',
    });

  const codexLines = (prompt: string) =>
    [
      JSON.stringify({
        type: 'session_meta',
        payload: {
          id: sessionId,
          cwd: '/repo/personal_agents',
          source: 'cli',
        },
      }),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-10-14T10:00:00.000Z',
        payload: {
          type: 'item_completed',
          item: {
            type: 'UserMessage',
            content: [{ type: 'text', text: prompt }],
          },
        },
      }),
    ].join('\n');

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'work-session-reader-'));
    claudeProjectsDir = join(root, 'claude');
    codexSessionsDir = join(root, 'codex');
    mkdirSync(claudeProjectsDir);
    mkdirSync(codexSessionsDir);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it('목록은 열리지만 파일 stat이 거부되면 조회 실패로 표시한다', async () => {
    const projectDirectory = join(claudeProjectsDir, 'project');
    mkdirSync(projectDirectory);
    writeFileSync(
      join(projectDirectory, `${sessionId}.jsonl`),
      claudeLine('요청'),
    );
    chmodSync(projectDirectory, 0o400);
    try {
      const result = await readWorkSessionDigestsWithDiagnosticsAsync({
        claudeProjectsDir,
        codexSessionsDir,
        since,
      });
      expect(result).toMatchObject({ sessions: [], scanFailed: true });
    } finally {
      chmodSync(projectDirectory, 0o700);
    }
  });

  it('진단 조회는 루트 누락, 개별 파일 실패, 선택 상한을 구분한다', async () => {
    const projectDirectory = join(claudeProjectsDir, 'project');
    mkdirSync(projectDirectory);
    const failedPath = join(projectDirectory, `${sessionId}.jsonl`);
    const selectedPath = join(
      projectDirectory,
      '22222222-2222-4222-8222-222222222222.jsonl',
    );
    writeFileSync(failedPath, claudeLine('읽기 실패'));
    writeFileSync(selectedPath, claudeLine('정상 요청'));
    chmodSync(failedPath, 0);

    const result = await readWorkSessionDigestsWithDiagnosticsAsync({
      claudeProjectsDir,
      codexSessionsDir,
      since,
    });
    expect(result).toMatchObject({
      failedFileCount: 1,
      scanFailed: false,
      selectionLimited: false,
      sessions: [{ firstPrompt: '정상 요청' }],
    });

    const limited = await readWorkSessionDigestsWithDiagnosticsAsync({
      claudeProjectsDir,
      codexSessionsDir,
      since,
      maxFiles: 1,
    });
    expect(limited.selectionLimited).toBe(true);

    const missingRoot = await readWorkSessionDigestsWithDiagnosticsAsync({
      claudeProjectsDir: join(root, 'missing'),
      codexSessionsDir,
      since,
    });
    expect(missingRoot).toMatchObject({
      sessions: [],
      scanFailed: true,
      failedFileCount: 0,
      selectionLimited: false,
    });
  });

  it('Claude UUID 파일만 읽고 subagents 및 심볼릭 링크는 건너뛴다', () => {
    const projectDirectory = join(claudeProjectsDir, 'project');
    const subagentDirectory = join(projectDirectory, 'subagents');
    mkdirSync(projectDirectory);
    mkdirSync(subagentDirectory);
    writeFileSync(
      join(projectDirectory, `${sessionId}.jsonl`),
      claudeLine('정상 요청'),
    );
    writeFileSync(
      join(projectDirectory, 'not-a-uuid.jsonl'),
      claudeLine('잘못된 파일명'),
    );
    writeFileSync(
      join(subagentDirectory, `${sessionId}.jsonl`),
      claudeLine('하위 작업'),
    );
    symlinkSync(
      join(projectDirectory, `${sessionId}.jsonl`),
      join(projectDirectory, '22222222-2222-4222-8222-222222222222.jsonl'),
    );

    expect(read().map((session) => session.firstPrompt)).toEqual(['정상 요청']);
  });

  it('오래된 mtime 파일은 Claude·Codex 모두 읽지 않는다', () => {
    const projectDirectory = join(claudeProjectsDir, 'project');
    mkdirSync(projectDirectory);
    const oldTranscript = join(projectDirectory, `${sessionId}.jsonl`);
    writeFileSync(oldTranscript, claudeLine('오래된 파일'));
    const oldTime = new Date('2026-10-13T23:00:00.000Z');
    utimesSync(oldTranscript, oldTime, oldTime);
    const oldCodexDirectory = join(codexSessionsDir, '2026', '10', '12');
    mkdirSync(oldCodexDirectory, { recursive: true });
    const oldRollout = join(oldCodexDirectory, 'rollout-old.jsonl');
    writeFileSync(oldRollout, codexLines('오래된 폴더'));
    utimesSync(oldRollout, oldTime, oldTime);

    expect(read()).toEqual([]);
  });

  // Codex 는 세션을 시작한 날짜 폴더에 계속 기록한다 — 2주 전에 연 Desktop 세션이 오늘까지 쓰인다.
  it('시작 날짜 폴더가 오래돼도 최근까지 기록된 Codex 세션은 읽는다', () => {
    const oldCodexDirectory = join(codexSessionsDir, '2026', '09', '29');
    mkdirSync(oldCodexDirectory, { recursive: true });
    writeFileSync(
      join(oldCodexDirectory, 'rollout-long.jsonl'),
      codexLines('오래 열어 둔 세션'),
    );

    expect(read()).toMatchObject([
      { source: 'codex', firstPrompt: '오래 열어 둔 세션' },
    ]);
  });

  it('Codex 꼬리 읽기에서도 처음의 session_meta를 보존하고 깨진 JSON 줄을 건너뛴다', () => {
    const codexDirectory = join(codexSessionsDir, '2026', '10', '14');
    mkdirSync(codexDirectory, { recursive: true });
    const lines = codexLines('꼬리의 요청').split('\n');
    const transcript = [
      lines[0],
      'x'.repeat(WORK_SESSION_FILE_TAIL_BYTES),
      '{broken',
      lines[1],
    ].join('\n');
    writeFileSync(join(codexDirectory, 'rollout-large.jsonl'), transcript);

    expect(read()).toMatchObject([
      {
        source: 'codex',
        sessionId,
        firstPrompt: '꼬리의 요청',
        activityEventTimesMs: undefined,
      },
    ]);
  });

  // 읽는 양의 상한 — 세션이 쌓여도 동기 읽기 시간이 파일 수에 비례해 늘지 않게 한다.
  it('최근 수정된 파일부터 WORK_SESSION_MAX_FILES 개까지만 읽는다', () => {
    const projectDirectory = join(claudeProjectsDir, 'project');
    mkdirSync(projectDirectory);
    const total = WORK_SESSION_MAX_FILES + 3;
    for (let index = 0; index < total; index += 1) {
      const id = `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`;
      const path = join(projectDirectory, `${id}.jsonl`);
      writeFileSync(path, claudeLine(`요청 ${index}`));
      const modifiedAt = new Date(Date.UTC(2026, 9, 14, 1, index));
      utimesSync(path, modifiedAt, modifiedAt);
    }

    const prompts = read().map((session) => session.firstPrompt);

    expect(prompts).toHaveLength(WORK_SESSION_MAX_FILES);
    expect(prompts).not.toContain('요청 0');
    expect(prompts).toContain(`요청 ${total - 1}`);
  });

  // 저녁 회고 경로 — 같은 파일에서 동기 경로와 같은 결과를 내야 한다(꼬리 읽기·session_meta 보존 포함).
  it('비동기 읽기는 동기 읽기와 같은 결과를 내고 maxFiles 를 지킨다', async () => {
    const projectDirectory = join(claudeProjectsDir, 'project');
    mkdirSync(projectDirectory);
    for (let index = 0; index < 6; index += 1) {
      const id = `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`;
      const path = join(projectDirectory, `${id}.jsonl`);
      writeFileSync(path, claudeLine(`요청 ${index}`));
      const modifiedAt = new Date(Date.UTC(2026, 9, 14, 1, index));
      utimesSync(path, modifiedAt, modifiedAt);
    }
    const codexDirectory = join(codexSessionsDir, '2026', '10', '14');
    mkdirSync(codexDirectory, { recursive: true });
    const lines = codexLines('꼬리의 요청').split('\n');
    writeFileSync(
      join(codexDirectory, 'rollout-large.jsonl'),
      [lines[0], 'x'.repeat(WORK_SESSION_FILE_TAIL_BYTES), lines[1]].join('\n'),
    );
    const params = { claudeProjectsDir, codexSessionsDir, since, maxFiles: 5 };

    const asyncDigests = await readWorkSessionDigestsAsync(params);

    expect(asyncDigests).toEqual(readWorkSessionDigests(params));
    expect(asyncDigests).toHaveLength(5);
    expect(asyncDigests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: 'codex',
          firstPrompt: '꼬리의 요청',
        }),
      ]),
    );
  });

  it('과거 회고는 이후의 최신 파일보다 회고 시각에 가까운 파일을 먼저 읽는다', async () => {
    const projectDirectory = join(claudeProjectsDir, 'project');
    mkdirSync(projectDirectory);
    const olderPath = join(projectDirectory, `${sessionId}.jsonl`);
    const newerPath = join(
      projectDirectory,
      '22222222-2222-4222-8222-222222222222.jsonl',
    );
    writeFileSync(olderPath, claudeLine('회고 당일 요청'));
    writeFileSync(newerPath, claudeLine('나중에 수정된 파일'));
    const relevant = new Date('2026-10-14T11:00:00.000Z');
    const later = new Date('2026-10-20T11:00:00.000Z');
    utimesSync(olderPath, relevant, relevant);
    utimesSync(newerPath, later, later);
    const digests = await readWorkSessionDigestsAsync({
      claudeProjectsDir,
      codexSessionsDir,
      since,
      until: new Date('2026-10-14T12:00:00.000Z'),
      maxFiles: 1,
    });
    expect(digests.map((digest) => digest.firstPrompt)).toEqual([
      '회고 당일 요청',
    ]);
  });

  it('과거 회고 후보 상한은 exec rollout을 첫 줄에서 제외한 뒤 적용한다', async () => {
    const codexDirectory = join(codexSessionsDir, '2026', '10', '14');
    mkdirSync(codexDirectory, { recursive: true });
    const until = new Date('2026-10-15T00:00:00.000Z');
    const rollout = (id: string, originator: string): string =>
      [
        JSON.stringify({
          type: 'session_meta',
          payload: {
            id,
            cwd: '/repo/personal_agents',
            source: 'cli',
            originator,
          },
        }),
        JSON.stringify({
          type: 'event_msg',
          timestamp: '2026-10-14T10:00:00.000Z',
          payload: {
            type: 'item_completed',
            item: {
              type: 'UserMessage',
              content: [{ type: 'text', text: id }],
            },
          },
        }),
      ].join('\n');
    for (const [index, originator] of [
      'codex_exec',
      'codex_exec',
      'codex_exec',
      'codex_cli',
      'codex_cli',
    ].entries()) {
      const id = `session-${index}`;
      const path = join(codexDirectory, `rollout-${id}.jsonl`);
      writeFileSync(path, rollout(id, originator));
      const modifiedAt = new Date(Date.UTC(2026, 9, 14, 23, 59 - index));
      utimesSync(path, modifiedAt, modifiedAt);
    }

    const digests = await readWorkSessionDigestsAsync({
      claudeProjectsDir,
      codexSessionsDir,
      since,
      until,
      maxFiles: 2,
    });

    expect(digests.map((digest) => digest.firstPrompt)).toEqual([
      'session-3',
      'session-4',
    ]);
  });

  it('과거 Codex 첫 줄 probe의 읽기 실패는 정상 exec 제외와 구분한다', async () => {
    const codexDirectory = join(codexSessionsDir, '2026', '10', '14');
    mkdirSync(codexDirectory, { recursive: true });
    const interactivePath = join(codexDirectory, 'rollout-interactive.jsonl');
    const execPath = join(codexDirectory, 'rollout-exec.jsonl');
    const subagentPath = join(codexDirectory, 'rollout-subagent.jsonl');
    const failedPath = join(codexDirectory, 'rollout-unreadable.jsonl');
    writeFileSync(interactivePath, codexLines('사람 요청'));
    writeFileSync(
      execPath,
      codexLines('자동 실행').replace('"source":"cli"', '"source":"exec"'),
    );
    writeFileSync(
      subagentPath,
      codexLines('하위 에이전트').replace(
        '"source":"cli"',
        '"source":{"subagent":"review"}',
      ),
    );
    writeFileSync(failedPath, codexLines('읽기 실패'));
    chmodSync(failedPath, 0);

    const result = await readWorkSessionDigestsWithDiagnosticsAsync({
      claudeProjectsDir,
      codexSessionsDir,
      since,
      until: new Date('2026-10-15T00:00:00.000Z'),
    });

    expect(result.sessions.map((digest) => digest.firstPrompt)).toEqual([
      '사람 요청',
    ]);
    expect(result.failedFileCount).toBe(1);
    expect(result.scanFailed).toBe(false);
  });

  it('비동기 읽기에서 파일 mtime이 다음날이어도 상한 이전 활동을 복원한다', async () => {
    const projectDirectory = join(claudeProjectsDir, 'project');
    mkdirSync(projectDirectory);
    const transcript = join(projectDirectory, `${sessionId}.jsonl`);
    const tomorrow = '2026-10-15T00:00:00.000Z';
    writeFileSync(
      transcript,
      [
        claudeLine('오늘 요청'),
        JSON.stringify({
          type: 'user',
          timestamp: tomorrow,
          origin: { kind: 'human' },
          message: { role: 'user', content: '내일 요청' },
          cwd: '/repo/personal_agents',
        }),
      ].join('\n'),
    );
    utimesSync(transcript, new Date(tomorrow), new Date(tomorrow));
    const params = {
      claudeProjectsDir,
      codexSessionsDir,
      since,
      until: new Date(tomorrow),
    };

    expect(await readWorkSessionDigestsAsync(params)).toMatchObject([
      {
        firstPrompt: '오늘 요청',
        lastPrompt: null,
        lastActivityAt: new Date('2026-10-14T10:00:00.000Z'),
      },
    ]);
    expect(() => readWorkSessionDigests(params)).toThrow(
      'Bounded work session reads require readWorkSessionDigestsAsync',
    );
  });

  it('8MB 꼬리보다 앞에 있는 회고일 Claude·Codex 활동을 스트리밍으로 복원한다', async () => {
    const until = new Date('2026-10-15T00:00:00.000Z');
    const projectDirectory = join(claudeProjectsDir, 'project');
    const codexDirectory = join(codexSessionsDir, '2026', '10', '14');
    mkdirSync(projectDirectory);
    mkdirSync(codexDirectory, { recursive: true });
    const later = JSON.stringify({
      type: 'event_msg',
      timestamp: '2026-10-15T01:00:00.000Z',
      payload: { type: 'token_count', padding: 'x'.repeat(100_000) },
    });
    const futureTail = Array.from({ length: 90 }, () => later).join('\n');
    writeFileSync(
      join(projectDirectory, `${sessionId}.jsonl`),
      [
        claudeLine('회고일 Claude 요청'),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-10-14T11:00:00.000Z',
          message: { content: [{ type: 'text', text: '회고일 응답' }] },
        }),
        futureTail,
        JSON.stringify({
          type: 'user',
          timestamp: '2026-10-15T02:00:00.000Z',
          origin: { kind: 'human' },
          message: { role: 'user', content: '미래 Claude 요청' },
          cwd: '/repo/personal_agents',
        }),
      ].join('\n'),
    );
    writeFileSync(
      join(codexDirectory, 'rollout-old-activity.jsonl'),
      [
        ...codexLines('회고일 Codex 요청').split('\n'),
        JSON.stringify({
          type: 'event_msg',
          timestamp: '2026-10-14T11:00:00.000Z',
          payload: {
            type: 'task_complete',
            last_agent_message: '회고일 Codex 응답',
          },
        }),
        futureTail,
        JSON.stringify({
          type: 'event_msg',
          timestamp: '2026-10-15T02:00:00.000Z',
          payload: {
            type: 'item_completed',
            item: {
              type: 'UserMessage',
              content: [{ type: 'text', text: '미래 Codex 요청' }],
            },
          },
        }),
      ].join('\n'),
    );

    const digests = await readWorkSessionDigestsAsync({
      claudeProjectsDir,
      codexSessionsDir,
      since,
      until,
    });

    expect(digests).toHaveLength(2);
    expect(digests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: 'claude',
          firstPrompt: '회고일 Claude 요청',
          lastPrompt: null,
          lastReply: '회고일 응답',
        }),
        expect.objectContaining({
          source: 'codex',
          firstPrompt: '회고일 Codex 요청',
          lastPrompt: null,
          lastReply: '회고일 Codex 응답',
        }),
      ]),
    );
    expect(JSON.stringify(digests)).not.toContain('미래');
    expect(
      digests.every((digest) => digest.activityEventTimesMs?.length === 2),
    ).toBe(true);
  });

  it('KST 당일 회차는 대형 파일의 기존 꼬리 읽기를 유지한다', async () => {
    const now = new Date('2026-10-15T12:00:00.000Z');
    const until = new Date('2026-10-15T00:00:00.000Z');
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(now.getTime());
    try {
      const projectDirectory = join(claudeProjectsDir, 'project');
      mkdirSync(projectDirectory);
      writeFileSync(
        join(projectDirectory, `${sessionId}.jsonl`),
        [
          claudeLine('꼬리 앞의 회고일 요청'),
          'x'.repeat(WORK_SESSION_FILE_TAIL_BYTES),
          JSON.stringify({
            type: 'user',
            timestamp: '2026-10-15T01:00:00.000Z',
            origin: { kind: 'human' },
            message: { role: 'user', content: '다음날 요청' },
            cwd: '/repo/personal_agents',
          }),
        ].join('\n'),
      );

      expect(
        await readWorkSessionDigestsAsync({
          claudeProjectsDir,
          codexSessionsDir,
          since,
          until,
        }),
      ).toEqual([]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('KST 전일 회고는 10시간 전 종료여도 대형 파일 앞쪽을 읽는다', async () => {
    const until = new Date('2026-10-14T15:00:00.000Z');
    const nowSpy = jest
      .spyOn(Date, 'now')
      .mockReturnValue(new Date('2026-10-15T01:00:00.000Z').getTime());
    try {
      const projectDirectory = join(claudeProjectsDir, 'project');
      mkdirSync(projectDirectory);
      writeFileSync(
        join(projectDirectory, `${sessionId}.jsonl`),
        [
          claudeLine('KST 전일 요청'),
          'x'.repeat(WORK_SESSION_FILE_TAIL_BYTES),
          JSON.stringify({
            type: 'user',
            timestamp: '2026-10-14T16:00:00.000Z',
            origin: { kind: 'human' },
            message: { role: 'user', content: '당일 요청' },
            cwd: '/repo/personal_agents',
          }),
        ].join('\n'),
      );

      expect(
        await readWorkSessionDigestsAsync({
          claudeProjectsDir,
          codexSessionsDir,
          since,
          until,
        }),
      ).toMatchObject([
        {
          firstPrompt: 'KST 전일 요청',
          lastPrompt: null,
          activityEventTimesMs: undefined,
        },
      ]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('기간 안의 원본 기록이 8MB를 넘어도 첫 요청과 마지막 요청·응답을 보존한다', async () => {
    const projectDirectory = join(claudeProjectsDir, 'project');
    mkdirSync(projectDirectory);
    const largeReply = JSON.stringify({
      type: 'assistant',
      timestamp: '2026-10-14T11:00:00.000Z',
      message: { content: [{ type: 'text', text: 'x'.repeat(900_000) }] },
    });
    writeFileSync(
      join(projectDirectory, `${sessionId}.jsonl`),
      [
        claudeLine('첫 요청'),
        ...Array.from({ length: 10 }, () => largeReply),
        JSON.stringify({
          type: 'user',
          timestamp: '2026-10-14T12:00:00.000Z',
          origin: { kind: 'human' },
          message: { role: 'user', content: '마지막 요청' },
          cwd: '/repo/personal_agents',
        }),
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-10-14T13:00:00.000Z',
          message: { content: [{ type: 'text', text: '마지막 응답' }] },
        }),
      ].join('\n'),
    );

    expect(
      await readWorkSessionDigestsAsync({
        claudeProjectsDir,
        codexSessionsDir,
        since,
        until: new Date('2026-10-15T00:00:00.000Z'),
      }),
    ).toMatchObject([
      {
        firstPrompt: '첫 요청',
        lastPrompt: '마지막 요청',
        lastReply: '마지막 응답',
      },
    ]);
  });

  it('마지막 요청 뒤 응답이 보존 한도를 넘어도 요청과 응답의 연결을 유지한다', async () => {
    const projectDirectory = join(claudeProjectsDir, 'project');
    const codexDirectory = join(codexSessionsDir, '2026', '10', '14');
    mkdirSync(projectDirectory);
    mkdirSync(codexDirectory, { recursive: true });
    const timestamp = '2026-10-14T12:00:00.000Z';
    const claudeReply = (text: string) =>
      JSON.stringify({
        type: 'assistant',
        timestamp,
        message: { content: [{ type: 'text', text }] },
      });
    const codexReply = (text: string) =>
      JSON.stringify({
        type: 'event_msg',
        timestamp,
        payload: { type: 'task_complete', last_agent_message: text },
      });
    const codexRequest = codexLines('두 번째 요청').split('\n')[1];
    const longText = 'x'.repeat(900_000);
    writeFileSync(
      join(projectDirectory, `${sessionId}.jsonl`),
      [
        claudeLine('첫 요청'),
        claudeLine('두 번째 요청'),
        ...Array.from({ length: 10 }, () => claudeReply(longText)),
        claudeReply('두 번째 요청의 응답'),
      ].join('\n'),
    );
    writeFileSync(
      join(codexDirectory, 'rollout-large.jsonl'),
      [
        ...codexLines('첫 요청').split('\n'),
        codexRequest,
        ...Array.from({ length: 10 }, () => codexReply(longText)),
        codexReply('두 번째 요청의 응답'),
      ].join('\n'),
    );

    const digests = await readWorkSessionDigestsAsync({
      claudeProjectsDir,
      codexSessionsDir,
      since,
      until: new Date('2026-10-15T00:00:00.000Z'),
    });
    expect(digests).toHaveLength(2);
    expect(digests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: 'claude',
          firstPrompt: '첫 요청',
          lastPrompt: '두 번째 요청',
          lastReply: '두 번째 요청의 응답',
        }),
        expect.objectContaining({
          source: 'codex',
          firstPrompt: '첫 요청',
          lastPrompt: '두 번째 요청',
          lastReply: '두 번째 요청의 응답',
        }),
      ]),
    );
  });

  it('너무 긴 요청을 읽지 못하면 다음 정상 요청까지 응답을 앞 요청에 붙이지 않는다', async () => {
    const projectDirectory = join(claudeProjectsDir, 'project');
    const codexDirectory = join(codexSessionsDir, '2026', '10', '14');
    mkdirSync(projectDirectory);
    mkdirSync(codexDirectory, { recursive: true });
    const claudePath = join(projectDirectory, `${sessionId}.jsonl`);
    const codexPath = join(codexDirectory, 'rollout-oversized.jsonl');
    const oversized = 'x'.repeat(1_100_000);
    const timestamp = '2026-10-14T12:00:00.000Z';
    const claudeReply = JSON.stringify({
      type: 'assistant',
      timestamp,
      message: { content: [{ type: 'text', text: '생략된 요청의 응답' }] },
    });
    const codexReply = JSON.stringify({
      type: 'event_msg',
      timestamp,
      payload: {
        type: 'task_complete',
        last_agent_message: '생략된 요청의 응답',
      },
    });
    const padding = 'x'.repeat(WORK_SESSION_FILE_TAIL_BYTES);
    const claudeRecords = [
      claudeLine('첫 요청'),
      padding,
      claudeLine(oversized),
      claudeReply,
    ];
    const codexRecords = [
      ...codexLines('첫 요청').split('\n'),
      padding,
      codexLines(oversized).split('\n')[1],
      codexReply,
    ];
    writeFileSync(claudePath, claudeRecords.join('\n'));
    writeFileSync(codexPath, codexRecords.join('\n'));
    const readWindow = () =>
      readWorkSessionDigestsAsync({
        claudeProjectsDir,
        codexSessionsDir,
        since,
        until: new Date('2026-10-15T00:00:00.000Z'),
      });

    const incomplete = await readWindow();
    expect(incomplete).toHaveLength(2);
    expect(
      incomplete.every(
        (item) => item.firstPrompt === '첫 요청' && item.lastReply === null,
      ),
    ).toBe(true);

    writeFileSync(
      claudePath,
      [...claudeRecords, claudeLine('새 요청'), claudeReply].join('\n'),
    );
    writeFileSync(
      codexPath,
      [...codexRecords, codexLines('새 요청').split('\n')[1], codexReply].join(
        '\n',
      ),
    );
    const recovered = await readWindow();
    expect(recovered).toHaveLength(2);
    expect(
      recovered.every(
        (item) =>
          item.lastPrompt === '새 요청' &&
          item.lastReply === '생략된 요청의 응답',
      ),
    ).toBe(true);
  });

  it('스트리밍 중 첫 요청 전 응답의 순서와 최대 활동 시각을 보존한다', async () => {
    const projectDirectory = join(claudeProjectsDir, 'project');
    mkdirSync(projectDirectory);
    writeFileSync(
      join(projectDirectory, `${sessionId}.jsonl`),
      [
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-10-14T09:00:00.000Z',
          message: { content: [{ type: 'text', text: '이전 응답' }] },
        }),
        claudeLine('첫 요청'),
        JSON.stringify({
          type: 'progress',
          timestamp: '2026-10-14T14:00:00.000Z',
        }),
        'x'.repeat(WORK_SESSION_FILE_TAIL_BYTES),
        JSON.stringify({
          type: 'progress',
          timestamp: '2026-10-14T11:00:00.000Z',
        }),
      ].join('\n'),
    );

    expect(
      await readWorkSessionDigestsAsync({
        claudeProjectsDir,
        codexSessionsDir,
        since,
        until: new Date('2026-10-15T00:00:00.000Z'),
      }),
    ).toMatchObject([
      {
        firstPrompt: '첫 요청',
        lastReply: null,
        lastActivityAt: new Date('2026-10-14T14:00:00.000Z'),
      },
    ]);
  });

  it('없는 디렉터리와 잘못된 항목에서도 throw 하지 않는다', () => {
    symlinkSync(join(root, 'missing'), join(claudeProjectsDir, 'link-project'));
    writeFileSync(join(claudeProjectsDir, 'plain-file'), '');
    expect(read()).toEqual([]);
    expect(
      readWorkSessionDigests({
        claudeProjectsDir: join(root, 'missing-claude'),
        codexSessionsDir: join(root, 'missing-codex'),
        since,
      }),
    ).toEqual([]);
  });
});
