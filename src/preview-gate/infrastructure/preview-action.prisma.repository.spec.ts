import { stubOf } from '../../common/testing/stub.helper';
import { PrismaService } from '../../prisma/prisma.service';
import { PreviewActionPrismaRepository } from './preview-action.prisma.repository';

describe('PreviewActionPrismaRepository.countByPayloadValue', () => {
  it('kind와 JSON path equals 조건으로 count를 위임한다', async () => {
    const count = jest.fn().mockResolvedValue(2);
    const prismaMock = stubOf<PrismaService>({
      previewAction: { count },
    });
    const repository = new PreviewActionPrismaRepository(prismaMock);

    const result = await repository.countByPayloadValue({
      kind: 'SESSION_INJECT',
      payloadPath: ['prRef'],
      payloadValue: 'me/repo#7',
    });

    expect(result).toBe(2);
    expect(count).toHaveBeenCalledWith({
      where: {
        kind: 'SESSION_INJECT',
        payload: { path: ['prRef'], equals: 'me/repo#7' },
      },
    });
  });

  it('status 를 주면 그 상태의 카드만 센다', async () => {
    const count = jest.fn().mockResolvedValue(1);
    const repository = new PreviewActionPrismaRepository(
      stubOf<PrismaService>({
        previewAction: { count },
      }),
    );

    await repository.countByPayloadValue({
      kind: 'BLOG_GITHUB_PUBLISH',
      payloadPath: ['pageId'],
      payloadValue: 'page-1',
      status: 'APPLIED',
    });

    expect(count).toHaveBeenCalledWith({
      where: {
        kind: 'BLOG_GITHUB_PUBLISH',
        payload: { path: ['pageId'], equals: 'page-1' },
        status: 'APPLIED',
      },
    });
  });
});

describe('PreviewActionPrismaRepository.countOutcomesByKind', () => {
  it('상태별 count와 PENDING 사실상 만료를 expired로 합산한다', async () => {
    const groupBy = jest
      .fn()
      .mockResolvedValueOnce([
        { kind: 'PM_WRITE_BACK', status: 'APPLIED', _count: { _all: 5 } },
        { kind: 'PM_WRITE_BACK', status: 'CANCELLED', _count: { _all: 2 } },
        { kind: 'PM_WRITE_BACK', status: 'EXPIRED', _count: { _all: 1 } },
      ])
      .mockResolvedValueOnce([{ kind: 'PM_WRITE_BACK', _count: { _all: 3 } }]);
    const prismaMock = stubOf<PrismaService>({
      previewAction: { groupBy },
    });
    const repository = new PreviewActionPrismaRepository(prismaMock);
    const now = new Date('2026-07-01T00:00:00Z');

    const result = await repository.countOutcomesByKind({
      sinceDays: 30,
      now,
    });

    expect(result).toEqual([
      { kind: 'PM_WRITE_BACK', applied: 5, cancelled: 2, expired: 4 },
    ]);
    expect(groupBy).toHaveBeenCalledTimes(2);
    expect(groupBy.mock.calls[1][0].where).toEqual(
      expect.objectContaining({
        status: 'PENDING',
        expiresAt: { lte: now },
      }),
    );
  });

  it('현재 시각과 expiresAt이 같으면 만료로 집계한다', async () => {
    const groupBy = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ kind: 'CTO_ASSIGN', _count: { _all: 1 } }]);
    const prismaMock = stubOf<PrismaService>({
      previewAction: { groupBy },
    });
    const repository = new PreviewActionPrismaRepository(prismaMock);
    const now = new Date('2026-07-01T00:00:00Z');

    await repository.countOutcomesByKind({ sinceDays: 30, now });

    expect(groupBy.mock.calls[1][0].where.expiresAt).toEqual({ lte: now });
  });

  it('아직 만료되지 않은 PENDING만 있는 kind는 종결 집계에서 제외한다', async () => {
    const groupBy = jest
      .fn()
      .mockResolvedValueOnce([
        { kind: 'PM_WRITE_BACK', status: 'PENDING', _count: { _all: 2 } },
      ])
      .mockResolvedValueOnce([]);
    const prismaMock = stubOf<PrismaService>({
      previewAction: { groupBy },
    });
    const repository = new PreviewActionPrismaRepository(prismaMock);

    const result = await repository.countOutcomesByKind({
      sinceDays: 30,
      now: new Date('2026-07-01T00:00:00Z'),
    });

    expect(result).toEqual([]);
  });
});

