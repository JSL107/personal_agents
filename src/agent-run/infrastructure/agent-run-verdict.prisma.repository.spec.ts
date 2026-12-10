import { RUN_VERDICT_SOURCE } from '../domain/run-verdict';
import { AgentRunVerdictPrismaRepository } from './agent-run-verdict.prisma.repository';

describe('AgentRunVerdictPrismaRepository', () => {
  it('다시 누르면 같은 (실행, 축, 사람) 행을 덮어쓰고 처음 판정한 시각은 건드리지 않는다', async () => {
    const upsert = jest.fn().mockResolvedValue({});
    const repository = new AgentRunVerdictPrismaRepository({
      agentRunVerdict: { upsert },
    } as never);

    await repository.record({
      agentRunId: 6300,
      facet: 'retro_problem',
      verdict: 'REAL',
      slackUserId: 'U1',
      source: RUN_VERDICT_SOURCE.BUTTON,
    });
    await repository.record({
      agentRunId: 6300,
      facet: 'retro_problem',
      verdict: 'FABRICATED',
      slackUserId: 'U1',
      source: RUN_VERDICT_SOURCE.BUTTON,
    });

    expect(upsert).toHaveBeenCalledTimes(2);
    const second = upsert.mock.calls[1][0];
    expect(second.where).toEqual({
      agentRunId_facet_slackUserId: {
        agentRunId: 6300,
        facet: 'retro_problem',
        slackUserId: 'U1',
      },
    });
    expect(second.update).toEqual({ verdict: 'FABRICATED', source: 'button' });
    expect(second.update).not.toHaveProperty('createdAt');
  });

  // 관계가 없어 두 번 묻는다 — 창 밖 실행의 판정은 빠지고, KNOWN 은 건수에만 든다.
  it('agentType 별로 판정을 세고, 창 밖 실행과 좋음/나쁨이 아닌 값은 분포에서 뺀다', async () => {
    const verdictFindMany = jest.fn().mockResolvedValue([
      { agentRunId: 1, verdict: 'REAL' },
      { agentRunId: 1, verdict: 'BAD' },
      { agentRunId: 2, verdict: 'KNOWN' },
      { agentRunId: 2, verdict: 'GOOD' },
      { agentRunId: 3, verdict: 'FABRICATED' },
      // 창 밖 실행 — 두 번째 조회가 돌려주지 않는다.
      { agentRunId: 99, verdict: 'GOOD' },
    ]);
    const runFindMany = jest.fn().mockResolvedValue([
      { id: 1, agentType: 'WORK_REVIEWER' },
      { id: 2, agentType: 'PO_SHADOW' },
      { id: 3, agentType: 'WORK_REVIEWER' },
    ]);
    const repository = new AgentRunVerdictPrismaRepository({
      agentRunVerdict: { findMany: verdictFindMany },
      agentRun: { findMany: runFindMany },
    } as never);

    const rows = await repository.countByAgentType({ sinceDays: 7 });

    expect(rows).toEqual([
      { agentType: 'WORK_REVIEWER', total: 3, good: 1, bad: 2 },
      { agentType: 'PO_SHADOW', total: 2, good: 1, bad: 0 },
    ]);
    expect(runFindMany.mock.calls[0][0].where.id).toEqual({
      in: [1, 2, 3, 99],
    });
  });

  it('판정이 하나도 없으면 실행 조회를 하지 않는다', async () => {
    const runFindMany = jest.fn();
    const repository = new AgentRunVerdictPrismaRepository({
      agentRunVerdict: { findMany: jest.fn().mockResolvedValue([]) },
      agentRun: { findMany: runFindMany },
    } as never);

    await expect(
      repository.countByAgentType({ sinceDays: 7 }),
    ).resolves.toEqual([]);
    expect(runFindMany).not.toHaveBeenCalled();
  });

  it('이유는 그 사람의 그 실행 부정 판정 줄에만 붙이고, 부정 판정이 없으면 아무것도 바꾸지 않는다', async () => {
    const findMany = jest
      .fn()
      .mockResolvedValueOnce([
        { id: 1, verdict: 'FABRICATED' },
        { id: 2, verdict: 'GOOD' },
        { id: 3, verdict: 'BAD' },
      ])
      .mockResolvedValueOnce([{ id: 4, verdict: 'GOOD' }]);
    const updateMany = jest.fn().mockResolvedValue({ count: 2 });
    const repository = new AgentRunVerdictPrismaRepository({
      agentRunVerdict: { findMany, updateMany },
    } as never);

    await expect(
      repository.recordNote({ agentRunId: 7, slackUserId: 'U1', note: '틀림' }),
    ).resolves.toBe(2);
    expect(findMany.mock.calls[0][0].where).toEqual({
      agentRunId: 7,
      slackUserId: 'U1',
    });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: { in: [1, 3] } },
      data: { note: '틀림' },
    });

    await expect(
      repository.recordNote({ agentRunId: 8, slackUserId: 'U1', note: '' }),
    ).resolves.toBe(0);
    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  it('빈 이유는 지운다(null)', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const repository = new AgentRunVerdictPrismaRepository({
      agentRunVerdict: {
        findMany: jest.fn().mockResolvedValue([{ id: 1, verdict: 'BAD' }]),
        updateMany,
      },
    } as never);

    await repository.recordNote({ agentRunId: 7, slackUserId: 'U1', note: '' });

    expect(updateMany.mock.calls[0][0].data).toEqual({ note: null });
  });

  it('최근 이유는 부정 판정에 붙은 것만, 같은 문장은 한 번, 상한까지 최근 순으로 돌려준다', async () => {
    const findMany = jest.fn().mockResolvedValue([
      { note: '같은 지적', verdict: 'BAD' },
      { note: '판정을 👍 로 바꾼 뒤 남은 이유', verdict: 'GOOD' },
      { note: '같은 지적', verdict: 'FABRICATED' },
      { note: '둘째 지적', verdict: 'BAD' },
      { note: '셋째 지적', verdict: 'BAD' },
    ]);
    const repository = new AgentRunVerdictPrismaRepository({
      agentRunVerdict: { findMany },
    } as never);

    const notes = await repository.findRecentNotes({
      facets: ['pm_plan'],
      sinceDays: 14,
      limit: 2,
    });

    expect(notes).toEqual(['같은 지적', '둘째 지적']);
    const query = findMany.mock.calls[0][0];
    expect(query.where.facet).toEqual({ in: ['pm_plan'] });
    expect(query.where.note).toEqual({ not: null });
    expect(query.orderBy).toEqual({ updatedAt: 'desc' });
  });
});
