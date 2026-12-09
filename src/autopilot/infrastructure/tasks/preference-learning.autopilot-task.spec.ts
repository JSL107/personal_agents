import { stubOf } from '../../../common/testing/stub.helper';
import { PreferenceLearningAutopilotTask } from './preference-learning.autopilot-task';

const buildConfig = (enabled: string | undefined) =>
  ({ get: jest.fn().mockReturnValue(enabled) }) as never;

// 실제 AgentRunService.execute 와 같은 계약으로 둔다 — run 콜백을 실행하고 그 result 를
// outcome.result 로 돌려주며, 콜백이 던진 예외는 그대로 전파한다(FAILED 마감 후 rethrow).
// 형태가 다르면 통과해도 실코드와 어긋난다.
const buildAgentRun = (
  execute = jest.fn(async ({ run }: { run: () => Promise<unknown> }) => {
    const { result } = (await run()) as { result: unknown };
    return { result };
  }),
) => ({ execute }) as never;

const ctx = { ownerSlackUserId: 'U1', firedAtKst: '2026-07-05' };

const HOUR_MS = 60 * 60 * 1000;
// 고아 유예(6시간)를 넘긴 제안과, 아직 앞 실행이 카드를 만드는 중일 수 있는 제안.
const OLD = 7 * HOUR_MS;
const FRESH = 10 * 60 * 1000;
const pendingAt = (id: number, ageMs: number) => ({
  id,
  createdAt: new Date(Date.now() - ageMs),
});

