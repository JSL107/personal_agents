import { Prisma } from '@prisma/client';

import { stubOf } from '../../common/testing/stub.helper';
import { PrismaService } from '../../prisma/prisma.service';
import { AgentRunStatus } from '../domain/agent-run.type';
import { BeginAgentRunInput } from '../domain/port/agent-run.repository.port';
import {
  AgentRunPrismaRepository,
  extractFailureReason,
} from './agent-run.prisma.repository';

describe('extractFailureReason', () => {
  it('output.error 문자열을 그대로 쓴다', () => {
    expect(
      extractFailureReason({ error: '모델 호출 실패 (CHATGPT, 362s 소요)' }),
    ).toBe('모델 호출 실패 (CHATGPT, 362s 소요)');
  });

  it('앞뒤 공백을 다듬는다', () => {
    expect(
      extractFailureReason({ error: '  swept: stale IN_PROGRESS  ' }),
    ).toBe('swept: stale IN_PROGRESS');
  });

  it.each([
    ['error 키 없음', { message: '다른 형태' }],
    ['error 가 빈 문자열', { error: '   ' }],
    ['error 가 문자열이 아님', { error: { nested: true } }],
    ['output 이 null', null],
    ['output 이 객체가 아님', '문자열 output'],
  ])('%s 이면 고정 문구로 대체한다', (_label, output) => {
    // 비서실 브리핑의 "막힌 이유" 칸이 빈 채로 나가지 않게 한다.
    expect(extractFailureReason(output)).toBe('이유 미기록');
  });
});

describe('AgentRunPrismaRepository.sweepZombies', () => {
  it('cutoff 이전 IN_PROGRESS 를 FAILED 로 updateMany 하고 count 반환', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-21T00:00:00.000Z'));
    const updateMany = jest.fn().mockResolvedValue({ count: 3 });
    const prismaMock = stubOf<PrismaService>({
      agentRun: { updateMany },
    });
    const repository = new AgentRunPrismaRepository(prismaMock);

    const result = await repository.sweepZombies({ olderThanMinutes: 30 });

    expect(result).toBe(3);
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        status: 'IN_PROGRESS',
        startedAt: { lt: new Date('2026-07-20T23:30:00.000Z') },
      },
      data: {
        status: 'FAILED',
        output: { error: 'swept: stale IN_PROGRESS' },
        endedAt: new Date('2026-07-21T00:00:00.000Z'),
      },
    });
    jest.useRealTimers();
  });
});