describe('PreviewActionPrismaRepository.attachSlackMessage', () => {
  it('id 로 좌표(channel/ts)를 update 한다', async () => {
    const update = jest.fn().mockResolvedValue({});
    const prismaMock = stubOf<PrismaService>({
      previewAction: { update },
    });
    const repository = new PreviewActionPrismaRepository(prismaMock);

    await repository.attachSlackMessage({
      id: 'p-1',
      slackChannelId: 'C1',
      slackMessageTs: '111.222',
      slackThreadTs: '111.222',
    });

    expect(update).toHaveBeenCalledWith({
      where: { id: 'p-1' },
      data: {
        slackChannelId: 'C1',
        slackMessageTs: '111.222',
        slackThreadTs: '111.222',
      },
    });
  });
});

describe('PreviewActionPrismaRepository.attachSlackThread', () => {
  it('스레드 좌표만 저장하고 카드 메시지 ts는 건드리지 않는다', async () => {
    const update = jest.fn().mockResolvedValue({});
    const repository = new PreviewActionPrismaRepository(
      stubOf<PrismaService>({
        previewAction: { update },
      }),
    );

    await repository.attachSlackThread({
      id: 'p-1',
      slackChannelId: 'C1',
      slackThreadTs: '123.456',
    });

    expect(update).toHaveBeenCalledWith({
      where: { id: 'p-1' },
      data: { slackChannelId: 'C1', slackThreadTs: '123.456' },
    });
  });
});

describe('PreviewActionPrismaRepository.findPendingAnswerCandidates', () => {
  it('스레드 범위의 미만료 PENDING 후보를 두 장까지만 조회한다', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const repository = new PreviewActionPrismaRepository(
      stubOf<PrismaService>({
        previewAction: { findMany },
      }),
    );
    const now = new Date('2026-10-30T12:00:00Z');

    await repository.findPendingAnswerCandidates({
      slackUserId: 'U1',
      now,
      slackChannelId: 'C1',
      slackThreadTs: '123.456',
      limit: 2,
    });

    expect(findMany).toHaveBeenCalledWith({
      where: {
        slackUserId: 'U1',
        status: 'PENDING',
        expiresAt: { gt: now },
        slackChannelId: 'C1',
        slackThreadTs: '123.456',
      },
      orderBy: { createdAt: 'desc' },
      take: 2,
    });
  });

  it('최상위 범위에서는 생성 시각과 채널을 함께 제한한다', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const repository = new PreviewActionPrismaRepository(
      stubOf<PrismaService>({
        previewAction: { findMany },
      }),
    );
    const now = new Date('2026-10-30T12:00:00Z');
    const createdSince = new Date('2026-10-30T11:30:00Z');

    await repository.findPendingAnswerCandidates({
      slackUserId: 'U1',
      now,
      slackChannelId: 'C1',
      createdSince,
      limit: 2,
    });

    expect(findMany).toHaveBeenCalledWith({
      where: {
        slackUserId: 'U1',
        status: 'PENDING',
        expiresAt: { gt: now },
        slackChannelId: 'C1',
        createdAt: { gte: createdSince },
      },
      orderBy: { createdAt: 'desc' },
      take: 2,
    });
  });
});

describe('PreviewActionPrismaRepository.findExpiredPending', () => {
  it('status=PENDING + expiresAt<=now 를 limit 만큼 조회한다', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'p-1',
        slackUserId: 'U1',
        kind: 'EVENING_BLOG_PUBLISH',
        payload: {},
        status: 'PENDING',
        previewText: 't',
        expiresAt: new Date('2026-07-01T00:00:00Z'),
        createdAt: new Date('2026-06-30T00:00:00Z'),
        appliedAt: null,
        cancelledAt: null,
        slackChannelId: 'C1',
        slackMessageTs: '111.222',
        slackThreadTs: '111.222',
      },
    ]);
    const prismaMock = stubOf<PrismaService>({
      previewAction: { findMany },
    });
    const repository = new PreviewActionPrismaRepository(prismaMock);
    const now = new Date('2026-07-01T12:00:00Z');

    const result = await repository.findExpiredPending({ now, limit: 50 });

    expect(findMany).toHaveBeenCalledWith({
      where: { status: 'PENDING', expiresAt: { lte: now } },
      take: 50,
      orderBy: { expiresAt: 'asc' },
    });
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('p-1');
    expect(result[0].slackChannelId).toBe('C1');
  });
});

