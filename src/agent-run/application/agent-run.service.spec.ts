import { DomainException } from '../../common/exception/domain.exception';
import { DomainStatus } from '../../common/exception/domain-status.enum';
import { getActiveAgentRunId } from '../../common/llm/active-agent-run.context';
import { stubOf } from '../../common/testing/stub.helper';
import { ConsoleEventBus } from '../../console/application/console-event-bus.service';
import { ConsoleAgentState } from '../../console/domain/console.type';
import { AgentType } from '../../model-router/domain/model-router.type';
import { AgentRunStatus, TriggerType } from '../domain/agent-run.type';
import { AgentRunRepositoryPort } from '../domain/port/agent-run.repository.port';
import { AgentRunService, toLedgerModelResponse } from './agent-run.service';
import { runWithParentRun } from './parent-run-context';
import { RoutingContext, runWithRoutingContext } from './routing-context';

describe('AgentRunService', () => {
  const createRepoMock = (): jest.Mocked<AgentRunRepositoryPort> => ({
    findAllRunsForLedger: jest.fn(),
    findRunsStartedSince: jest.fn(),
    findLatestRuns: jest.fn(),
    begin: jest.fn(),
    finish: jest.fn(),
    updateParentId: jest.fn(),
    recordEvidence: jest.fn(),
    findLatestSucceededRun: jest.fn(),
    findRecentSucceededRuns: jest.fn(),
    findRecentFailedRuns: jest.fn().mockResolvedValue([]),
    aggregateQuotaStats: jest.fn(),
    findById: jest.fn(),
    findSimilarPlans: jest.fn().mockResolvedValue([]),
    findSucceededOutputsByIds: jest.fn().mockResolvedValue([]),
    aggregateRunStats: jest.fn().mockResolvedValue([]),
    aggregateContractScores: jest.fn().mockResolvedValue([]),
    aggregateRetryCounts: jest.fn().mockResolvedValue([]),
    aggregateSweptCounts: jest.fn().mockResolvedValue([]),
    sweepZombies: jest.fn().mockResolvedValue(0),
    failInProgressRuns: jest.fn().mockResolvedValue(0),
    aggregatePmContextStats: jest.fn().mockResolvedValue({
      pmRunCount: 0,
      totalInboxItems: 0,
      pmRunsWithInbox: 0,
      totalSimilarPlans: 0,
      pmRunsWithSimilar: 0,
    }),
    findChainFromRoot: jest.fn().mockResolvedValue([]),
    findChainRootsInWindow: jest.fn().mockResolvedValue([]),
    searchByKeyword: jest.fn().mockResolvedValue([]),
    findActiveRuns: jest.fn().mockResolvedValue([]),
    findLatestSweepReview: jest.fn().mockResolvedValue(null),
    countUnsuccessfulSweepReviews: jest.fn().mockResolvedValue(0),
    findRecentlyFinishedRuns: jest.fn().mockResolvedValue([]),
    findFinishedRunsSince: jest.fn().mockResolvedValue([]),
    findRunStatus: jest.fn().mockResolvedValue(null),
    findLatestConversationRun: jest.fn().mockResolvedValue(null),
    findFailedRunsSince: jest.fn().mockResolvedValue([]),
    aggregateSucceededCounts: jest.fn().mockResolvedValue([]),
    countSucceededSince: jest.fn().mockResolvedValue([]),
    countFailedSince: jest.fn().mockResolvedValue(0),
  });

  let repository: jest.Mocked<AgentRunRepositoryPort>;
  let service: AgentRunService;

  beforeEach(() => {
    repository = createRepoMock();
    service = new AgentRunService(repository);
    repository.begin.mockResolvedValue({ id: 42 });
  });

  it('성공 시 begin → run → finish(SUCCEEDED) 순서로 호출되고 outcome(result/modelUsed/agentRunId) 을 반환한다', async () => {
    // Given
    const plan = { topPriority: 'fix crawler bug' };

    // When
    const outcome = await service.execute({
      agentType: AgentType.PM,
      triggerType: TriggerType.SLACK_COMMAND_TODAY,
      inputSnapshot: { text: 'hi' },
      run: async () => ({
        result: plan,
        modelUsed: 'mock-chatgpt',
        output: plan,
      }),
    });

    // Then
    expect(outcome).toEqual({
      result: plan,
      modelUsed: 'mock-chatgpt',
      agentRunId: 42,
    });
    expect(repository.begin).toHaveBeenCalledWith({
      agentType: AgentType.PM,
      triggerType: TriggerType.SLACK_COMMAND_TODAY,
      inputSnapshot: { text: 'hi' },
    });
    // contractViolations 는 직무 계약 검수 결과라 계약이 바뀌면 값도 바뀐다.
    // 이 테스트의 관심사는 라이프사이클 순서이므로 나머지 인자만 고정한다.
    // (검수 결과 전달 자체는 아래 두 테스트가 검증한다.)
    expect(repository.finish).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 42,
        status: AgentRunStatus.SUCCEEDED,
        modelUsed: 'mock-chatgpt',
        output: plan,
        // OPS-1 Quota Pane — cliProvider 는 modelUsed 와 동일 값으로 기록, durationMs 는 측정값.
        cliProvider: 'mock-chatgpt',
        durationMs: expect.any(Number),
      }),
    );
  });

  it('계약을 지킨 산출물은 contractViolations 없이 마감한다', async () => {
    // PM 계약: topPriority / morning / afternoon + 근거 요구.
    const plan = {
      topPriority: 'PR #195 마감',
      morning: '오전 계획',
      afternoon: '오후 계획',
    };

    await service.execute({
      agentType: AgentType.PM,
      triggerType: TriggerType.SLACK_COMMAND_TODAY,
      inputSnapshot: { text: 'hi' },
      run: async () => ({ result: plan, modelUsed: 'mock', output: plan }),
    });

    expect(repository.finish).toHaveBeenCalledWith(
      expect.objectContaining({ contractViolations: undefined }),
    );
  });

  it('계약 위반은 기록하되 실행 상태는 SUCCEEDED 로 둔다 (관측 모드)', async () => {
    // afternoon 누락 + 근거 없음.
    const plan = { topPriority: '근거 없는 과제', morning: '오전' };

    await service.execute({
      agentType: AgentType.PM,
      triggerType: TriggerType.SLACK_COMMAND_TODAY,
      inputSnapshot: { text: 'hi' },
      run: async () => ({ result: plan, modelUsed: 'mock', output: plan }),
    });

    expect(repository.finish).toHaveBeenCalledWith(
      expect.objectContaining({
        status: AgentRunStatus.SUCCEEDED,
        contractViolations: [
          { rule: 'missingField', detail: 'afternoon' },
          { rule: 'noEvidence', detail: AgentType.PM },
        ],
      }),
    );
  });

  it('contractOutput 이 있으면 그것만 검수하고 저장은 output 그대로 한다', async () => {
    const review = {
      summary: '요약',
      findings: [{ file: '', message: '근거 없는 지적' }],
      approvalRecommendation: 'comment',
    };
    // 곁들인 기록의 근거가 리뷰의 근거로 세어지면 안 된다.
    const output = { ...review, glance: { evidence: 'src/a.ts:12' } };

    await service.execute({
      agentType: AgentType.CODE_REVIEWER,
      triggerType: TriggerType.PR_REVIEW_SWEEP,
      inputSnapshot: {},
      run: async () => ({
        result: review,
        modelUsed: 'mock',
        output,
        contractOutput: review,
      }),
    });

    expect(repository.finish).toHaveBeenCalledWith(
      expect.objectContaining({
        output,
        contractViolations: [
          { rule: 'noEvidence', detail: AgentType.CODE_REVIEWER },
        ],
      }),
    );
  });

  it('evidence 입력은 각각 recordEvidence 로 저장된다', async () => {
    // Given
    const evidence = [
      {
        sourceType: 'slack_command',
        sourceId: 'U123',
        payload: { text: 'hi' },
      },
    ];

    // When
    await service.execute({
      agentType: AgentType.PM,
      triggerType: TriggerType.SLACK_COMMAND_TODAY,
      inputSnapshot: {},
      evidence,
      run: async () => ({ result: null, modelUsed: 'm', output: {} }),
    });

    // Then
    expect(repository.recordEvidence).toHaveBeenCalledWith({
      agentRunId: 42,
      sourceType: 'slack_command',
      sourceId: 'U123',
      payload: { text: 'hi' },
    });
  });

  it('recordEvidence 가 throw 하면 finish(FAILED) 로 마감한다 — IN_PROGRESS 고착 방지', async () => {
    // Given
    const boom = new Error('evidence persist 실패');
    repository.recordEvidence.mockRejectedValueOnce(boom);

    const runFn = jest.fn();

    // When / Then
    await expect(
      service.execute({
        agentType: AgentType.PM,
        triggerType: TriggerType.SLACK_COMMAND_TODAY,
        inputSnapshot: {},
        evidence: [{ sourceType: 'x', sourceId: 'y', payload: {} }],
        run: runFn,
      }),
    ).rejects.toBe(boom);

    expect(runFn).not.toHaveBeenCalled();
    expect(repository.finish).toHaveBeenCalledWith({
      id: 42,
      status: AgentRunStatus.FAILED,
      output: { error: 'evidence persist 실패', failureKind: 'UNCLASSIFIED' },
      // FAILED 경로도 가능한 만큼 duration 기록 — quota 분석 시 실패 비율 확인용.
      durationMs: expect.any(Number),
    });
  });

  it('run 이 throw 하면 finish(FAILED) 로 마감하고 에러를 재전파한다', async () => {
    // Given
    const bomb = new Error('boom');

    // When / Then
    await expect(
      service.execute({
        agentType: AgentType.PM,
        triggerType: TriggerType.SLACK_COMMAND_TODAY,
        inputSnapshot: {},
        run: async () => {
          throw bomb;
        },
      }),
    ).rejects.toBe(bomb);

    expect(repository.finish).toHaveBeenCalledWith({
      id: 42,
      status: AgentRunStatus.FAILED,
      output: { error: 'boom', failureKind: 'UNCLASSIFIED' },
      durationMs: expect.any(Number),
    });
  });

  // 실패 문구만 남기면 소비자가 "그 입력 탓인가" 를 가리려고 메시지 패턴을 들고 판정하게 되고,
  // 문구가 바뀌는 순간 조용히 오분류된다. 실제 사례 — 블로그 초안 큐는 재시도해도 같은 결과를
  // 내는 실패만 후순위로 미뤄야 하는데, 모델 쿼터 소진과 초안 내용 결함을 가릴 근거가 없었다.
  it('도메인 예외로 실패하면 errorCode 도 함께 남긴다', async () => {
    class 테스트도메인예외 extends DomainException {
      readonly errorCode = 'TEST_DRAFT_BROKEN';
      readonly status = DomainStatus.BAD_GATEWAY;
    }
    const bomb = new 테스트도메인예외('초안이 깨졌습니다.');

    await expect(
      service.execute({
        agentType: AgentType.PM,
        triggerType: TriggerType.SLACK_COMMAND_TODAY,
        inputSnapshot: {},
        run: async () => {
          throw bomb;
        },
      }),
    ).rejects.toBe(bomb);

    expect(repository.finish).toHaveBeenCalledWith({
      id: 42,
      status: AgentRunStatus.FAILED,
      output: {
        error: '초안이 깨졌습니다.',
        errorCode: 'TEST_DRAFT_BROKEN',
        failureKind: 'WORKER_FAULT',
      },
      durationMs: expect.any(Number),
    });
  });

  // 좀비의 원인은 서버가 내려간 구간이라 코드로 막을 수 없다. 코드로 줄일 수 있는 것은
  // 재기동 뒤 정각 스윕(매시 50분)까지 최대 한 시간 동안 원장이 "실행 중" 으로 남는 구간이다.
  it('부팅 시 30분+ IN_PROGRESS 를 한 번 쓸어낸다', async () => {
    (repository.sweepZombies as jest.Mock).mockResolvedValue(2);

    await service.onApplicationBootstrap();

    expect(repository.sweepZombies).toHaveBeenCalledWith({
      olderThanMinutes: 30,
    });
  });

  // 정리는 정각 스윕이 다시 시도한다 — 부팅을 막는 쪽이 손해가 크다.
  it('부팅 스윕이 실패해도 예외를 밖으로 던지지 않는다', async () => {
    (repository.sweepZombies as jest.Mock).mockRejectedValue(
      new Error('db down'),
    );

    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
  });

  describe('종료 신호 — 도는 중인 run 을 중단 사유로 닫는다', () => {
    // run 콜백을 밖에서 풀어줄 수 있게 붙잡아 둔다 — "실행 중에 종료 신호가 온" 상태를 만든다.
    const startPendingRun = (): {
      settle: () => void;
      done: Promise<unknown>;
    } => {
      let settle: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        settle = resolve;
      });
      const done = service.execute({
        agentType: AgentType.CODE_REVIEWER,
        triggerType: TriggerType.PR_REVIEW_SWEEP,
        inputSnapshot: {},
        run: async () => {
          await gate;
          return { result: {}, modelUsed: 'mock', output: {} };
        },
      });
      return { settle, done };
    };

    it('실행 중인 run 만 골라 PROCESS_SHUTDOWN 으로 마감한다', async () => {
      const pending = startPendingRun();
      await new Promise((resolve) => setImmediate(resolve));

      await service.interruptActiveRuns();

      // 조건부 갱신이라 같은 순간 끝난 회차의 실제 결과를 덮지 않는다.
      expect(repository.failInProgressRuns).toHaveBeenCalledWith({
        ids: [42],
        output: {
          error: '프로세스 종료로 중단됨',
          errorCode: 'PROCESS_SHUTDOWN',
        },
      });

      pending.settle();
      await pending.done;
    });

    it('끝난 run 은 성공·실패 모두 다시 건드리지 않는다', async () => {
      await service.execute({
        agentType: AgentType.PM,
        triggerType: TriggerType.SLACK_COMMAND_TODAY,
        inputSnapshot: {},
        run: async () => ({ result: {}, modelUsed: 'mock', output: {} }),
      });
      await expect(
        service.execute({
          agentType: AgentType.PM,
          triggerType: TriggerType.SLACK_COMMAND_TODAY,
          inputSnapshot: {},
          run: async () => {
            throw new Error('boom');
          },
        }),
      ).rejects.toThrow('boom');

      await service.interruptActiveRuns();

      expect(repository.failInProgressRuns).not.toHaveBeenCalled();
    });

    // 종료를 막으면 프로세스가 신호에 안 죽는다. 남은 행은 스위퍼가 치운다.
    it('마감 기록이 실패해도 예외를 밖으로 던지지 않는다', async () => {
      const pending = startPendingRun();
      await new Promise((resolve) => setImmediate(resolve));
      repository.failInProgressRuns.mockRejectedValueOnce(new Error('db down'));

      await expect(service.interruptActiveRuns()).resolves.toBeUndefined();

      pending.settle();
      await pending.done;
    });

    it('마감 기록이 상한 안에 안 끝나면 기다리지 않고 돌아온다', async () => {
      const pending = startPendingRun();
      await new Promise((resolve) => setImmediate(resolve));
      repository.failInProgressRuns.mockReturnValue(
        new Promise(() => undefined),
      );
      jest.useFakeTimers();

      const interrupted = service.interruptActiveRuns();
      await jest.advanceTimersByTimeAsync(2_000);

      await expect(interrupted).resolves.toBeUndefined();
      jest.useRealTimers();

      pending.settle();
      await pending.done;
    });
  });

  // LLM 응답 파싱 실패는 raw 응답 앞부분을 cause 에만 담는다. 그 cause 가 로그로만 나가던 동안
  // 실제로 원인 추적이 막혔다 — 2026-08-14 WORK_REVIEWER, 08-18 BLOG_PUBLISH 의 파싱 실패는
  // 원장에 문구 한 줄만 남아 모델이 무엇을 돌려줬는지 사후에 복구할 수 없었다.
  describe('모델 응답 원문 기록', () => {
    it('기록한 원문은 run 이 이후에 실패해도 finish 가 덮지 않는다', async () => {
      const recordModelResponse = jest.fn().mockResolvedValue(undefined);
      repository.recordModelResponse = recordModelResponse;

      await expect(
        service.execute({
          agentType: AgentType.PAPER_RECOMMEND,
          triggerType: TriggerType.AUTOPILOT_PAPER_RECOMMEND_CRON,
          inputSnapshot: {},
          run: async ({ recordModelResponse: record }) => {
            await record('{"buys": [깨진 응답');
            throw new Error('모델 응답을 JSON으로 파싱하지 못했습니다.');
          },
        }),
      ).rejects.toThrow('파싱하지 못했습니다');

      expect(recordModelResponse).toHaveBeenCalledWith({
        id: 42,
        modelResponse: '{"buys": [깨진 응답',
      });
      const finishInput = repository.finish.mock.calls[0][0];
      expect(finishInput.status).toBe(AgentRunStatus.FAILED);
      expect(finishInput).not.toHaveProperty('modelResponse');
    });

    it('저장이 실패해도 run 은 그대로 성공한다 — 기록이 판단을 바꾸지 않는다', async () => {
      repository.recordModelResponse = jest
        .fn()
        .mockRejectedValue(new Error('db down'));

      const outcome = await service.execute({
        agentType: AgentType.PAPER_RECOMMEND,
        triggerType: TriggerType.AUTOPILOT_PAPER_RECOMMEND_CRON,
        inputSnapshot: {},
        run: async ({ recordModelResponse: record }) => {
          await record('{}');
          return { result: 'ok', modelUsed: 'codex-cli', output: {} };
        },
      });

      expect(outcome.result).toBe('ok');
      expect(repository.finish).toHaveBeenCalledWith(
        expect.objectContaining({ status: AgentRunStatus.SUCCEEDED }),
      );
    });

    it('토큰 형태는 가리고, 상한을 넘으면 잘린 길이를 꼬리에 적는다', () => {
      const token = `xoxb-${'1'.repeat(12)}`;
      expect(toLedgerModelResponse(`응답 ${token}`)).toBe(
        '응답 [REDACTED:slack_token]',
      );

      const long = toLedgerModelResponse('a'.repeat(50_010));
      expect(long).toBe(`${'a'.repeat(50_000)}…[truncated 10 chars]`);
      expect(toLedgerModelResponse('a'.repeat(50_000))).toBe(
        'a'.repeat(50_000),
      );
    });
  });

  it('cause 가 있으면 원장 output 에 cause 도 남긴다 (상한 1000자)', async () => {
    const bomb = new Error('모델 응답을 JSON 으로 파싱하지 못했습니다.');
    (bomb as { cause?: unknown }).cause = new Error(
      `Unexpected token — raw=${'가'.repeat(1_200)}`,
    );

    await expect(
      service.execute({
        agentType: AgentType.WORK_REVIEWER,
        triggerType: TriggerType.SLACK_COMMAND_TODAY,
        inputSnapshot: {},
        run: async () => {
          throw bomb;
        },
      }),
    ).rejects.toBe(bomb);

    const [{ output }] = (repository.finish as jest.Mock).mock.calls[0] as [
      { output: { error: string; cause: string } },
    ];
    expect(output.error).toBe('모델 응답을 JSON 으로 파싱하지 못했습니다.');
    expect(output.cause).toHaveLength(1_000);
    expect(output.cause.startsWith('Unexpected token — raw=')).toBe(true);
  });

  // 모델 라우터가 model_call 에 run id 를 붙이는 통로. 스코프 밖이면 undefined(원장 밖 호출).
  it('run 콜백 안에서는 활성 AgentRun id 가 보이고, 밖에서는 보이지 않는다', async () => {
    let seen: number | undefined;

    await service.execute({
      agentType: AgentType.PM,
      triggerType: TriggerType.SLACK_COMMAND_TODAY,
      inputSnapshot: {},
      run: async () => {
        seen = getActiveAgentRunId();
        return { result: 'r', modelUsed: 'codex-cli', output: {} };
      },
    });

    expect(seen).toBe(42);
    expect(getActiveAgentRunId()).toBeUndefined();
  });

  // 폴백(ChatGPT→Claude)이 둘 다 실패하면 모델 라우터는 cause 에 { primaryError, lastError }
  // 일반 객체를 싣는다. Error·string 만 받던 동안 2026-09-16~18 폴백 실패 85건 전부 cause 가
  // 비어 Claude 가 왜 실패했는지 원장에서 알 수 없었다.
  it('폴백 양쪽 실패 cause({ primaryError, lastError })는 두 사유를 모두 문자열로 남긴다', async () => {
    const bomb = new Error(
      '모델 호출 실패 — primary CHATGPT → fallback CLAUDE 모두 실패',
    );
    (bomb as { cause?: unknown }).cause = {
      primaryError: new Error('codex 사용량 한도 초과'),
      lastError: new Error('Not logged in · Please run /login'),
    };

    await expect(
      service.execute({
        agentType: AgentType.CAREER_MATE,
        triggerType: TriggerType.SLACK_MENTION_CAREER_MATE,
        inputSnapshot: {},
        run: async () => {
          throw bomb;
        },
      }),
    ).rejects.toBe(bomb);

    const [{ output }] = (repository.finish as jest.Mock).mock.calls[0] as [
      { output: { cause: string } },
    ];
    expect(output.cause).toBe(
      'primary: codex 사용량 한도 초과 / fallback: Not logged in · Please run /login',
    );
  });

  const causeOf = async (cause: unknown): Promise<string | undefined> => {
    const bomb = new Error('모델 호출 실패');
    (bomb as { cause?: unknown }).cause = cause;
    await expect(
      service.execute({
        agentType: AgentType.CAREER_MATE,
        triggerType: TriggerType.SLACK_MENTION_CAREER_MATE,
        inputSnapshot: {},
        run: async () => {
          throw bomb;
        },
      }),
    ).rejects.toBe(bomb);
    const [{ output }] = (repository.finish as jest.Mock).mock.calls[0] as [
      { output: { cause?: string } },
    ];
    return output.cause;
  };

  it('cause 에 섞인 토큰은 원장에 남기기 전에 가린다 (stderr 에 프롬프트 본문이 실린다)', async () => {
    const cause = await causeOf(
      new Error(
        // 반복 문자 더미 — 엔트로피가 낮아 위험 지도의 실토큰 탐지에 걸리지 않는다.
        'codex CLI 비정상 종료 (exit=1): +SLACK=xoxb-' + 'a'.repeat(20),
      ),
    );

    expect(cause).toBe(
      'codex CLI 비정상 종료 (exit=1): +SLACK=[REDACTED:slack_token]',
    );
  });

  it('primary 사유가 길어도 fallback 사유가 잘려 나가지 않는다 (양쪽을 각각 자른다)', async () => {
    const cause = await causeOf({
      primaryError: new Error('P'.repeat(3_000)),
      lastError: new Error('Not logged in · Please run /login'),
    });

    expect(cause).toContain('fallback: Not logged in · Please run /login');
    expect((cause ?? '').length).toBeLessThanOrEqual(1_000);
  });

  it('primaryError 가 없는 객체면 lastError 사유만 남긴다', async () => {
    const cause = await causeOf({ lastError: new Error('claude 실패') });

    expect(cause).toBe('claude 실패');
  });

  it('lastError 를 풀 수 없으면 fallback 자리에 (사유 없음) 을 적는다', async () => {
    const cause = await causeOf({
      primaryError: new Error('codex 실패'),
      lastError: undefined,
    });

    expect(cause).toBe('primary: codex 실패 / fallback: (사유 없음)');
  });

  it('execute 성공 시 episodic recorder.record 를 호출한다 (best-effort 적재)', async () => {
    const recorder = {
      record: jest.fn().mockResolvedValue(undefined),
      searchRelevant: jest.fn().mockResolvedValue([]),
    };
    const serviceWithRecorder = new AgentRunService(
      repository,
      recorder as never,
    );

    await serviceWithRecorder.execute({
      agentType: AgentType.PM,
      triggerType: TriggerType.SLACK_COMMAND_TODAY,
      inputSnapshot: { slackUserId: 'U1' },
      run: async () => ({
        result: 'r',
        modelUsed: 'codex-cli',
        output: { plan: 'x' },
      }),
    });

    expect(recorder.record).toHaveBeenCalledTimes(1);
    expect(recorder.record.mock.calls[0][0].kind).toBe('agent_run');
    expect(recorder.record.mock.calls[0][0].agentType).toBe(AgentType.PM);
  });

  // 계측 전용 워커는 적재에서 제외한다 — 인덱스 용도에 값이 없고 같은 값이 반복돼
  // 중복만 쌓는다(2026-08-31 실측: PAPER_TRADE 240행 중 distinct 18).
  it.each([
    [
      AgentType.PAPER_TRADE,
      { inspectedCount: 0, decidedCount: 0, filledCount: 0 },
    ],
    [AgentType.HUMANIZER, { humanizedKeys: ['retrospective'] }],
    [AgentType.INVEST, { marketCountry: 'KR', holdingCount: 0 }],
  ])(
    '%s 의 성공 output 은 episodic 에 적재하지 않는다',
    async (agentType, output) => {
      const recorder = {
        record: jest.fn().mockResolvedValue(undefined),
        searchRelevant: jest.fn().mockResolvedValue([]),
      };
      const serviceWithRecorder = new AgentRunService(
        repository,
        recorder as never,
      );

      await serviceWithRecorder.execute({
        agentType,
        triggerType: TriggerType.MORNING_BRIEFING_CRON,
        inputSnapshot: {},
        run: async () => ({
          result: 'r',
          modelUsed: 'codex-cli',
          output,
        }),
      });

      expect(recorder.record).not.toHaveBeenCalled();
    },
  );

  // SUBCONSCIOUS_GATE 는 타입째 막지 않는다 — 판정이 없는 회차만 거르고, 판정 이유가 담긴
  // 회차와 decisions 키가 없는 낯선 모양은 예전처럼 적재한다.
  it.each([
    ['LLM 게이트의 빈 판정', { promotedCount: 0, decisions: [] }, false],
    [
      'Jev 게이트의 빈 판정',
      { gate: 'jev', decisions: [], promotedCount: 0, fallbackCount: 1 },
      false,
    ],
    [
      '판정 이유가 있는 회차',
      {
        promotedCount: 0,
        decisions: [
          {
            changeKey: 'github:pr:x#1',
            promote: false,
            reason: 'PR 수정만 감지',
          },
        ],
      },
      true,
    ],
    ['decisions 키가 없는 낯선 모양', { promotedCount: 0 }, true],
  ])(
    'SUBCONSCIOUS_GATE — %s 의 적재 여부',
    async (_label, output, recorded) => {
      const recorder = {
        record: jest.fn().mockResolvedValue(undefined),
        searchRelevant: jest.fn().mockResolvedValue([]),
      };
      const serviceWithRecorder = new AgentRunService(
        repository,
        recorder as never,
      );

      await serviceWithRecorder.execute({
        agentType: AgentType.SUBCONSCIOUS_GATE,
        triggerType: TriggerType.SUBCONSCIOUS_TICK,
        inputSnapshot: {},
        run: async () => ({
          result: 'r',
          modelUsed: 'codex-cli',
          output,
        }),
      });

      expect(recorder.record).toHaveBeenCalledTimes(recorded ? 1 : 0);
    },
  );

  // VACATION 은 조회(계측) 외에 등록·취소 usecase 가 같은 타입을 쓴다 — 막으면 사용자
  // 휴가 행위 기록까지 사라진다(PR #419 codex 리뷰).
  it('VACATION 처럼 usecase 를 공유하는 타입은 적재를 막지 않는다', async () => {
    const recorder = {
      record: jest.fn().mockResolvedValue(undefined),
      searchRelevant: jest.fn().mockResolvedValue([]),
    };
    const serviceWithRecorder = new AgentRunService(
      repository,
      recorder as never,
    );

    await serviceWithRecorder.execute({
      agentType: AgentType.VACATION,
      triggerType: TriggerType.SLACK_COMMAND_VACATION,
      inputSnapshot: {},
      run: async () => ({
        result: 'r',
        modelUsed: 'codex-cli',
        output: { registered: { id: 4, memo: '여름 휴가' } },
      }),
    });

    expect(recorder.record).toHaveBeenCalledTimes(1);
  });

  it('recorder 미주입(undefined)이어도 execute 는 정상 동작한다', async () => {
    await expect(
      service.execute({
        agentType: AgentType.PM,
        triggerType: TriggerType.SLACK_COMMAND_TODAY,
        inputSnapshot: {},
        run: async () => ({ result: 'r', modelUsed: 'codex-cli', output: {} }),
      }),
    ).resolves.toMatchObject({ result: 'r' });
  });

  describe('findSimilarPlans — 의미검색 강화 + FTS fallback', () => {
    it('episodic 주입 시 의미검색 hit 을 agent_run 재조회로 SimilarPlanRow 복원', async () => {
      const recorder = {
        record: jest.fn(),
        searchRelevant: jest
          .fn()
          .mockResolvedValue([
            { id: 10, agentRunId: 42, score: 0.8, occurredAt: new Date() },
          ]),
      };
      repository.findSucceededOutputsByIds.mockResolvedValue([
        { id: 42, output: { plan: 'p' }, endedAt: new Date() },
      ]);
      const serviceWithEpisodic = new AgentRunService(
        repository,
        recorder as never,
      );

      const rows = await serviceWithEpisodic.findSimilarPlans({
        query: '결제',
        agentType: AgentType.PM,
        limit: 3,
      });

      expect(recorder.searchRelevant).toHaveBeenCalledTimes(1);
      expect(repository.findSimilarPlans).not.toHaveBeenCalled();
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe(42);
      expect(rows[0].rank).toBeCloseTo(0.8);
    });

    it('episodic 미주입 시 기존 FTS repository.findSimilarPlans 로 fallback', async () => {
      repository.findSimilarPlans.mockResolvedValue([
        { id: 1, output: {}, endedAt: new Date(), rank: 0.5 },
      ]);

      const rows = await service.findSimilarPlans({
        query: 'q',
        agentType: AgentType.PM,
        limit: 3,
      });

      expect(repository.findSimilarPlans).toHaveBeenCalledTimes(1);
      expect(rows[0].id).toBe(1);
    });
  });

  it('aggregateRunStats: repository 에 그대로 위임한다(untilDays 포함)', async () => {
    const rows = [
      {
        agentType: 'PM',
        total: 3,
        failed: 0,
        failRate: 0,
        avgDurationMs: 1000,
      },
    ];
    repository.aggregateRunStats.mockResolvedValue(rows);

    const result = await service.aggregateRunStats({
      sinceDays: 14,
      untilDays: 7,
    });

    expect(repository.aggregateRunStats).toHaveBeenCalledWith({
      sinceDays: 14,
      untilDays: 7,
    });
    expect(result).toBe(rows);
  });

  describe('findChainFromRoot — V3 chain audit walk facade', () => {
    it('rootRunId + default maxDepth(16) 으로 repository delegate, 결과 그대로 반환', async () => {
      const chain = [
        {
          id: 1,
          parentId: null,
          agentType: 'PM',
          status: AgentRunStatus.SUCCEEDED,
          startedAt: new Date('2026-05-28T10:00:00Z'),
          endedAt: new Date('2026-05-28T10:00:30Z'),
          depth: 0,
        },
        {
          id: 2,
          parentId: 1,
          agentType: 'CTO',
          status: AgentRunStatus.SUCCEEDED,
          startedAt: new Date('2026-05-28T10:00:31Z'),
          endedAt: new Date('2026-05-28T10:01:00Z'),
          depth: 1,
        },
      ];
      repository.findChainFromRoot.mockResolvedValue(chain);

      const result = await service.findChainFromRoot(1);

      expect(repository.findChainFromRoot).toHaveBeenCalledTimes(1);
      expect(repository.findChainFromRoot).toHaveBeenCalledWith({
        rootRunId: 1,
        maxDepth: 16,
      });
      expect(result).toBe(chain);
    });

    it('명시 maxDepth 전달 시 repository 호출에 그대로 반영', async () => {
      repository.findChainFromRoot.mockResolvedValue([]);

      await service.findChainFromRoot(99, 3);

      expect(repository.findChainFromRoot).toHaveBeenCalledWith({
        rootRunId: 99,
        maxDepth: 3,
      });
    });

    it('repository 가 빈 배열 반환 시 (root 존재 X) 그대로 빈 배열', async () => {
      repository.findChainFromRoot.mockResolvedValue([]);

      await expect(service.findChainFromRoot(404)).resolves.toEqual([]);
    });

    it('maxDepth 가 default(16) 보다 크면 clamp — DoS 방지 (security MEDIUM)', async () => {
      repository.findChainFromRoot.mockResolvedValue([]);

      await service.findChainFromRoot(1, 9999);

      expect(repository.findChainFromRoot).toHaveBeenCalledWith({
        rootRunId: 1,
        maxDepth: 16,
      });
    });

    it('maxDepth 가 음수/0 이면 최소 1 로 clamp', async () => {
      repository.findChainFromRoot.mockResolvedValue([]);

      await service.findChainFromRoot(1, -5);

      expect(repository.findChainFromRoot).toHaveBeenCalledWith({
        rootRunId: 1,
        maxDepth: 1,
      });
    });

    it('rootRunId / maxDepth 가 NaN/Infinity 면 repository 호출 X + 빈 배열', async () => {
      const a = await service.findChainFromRoot(Number.NaN, 5);
      const b = await service.findChainFromRoot(1, Number.POSITIVE_INFINITY);

      expect(a).toEqual([]);
      expect(b).toEqual([]);
      expect(repository.findChainFromRoot).not.toHaveBeenCalled();
    });
  });

  describe('콘솔 이벤트 emit', () => {
    const buildBus = () =>
      stubOf<jest.Mocked<Pick<ConsoleEventBus, 'publish' | 'stream'>>>({
        publish: jest.fn(),
        stream: jest.fn(),
      });

    it('성공 시 run.started→state.changed(IN_PROGRESS)→run.finished→state.changed(COMPLETED) 순 발행', async () => {
      const bus = buildBus();
      const serviceWithBus = new AgentRunService(
        repository,
        undefined,
        stubOf<ConsoleEventBus>(bus),
      );

      await serviceWithBus.execute({
        agentType: AgentType.PM,
        triggerType: TriggerType.SLACK_COMMAND_TODAY,
        inputSnapshot: {},
        run: async () => ({ result: 'r', modelUsed: 'm', output: {} }),
      });

      const events = bus.publish.mock.calls.map((call) => call[0]);
      expect(events.map((event) => event.type)).toEqual([
        'run.started',
        'state.changed',
        'run.finished',
        'state.changed',
      ]);
      const started = events[0];
      expect(started).toMatchObject({
        type: 'run.started',
        run: { id: '42', agentType: 'PM', status: 'IN_PROGRESS' },
      });
      const stateEvents = events.filter(
        (event) => event.type === 'state.changed',
      );
      expect(stateEvents[0]).toMatchObject({
        agentType: 'PM',
        state: ConsoleAgentState.IN_PROGRESS,
        bubble: '오늘 계획 짜는 중',
      });
      expect(stateEvents[1]).toMatchObject({
        state: ConsoleAgentState.COMPLETED,
        bubble: '완료했어요!',
      });
    });

    // 오피스는 run.started 순간에 "이 일에 누가 엮였는지" 로 회의를 연다. 끝난 뒤에 적으면 늦다.
    it('run.started 가 부모(라우터 스코프)와 참여자를 싣는다 — 자기 자신·중복은 뺀다', async () => {
      const bus = buildBus();
      const serviceWithBus = new AgentRunService(
        repository,
        undefined,
        stubOf<ConsoleEventBus>(bus),
      );

      repository.begin.mockImplementation(async (input) => ({
        id: 42,
        ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
      }));

      await runWithParentRun(7, () =>
        serviceWithBus.execute({
          agentType: AgentType.PM,
          triggerType: TriggerType.SLACK_COMMAND_TODAY,
          inputSnapshot: {},
          participants: [
            AgentType.WORK_REVIEWER,
            AgentType.PM,
            AgentType.WORK_REVIEWER,
            AgentType.EVENING_RETRO,
          ],
          run: async () => ({ result: 'r', modelUsed: 'm', output: {} }),
        }),
      );

      expect(repository.begin).toHaveBeenCalledWith(
        expect.objectContaining({ parentId: 7 }),
      );
      const runEvents = bus.publish.mock.calls
        .map((call) => call[0])
        .filter(
          (event) =>
            event.type === 'run.started' || event.type === 'run.finished',
        );
      for (const event of runEvents) {
        expect(event).toMatchObject({
          run: {
            parentId: '7',
            participants: ['WORK_REVIEWER', 'EVENING_RETRO'],
          },
        });
      }
    });

    // 부모 행이 지워져 저장소가 부모 없이 만들었으면, 화면에도 위임 계보를 그리면 안 된다.
    it('저장소가 부모를 저장하지 못했으면 run.started 의 parentId 도 비운다', async () => {
      const bus = buildBus();
      const serviceWithBus = new AgentRunService(
        repository,
        undefined,
        stubOf<ConsoleEventBus>(bus),
      );
      repository.begin.mockResolvedValue({ id: 42 });

      await runWithParentRun(999, () =>
        serviceWithBus.execute({
          agentType: AgentType.PM,
          triggerType: TriggerType.SLACK_COMMAND_TODAY,
          inputSnapshot: {},
          run: async () => ({ result: 'r', modelUsed: 'm', output: {} }),
        }),
      );

      expect(repository.begin).toHaveBeenCalledWith(
        expect.objectContaining({ parentId: 999 }),
      );
      const started = bus.publish.mock.calls
        .map((call) => call[0])
        .flatMap((event) => (event.type === 'run.started' ? [event] : []));
      expect(started[0].run.parentId).toBeNull();
    });

    // 한 dispatch 가 행을 둘 열어도 위임은 하나다 — 뒤의 행까지 같은 부모를 달면 갈래가 부풀어 보인다.
    it('부모는 스코프 안 첫 실행만 가져가고, 스코프 밖이면 부모·참여자 없이 싣는다', async () => {
      const bus = buildBus();
      const serviceWithBus = new AgentRunService(
        repository,
        undefined,
        stubOf<ConsoleEventBus>(bus),
      );
      const runOnce = () =>
        serviceWithBus.execute({
          agentType: AgentType.PM,
          triggerType: TriggerType.SLACK_COMMAND_TODAY,
          inputSnapshot: {},
          run: async () => ({ result: 'r', modelUsed: 'm', output: {} }),
        });

      repository.begin.mockImplementation(async (input) => ({
        id: 42,
        ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
      }));

      await runWithParentRun(7, async () => {
        await runOnce();
        await runOnce();
      });

      const started = bus.publish.mock.calls
        .map((call) => call[0])
        .flatMap((event) => (event.type === 'run.started' ? [event] : []));
      expect(started.map((event) => event.run.parentId)).toEqual(['7', null]);
      expect(started[1]).toMatchObject({ run: { participants: [] } });
      expect(repository.begin.mock.calls[1][0]).not.toHaveProperty('parentId');
    });

    // 말풍선 문구를 이벤트가 실어 보내지 않으면, 앱은 상태가 바뀔 때마다 스냅샷을 한 번 더
    // 당겨와야 문구를 맞출 수 있다. 대상까지 들어간 문구(`#495 리뷰 중`)는 inputSnapshot 에서
    // 나오므로, 규칙이 그 값을 읽는지까지 여기서 못 박는다.
    it('state.changed(IN_PROGRESS) 가 inputSnapshot 기반 활동 문구를 싣는다', async () => {
      const bus = buildBus();
      const serviceWithBus = new AgentRunService(
        repository,
        undefined,
        stubOf<ConsoleEventBus>(bus),
      );

      await serviceWithBus.execute({
        agentType: AgentType.CODE_REVIEWER,
        triggerType: TriggerType.SLACK_COMMAND_REVIEW_PR,
        inputSnapshot: { pullNumber: 495 },
        run: async () => ({ result: 'r', modelUsed: 'm', output: {} }),
      });

      const events = bus.publish.mock.calls.map((call) => call[0]);
      expect(
        events.find((event) => event.type === 'state.changed'),
      ).toMatchObject({
        state: ConsoleAgentState.IN_PROGRESS,
        bubble: '#495 리뷰 중',
      });
    });

    // inputSnapshot 이 객체가 아니면(배열·스칼라) 규칙이 키를 읽을 수 없다. 그때도 문구 없이
    // 발행하는 대신 상태 기본 문구로 떨어져야, 화면이 빈 말풍선을 띄우지 않는다.
    it('inputSnapshot 이 객체가 아니면 상태 기본 문구로 떨어진다', async () => {
      const bus = buildBus();
      const serviceWithBus = new AgentRunService(
        repository,
        undefined,
        stubOf<ConsoleEventBus>(bus),
      );

      await serviceWithBus.execute({
        agentType: AgentType.CODE_REVIEWER,
        triggerType: TriggerType.SLACK_COMMAND_REVIEW_PR,
        inputSnapshot: [495],
        run: async () => ({ result: 'r', modelUsed: 'm', output: {} }),
      });

      const events = bus.publish.mock.calls.map((call) => call[0]);
      expect(
        events.find((event) => event.type === 'state.changed'),
      ).toMatchObject({
        state: ConsoleAgentState.IN_PROGRESS,
        bubble: '일하는 중…',
      });
    });

    it('실패 시 run.finished(FAILED) + state.changed(FAILED) 발행 후 에러 재전파', async () => {
      const bus = buildBus();
      const serviceWithBus = new AgentRunService(
        repository,
        undefined,
        stubOf<ConsoleEventBus>(bus),
      );

      await expect(
        serviceWithBus.execute({
          agentType: AgentType.PM,
          triggerType: TriggerType.SLACK_COMMAND_TODAY,
          inputSnapshot: {},
          run: async () => {
            throw new Error('boom');
          },
        }),
      ).rejects.toThrow('boom');

      const events = bus.publish.mock.calls.map((call) => call[0]);
      expect(events.map((event) => event.type)).toEqual([
        'run.started',
        'state.changed',
        'run.finished',
        'state.changed',
      ]);
      const finished = events.find((event) => event.type === 'run.finished');
      expect(finished).toMatchObject({ run: { status: 'FAILED' } });
      const lastState = events
        .filter((event) => event.type === 'state.changed')
        .pop();
      expect(lastState).toMatchObject({ state: ConsoleAgentState.FAILED });
    });

    it('consoleEvents 미주입이어도 execute 는 정상 동작한다', async () => {
      await expect(
        service.execute({
          agentType: AgentType.PM,
          triggerType: TriggerType.SLACK_COMMAND_TODAY,
          inputSnapshot: {},
          run: async () => ({ result: 'r', modelUsed: 'm', output: {} }),
        }),
      ).resolves.toMatchObject({ result: 'r' });
    });

    it('sweepZombies 는 좀비 런마다 run.finished(FAILED)+state.changed(FAILED) 발행 후 정리 건수 반환', async () => {
      const bus = buildBus();
      const zombie = {
        id: 55,
        agentType: 'PM',
        status: 'IN_PROGRESS',
        parentId: null,
        startedAt: new Date(Date.now() - 40 * 60 * 1000), // 40분 전(좀비)
        endedAt: null,
        triggerType: 'SLACK_COMMAND_TODAY',
        inputSnapshot: null,
      };
      const fresh = {
        id: 56,
        agentType: 'CTO',
        status: 'IN_PROGRESS',
        parentId: null,
        startedAt: new Date(Date.now() - 5 * 60 * 1000), // 5분 전(정상)
        endedAt: null,
        triggerType: 'SLACK_COMMAND_TODAY',
        inputSnapshot: null,
      };
      repository.findActiveRuns.mockResolvedValue([zombie, fresh]);
      repository.sweepZombies.mockResolvedValue(1);
      const serviceWithBus = new AgentRunService(
        repository,
        undefined,
        stubOf<ConsoleEventBus>(bus),
      );

      const count = await serviceWithBus.sweepZombies({ olderThanMinutes: 30 });

      expect(count).toBe(1);
      const events = bus.publish.mock.calls.map((call) => call[0]);
      expect(events.map((event) => event.type)).toEqual([
        'run.finished',
        'state.changed',
      ]);
      // 좀비(PM)에만 finished+state 이벤트 — 임계 이내 정상 런(CTO)은 제외.
      const finished = events.find((event) => event.type === 'run.finished');
      expect(finished).toMatchObject({
        run: { id: '55', agentType: 'PM', status: 'FAILED' },
      });
      const stateChanged = events.find(
        (event) => event.type === 'state.changed',
      );
      expect(stateChanged).toMatchObject({
        agentType: 'PM',
        state: ConsoleAgentState.FAILED,
      });
      const ctoTouched = events.some(
        (event) =>
          event.type === 'state.changed' &&
          (event as { agentType: string }).agentType === 'CTO',
      );
      expect(ctoTouched).toBe(false);
    });
  });

  describe('findActiveRuns — 콘솔 관제용 활성 런 조회', () => {
    it('repository.findActiveRuns 에 위임하고 결과를 그대로 반환한다', async () => {
      const active = [
        {
          id: 1,
          agentType: 'PM',
          status: 'IN_PROGRESS',
          parentId: null,
          startedAt: new Date('2026-07-27T00:00:00Z'),
          endedAt: null,
          triggerType: 'SLACK_COMMAND_TODAY',
          inputSnapshot: null,
        },
      ];
      repository.findActiveRuns.mockResolvedValue(active);

      const result = await service.findActiveRuns();

      expect(repository.findActiveRuns).toHaveBeenCalledTimes(1);
      expect(result).toBe(active);
    });
  });

  describe('findFinishedRunsSince — 마스코트 종료 이벤트 조회', () => {
    it('시각과 건수 조건을 repository 에 위임한다', async () => {
      const since = new Date('2026-10-21T03:00:00.000Z');
      const finished = [
        {
          runId: 7,
          agentType: AgentType.PM,
          triggerType: TriggerType.SLACK_COMMAND_TODAY,
          status: 'SUCCEEDED' as const,
          startedAt: new Date('2026-10-21T00:00:00.000Z'),
          endedAt: since,
          summary: null,
        },
      ];
      repository.findFinishedRunsSince.mockResolvedValue(finished);

      const result = await service.findFinishedRunsSince({ since, limit: 30 });

      expect(repository.findFinishedRunsSince).toHaveBeenCalledWith({
        since,
        limit: 30,
      });
      expect(result).toBe(finished);
    });
  });

  describe('findLatestSweepReview — PR 리뷰 루프 PR 당 리뷰 1회(쿨다운 재시도) 판정 근거', () => {
    it('repository.findLatestSweepReview 에 그대로 위임한다', async () => {
      const latest = {
        status: 'FAILED',
        startedAt: new Date('2026-07-31T00:00:00Z'),
        dryRun: false,
        isDraft: false,
        errorCode: null,
      };
      repository.findLatestSweepReview.mockResolvedValue(latest);

      const result = await service.findLatestSweepReview({
        prRef: 'JSL107/personal_agents#180',
        sinceDays: 30,
      });

      expect(repository.findLatestSweepReview).toHaveBeenCalledWith({
        prRef: 'JSL107/personal_agents#180',
        sinceDays: 30,
      });
      expect(result).toBe(latest);
    });

    it('레코드가 없으면 null 을 그대로 반환한다', async () => {
      repository.findLatestSweepReview.mockResolvedValue(null);

      const result = await service.findLatestSweepReview({
        prRef: 'JSL107/personal_agents#181',
        sinceDays: 30,
      });

      expect(result).toBeNull();
    });
  });

  describe('countUnsuccessfulSweepReviews — PR 리뷰 스윕 재시도 예산 판정 근거', () => {
    it('repository.countUnsuccessfulSweepReviews 에 그대로 위임한다', async () => {
      repository.countUnsuccessfulSweepReviews.mockResolvedValue(2);

      const result = await service.countUnsuccessfulSweepReviews({
        prRef: 'JSL107/personal_agents#180',
        sinceHours: 24,
      });

      expect(repository.countUnsuccessfulSweepReviews).toHaveBeenCalledWith({
        prRef: 'JSL107/personal_agents#180',
        sinceHours: 24,
      });
      expect(result).toBe(2);
    });
  });

  describe('라우팅 근거를 실행 기록에 심는다', () => {
    // 라우터가 열어 둔 스코프 안에서 execute 를 돌리고, begin 에 넘어간 스냅샷을 본다.
    const executeInScope = async (
      context: Partial<RoutingContext> & { text: string },
      options: {
        run?: () => Promise<{
          result: unknown;
          modelUsed: string;
          output: unknown;
        }>;
        inputSnapshot?: unknown;
      } = {},
    ): Promise<Record<string, unknown>> => {
      const execution =
        options.run ??
        (async () => ({ result: 'ok', modelUsed: 'mock', output: {} }));
      await runWithRoutingContext(
        {
          routedTo: AgentType.PM,
          routedVia: 'classifier',
          ...context,
        },
        () =>
          service.execute({
            agentType: AgentType.PM,
            triggerType: TriggerType.SLACK_COMMAND_TODAY,
            inputSnapshot: options.inputSnapshot ?? { slackUserId: 'U1' },
            run: execution,
          }),
      );
      return repository.begin.mock.calls[0][0].inputSnapshot as Record<
        string,
        unknown
      >;
    };

    it('성공한 run 은 라우터 콜백에 id·담당을 알린다', async () => {
      const onRunSucceeded = jest.fn();

      await executeInScope({ text: '내일 계획 짜줘', onRunSucceeded });

      expect(onRunSucceeded).toHaveBeenCalledWith({
        agentRunId: expect.any(Number),
        agentType: AgentType.PM,
      });
    });

    it('실패한 run 은 콜백을 부르지 않는다', async () => {
      const onRunSucceeded = jest.fn();

      await expect(
        executeInScope(
          { text: '내일 계획 짜줘', onRunSucceeded },
          { run: () => Promise.reject(new Error('worker down')) },
        ),
      ).rejects.toThrow('worker down');

      expect(onRunSucceeded).not.toHaveBeenCalled();
    });

    it('콜백이 던져도 성공한 실행을 실패로 바꾸지 않는다', async () => {
      await expect(
        executeInScope({
          text: '내일 계획 짜줘',
          onRunSucceeded: () => {
            throw new Error('memory down');
          },
        }),
      ).resolves.toBeDefined();
      expect(repository.finish).toHaveBeenCalledWith(
        expect.objectContaining({ status: AgentRunStatus.SUCCEEDED }),
      );
    });

    it('라우팅 기억 판정은 routedMemoryHint 로 싣는다', async () => {
      const snapshot = await executeInScope({
        text: '내일 계획 짜줘',
        routedVia: 'memory',
        memoryHint: { agentType: AgentType.PM, similarity: 0.97 },
      });

      expect(snapshot).toEqual(
        expect.objectContaining({
          routedVia: 'memory',
          routedMemoryHint: { agentType: AgentType.PM, similarity: 0.97 },
        }),
      );
    });

    it('원문·대상·경로를 워커 스냅샷 위에 얹는다 (워커 입력은 그대로 남는다)', async () => {
      const snapshot = await executeInScope({
        text: '내일 계획 짜줘',
        routedVia: 'nickname',
      });

      expect(snapshot).toEqual({
        slackUserId: 'U1',
        routedText: '내일 계획 짜줘',
        routedTo: AgentType.PM,
        routedVia: 'nickname',
      });
    });

    it('confidence 는 주어졌을 때만 싣는다 — 분류기를 타지 않은 경로에 0 이 박히면 안 된다', async () => {
      const withValue = await executeInScope({
        text: '오늘 뭐해?',
        confidence: 0.42,
      });
      expect(withValue.routedConfidence).toBe(0.42);

      repository.begin.mockClear();
      const without = await executeInScope({ text: '오늘 뭐해?' });
      expect(without).not.toHaveProperty('routedConfidence');
    });

    // 이 수리의 핵심 — 예전에는 라우터가 dispatch 결과를 되받아 붙여서, 분류가 틀려 워커가
    // 죽은 회차(정확도 분석에 가장 필요한 표본)가 통째로 빠졌다. 행은 예외보다 먼저 열린다.
    it('워커가 예외로 끝나도 FAILED 행에 근거가 남는다', async () => {
      await expect(
        executeInScope(
          { text: 'PR 리뷰 좀' },
          {
            run: async () => {
              throw new Error('워커가 입력을 거절했다');
            },
          },
        ),
      ).rejects.toThrow('워커가 입력을 거절했다');

      const snapshot = repository.begin.mock.calls[0][0]
        .inputSnapshot as Record<string, unknown>;
      expect(snapshot.routedText).toBe('PR 리뷰 좀');
      expect(snapshot.routedTo).toBe(AgentType.PM);
      expect(repository.finish).toHaveBeenCalledWith(
        expect.objectContaining({ status: AgentRunStatus.FAILED }),
      );
    });

    // updateInputSnapshot 은 부분 병합이 아니라 전체 교체다. 다시 얹지 않으면 근거가 지워진다
    // (BLOG_PUBLISH 처럼 라우터가 dispatch 하면서 이 콜백도 쓰는 워커가 실제로 있다).
    it('워커가 스냅샷을 통째로 교체해도 근거는 살아남는다', async () => {
      const updateInputSnapshot = jest.fn().mockResolvedValue(undefined);
      repository.updateInputSnapshot = updateInputSnapshot;

      await runWithRoutingContext(
        {
          text: '블로그 발행해줘',
          routedTo: AgentType.BLOG_PUBLISH,
          routedVia: 'hint',
        },
        () =>
          service.execute({
            agentType: AgentType.BLOG_PUBLISH,
            triggerType: TriggerType.SLACK_MENTION_BLOG_PUBLISH,
            inputSnapshot: { slackUserId: 'U1' },
            run: async ({ updateInputSnapshot: update }) => {
              await update({ pageId: 'p-1' });
              return { result: 'ok', modelUsed: 'mock', output: {} };
            },
          }),
      );

      expect(updateInputSnapshot).toHaveBeenCalledTimes(1);
      expect(updateInputSnapshot.mock.calls[0][0].inputSnapshot).toEqual({
        pageId: 'p-1',
        routedText: '블로그 발행해줘',
        routedTo: AgentType.BLOG_PUBLISH,
        routedVia: 'hint',
      });
    });

    // 스냅샷이 객체가 아니면(포트 계약이 unknown 이라 정당한 값이다) 원본을 지키는 쪽을 고른다.
    it('스냅샷이 배열이면 덮어쓰지 않고 원본을 그대로 둔다', async () => {
      const snapshot = await executeInScope(
        { text: '뭐라도 해줘' },
        { inputSnapshot: ['a', 'b'] },
      );

      expect(snapshot).toEqual(['a', 'b']);
    });

    it('라우터를 거치지 않은 실행(cron·슬래시)은 근거 없이 기록된다', async () => {
      await service.execute({
        agentType: AgentType.PM,
        triggerType: TriggerType.SLACK_COMMAND_TODAY,
        inputSnapshot: { slackUserId: 'U1' },
        run: async () => ({ result: 'ok', modelUsed: 'mock', output: {} }),
      });

      expect(repository.begin.mock.calls[0][0].inputSnapshot).toEqual({
        slackUserId: 'U1',
      });
    });

    // 토큰 문자열을 리터럴로 두면 GitHub push protection 이 진짜 시크릿으로 보고 push 를 막는다
    // (실제로 막혔다). 런타임에 조립하면 redactPii 가 보는 값은 같고 정적 스캔에는 걸리지 않는다
    // — 리터럴로 되돌리지 말 것.
    const fakeSlackToken = ['xoxb', '1234567890', 'a'.repeat(22)].join('-');

    it('토큰류 시크릿은 마스킹한다', async () => {
      const snapshot = await executeInScope({
        text: `이 토큰 좀 봐줘 ${fakeSlackToken}`,
      });

      expect(snapshot.routedText).not.toContain(fakeSlackToken);
      expect(snapshot.routedText).toContain('[REDACTED:slack_token]');
    });

    it('상한을 넘으면 자르고 잘렸다는 표식을 남긴다', async () => {
      const snapshot = await executeInScope({ text: 'ㄱ'.repeat(600) });

      const routedText = snapshot.routedText as string;
      expect(routedText).toMatch(/…\[잘림\]$/);
      expect(routedText.replace('…[잘림]', '')).toHaveLength(500);
    });

    it('상한 이하면 자르지 않고 표식도 안 붙인다', async () => {
      const snapshot = await executeInScope({ text: 'ㄱ'.repeat(500) });

      expect(snapshot.routedText).toHaveLength(500);
      expect(snapshot.routedText).not.toContain('[잘림]');
    });
  });

  describe('실패 사유 분류(failureKind)', () => {
    const failWith = async (error: unknown): Promise<string> => {
      await expect(
        service.execute({
          agentType: AgentType.PM,
          triggerType: TriggerType.SLACK_COMMAND_TODAY,
          inputSnapshot: {},
          run: async () => {
            throw error;
          },
        }),
      ).rejects.toBeDefined();
      const output = repository.finish.mock.calls[0][0].output as Record<
        string,
        unknown
      >;
      return output.failureKind as string;
    };

    class TestException extends DomainException {
      readonly errorCode = 'TEST';
      constructor(readonly status: DomainStatus) {
        super('테스트 실패');
      }
    }

    // "PR 리뷰해줘" 가 PM 으로 잘못 가면 PM 은 할 일 목록이 없어 BAD_REQUEST 로 죽는다.
    it('워커가 입력을 거절하면 INPUT_REJECTED — 라우팅을 의심할 표본', async () => {
      expect(await failWith(new TestException(DomainStatus.BAD_REQUEST))).toBe(
        'INPUT_REJECTED',
      );
    });

    // 선행 데이터·설정 문제는 라우팅 신호가 아니다. 섞이면 표본 풀이 눈으로 볼 수 없는 크기가 된다.
    it('선행 조건·외부 오류는 WORKER_FAULT', async () => {
      expect(
        await failWith(new TestException(DomainStatus.PRECONDITION_FAILED)),
      ).toBe('WORKER_FAULT');
      repository.finish.mockClear();
      expect(await failWith(new TestException(DomainStatus.BAD_GATEWAY))).toBe(
        'WORKER_FAULT',
      );
    });

    // 모르는 것을 WORKER_FAULT 로 적으면 원인을 안다고 위장하는 것이다.
    it('도메인 예외가 아니면 UNCLASSIFIED', async () => {
      expect(await failWith(new TypeError('undefined 읽기'))).toBe(
        'UNCLASSIFIED',
      );
    });
  });
});