describe('AgentRunPrismaRepository.failInProgressRuns', () => {
  // 조건 없이 쓰면 같은 순간 끝난 회차의 SUCCEEDED 를 덮는다 — where 에 IN_PROGRESS 를 고정한다.
  it('넘긴 id 중 IN_PROGRESS 인 것만 FAILED 로 닫고 건수를 돌려준다', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-09-15T00:00:00.000Z'));
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const prismaMock = stubOf<PrismaService>({
      agentRun: { updateMany },
    });
    const repository = new AgentRunPrismaRepository(prismaMock);

    const result = await repository.failInProgressRuns({
      ids: [7, 8],
      output: {
        error: '프로세스 종료로 중단됨',
        errorCode: 'PROCESS_SHUTDOWN',
      },
    });

    expect(result).toBe(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: [7, 8] }, status: 'IN_PROGRESS' },
      data: {
        status: 'FAILED',
        output: {
          error: '프로세스 종료로 중단됨',
          errorCode: 'PROCESS_SHUTDOWN',
        },
        endedAt: new Date('2026-09-15T00:00:00.000Z'),
      },
    });
    jest.useRealTimers();
  });

  it('id 가 없으면 질의하지 않는다', async () => {
    const updateMany = jest.fn();
    const repository = new AgentRunPrismaRepository(
      stubOf<PrismaService>({
        agentRun: { updateMany },
      }),
    );

    await expect(
      repository.failInProgressRuns({ ids: [], output: {} }),
    ).resolves.toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe('AgentRunPrismaRepository.findFailedRunsSince', () => {
  // slackUserId 는 agent_run 의 컬럼이 아니다. 스칼라로 얹으면 Prisma 가 런타임에
  // 거부하는데(2026-08-21 PO Shadow 실패) 스프레드로 넣으면 컴파일에서 안 잡혀
  // 통과했다 — where 형태를 단언해 같은 형태의 회귀를 막는다.
  const buildRepository = (): {
    repository: AgentRunPrismaRepository;
    findMany: jest.Mock;
  } => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prismaMock = stubOf<PrismaService>({ agentRun: { findMany } });
    return {
      repository: new AgentRunPrismaRepository(prismaMock),
      findMany,
    };
  };

  it('slackUserId 를 inputSnapshot JSON path 로 매칭한다 (스칼라 컬럼 아님)', async () => {
    const { repository, findMany } = buildRepository();

    await repository.findFailedRunsSince({
      withinMinutes: 60,
      slackUserId: 'U1',
    });

    const where = findMany.mock.calls[0][0].where;
    expect(where.inputSnapshot).toEqual({
      path: ['slackUserId'],
      equals: 'U1',
    });
    expect(where.slackUserId).toBeUndefined();
  });

  it('빈 문자열도 JSON 경로로 매칭한다 — 사용자 한정이 사라지지 않게', async () => {
    // truthy 검사면 여기서 필터가 통째로 빠져 남의 실패까지 반환된다(fail-open).
    const { repository, findMany } = buildRepository();

    await repository.findFailedRunsSince({
      withinMinutes: 60,
      slackUserId: '',
    });

    const where = findMany.mock.calls[0][0].where;
    expect(where.inputSnapshot).toEqual({ path: ['slackUserId'], equals: '' });
  });

  it('slackUserId 미지정이면 사용자 필터를 걸지 않는다', async () => {
    const { repository, findMany } = buildRepository();

    await repository.findFailedRunsSince({ withinMinutes: 60 });

    const where = findMany.mock.calls[0][0].where;
    expect(where.inputSnapshot).toBeUndefined();
    expect(where.status).toBe(AgentRunStatus.FAILED);
  });
});

describe('AgentRunPrismaRepository Ops Supervisor 집계', () => {
  it('aggregateRetryCounts: FAILURE_REPLAY 트리거를 agentType 별로 센다', async () => {
    const groupBy = jest
      .fn()
      .mockResolvedValue([{ agentType: 'PM', _count: { _all: 2 } }]);
    const prismaMock = stubOf<PrismaService>({ agentRun: { groupBy } });
    const repository = new AgentRunPrismaRepository(prismaMock);

    const result = await repository.aggregateRetryCounts({ sinceDays: 30 });

    expect(result).toEqual([{ agentType: 'PM', retries: 2 }]);
    expect(groupBy.mock.calls[0][0].where.triggerType).toBe('FAILURE_REPLAY');
  });

  it('aggregateSweptCounts: swept 마커가 붙은 FAILED 를 센다', async () => {
    const groupBy = jest
      .fn()
      .mockResolvedValue([{ agentType: 'BE', _count: { _all: 1 } }]);
    const prismaMock = stubOf<PrismaService>({ agentRun: { groupBy } });
    const repository = new AgentRunPrismaRepository(prismaMock);

    const result = await repository.aggregateSweptCounts({ sinceDays: 30 });

    expect(result).toEqual([{ agentType: 'BE', swept: 1 }]);
    const where = groupBy.mock.calls[0][0].where;
    expect(where.status).toBe('FAILED');
    expect(where.output).toEqual({
      path: ['error'],
      string_starts_with: 'swept:',
    });
  });

  it('countSucceededSince: until 이 있으면 그 전에 끝난 성공만, 없으면 since 이후 전부를 센다', async () => {
    const groupBy = jest
      .fn()
      .mockResolvedValue([{ agentType: 'HUMANIZER', _count: { _all: 66 } }]);
    const prismaMock = stubOf<PrismaService>({ agentRun: { groupBy } });
    const repository = new AgentRunPrismaRepository(prismaMock);
    const since = new Date('2026-11-23T00:00:00+09:00');
    const until = new Date('2026-11-30T00:00:00+09:00');

    const bounded = await repository.countSucceededSince({ since, until });
    await repository.countSucceededSince({ since });

    expect(bounded).toEqual([{ agentType: 'HUMANIZER', succeeded: 66 }]);
    expect(groupBy.mock.calls[0][0].where.endedAt).toEqual({
      gte: since,
      lt: until,
    });
    expect(groupBy.mock.calls[1][0].where.endedAt).toEqual({ gte: since });
  });
});

// V3 비전 봇 쪼개기 step 8 (commit 2c236d7) 의 updateParentId 단위 검증.
// repository 의 다른 method 들은 다른 의존성 (raw SQL / aggregate / FTS) 이 많아 spec 분리 가치 낮음 —
// updateParentId 는 단순 update 라 mock 으로 명확히 검증 가능.
describe('AgentRunPrismaRepository.begin', () => {
  const baseInput = stubOf<BeginAgentRunInput>({
    agentType: 'WORK_REVIEWER',
    triggerType: 'SLACK_MESSAGE',
    inputSnapshot: {},
  });

  it('parentId 를 행을 만드는 순간 함께 적는다', async () => {
    const create = jest.fn().mockResolvedValue({ id: 7 });
    const repository = new AgentRunPrismaRepository(
      stubOf<PrismaService>({
        agentRun: { create },
      }),
    );

    await expect(
      repository.begin({ ...baseInput, parentId: 3 }),
    ).resolves.toEqual({ id: 7, parentId: 3 });
    expect(create.mock.calls[0][0].data).toMatchObject({ parentId: 3 });
  });

  // 부모 행이 지워졌다고 사용자 요청까지 실패하면 안 된다 — 계보는 부수 기록이다.
  it('부모가 없어 FK 위반(P2003)이면 부모 없이 다시 만든다', async () => {
    const fkError = new Prisma.PrismaClientKnownRequestError('fk', {
      code: 'P2003',
      clientVersion: 'test',
    });
    const create = jest
      .fn()
      .mockRejectedValueOnce(fkError)
      .mockResolvedValueOnce({ id: 8 });
    const repository = new AgentRunPrismaRepository(
      stubOf<PrismaService>({
        agentRun: { create },
      }),
    );

    // 부모 없이 만들었다는 사실을 돌려준다 — 시작 알림이 저장 안 된 계보를 그리지 않게.
    await expect(
      repository.begin({ ...baseInput, parentId: 999 }),
    ).resolves.toEqual({ id: 8 });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][0].data).not.toHaveProperty('parentId');
  });

  it('그 외 오류는 그대로 던진다', async () => {
    const create = jest.fn().mockRejectedValue(new Error('db down'));
    const repository = new AgentRunPrismaRepository(
      stubOf<PrismaService>({
        agentRun: { create },
      }),
    );

    await expect(
      repository.begin({ ...baseInput, parentId: 3 }),
    ).rejects.toThrow('db down');
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe('AgentRunPrismaRepository.updateParentId', () => {
  const buildRepository = (): {
    repo: AgentRunPrismaRepository;
    update: jest.Mock;
  } => {
    const update = jest.fn().mockResolvedValue(undefined);
    const prismaMock = stubOf<PrismaService>({
      agentRun: { update },
    });
    return { repo: new AgentRunPrismaRepository(prismaMock), update };
  };

  it('주어진 id 의 row 에 parentId 만 update — where/data 정확히 매핑', async () => {
    const { repo, update } = buildRepository();

    await repo.updateParentId({ id: 42, parentId: 7 });

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({
      where: { id: 42 },
      data: { parentId: 7 },
    });
  });

  it('prisma update 가 reject 하면 그대로 propagate (manager 가 try/catch 로 graceful 처리)', async () => {
    const { repo, update } = buildRepository();
    const dbError = new Error('connection lost');
    update.mockRejectedValueOnce(dbError);

    await expect(repo.updateParentId({ id: 1, parentId: 2 })).rejects.toBe(
      dbError,
    );
  });
});

describe('AgentRunPrismaRepository.findActiveRuns', () => {
  it('객체 inputSnapshot만 보존하고 배열·스칼라·null은 null로 정규화한다', async () => {
    const startedAt = new Date('2026-08-12T00:00:00.000Z');
    const rows = [
      {
        id: 1,
        agentType: 'CODE_REVIEWER',
        status: AgentRunStatus.IN_PROGRESS,
        parentId: null,
        startedAt,
        endedAt: null,
        triggerType: 'PR_REVIEW_SWEEP',
        inputSnapshot: { pullNumber: 273 },
      },
      {
        id: 2,
        agentType: 'PM',
        status: AgentRunStatus.IN_PROGRESS,
        parentId: null,
        startedAt,
        endedAt: null,
        triggerType: 'SLACK_COMMAND_TODAY',
        inputSnapshot: [273],
      },
      {
        id: 3,
        agentType: 'BE',
        status: AgentRunStatus.IN_PROGRESS,
        parentId: 1,
        startedAt,
        endedAt: null,
        triggerType: 'SLACK_COMMAND_BE_FIX',
        inputSnapshot: 'scalar',
      },
      {
        id: 4,
        agentType: 'WORK_REVIEWER',
        status: AgentRunStatus.IN_PROGRESS,
        parentId: null,
        startedAt,
        endedAt: null,
        triggerType: 'DAILY_EVAL_CRON',
        inputSnapshot: null,
      },
    ];
    const findMany = jest.fn().mockResolvedValue(rows);
    const prismaMock = stubOf<PrismaService>({
      agentRun: { findMany },
    });
    const repository = new AgentRunPrismaRepository(prismaMock);

    const result = await repository.findActiveRuns();

    expect(result.map((run) => run.inputSnapshot)).toEqual([
      { pullNumber: 273 },
      null,
      null,
      null,
    ]);
    expect(result.map((run) => run.triggerType)).toEqual([
      'PR_REVIEW_SWEEP',
      'SLACK_COMMAND_TODAY',
      'SLACK_COMMAND_BE_FIX',
      'DAILY_EVAL_CRON',
    ]);
  });
});

describe('AgentRunPrismaRepository.findRecentSucceededRuns', () => {
  const buildRepository = (): {
    repository: AgentRunPrismaRepository;
    findMany: jest.Mock;
  } => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prismaMock = stubOf<PrismaService>({
      agentRun: { findMany },
    });
    return { repository: new AgentRunPrismaRepository(prismaMock), findMany };
  };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-07T16:30:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('sinceDays=1 이면 오늘 KST 00:00 이상으로 조회한다', async () => {
    const { repository, findMany } = buildRepository();

    await repository.findRecentSucceededRuns({
      agentType: 'WORK_REVIEWER' as never,
      sinceDays: 1,
      limit: 5,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          endedAt: { gte: new Date('2026-07-07T15:00:00.000Z') },
        }),
      }),
    );
  });

  // limit 이 경로 필터보다 먼저 걸리면 수동 실행이 한도를 채워 원하는 경로의 실행이 밀려난다.
  it('triggerType 을 주면 조회 조건에 넣어 limit 전에 거른다', async () => {
    const { repository, findMany } = buildRepository();

    await repository.findRecentSucceededRuns({
      agentType: 'PM' as never,
      triggerType: 'MORNING_BRIEFING_CRON' as never,
      sinceDays: 2,
      limit: 20,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          triggerType: 'MORNING_BRIEFING_CRON',
        }),
        take: 20,
      }),
    );
  });

  it('sinceDays=7 이면 최근 7 KST 캘린더일의 시작으로 조회한다', async () => {
    const { repository, findMany } = buildRepository();

    await repository.findRecentSucceededRuns({
      agentType: 'PO_EVAL' as never,
      sinceDays: 7,
      limit: 5,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          endedAt: { gte: new Date('2026-07-01T15:00:00.000Z') },
        }),
      }),
    );
  });

  // 저녁 다이제스트가 "방금 나간 cron run 인가" 를 가르는 근거다 — 빠지면 수동 /worklog 를 걸러내지 못한다.
  it('실행 경로(triggerType)를 함께 돌려준다', async () => {
    const { repository, findMany } = buildRepository();
    const endedAt = new Date('2026-07-07T10:00:00.000Z');
    findMany.mockResolvedValue([
      {
        id: 7,
        output: {},
        endedAt,
        inputSnapshot: {},
        triggerType: 'DAILY_EVAL_CRON',
      },
    ]);

    const runs = await repository.findRecentSucceededRuns({
      agentType: 'WORK_REVIEWER' as never,
      sinceDays: 1,
      limit: 1,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ triggerType: true }),
      }),
    );
    expect(runs[0].triggerType).toBe('DAILY_EVAL_CRON');
  });
});