describe('PreferenceLearningAutopilotTask', () => {
  it('게이트 OFF 면 skip', async () => {
    const task = new PreferenceLearningAutopilotTask(
      { collect: jest.fn() } as never,
      { infer: jest.fn() } as never,
      { findActive: jest.fn() } as never,
      { createPending: jest.fn(), findPendingSince: jest.fn() } as never,
      buildConfig('false'),
      buildAgentRun(),
      {} as never,
    );
    expect(await task.run(ctx)).toEqual({ skip: true });
  });

  it('이번 주 승인 카드가 나간 PENDING 제안 있으면 skip', async () => {
    const collect = jest.fn();
    const markResolved = jest.fn();
    const countByPayloadValue = jest.fn().mockResolvedValue(1);
    const task = new PreferenceLearningAutopilotTask(
      { collect } as never,
      { infer: jest.fn() } as never,
      { findActive: jest.fn() } as never,
      {
        createPending: jest.fn(),
        findPendingSince: jest.fn().mockResolvedValue([pendingAt(7, OLD)]),
        markResolved,
      } as never,
      buildConfig('true'),
      buildAgentRun(),
      { countByPayloadValue } as never,
    );
    expect(await task.run(ctx)).toEqual({ skip: true });
    expect(countByPayloadValue).toHaveBeenCalledWith({
      kind: 'PREFERENCE_PROFILE',
      payloadPath: ['proposalId'],
      payloadValue: 7,
    });
    expect(markResolved).not.toHaveBeenCalled();
    expect(collect).not.toHaveBeenCalled();
  });

  // 카드 생성 실패나 카드 앞 단계 실패로 재시도된 회차가 남긴 제안은 아무도 답할 수 없다.
  it('승인 카드가 없는 PENDING 제안은 EXPIRED 로 닫고 가드에서 뺀다', async () => {
    const collect = jest.fn().mockResolvedValue([]);
    const markResolved = jest.fn();
    const task = new PreferenceLearningAutopilotTask(
      { collect } as never,
      { infer: jest.fn() } as never,
      { findActive: jest.fn().mockResolvedValue(null) } as never,
      {
        createPending: jest.fn(),
        findPendingSince: jest
          .fn()
          .mockResolvedValue([pendingAt(7, OLD), pendingAt(8, OLD)]),
        markResolved,
      } as never,
      buildConfig('true'),
      buildAgentRun(),
      {
        countByPayloadValue: jest
          .fn()
          .mockImplementation(async ({ payloadValue }) =>
            payloadValue === 8 ? 1 : 0,
          ),
      } as never,
    );
    expect(await task.run(ctx)).toEqual({ skip: true });
    expect(markResolved).toHaveBeenCalledTimes(1);
    expect(markResolved).toHaveBeenCalledWith(7, 'EXPIRED');
    // 8 은 카드가 있어 가드에 남으므로 신호 수집까지 가지 않는다.
    expect(collect).not.toHaveBeenCalled();
  });

  // 같은 그룹 실행이 겹치면(stalled 재큐) 앞 실행이 아직 카드를 만들기 전일 수 있다.
  it('만들어진 지 6시간이 안 된 제안은 카드가 없어도 닫지 않고 가드에 남긴다', async () => {
    const collect = jest.fn();
    const markResolved = jest.fn();
    const countByPayloadValue = jest.fn().mockResolvedValue(0);
    const task = new PreferenceLearningAutopilotTask(
      { collect } as never,
      { infer: jest.fn() } as never,
      { findActive: jest.fn() } as never,
      {
        createPending: jest.fn(),
        findPendingSince: jest.fn().mockResolvedValue([pendingAt(7, FRESH)]),
        markResolved,
      } as never,
      buildConfig('true'),
      buildAgentRun(),
      { countByPayloadValue } as never,
    );
    expect(await task.run(ctx)).toEqual({ skip: true });
    expect(markResolved).not.toHaveBeenCalled();
    expect(countByPayloadValue).not.toHaveBeenCalled();
    expect(collect).not.toHaveBeenCalled();
  });

  it('PENDING 제안이 모두 카드 없는 것이면 닫은 뒤 이번 회차를 이어 간다', async () => {
    const collect = jest.fn().mockResolvedValue([]);
    const markResolved = jest.fn();
    const task = new PreferenceLearningAutopilotTask(
      { collect } as never,
      { infer: jest.fn() } as never,
      { findActive: jest.fn().mockResolvedValue(null) } as never,
      {
        createPending: jest.fn(),
        findPendingSince: jest.fn().mockResolvedValue([pendingAt(7, OLD)]),
        markResolved,
      } as never,
      buildConfig('true'),
      buildAgentRun(),
      { countByPayloadValue: jest.fn().mockResolvedValue(0) } as never,
    );
    await task.run(ctx);
    expect(markResolved).toHaveBeenCalledWith(7, 'EXPIRED');
    expect(collect).toHaveBeenCalled();
  });

  it('신호 0 → infer 미호출, skip', async () => {
    const collect = jest.fn().mockResolvedValue([]);
    const infer = jest.fn();
    const task = new PreferenceLearningAutopilotTask(
      { collect } as never,
      { infer } as never,
      { findActive: jest.fn().mockResolvedValue(null) } as never,
      {
        createPending: jest.fn(),
        findPendingSince: jest.fn().mockResolvedValue([]),
      } as never,
      buildConfig('true'),
      buildAgentRun(),
      {} as never,
    );
    expect(await task.run(ctx)).toEqual({ skip: true });
    expect(infer).not.toHaveBeenCalled();
  });

  it('diff 있으면 PENDING 생성 + preview 반환', async () => {
    const task = new PreferenceLearningAutopilotTask(
      {
        collect: jest
          .fn()
          .mockResolvedValue([
            { source: 'reaction', evidenceRef: 'r', observedText: 't' },
          ]),
      } as never,
      {
        infer: jest.fn().mockResolvedValue({
          diff: { tone: { add: ['간결'] } },
          rationale: 'r',
          modelUsed: 'codex-cli',
        }),
      } as never,
      {
        findActive: jest.fn().mockResolvedValue({ version: 2, profile: {} }),
      } as never,
      {
        createPending: jest.fn().mockResolvedValue(11),
        findPendingSince: jest.fn().mockResolvedValue([]),
      } as never,
      buildConfig('true'),
      buildAgentRun(),
      {} as never,
    );
    const result = await task.run(ctx);
    expect(result.skip).toBe(false);
    expect(result.preview?.kind).toBe('PREFERENCE_PROFILE');
    expect(result.preview?.previewText).toContain('간결');
    expect((result.preview?.payload as { proposalId: number }).proposalId).toBe(
      11,
    );
  });

  it('infer 결과가 null 이면 skip', async () => {
    const task = new PreferenceLearningAutopilotTask(
      {
        collect: jest
          .fn()
          .mockResolvedValue([
            { source: 'reaction', evidenceRef: 'r', observedText: 't' },
          ]),
      } as never,
      { infer: jest.fn().mockResolvedValue(null) } as never,
      { findActive: jest.fn().mockResolvedValue(null) } as never,
      {
        createPending: jest.fn(),
        findPendingSince: jest.fn().mockResolvedValue([]),
      } as never,
      buildConfig('true'),
      buildAgentRun(),
      {} as never,
    );
    expect(await task.run(ctx)).toEqual({ skip: true });
  });

  it('빈 diff 면 skip', async () => {
    const task = new PreferenceLearningAutopilotTask(
      {
        collect: jest
          .fn()
          .mockResolvedValue([
            { source: 'reaction', evidenceRef: 'r', observedText: 't' },
          ]),
      } as never,
      {
        infer: jest.fn().mockResolvedValue({
          diff: {},
          rationale: '변경 없음',
          modelUsed: 'codex-cli',
        }),
      } as never,
      { findActive: jest.fn().mockResolvedValue(null) } as never,
      {
        createPending: jest.fn(),
        findPendingSince: jest.fn().mockResolvedValue([]),
      } as never,
      buildConfig('true'),
      buildAgentRun(),
      {} as never,
    );
    expect(await task.run(ctx)).toEqual({ skip: true });
  });

  // 원장 편입 회귀 — 이 워커는 모델을 부르면서도 agent_run 을 거치지 않아,
  // 추론이 죽은 주와 신호가 없던 주가 집계상 구분되지 않았다.
  describe('실행 원장 편입', () => {
    const buildTask = (
      infer: jest.Mock,
      execute: jest.Mock,
    ): PreferenceLearningAutopilotTask =>
      new PreferenceLearningAutopilotTask(
        {
          collect: jest
            .fn()
            .mockResolvedValue([
              { source: 'reaction', evidenceRef: 'r', observedText: 't' },
            ]),
        } as never,
        { infer } as never,
        {
          findActive: jest.fn().mockResolvedValue({ version: 3, profile: {} }),
        } as never,
        {
          createPending: jest.fn().mockResolvedValue(7),
          findPendingSince: jest.fn().mockResolvedValue([]),
        } as never,
        buildConfig('true'),
        buildAgentRun(execute) as never,
        {} as never,
      );

    it('추론을 원장으로 감싸고 agentType·triggerType·slackUserId 를 남긴다', async () => {
      const execute = jest.fn(
        async ({ run }: { run: () => Promise<unknown> }) => {
          const { result } = (await run()) as { result: unknown };
          return { result };
        },
      );
      const task = buildTask(
        jest.fn().mockResolvedValue({
          diff: { tone: { add: ['간결'] } },
          rationale: 'r',
          modelUsed: 'codex-cli',
        }),
        execute,
      );

      const result = await task.run(ctx);

      expect(result.skip).toBe(false);
      expect(execute).toHaveBeenCalledTimes(1);
      const input = stubOf<{
        agentType: string;
        triggerType: string;
        inputSnapshot: Record<string, unknown>;
      }>(execute.mock.calls[0][0]);
      expect(input.agentType).toBe('PREFERENCE_LEARNING');
      expect(input.triggerType).toBe('AUTOPILOT_PREFERENCE_LEARNING_CRON');
      // 사용자별 집계가 이 JSON path 로만 필터하므로 빠지면 그 표면에서 실행이 사라진다.
      expect(input.inputSnapshot.slackUserId).toBe('U1');
      expect(input.inputSnapshot.signalCount).toBe(1);
      expect(input.inputSnapshot.baseVersion).toBe(3);
    });

    // 원장의 model_used 는 run 콜백이 돌려주는 modelUsed 로 채워진다. 그 전달이 빠지거나
    // 잘못 매핑되면 어느 모델이 판정했는지 알 수 없는데, 다른 단언으로는 드러나지 않는다.
    it('run 결과에 추론이 쓴 실제 모델명을 담는다', async () => {
      let captured: { modelUsed?: string; result?: unknown } | undefined;
      const execute = jest.fn(
        async ({ run }: { run: () => Promise<unknown> }) => {
          captured = (await run()) as {
            modelUsed?: string;
            result?: unknown;
          };
          return { result: captured.result };
        },
      );
      const task = buildTask(
        jest.fn().mockResolvedValue({
          diff: { tone: { add: ['간결'] } },
          rationale: 'r',
          modelUsed: 'gpt-5.2-codex',
        }),
        execute,
      );

      await task.run(ctx);

      expect(captured?.modelUsed).toBe('gpt-5.2-codex');
    });

    // 원장 저장 실패(begin/finish)를 skip 으로 삼키면 orchestrator 의 실패 안내와 BullMQ
    // 재시도가 함께 사라져, 이 변경이 없애려던 조용한 실패를 새로 만든다.
    it('원장 저장 실패는 skip 하지 않고 위로 올린다', async () => {
      const ledgerError = new Error('agent_run begin 실패 (DB 연결 오류)');
      const execute = jest.fn().mockRejectedValue(ledgerError);
      const infer = jest.fn().mockResolvedValue({
        diff: { tone: { add: ['간결'] } },
        rationale: 'r',
        modelUsed: 'codex-cli',
      });
      const task = buildTask(infer, execute);

      await expect(task.run(ctx)).rejects.toBe(ledgerError);
    });

    it('추론 실패도 원장을 거친 뒤 skip 한다 — 조용히 사라지지 않는다', async () => {
      const execute = jest.fn(
        async ({ run }: { run: () => Promise<unknown> }) => {
          // 실제 execute 는 콜백 예외를 FAILED 로 마감한 뒤 다시 던진다.
          await run();
          return { result: null };
        },
      );
      const task = buildTask(jest.fn().mockResolvedValue(null), execute);

      expect(await task.run(ctx)).toEqual({ skip: true });
      expect(execute).toHaveBeenCalledTimes(1);
    });

    it('원장 output 에 diff 본문을 담지 않는다 — 제안 테이블과 중복 저장 방지', async () => {
      let captured: unknown;
      const execute = jest.fn(
        async ({ run }: { run: () => Promise<unknown> }) => {
          const outcome = (await run()) as { result: unknown; output: unknown };
          captured = outcome.output;
          return { result: outcome.result };
        },
      );
      const task = buildTask(
        jest.fn().mockResolvedValue({
          diff: { tone: { add: ['간결'] }, doNot: { add: ['금지'] } },
          rationale: '근거',
          modelUsed: 'codex-cli',
        }),
        execute,
      );

      await task.run(ctx);

      expect(captured).toEqual({
        rationale: '근거',
        diffKeys: ['tone', 'doNot'],
      });
      expect(JSON.stringify(captured)).not.toContain('간결');
    });
  });
});
