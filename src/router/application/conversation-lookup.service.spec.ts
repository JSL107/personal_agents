import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConfigService } from '@nestjs/config';

import { AgentRunService } from '../../agent-run/application/agent-run.service';
import { stubOf } from '../../common/testing/stub.helper';
import { formatKstDateTime } from '../../common/util/kst-date.util';
import { getRealHomeDir } from '../../model-router/infrastructure/cli-process.util';
import { SlackDeliveryRepositoryPort } from '../../slack/domain/port/slack-delivery.repository.port';
import { LocalRepoSnapshotPort } from '../domain/port/local-repo-snapshot.port';
import { RealHomeDirectory } from '../infrastructure/home-directory.adapter';
import { ConversationLookupService } from './conversation-lookup.service';

describe('ConversationLookupService', () => {
  const get = jest.fn();
  const findActiveRuns = jest.fn();
  const findFinishedRunsSince = jest.fn();
  const findRecent = jest.fn();
  const findActivitySince = jest.fn();
  const acquire = jest.fn();
  const service = new ConversationLookupService(
    stubOf<ConfigService>({ get }),
    stubOf<AgentRunService>({ findActiveRuns, findFinishedRunsSince }),
    stubOf<SlackDeliveryRepositoryPort>({ findRecent, findActivitySince }),
    stubOf<LocalRepoSnapshotPort>({ acquire }),
    new RealHomeDirectory(),
  );

  beforeEach(() => {
    get
      .mockReset()
      .mockImplementation((key: string) =>
        key === 'AUTOPILOT_OWNER_SLACK_USER_ID' ? 'U_OWNER' : undefined,
      );
    findActiveRuns.mockReset().mockResolvedValue([]);
    findFinishedRunsSince.mockReset().mockResolvedValue([]);
    findRecent.mockReset().mockResolvedValue([]);
    findActivitySince.mockReset().mockResolvedValue([]);
    acquire.mockReset().mockResolvedValue(null);
  });

  it('owner 가 아니면 원장·발송 기록·읽기 폴더를 모두 숨긴다', async () => {
    const result = await service.collect({ slackUserId: 'U_OTHER' });

    expect(result).toEqual({
      readableRoots: [],
      rootGuide: [],
      release: expect.any(Function),
    });
    expect(findActiveRuns).not.toHaveBeenCalled();
    expect(findRecent).not.toHaveBeenCalled();
    expect(findActivitySince).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
  });

  it('owner env 가 없으면 조회를 끈다', async () => {
    get.mockReturnValue(undefined);

    const result = await service.collect({ slackUserId: 'U_OWNER' });

    expect(result.readableRoots).toEqual([]);
    expect(findActiveRuns).not.toHaveBeenCalled();
  });

  it('원장·발송 기록을 각각 외부 입력 경계로 감싼 한 블록 텍스트로 만든다', async () => {
    findActiveRuns.mockResolvedValue([
      {
        agentType: 'PM',
        status: 'IN_PROGRESS',
        startedAt: new Date('2026-10-30T00:00:00Z'),
      },
    ]);
    findFinishedRunsSince.mockResolvedValue([
      {
        agentType: 'BLOG',
        status: 'FAILED',
        summary: '실패 사유',
        endedAt: new Date('2026-10-30T00:01:00Z'),
      },
    ]);
    findRecent.mockResolvedValue([
      {
        kind: 'morning',
        status: 'SUPPRESSED',
        suppressReason: 'CONSOLE_ROUTE',
        textPreview: '미리보기',
        createdAt: new Date('2026-10-30T00:02:00Z'),
      },
    ]);

    const result = await service.collect({ slackUserId: 'U_OWNER' });

    expect(result.ledgerText).toContain('PM · IN_PROGRESS');
    expect(result.ledgerText).toContain('BLOG · FAILED · 실패 사유');
    // 상태값 원문(SUPPRESSED)이 답에 새지 않게 말로 옮긴다(2026-11-16 run 12931).
    expect(result.deliveryText).toContain('morning · 콘솔로 돌림 · 미리보기');
    expect(result.deliveryText).not.toContain('SUPPRESSED');
    expect(result.ledgerText).toContain('<untrusted-input>');
    expect(result.deliveryText).toContain('<untrusted-input>');
    expect(findFinishedRunsSince).toHaveBeenCalledWith({
      since: expect.any(Date),
      limit: 10,
    });
    expect(findRecent).toHaveBeenCalledWith({
      since: expect.any(Date),
      limit: 10,
    });
  });

  // 2026-11-05 run 11600 — 최신 10건이 잦은 종류로 차서 15시간 전 원화 공고 발송이 빠졌고, 이대리는
  // "최근 발송 기록은 확인할 수 없어" 라고 답했다.
  it('최신 10건에 밀린 종류도 종류별 마지막 발송 블록에 싣는다', async () => {
    const now = Date.now();
    const hoursAgo = (hours: number): Date =>
      new Date(now - hours * 60 * 60 * 1000);
    const activity = (
      kind: string,
      createdAt: Date,
      extra: Partial<{
        status: string;
        suppressReason: string | null;
        threadTs: string | null;
        itemKinds: string[];
      }> = {},
    ): Record<string, unknown> => ({
      kind,
      itemKinds: [],
      threadTs: null,
      status: 'SENT',
      suppressReason: null,
      reactionCount: 0,
      replyCount: 0,
      createdAt,
      ...extra,
    });
    findRecent.mockResolvedValue(
      Array.from({ length: 10 }, (_, index) => ({
        kind: 'autopilot:pr-review-sweep',
        status: 'SUPPRESSED',
        textPreview: '스윕',
        createdAt: hoursAgo(index),
      })),
    );
    findActivitySince.mockResolvedValue([
      ...Array.from({ length: 10 }, (_, index) =>
        activity('autopilot:pr-review-sweep', hoursAgo(index), {
          status: 'SUPPRESSED',
          suppressReason: 'CONSOLE_ROUTE',
        }),
      ),
      activity('art-job-feed', hoursAgo(15)),
      activity('art-job-feed', hoursAgo(15), { threadTs: '1.1' }),
      activity('art-job-feed', hoursAgo(24 * 10)),
      activity('autopilot:morning', hoursAgo(20), {
        itemKinds: ['study-brief', 'saju-fortune'],
      }),
    ]);

    const result = await service.collect({ slackUserId: 'U_OWNER' });
    const collectedAt = Date.now();

    expect(result.deliveryText).not.toContain('art-job-feed');
    const lines = result.latestDeliveryText?.split('\n') ?? [];
    const artJobLine = lines.find((line) => line.startsWith('art-job-feed'));
    // 스레드 상세 댓글은 세지 않고, 7일 밖 발송은 횟수에서 빠진다.
    expect(artJobLine).toMatch(/^art-job-feed · 마지막 발송 .+ KST · 7일 1회$/);
    expect(lines.some((line) => line.startsWith('study-brief'))).toBe(true);
    expect(lines.some((line) => line.startsWith('autopilot:morning'))).toBe(
      false,
    );
    expect(
      lines.find((line) => line.startsWith('autopilot:pr-review-sweep')),
    ).toMatch(/30일 안 발송 없음 · 콘솔로 돌림 7일 10회/);
    expect(result.latestDeliveryText).toContain('<untrusted-input>');
    const since = findActivitySince.mock.calls[0][0] as Date;
    expect(collectedAt - since.getTime()).toBeGreaterThanOrEqual(
      30 * 24 * 60 * 60 * 1000,
    );
  });

  // 2026-11-16 — 11/14 09:00 이후 원화 공고 원장이 비어 "새 공고가 없었는지, 수집이 안 돌았는지" 를 답하지 못했다.
  it('보낼 것 없이 끝난 회차도 종류별 블록에 마지막 시각으로 싣는다', async () => {
    const now = Date.now();
    const hoursAgo = (hours: number): Date =>
      new Date(now - hours * 60 * 60 * 1000);
    const row = (
      createdAt: Date,
      status: string,
      suppressReason: string | null,
    ): Record<string, unknown> => ({
      kind: 'art-job-feed',
      itemKinds: [],
      threadTs: null,
      status,
      suppressReason,
      reactionCount: 0,
      replyCount: 0,
      createdAt,
    });
    findActivitySince.mockResolvedValue([
      row(hoursAgo(50), 'SENT', null),
      row(hoursAgo(2), 'SUPPRESSED', 'EMPTY'),
      row(hoursAgo(14), 'SUPPRESSED', 'EMPTY'),
    ]);

    const result = await service.collect({ slackUserId: 'U_OWNER' });

    const line = result.latestDeliveryText
      ?.split('\n')
      .find((text) => text.startsWith('art-job-feed'));
    expect(line).toMatch(
      /^art-job-feed · 마지막 발송 .+ KST · 7일 1회 · 보낼 것 없이 끝난 마지막 회차 .+ KST$/,
    );
    expect(line).toContain(formatKstDateTime(hoursAgo(2)));
  });

  it('빈 회차만 있는 종류도 종류별 블록에 싣는다', async () => {
    findActivitySince.mockResolvedValue([
      {
        kind: 'autopilot:knowledge-lint',
        itemKinds: [],
        threadTs: null,
        status: 'SUPPRESSED',
        suppressReason: 'EMPTY',
        reactionCount: 0,
        replyCount: 0,
        createdAt: new Date(Date.now() - 60 * 60 * 1000),
      },
    ]);

    const result = await service.collect({ slackUserId: 'U_OWNER' });

    expect(result.latestDeliveryText).toMatch(
      /autopilot:knowledge-lint · 30일 안 발송 없음 · 보낼 것 없이 끝난 마지막 회차 .+ KST/,
    );
  });

  it('종류별 마지막 발송 조회가 실패해도 원장·최근 발송 기록은 돌려준다', async () => {
    findActiveRuns.mockResolvedValue([
      {
        agentType: 'PM',
        status: 'IN_PROGRESS',
        startedAt: new Date('2026-10-30T00:00:00Z'),
      },
    ]);
    findRecent.mockResolvedValue([
      {
        kind: 'morning',
        status: 'SENT',
        suppressReason: null,
        textPreview: '발송',
        createdAt: new Date('2026-10-30T00:02:00Z'),
      },
    ]);
    findActivitySince.mockRejectedValue(new Error('DB unavailable'));

    const result = await service.collect({ slackUserId: 'U_OWNER' });

    expect(result.latestDeliveryText).toBeUndefined();
    expect(result.ledgerText).toContain('PM · IN_PROGRESS');
    expect(result.deliveryText).toContain('morning · Slack 발송 · 발송');
  });

  // 두 owner 는 별도 선택 설정이라 다르게 둘 수 있다. 콘솔은 CONSOLE_OWNER 로 대화하므로 그 값도 인정한다.
  it('콘솔 owner 가 autopilot owner 와 달라도 콘솔 owner 의 조회를 연다', async () => {
    get.mockImplementation((key: string) => {
      if (key === 'AUTOPILOT_OWNER_SLACK_USER_ID') {
        return 'U_OWNER';
      }
      return key === 'CONSOLE_OWNER_SLACK_USER_ID' ? 'U_CONSOLE' : undefined;
    });

    await service.collect({ slackUserId: 'U_CONSOLE' });

    expect(findActiveRuns).toHaveBeenCalledTimes(1);
    expect(findActivitySince).toHaveBeenCalledTimes(1);
  });

  it('원장 조회가 실패해도 발송 기록과 레포 사본은 돌려준다', async () => {
    findActiveRuns.mockRejectedValue(new Error('DB unavailable'));
    findRecent.mockResolvedValue([
      {
        kind: 'morning',
        status: 'SENT',
        suppressReason: null,
        textPreview: '발송',
        createdAt: new Date('2026-10-30T00:02:00Z'),
      },
    ]);
    const release = jest.fn();
    acquire.mockResolvedValue({ root: '/tmp/repo-snapshot', release });

    const result = await service.collect({ slackUserId: 'U_OWNER' });

    expect(result.ledgerText).toBeUndefined();
    expect(result.deliveryText).toContain('발송');
    expect(result.readableRoots).toEqual(['/tmp/repo-snapshot']);
    result.release();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('Hermes 폴더는 절대경로 디렉터리의 realpath 만 허용한다', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hermes-lookup-'));
    const output = join(root, 'output');
    const alias = join(root, 'alias');
    await mkdir(output);
    await symlink(output, alias);
    get.mockImplementation((key: string) =>
      key === 'AUTOPILOT_OWNER_SLACK_USER_ID' ? 'U_OWNER' : alias,
    );
    try {
      const result = await service.collect({ slackUserId: 'U_OWNER' });
      expect(result.readableRoots).toEqual([await realpath(output)]);
      expect(result.rootGuide[0]).toContain('Hermes cron');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('Hermes 폴더 직속에 비밀 설정 파일이 있으면 열지 않는다', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hermes-lookup-'));
    await writeFile(join(root, 'auth.json'), '{}');
    get.mockImplementation((key: string) =>
      key === 'AUTOPILOT_OWNER_SLACK_USER_ID' ? 'U_OWNER' : root,
    );
    try {
      const result = await service.collect({ slackUserId: 'U_OWNER' });
      expect(result.readableRoots).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('HOME 와 ~/.hermes 및 HOME 상위 경로는 읽기 폴더로 열지 않는다', async () => {
    const home = await realpath(getRealHomeDir());
    for (const forbidden of [home, join(home, '.hermes'), join(home, '..')]) {
      get.mockImplementation((key: string) =>
        key === 'AUTOPILOT_OWNER_SLACK_USER_ID' ? 'U_OWNER' : forbidden,
      );
      const result = await service.collect({ slackUserId: 'U_OWNER' });
      expect(result.readableRoots).toEqual([]);
    }
  });

  it('Hermes 경로가 상대경로나 일반 파일이면 열지 않는다', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hermes-lookup-'));
    const file = join(root, 'output.md');
    await writeFile(file, '기록');
    try {
      for (const configured of ['relative/output', file]) {
        get.mockImplementation((key: string) =>
          key === 'AUTOPILOT_OWNER_SLACK_USER_ID' ? 'U_OWNER' : configured,
        );
        const result = await service.collect({ slackUserId: 'U_OWNER' });
        expect(result.readableRoots).toEqual([]);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