describe('AgentRunPrismaRepository.findRecentFailedRuns', () => {
  const buildRepository = (
    rows: Array<{
      id: number;
      endedAt: Date | null;
      inputSnapshot: unknown;
      output?: unknown;
    }>,
  ): {
    repository: AgentRunPrismaRepository;
    findMany: jest.Mock;
  } => {
    const findMany = jest.fn().mockResolvedValue(rows);
    const prismaMock = stubOf<PrismaService>({
      agentRun: { findMany },
    });
    return { repository: new AgentRunPrismaRepository(prismaMock), findMany };
  };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-07T16:30:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // 형제 조회(findRecentSucceededRuns)와 같은 창을 써야 "3일 후순위" 가 두 갈래에서 같은 뜻이 된다.
  it('FAILED 만, 최근 KST 캘린더일 시작 이후로 조회한다', async () => {
    const { repository, findMany } = buildRepository([]);

    await repository.findRecentFailedRuns({
      agentType: 'BLOG_PUBLISH' as never,
      sinceDays: 3,
      limit: 5,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          agentType: 'BLOG_PUBLISH',
          status: 'FAILED',
          // sinceDays=3 = 오늘 포함 KST 3일치 → 7/5 00:00 KST 부터.
          endedAt: { gte: new Date('2026-07-05T15:00:00.000Z') },
        }),
        orderBy: { endedAt: 'desc' },
        take: 5,
      }),
    );
  });

  // 진행 중(endedAt=null)인 행이 섞이면 "언제 실패했나" 를 못 세므로 형제 조회와 같이 버린다.
  it('endedAt 이 없는 행은 버리고 inputSnapshot·output 을 그대로 돌려준다', async () => {
    const { repository } = buildRepository([
      { id: 1, endedAt: null, inputSnapshot: { pageId: 'page-running' } },
      {
        id: 2,
        endedAt: new Date('2026-07-06T10:00:00.000Z'),
        inputSnapshot: { pageId: 'page-failed' },
        output: {
          error: '코드블록이 다릅니다.',
          errorCode: 'BLOG_EDIT_CODE_CHANGED',
        },
      },
    ]);

    const runs = await repository.findRecentFailedRuns({
      agentType: 'BLOG_PUBLISH' as never,
      sinceDays: 3,
      limit: 5,
    });

    expect(runs).toEqual([
      {
        id: 2,
        endedAt: new Date('2026-07-06T10:00:00.000Z'),
        inputSnapshot: { pageId: 'page-failed' },
        output: {
          error: '코드블록이 다릅니다.',
          errorCode: 'BLOG_EDIT_CODE_CHANGED',
        },
      },
    ]);
  });

  // output 을 select 에서 빼면 소비자가 원인을 볼 수 없다 — 실패가 전부 "원인 미상" 이 되어
  // 초안 큐의 후순위가 조용히 통째로 사라진다(예외도 빈 결과도 나지 않아 눈에 안 띈다).
  it('output 을 select 에 포함해 조회한다', async () => {
    const { repository, findMany } = buildRepository([]);

    await repository.findRecentFailedRuns({
      agentType: 'BLOG_PUBLISH' as never,
      sinceDays: 3,
      limit: 5,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ output: true }),
      }),
    );
  });
});