describe('PreviewActionPrismaRepository.findAllOpen', () => {
  it('status=PENDING + expiresAt>now 전체를 최신 생성순으로 조회한다', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'p-2',
        slackUserId: 'U9',
        kind: 'PM_WRITE_BACK',
        payload: {},
        status: 'PENDING',
        previewText: 't2',
        expiresAt: new Date('2026-07-02T00:00:00Z'),
        createdAt: new Date('2026-07-01T00:00:00Z'),
        appliedAt: null,
        cancelledAt: null,
        slackChannelId: null,
        slackMessageTs: null,
        slackThreadTs: null,
      },
    ]);
    const prismaMock = stubOf<PrismaService>({
      previewAction: { findMany },
    });
    const repository = new PreviewActionPrismaRepository(prismaMock);
    const now = new Date('2026-07-01T12:00:00Z');

    const result = await repository.findAllOpen({ now });

    expect(findMany).toHaveBeenCalledWith({
      where: { status: 'PENDING', expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
    });
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('p-2');
  });
});

describe('PreviewActionPrismaRepository.findRecentAppliedByKind', () => {
  // 이 조회의 존재 이유가 곧 이 단언이다 — 카드를 **띄운** 기록이 아니라 **적용된** 기록만
  // 세야 한다. 거절·만료된 회차까지 세면 발행된 적 없는 주제가 중복으로 막힌다.
  it('APPLIED 상태만, 적용 시각 기준으로 자른다', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prismaMock = stubOf<PrismaService>({
      previewAction: { findMany },
    });
    const repository = new PreviewActionPrismaRepository(prismaMock);
    const since = new Date('2026-07-29T00:00:00Z');

    await repository.findRecentAppliedByKind({
      kind: 'BLOG_GITHUB_PUBLISH',
      since,
      limit: 120,
    });

    expect(findMany).toHaveBeenCalledWith({
      where: {
        kind: 'BLOG_GITHUB_PUBLISH',
        status: 'APPLIED',
        appliedAt: { gte: since },
      },
      orderBy: { appliedAt: 'desc' },
      take: 120,
    });
  });
});

describe('PreviewActionPrismaRepository.findRecentCancelledByKind', () => {
  it('CANCELLED 만 cancelledAt 기준으로 고른다(EXPIRED 제외)', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const repository = new PreviewActionPrismaRepository(
      stubOf<PrismaService>({
        previewAction: { findMany },
      }),
    );
    const since = new Date('2026-07-01T00:00:00Z');

    await repository.findRecentCancelledByKind({
      kind: 'STUDY_APPLY_ISSUE',
      since,
      limit: 20,
    });

    expect(findMany).toHaveBeenCalledWith({
      where: {
        kind: 'STUDY_APPLY_ISSUE',
        status: 'CANCELLED',
        cancelledAt: { gte: since },
      },
      orderBy: { cancelledAt: 'desc' },
      take: 20,
    });
  });
});

describe('PreviewActionPrismaRepository.findById — 폐지된 kind', () => {
  const rowOf = (kind: string) => ({
    id: 'p1',
    slackUserId: 'U1',
    kind,
    payload: {},
    status: 'APPLIED',
    previewText: '옛 카드',
    slackText: null,
    expiresAt: new Date('2026-08-03T01:00:00Z'),
    createdAt: new Date('2026-08-03T00:00:00Z'),
    appliedAt: new Date('2026-08-03T00:10:00Z'),
    cancelledAt: null,
    slackChannelId: null,
    slackMessageTs: null,
    slackThreadTs: null,
    lastFailedAt: null,
    lastFailureReason: null,
    applyProgress: null,
  });

  const repositoryReturning = (kind: string) => {
    const findUnique = jest.fn().mockResolvedValue(rowOf(kind));
    const prismaMock = stubOf<PrismaService>({
      previewAction: { findUnique },
    });
    return new PreviewActionPrismaRepository(prismaMock);
  };

  it('새 카드의 긴 전문과 짧은 문구를 함께 저장한다', async () => {
    const create = jest.fn().mockResolvedValue({
      ...rowOf('EVENING_BLOG_PUBLISH'),
      previewText: '전문',
      slackText: '짧게',
    });
    const repository = new PreviewActionPrismaRepository(
      stubOf<PrismaService>({
        previewAction: { create },
      }),
    );

    const saved = await repository.create({
      slackUserId: 'U1',
      kind: 'EVENING_BLOG_PUBLISH',
      payload: {},
      previewText: '전문',
      slackText: '짧게',
      ttlMs: 60_000,
    });

    expect(create.mock.calls[0][0].data).toEqual(
      expect.objectContaining({ previewText: '전문', slackText: '짧게' }),
    );
    expect(saved.slackText).toBe('짧게');
  });

  // 실행 경로는 사라졌지만 원장에 종결 카드가 남아 있는 kind — 상수를 지우면 이 조회가 예외로 끊긴다.
  it.each(['BE_SANDBOX_APPLY', 'SESSION_INJECT'])(
    '%s 행을 예외 없이 도메인으로 변환한다',
    async (kind) => {
      const preview = await repositoryReturning(kind).findById('p1');

      expect(preview?.kind).toBe(kind);
      expect(preview?.slackText).toBeNull();
    },
  );

  // 미등록이면 조회가 끊긴다는 전제가 여전히 살아 있는지. 재료는 상수로 등록될 일이 없는
  // 값을 쓴다 — 실재했던 폐지 kind 를 쓰면 그것이 복원되는 날 전제 파기와 무관한 이유로 깨진다.
  it('상수에 없는 kind 는 예외로 끊는다', async () => {
    await expect(
      repositoryReturning('NOT_A_REGISTERED_KIND').findById('p1'),
    ).rejects.toThrow('알 수 없는 PreviewAction kind: NOT_A_REGISTERED_KIND');
  });
});