describe('AgentRunPrismaRepository.findChainFromRoot — V3 chain audit walk', () => {
  const buildRepository = (
    queryResult: Array<{
      id: number;
      parent_id: number | null;
      agent_type: string;
      status: string;
      started_at: Date;
      ended_at: Date | null;
      depth: number;
    }>,
  ): { repo: AgentRunPrismaRepository; queryRaw: jest.Mock } => {
    const queryRaw = jest.fn().mockResolvedValue(queryResult);
    const prismaMock = stubOf<PrismaService>({ $queryRaw: queryRaw });
    return { repo: new AgentRunPrismaRepository(prismaMock), queryRaw };
  };

  it('recursive CTE 결과를 AgentRunChainNode (camelCase + AgentRunStatus enum) 으로 매핑', async () => {
    const startedAt = new Date('2026-05-28T10:00:00Z');
    const endedAt = new Date('2026-05-28T10:00:30Z');
    const { repo, queryRaw } = buildRepository([
      {
        id: 100,
        parent_id: null,
        agent_type: 'PM',
        status: 'SUCCEEDED',
        started_at: startedAt,
        ended_at: endedAt,
        depth: 0,
      },
      {
        id: 101,
        parent_id: 100,
        agent_type: 'CTO',
        status: 'SUCCEEDED',
        started_at: startedAt,
        ended_at: endedAt,
        depth: 1,
      },
    ]);

    const result = await repo.findChainFromRoot({
      rootRunId: 100,
      maxDepth: 16,
    });

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(result).toEqual([
      {
        id: 100,
        parentId: null,
        agentType: 'PM',
        status: AgentRunStatus.SUCCEEDED,
        startedAt,
        endedAt,
        depth: 0,
      },
      {
        id: 101,
        parentId: 100,
        agentType: 'CTO',
        status: AgentRunStatus.SUCCEEDED,
        startedAt,
        endedAt,
        depth: 1,
      },
    ]);
  });

  it('빈 결과 (root 존재 X) 도 graceful — 빈 배열 그대로 반환', async () => {
    const { repo } = buildRepository([]);

    await expect(
      repo.findChainFromRoot({ rootRunId: 999, maxDepth: 16 }),
    ).resolves.toEqual([]);
  });

  it('FAILED status 도 AgentRunStatus enum 으로 매핑 (chain 안 일부 실패 케이스)', async () => {
    const startedAt = new Date('2026-05-28T10:00:00Z');
    const { repo } = buildRepository([
      {
        id: 1,
        parent_id: null,
        agent_type: 'PM',
        status: 'SUCCEEDED',
        started_at: startedAt,
        ended_at: startedAt,
        depth: 0,
      },
      {
        id: 2,
        parent_id: 1,
        agent_type: 'CTO',
        status: 'FAILED',
        started_at: startedAt,
        ended_at: startedAt,
        depth: 1,
      },
    ]);

    const result = await repo.findChainFromRoot({
      rootRunId: 1,
      maxDepth: 16,
    });

    expect(result[1].status).toBe(AgentRunStatus.FAILED);
  });
});

describe('AgentRunPrismaRepository.findChainRootsInWindow', () => {
  it('부모 없고 자식 있는 run 만 window 안에서 최신순으로 조회한다', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-22T00:00:00.000Z'));
    const findMany = jest.fn().mockResolvedValue([{ id: 42 }, { id: 7 }]);
    const prismaMock = stubOf<PrismaService>({
      agentRun: { findMany },
    });
    const repository = new AgentRunPrismaRepository(prismaMock);

    const result = await repository.findChainRootsInWindow({
      sinceDays: 7,
      limit: 20,
    });

    expect(result).toEqual([42, 7]);
    expect(findMany).toHaveBeenCalledWith({
      where: {
        parentId: null,
        startedAt: { gte: new Date('2026-07-15T00:00:00.000Z') },
        children: { some: {} },
      },
      select: { id: true },
      orderBy: { startedAt: 'desc' },
      take: 20,
    });
    jest.useRealTimers();
  });

  it('뿌리가 없으면 빈 배열', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prismaMock = stubOf<PrismaService>({
      agentRun: { findMany },
    });
    const repository = new AgentRunPrismaRepository(prismaMock);

    await expect(
      repository.findChainRootsInWindow({ sinceDays: 7, limit: 20 }),
    ).resolves.toEqual([]);
  });
});