describe('PreviewActionPrismaRepository.beginApply', () => {
  const at = new Date('2026-09-23T10:00:00.000Z');

  const build = ({
    stored,
    updated = 1,
  }: {
    stored: unknown;
    updated?: number;
  }): {
    repository: PreviewActionPrismaRepository;
    updateMany: jest.Mock;
  } => {
    const findUnique = jest.fn().mockResolvedValue({ applyProgress: stored });
    const updateMany = jest.fn().mockResolvedValue({ count: updated });
    const prismaMock = stubOf<PrismaService>({
      previewAction: { findUnique, updateMany },
    });
    return {
      repository: new PreviewActionPrismaRepository(prismaMock),
      updateMany,
    };
  };

  // 이 케이스가 이 describe 의 이유다. CAS 만으로는 못 막는다 — 뒤에 온 쪽이 앞선 쪽이 방금
  // 쓴 값을 읽어 같은 값을 조건에 걸면 통과하므로, 아직 돌고 있는 반영을 탈취해 둘 다 applier
  // 를 실행한다. 활성 소유자를 코드에서 먼저 걸러야 한다.
  it('아직 끝나지 않은 남의 반영이 있으면 아무것도 쓰지 않고 null 을 돌려준다', async () => {
    const { repository, updateMany } = build({
      stored: {
        pid: 111,
        startedAt: '2026-09-23T09:50:00.000Z',
        attempts: 1,
        done: [],
      },
    });

    const result = await repository.beginApply({ id: 'p-1', pid: 222, at });

    expect(result).toBeNull();
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('죽은 것을 확인한 pid 를 명시하면 그 반영을 이어받는다 — done 은 물려받고 시도만 올린다', async () => {
    const { repository, updateMany } = build({
      stored: {
        pid: 111,
        startedAt: '2026-09-23T09:50:00.000Z',
        attempts: 1,
        done: ['0:owner/repo#1'],
      },
    });

    const result = await repository.beginApply({
      id: 'p-1',
      pid: 222,
      at,
      takeOverPid: 111,
    });

    expect(result).toEqual({
      pid: 222,
      startedAt: at.toISOString(),
      attempts: 2,
      done: ['0:owner/repo#1'],
    });
    // 읽은 그 시도 위에만 쓴다.
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'p-1',
          applyProgress: {
            path: ['startedAt'],
            equals: '2026-09-23T09:50:00.000Z',
          },
        },
      }),
    );
  });

  it('끝났다고 표시된 흔적 위에는 그냥 획득한다 — 실패한 시도를 다시 누르는 경로다', async () => {
    const { repository } = build({
      stored: {
        pid: 111,
        startedAt: '2026-09-23T09:50:00.000Z',
        attempts: 1,
        done: ['0:owner/repo#1'],
        endedAt: '2026-09-23T09:55:00.000Z',
      },
    });

    const result = await repository.beginApply({ id: 'p-1', pid: 222, at });

    expect(result?.attempts).toBe(2);
    expect(result?.done).toEqual(['0:owner/repo#1']);
    // 새 시도이므로 "끝났다" 표시는 따라오지 않는다.
    expect(result?.endedAt).toBeUndefined();
  });

  it('흔적이 없으면 없음을 조건으로 쓴다 — 동시에 읽은 둘 중 하나만 통과한다', async () => {
    const { repository, updateMany } = build({ stored: null });

    const result = await repository.beginApply({ id: 'p-1', pid: 222, at });

    expect(result?.attempts).toBe(1);
    const [[call]] = updateMany.mock.calls;
    expect(call.where.id).toBe('p-1');
    expect(call.where.applyProgress).toHaveProperty('equals');
  });

  it('갱신 행이 0 이면 null — 읽은 뒤 쓰기 전에 다른 쪽이 먼저 잡았다', async () => {
    const { repository } = build({ stored: null, updated: 0 });

    const result = await repository.beginApply({ id: 'p-1', pid: 222, at });

    expect(result).toBeNull();
  });
});