describe('AgentRunPrismaRepository.findRecentlyFinishedRuns', () => {
  it('cutoff(withinMinutes) 를 where 로 좁혀 distinct 하고, 최신 종료 결과를 성공·실패 모두 반환', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-30T12:00:00.000Z'));
    // findMany 는 이미 where(cutoff)+distinct 가 적용된 "agentType별 최신 종료" 를 돌려준다.
    const findMany = jest.fn().mockResolvedValue([
      { agentType: 'PM', status: 'FAILED', id: 11 },
      { agentType: 'BE', status: 'SUCCEEDED', id: 12 },
    ]);
    const prismaMock = stubOf<PrismaService>({
      agentRun: { findMany },
    });
    const repository = new AgentRunPrismaRepository(prismaMock);

    const result = await repository.findRecentlyFinishedRuns({
      withinMinutes: 360,
    });

    // 성공도 그대로 실어 보낸다 — 콘솔 스냅샷이 COMPLETED 를 만들려면 이 값이 필요하다.
    // runId 도 함께 — 콘솔이 "이 완료는 확인했다" 를 식별하는 키다.
    expect(result).toEqual([
      { agentType: 'PM', status: 'FAILED', runId: 11 },
      { agentType: 'BE', status: 'SUCCEEDED', runId: 12 },
    ]);
    // cutoff 를 where 로 밀어넣어 오래된 이력을 스캔하지 않는다(360분 전 = 06:00).
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { endedAt: { gte: new Date('2026-07-30T06:00:00.000Z') } },
        orderBy: [{ agentType: 'asc' }, { endedAt: 'desc' }],
        distinct: ['agentType'],
        select: { agentType: true, status: true, id: true },
      }),
    );
    jest.useRealTimers();
  });

  it('종료가 아닌 상태(IN_PROGRESS)는 제외한다 — endedAt 이 채워진 행이 섞여도 완료로 오표시하지 않는다', async () => {
    const findMany = jest.fn().mockResolvedValue([
      { agentType: 'PM', status: 'IN_PROGRESS', id: 21 },
      { agentType: 'BE', status: 'SUCCEEDED', id: 22 },
    ]);
    const prismaMock = stubOf<PrismaService>({
      agentRun: { findMany },
    });
    const repository = new AgentRunPrismaRepository(prismaMock);

    const result = await repository.findRecentlyFinishedRuns({
      withinMinutes: 60,
    });

    expect(result).toEqual([
      { agentType: 'BE', status: 'SUCCEEDED', runId: 22 },
    ]);
  });
});

describe('AgentRunPrismaRepository.findFinishedRunsSince', () => {
  it('종료 상태만 최신순으로 제한 조회하고 실패 요약은 DB 에서 200자로 자른다', async () => {
    const since = new Date('2026-10-21T03:00:00.000Z');
    const startedAt = new Date('2026-10-21T02:50:00.000Z');
    const endedAt = new Date('2026-10-21T03:01:00.000Z');
    const queryRaw = jest.fn().mockResolvedValue([
      {
        id: 7,
        agent_type: 'PM',
        trigger_type: 'SLACK_COMMAND_TODAY',
        status: 'FAILED',
        started_at: startedAt,
        ended_at: endedAt,
        summary: '오류',
      },
      {
        id: 6,
        agent_type: 'CODE_REVIEWER',
        trigger_type: 'PR_REVIEW_SWEEP',
        status: 'SUCCEEDED',
        started_at: startedAt,
        ended_at: since,
        summary: null,
      },
    ]);
    const prismaMock = stubOf<PrismaService>({ $queryRaw: queryRaw });
    const repository = new AgentRunPrismaRepository(prismaMock);

    const result = await repository.findFinishedRunsSince({ since, limit: 30 });

    expect(result).toEqual([
      {
        runId: 7,
        agentType: 'PM',
        triggerType: 'SLACK_COMMAND_TODAY',
        status: 'FAILED',
        startedAt,
        endedAt,
        summary: '오류',
      },
      {
        runId: 6,
        agentType: 'CODE_REVIEWER',
        triggerType: 'PR_REVIEW_SWEEP',
        status: 'SUCCEEDED',
        startedAt,
        endedAt: since,
        summary: null,
      },
    ]);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const [query] = queryRaw.mock.calls[0] as [TemplateStringsArray];
    const sql = query.join(' ');
    expect(sql).toContain("substring(output->>'error' from 1 for 200)");
    expect(sql).toContain("status IN ('SUCCEEDED', 'FAILED')");
    expect(sql).toContain('ended_at >= ');
    expect(sql).toContain('ORDER BY ended_at DESC');
    expect(sql).toContain('LIMIT ');
    expect(sql).not.toMatch(/\bSELECT\s+\*/i);
  });
});

describe('AgentRunPrismaRepository.findLatestSweepReview', () => {
  const buildRepository = (
    row: unknown,
  ): { repository: AgentRunPrismaRepository } => {
    const findFirst = jest.fn().mockResolvedValue(row);
    const prismaMock = stubOf<PrismaService>({
      agentRun: { findFirst },
    });
    return { repository: new AgentRunPrismaRepository(prismaMock) };
  };

  const query = { prRef: 'JSL107/personal_agents#189', sinceDays: 30 };

  it('inputSnapshot.dryRun 이 true 면 연습 모드 리뷰로 읽는다', async () => {
    const { repository } = buildRepository({
      status: 'SUCCEEDED',
      startedAt: new Date('2026-07-31T00:00:00.000Z'),
      inputSnapshot: { prRef: query.prRef, dryRun: true },
    });

    const result = await repository.findLatestSweepReview(query);

    expect(result?.dryRun).toBe(true);
  });

  it('dryRun 누락·비 boolean 은 실게시(false)로 본다 — 판정이 재리뷰 쪽으로 새지 않게', async () => {
    const { repository } = buildRepository({
      status: 'SUCCEEDED',
      startedAt: new Date('2026-07-31T00:00:00.000Z'),
      inputSnapshot: { prRef: query.prRef, dryRun: 'true' },
    });

    const result = await repository.findLatestSweepReview(query);

    expect(result?.dryRun).toBe(false);
  });

  it('output.errorCode 를 읽어 올린다 — 영구 실패를 쿨다운 재시도에서 빼는 근거', async () => {
    const { repository } = buildRepository({
      status: 'FAILED',
      startedAt: new Date('2026-07-31T00:00:00.000Z'),
      inputSnapshot: { prRef: query.prRef },
      output: { errorCode: 'CODE_REVIEWER_DIFF_TOO_LARGE' },
    });

    const result = await repository.findLatestSweepReview(query);

    expect(result?.errorCode).toBe('CODE_REVIEWER_DIFF_TOO_LARGE');
  });

  it('errorCode 누락·비문자열은 null — 모르는 값을 영구 실패로 접으면 일시 장애 PR 이 영영 리뷰되지 않는다', async () => {
    const missing = buildRepository({
      status: 'FAILED',
      startedAt: new Date('2026-07-31T00:00:00.000Z'),
      inputSnapshot: { prRef: query.prRef },
      output: { error: '모델 호출에 실패했습니다.' },
    });
    // output 은 임의 JSON 이라 문자열이 아닌 값도 들어올 수 있다. 그것까지 null 로 닫아야
    // `errorCode === DIFF_TOO_LARGE` 비교가 의도치 않게 참이 되는 경로가 남지 않는다.
    const nonString = buildRepository({
      status: 'FAILED',
      startedAt: new Date('2026-07-31T00:00:00.000Z'),
      inputSnapshot: { prRef: query.prRef },
      output: { errorCode: 500 },
    });

    expect(
      (await missing.repository.findLatestSweepReview(query))?.errorCode,
    ).toBeNull();
    expect(
      (await nonString.repository.findLatestSweepReview(query))?.errorCode,
    ).toBeNull();
  });

  it('레코드가 없으면 null', async () => {
    const { repository } = buildRepository(null);

    const result = await repository.findLatestSweepReview(query);

    expect(result).toBeNull();
  });
});

describe('AgentRunPrismaRepository.countUnsuccessfulSweepReviews', () => {
  it('최근 24시간 FAILED/IN_PROGRESS 스윕 리뷰를 prRef 기준으로 세고 count를 반환한다', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-08-03T01:00:00.000Z'));
    const count = jest.fn().mockResolvedValue(2);
    const prismaMock = stubOf<PrismaService>({
      agentRun: { count },
    });
    const repository = new AgentRunPrismaRepository(prismaMock);

    const result = await repository.countUnsuccessfulSweepReviews({
      prRef: 'JSL107/personal_agents#189',
      sinceHours: 24,
    });

    expect(result).toBe(2);
    expect(count).toHaveBeenCalledWith({
      where: {
        triggerType: 'PR_REVIEW_SWEEP',
        status: { not: AgentRunStatus.SUCCEEDED },
        startedAt: { gte: new Date('2026-08-02T01:00:00.000Z') },
        inputSnapshot: {
          path: ['prRef'],
          equals: 'JSL107/personal_agents#189',
        },
      },
    });
    jest.useRealTimers();
  });
});

describe('AgentRunPrismaRepository.findAllRunsForLedger', () => {
  it('원장 전량에서 집계용 4필드만 조회한다', async () => {
    const rows = [
      {
        agentType: 'PM',
        triggerType: 'MORNING_BRIEFING_CRON',
        status: 'SUCCEEDED',
        startedAt: new Date('2026-08-20T00:00:00.000Z'),
      },
    ];
    const findMany = jest.fn().mockResolvedValue(rows);
    const prismaMock = stubOf<PrismaService>({
      agentRun: { findMany },
    });
    const repository = new AgentRunPrismaRepository(prismaMock);

    const result = await repository.findAllRunsForLedger();

    expect(result).toEqual(rows);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith({
      select: {
        agentType: true,
        triggerType: true,
        status: true,
        startedAt: true,
      },
    });
  });
});

describe('AgentRunPrismaRepository 콘솔 대시보드 조회', () => {
  it('findRunsStartedSince 는 시작 시각으로 자르고 집계용 3필드만 읽는다', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const repository = new AgentRunPrismaRepository(
      stubOf<PrismaService>({
        agentRun: { findMany },
      }),
    );
    const since = new Date('2026-09-22T15:00:00.000Z');

    await repository.findRunsStartedSince({ since });

    expect(findMany).toHaveBeenCalledWith({
      where: { startedAt: { gte: since } },
      select: { agentType: true, status: true, startedAt: true },
    });
  });

  it('findLatestRuns 는 최신순 limit 건을 읽고 객체가 아닌 inputSnapshot 은 null 로 접는다', async () => {
    const base = {
      agentType: 'PM',
      triggerType: 'MORNING_BRIEFING_CRON',
      status: 'SUCCEEDED',
      startedAt: new Date('2026-10-06T00:00:00.000Z'),
      endedAt: null,
    };
    const findMany = jest.fn().mockResolvedValue([
      { ...base, id: 2, inputSnapshot: { pullNumber: 1 } },
      { ...base, id: 1, inputSnapshot: ['배열'] },
    ]);
    const repository = new AgentRunPrismaRepository(
      stubOf<PrismaService>({
        agentRun: { findMany },
      }),
    );

    const result = await repository.findLatestRuns({ limit: 8 });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: undefined,
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        take: 8,
      }),
    );
    expect(result.map((row) => row.inputSnapshot)).toEqual([
      { pullNumber: 1 },
      null,
    ]);
  });

  it('findLatestRuns 는 (startedAt, id) 커서보다 오래된 행만 읽는다', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const repository = new AgentRunPrismaRepository(
      stubOf<PrismaService>({
        agentRun: { findMany },
      }),
    );
    const startedAt = new Date('2026-10-06T02:00:00.000Z');

    await repository.findLatestRuns({
      limit: 50,
      before: { startedAt, id: 42 },
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [{ startedAt: { lt: startedAt } }, { startedAt, id: { lt: 42 } }],
        },
      }),
    );
  });
});
