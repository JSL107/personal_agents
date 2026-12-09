import { Logger } from '@nestjs/common';

import { AgentRunService } from '../../agent-run/application/agent-run.service';
import { claimParentRun } from '../../agent-run/application/parent-run-context';
import {
  claimRoutingContext,
  RoutingContext,
} from '../../agent-run/application/routing-context';
import { TriggerType } from '../../agent-run/domain/agent-run.type';
import { stubOf } from '../../common/testing/stub.helper';
import { AgentType } from '../../model-router/domain/model-router.type';
import { DispatchInput } from '../domain/idaeri-router.port';
import { IntentClassification } from '../domain/intent-classification.type';
import {
  AgentDispatcher,
  DispatchOutcome,
} from '../domain/port/agent-dispatcher.port';
import { RouterErrorCode } from '../domain/router-error-code.enum';
import { IdaeriRouterUsecase } from './idaeri-router.usecase';
import { IntentClassifierUsecase } from './intent-classifier.usecase';

const buildDispatcher = (
  agentType: AgentType,
  outcomeFn: (
    input: DispatchInput,
  ) => Partial<DispatchOutcome> & { agentRunId: number },
): AgentDispatcher => ({
  agentType,
  dispatch: jest.fn(async (input: DispatchInput) => {
    const partial = outcomeFn(input);
    return {
      output: {},
      modelUsed: 'mock-model',
      formattedText: `mock formatted text for ${agentType}`,
      ...partial,
    } as DispatchOutcome;
  }),
});

const buildClassifierMock = (
  classification: IntentClassification,
): jest.Mocked<IntentClassifierUsecase> =>
  stubOf<jest.Mocked<IntentClassifierUsecase>>({
    classify: jest.fn().mockResolvedValue(classification),
    rememberRoutingExample: jest.fn().mockResolvedValue(undefined),
  });

// execute 는 진짜와 같은 모양으로 둔다 — run 콜백을 실제로 돌리고 그 거절을 되던진다.
// jest.fn() 만 두면 라우팅 실패 기록이 "불렸다" 까지만 확인되고, 그 안에서 근거를 집어
// 가는지(스코프가 살아 있는지)는 영영 검증되지 않는다.
const buildAgentRunServiceMock = (): jest.Mocked<AgentRunService> =>
  stubOf<jest.Mocked<AgentRunService>>({
    setParentId: jest.fn().mockResolvedValue(undefined),
    execute: jest.fn(
      async ({
        run,
      }: {
        run: (context: { agentRunId: number }) => unknown;
      }) => {
        await run({ agentRunId: 999 });
        return { result: undefined, modelUsed: 'mock', agentRunId: 999 };
      },
    ),
  });

const buildUsecase = (
  dispatchers: AgentDispatcher[] = [],
  classifier: jest.Mocked<IntentClassifierUsecase> = buildClassifierMock({
    agentType: 'UNKNOWN',
    confidence: 0,
    reason: 'default mock',
  }),
  agentRunService: jest.Mocked<AgentRunService> = buildAgentRunServiceMock(),
): {
  usecase: IdaeriRouterUsecase;
  classifier: jest.Mocked<IntentClassifierUsecase>;
  agentRunService: jest.Mocked<AgentRunService>;
} => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  return {
    usecase: new IdaeriRouterUsecase(dispatchers, classifier, agentRunService),
    classifier,
    agentRunService,
  };
};

describe('IdaeriRouterUsecase', () => {
  it('dispatchers 가 array 가 아니면 constructor 가 DISPATCHER_REGISTRY_INVALID throw — NestJS multi-provider 회귀 안전망', () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const notArray = stubOf<AgentDispatcher[]>({
      agentType: AgentType.PM,
    });
    const classifier = buildClassifierMock({
      agentType: 'UNKNOWN',
      confidence: 0,
      reason: 'noop',
    });
    const agentRunService = buildAgentRunServiceMock();

    expect(
      () => new IdaeriRouterUsecase(notArray, classifier, agentRunService),
    ).toThrow(
      expect.objectContaining({
        routerErrorCode: RouterErrorCode.DISPATCHER_REGISTRY_INVALID,
      }),
    );
  });

  it('agentTypeHint 도 text 도 없으면 INTENT_HINT_REQUIRED throw', async () => {
    const { usecase, classifier } = buildUsecase();

    await expect(
      usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
      }),
    ).rejects.toMatchObject({
      routerErrorCode: RouterErrorCode.INTENT_HINT_REQUIRED,
    });
    expect(classifier.classify).not.toHaveBeenCalled();
  });

  it('등록된 dispatcher 의 agentType 으로 호출하면 dispatcher.dispatch 결과를 그대로 반환', async () => {
    const pmDispatcher = buildDispatcher(AgentType.PM, () => ({
      agentRunId: 42,
      output: { topPriority: ['mock'] },
      modelUsed: 'gpt-5-mock',
    }));
    const { usecase, classifier } = buildUsecase([pmDispatcher]);

    const result = await usecase.dispatch({
      source: 'SLACK_COMMAND',
      slackUserId: 'U1',
      agentTypeHint: AgentType.PM,
      text: 'plan today',
    });

    expect(result.agentRunId).toBe(42);
    expect(result.workerType).toBe(AgentType.PM);
    expect(result.modelUsed).toBe('gpt-5-mock');
    expect(result.output).toEqual({ topPriority: ['mock'] });
    // hint 있으면 classifier 미호출.
    expect(classifier.classify).not.toHaveBeenCalled();
  });

  it('실행 번호를 지목한 재실행 요청은 classifier 없이 RUN_RETRY 로 보내고 pattern 근거를 남긴다', async () => {
    const retryType = 'RUN_RETRY' as AgentType;
    let routing: RoutingContext | undefined;
    const retryDispatcher = buildDispatcher(retryType, () => {
      routing = claimRoutingContext();
      return { agentRunId: 0 };
    });
    const { usecase, classifier } = buildUsecase([retryDispatcher]);

    const result = await usecase.dispatch({
      source: 'SLACK_MESSAGE',
      slackUserId: 'U1',
      text: '실행번호 14034에 대해서 다시 해봐.',
    });

    expect(result.workerType).toBe(retryType);
    expect(classifier.classify).not.toHaveBeenCalled();
    expect(routing).toMatchObject({
      routedTo: retryType,
      routedVia: 'pattern',
    });
  });

  it('RUN_RETRY dispatcher 가 없으면 실행 번호를 지목해도 기존 classifier 경로로 보낸다', async () => {
    const pmDispatcher = buildDispatcher(AgentType.PM, () => ({
      agentRunId: 42,
    }));
    const classifier = buildClassifierMock({
      agentType: AgentType.PM,
      confidence: 0.8,
      reason: '등록된 worker 선택',
    });
    const { usecase } = buildUsecase([pmDispatcher], classifier);

    const result = await usecase.dispatch({
      source: 'SLACK_MESSAGE',
      slackUserId: 'U1',
      text: '실행번호 14034에 대해서 다시 해봐.',
    });

    expect(classifier.classify).toHaveBeenCalled();
    expect(result.workerType).toBe(AgentType.PM);
  });

  it('dispatcher 의 autoResolvedNotice 를 root DispatchResult 로 전달한다', async () => {
    const autoResolvedOutcome = {
      agentRunId: 43,
      output: {},
      modelUsed: 'gpt-5-mock',
      autoResolvedNotice: 'PR #42 를 자동 해결 처리했습니다.',
    };
    const pmDispatcher = buildDispatcher(
      AgentType.PM,
      () => autoResolvedOutcome,
    );
    const { usecase } = buildUsecase([pmDispatcher]);

    const result = await usecase.dispatch({
      source: 'REMOTE_CONSOLE',
      slackUserId: 'U1',
      agentTypeHint: AgentType.PM,
    });

    expect(result).toMatchObject({
      autoResolvedNotice: 'PR #42 를 자동 해결 처리했습니다.',
    });
  });

  it('등록되지 않은 agentType 은 UNSUPPORTED_AGENT_TYPE throw (다른 dispatcher 등록 무관)', async () => {
    const pmDispatcher = buildDispatcher(AgentType.PM, () => ({
      agentRunId: 1,
      output: {},
      modelUsed: 'mock',
    }));
    const { usecase } = buildUsecase([pmDispatcher]);

    await expect(
      usecase.dispatch({
        source: 'SLACK_COMMAND',
        slackUserId: 'U1',
        agentTypeHint: AgentType.PO_SHADOW,
      }),
    ).rejects.toMatchObject({
      routerErrorCode: RouterErrorCode.UNSUPPORTED_AGENT_TYPE,
    });
  });

  it('agentTypeHint 없고 text 있으면 classifier 호출 후 분류된 agentType 으로 dispatch', async () => {
    const pmDispatcher = buildDispatcher(AgentType.PM, () => ({
      agentRunId: 99,
      output: { plan: 'classified' },
      modelUsed: 'mock',
    }));
    const classifier = buildClassifierMock({
      agentType: AgentType.PM,
      confidence: 0.9,
      reason: '일정 키워드 매칭',
    });
    const { usecase } = buildUsecase([pmDispatcher], classifier);

    const result = await usecase.dispatch({
      source: 'SLACK_MESSAGE',
      slackUserId: 'U1',
      text: '오늘 plan 짜줘',
    });

    expect(classifier.classify).toHaveBeenCalledWith({
      text: '오늘 plan 짜줘',
      isFirstTurn: true,
    });
    expect(result.workerType).toBe(AgentType.PM);
    expect(result.output).toEqual({ plan: 'classified' });
  });

  it('회사사람형 닉네임으로 지시하면 classifier 없이 해당 담당자에게 dispatch한다', async () => {
    const reviewerDispatcher = buildDispatcher(AgentType.CODE_REVIEWER, () => ({
      agentRunId: 100,
      output: { summary: 'reviewed' },
      modelUsed: 'mock',
    }));
    const { usecase, classifier } = buildUsecase([reviewerDispatcher]);

    const result = await usecase.dispatch({
      source: 'SLACK_MESSAGE',
      slackUserId: 'U1',
      text: '박꼼꼼에게 이 PR 리뷰 맡겨줘 owner/repo#42',
    });

    expect(classifier.classify).not.toHaveBeenCalled();
    expect(result.workerType).toBe(AgentType.CODE_REVIEWER);
    expect(reviewerDispatcher.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        agentTypeHint: AgentType.CODE_REVIEWER,
        text: '박꼼꼼에게 이 PR 리뷰 맡겨줘 owner/repo#42',
      }),
    );
  });

  it('일반 동사와 우연히 같은 닉네임은 직접 호출로 해석하지 않는다', async () => {
    const blogDispatcher = buildDispatcher(AgentType.BLOG, () => ({
      agentRunId: 101,
      output: {},
      modelUsed: 'mock',
    }));
    const classifier = buildClassifierMock({
      agentType: AgentType.BLOG,
      confidence: 0.9,
      reason: '문서 검토 요청',
    });
    const { usecase } = buildUsecase([blogDispatcher], classifier);

    const result = await usecase.dispatch({
      source: 'SLACK_MESSAGE',
      slackUserId: 'U1',
      text: '이 문서를 배포해도 되는지 검토해줘',
    });

    expect(classifier.classify).toHaveBeenCalledWith({
      text: '이 문서를 배포해도 되는지 검토해줘',
      isFirstTurn: true,
    });
    expect(result.workerType).toBe(AgentType.BLOG);
  });

  it('dispatcher가 없는 내부 담당자 닉네임은 직접 호출하지 않고 classifier로 돌린다', async () => {
    const blogDispatcher = buildDispatcher(AgentType.BLOG, () => ({
      agentRunId: 102,
      output: {},
      modelUsed: 'mock',
    }));
    const classifier = buildClassifierMock({
      agentType: AgentType.BLOG,
      confidence: 0.8,
      reason: '문장 작성 요청',
    });
    const { usecase } = buildUsecase([blogDispatcher], classifier);

    const result = await usecase.dispatch({
      source: 'SLACK_MESSAGE',
      slackUserId: 'U1',
      text: '윤다정님 이 문장을 다듬어줘',
    });

    expect(classifier.classify).toHaveBeenCalledWith({
      text: '윤다정님 이 문장을 다듬어줘',
      isFirstTurn: true,
    });
    expect(result.workerType).toBe(AgentType.BLOG);
  });

  it('여러 담당자를 함께 지칭하면 명부 순서로 한 명을 고르지 않고 classifier로 돌린다', async () => {
    const pmDispatcher = buildDispatcher(AgentType.PM, () => ({
      agentRunId: 103,
      output: {},
      modelUsed: 'mock',
    }));
    const reviewerDispatcher = buildDispatcher(AgentType.CODE_REVIEWER, () => ({
      agentRunId: 104,
      output: {},
      modelUsed: 'mock',
    }));
    const classifier = buildClassifierMock({
      agentType: AgentType.CODE_REVIEWER,
      confidence: 0.8,
      reason: 'PR 리뷰 요청',
    });
    const { usecase } = buildUsecase(
      [pmDispatcher, reviewerDispatcher],
      classifier,
    );

    const result = await usecase.dispatch({
      source: 'SLACK_MESSAGE',
      slackUserId: 'U1',
      text: '김기획과 박꼼꼼에게 같이 맡겨줘 owner/repo#42',
    });

    expect(classifier.classify).toHaveBeenCalled();
    expect(result.workerType).toBe(AgentType.CODE_REVIEWER);
  });

  it('자연어 분류 시 classifier 의 userInstruction + 직전 runId 를 conversationContext 로 dispatcher 에 전달', async () => {
    const pmDispatcher = buildDispatcher(AgentType.PM, () => ({
      agentRunId: 50,
      output: {},
      modelUsed: 'mock',
    }));
    const classifier = buildClassifierMock({
      agentType: AgentType.PM,
      confidence: 0.9,
      reason: '직전 대화 follow-up',
      userInstruction: '직전 논의한 개선 항목 우선순위화',
    });
    const { usecase } = buildUsecase([pmDispatcher], classifier);

    await usecase.dispatch({
      source: 'SLACK_MESSAGE',
      slackUserId: 'U1',
      text: '네 정리해주세요',
      contextRefs: { agentRunId: 7 },
    });

    expect(pmDispatcher.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        agentTypeHint: AgentType.PM,
        conversationContext: {
          userInstruction: '직전 논의한 개선 항목 우선순위화',
          priorAgentRunId: 7,
        },
      }),
    );
  });

  it('replyContext(비동기 회신 컨텍스트)를 dispatcher 로 통과시킨다', async () => {
    const blogDispatcher = buildDispatcher(AgentType.BLOG, () => ({
      agentRunId: 0,
      output: { async: true },
      modelUsed: 'hermes-cli',
    }));
    const { usecase } = buildUsecase([blogDispatcher]);
    const replyContext = { channel: 'C1', threadTs: '1730000000.0001' };

    await usecase.dispatch({
      source: 'SLACK_MESSAGE',
      slackUserId: 'U1',
      agentTypeHint: AgentType.BLOG,
      replyContext,
    });

    expect(blogDispatcher.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ replyContext }),
    );
  });

  it('agentTypeHint(슬래시) 경로는 userInstruction 없이 conversationContext 전달 (priorAgentRunId 만, 있으면)', async () => {
    const pmDispatcher = buildDispatcher(AgentType.PM, () => ({
      agentRunId: 60,
      output: {},
      modelUsed: 'mock',
    }));
    const { usecase, classifier } = buildUsecase([pmDispatcher]);

    await usecase.dispatch({
      source: 'SLACK_COMMAND',
      slackUserId: 'U1',
      agentTypeHint: AgentType.PM,
      text: 'plan today',
    });

    expect(classifier.classify).not.toHaveBeenCalled();
    const callArg = (pmDispatcher.dispatch as jest.Mock).mock.calls[0][0];
    expect(callArg.conversationContext?.userInstruction).toBeUndefined();
  });

  it('classifier 가 UNKNOWN 반환하면 INTENT_CLASSIFY_FAILED throw', async () => {
    const classifier = buildClassifierMock({
      agentType: 'UNKNOWN',
      confidence: 0,
      reason: '의도 모호',
    });
    const { usecase } = buildUsecase([], classifier);

    await expect(
      usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text: '랜덤 텍스트',
      }),
    ).rejects.toMatchObject({
      routerErrorCode: RouterErrorCode.INTENT_CLASSIFY_FAILED,
    });
  });

  describe('Handoff chain (step 6)', () => {
    it('worker 가 followUp 반환하면 manager 가 다음 worker 로 재 dispatch + 최종 worker 결과 반환', async () => {
      // 각 dispatch 안에서 AgentRun 이 열린다고 치고, 그 순간 부모가 보이는지 기록한다.
      const claimedParents: Array<number | undefined> = [];
      const pmDispatcher = buildDispatcher(AgentType.PM, () => {
        claimedParents.push(claimParentRun());
        return {
          agentRunId: 1,
          output: { plan: 'PM result' },
          modelUsed: 'pm-mock',
          followUp: {
            toWorker: AgentType.CODE_REVIEWER,
            reason: 'PM 이 BE 검토 요청',
            passthroughInput: { text: 'user repository 만들어줘' },
          },
        };
      });
      const beDispatcher = buildDispatcher(AgentType.CODE_REVIEWER, () => {
        claimedParents.push(claimParentRun());
        return {
          agentRunId: 2,
          output: { plan: 'BE result' },
          modelUsed: 'be-mock',
        };
      });
      const { usecase, agentRunService } = buildUsecase([
        pmDispatcher,
        beDispatcher,
      ]);

      const result = await usecase.dispatch({
        source: 'SLACK_COMMAND',
        slackUserId: 'U1',
        agentTypeHint: AgentType.PM,
        text: 'plan today',
      });

      // step 6 + #5 갱신 — root return 은 chain 의 first worker (PM) 결과, handoffResults 에 BE 누적.
      expect(result.agentRunId).toBe(1);
      expect(result.workerType).toBe(AgentType.PM);
      expect(result.output).toEqual({ plan: 'PM result' });
      expect(result.handoffResults).toHaveLength(1);
      expect(result.handoffResults?.[0]).toMatchObject({
        agentRunId: 2,
        workerType: AgentType.CODE_REVIEWER,
        output: { plan: 'BE result' },
      });
      // nested 의 handoffResults 는 root 가 평탄화 → leaf 는 자기 자신 외 child 정보 없음.
      expect(result.handoffResults?.[0].handoffResults).toBeUndefined();

      // BE dispatcher 가 passthroughInput.text 와 parent contextRefs 로 호출됐는지.
      expect(beDispatcher.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'SLACK_COMMAND',
          agentTypeHint: AgentType.CODE_REVIEWER,
          text: 'user repository 만들어줘',
          contextRefs: { agentRunId: 1 },
        }),
      );

      // child run (BE) 은 열리는 순간 부모(PM: id=1)를 집어 간다 — 끝난 뒤 되돌아가 적지 않는다.
      // root entry (PM) 는 contextRefs 가 없어 부모가 없다.
      expect(claimedParents).toEqual([undefined, 1]);
      expect(agentRunService.setParentId).not.toHaveBeenCalled();
    });

    it('chain 안 같은 worker 가 재진입하면 CYCLE_DETECTED', async () => {
      const pmDispatcher = buildDispatcher(AgentType.PM, () => ({
        agentRunId: 10,
        output: {},
        modelUsed: 'pm-mock',
        followUp: {
          toWorker: AgentType.CODE_REVIEWER,
          reason: 'PM → BE',
          passthroughInput: {},
        },
      }));
      const beDispatcher = buildDispatcher(AgentType.CODE_REVIEWER, () => ({
        agentRunId: 11,
        output: {},
        modelUsed: 'be-mock',
        followUp: {
          // 같은 PM 으로 다시 — cycle.
          toWorker: AgentType.PM,
          reason: 'BE → PM (cycle)',
          passthroughInput: {},
        },
      }));
      const { usecase } = buildUsecase([pmDispatcher, beDispatcher]);

      await expect(
        usecase.dispatch({
          source: 'SLACK_COMMAND',
          slackUserId: 'U1',
          agentTypeHint: AgentType.PM,
        }),
      ).rejects.toMatchObject({
        routerErrorCode: RouterErrorCode.CYCLE_DETECTED,
      });
    });

    it('chain 깊이가 MAX_HANDOFF_DEPTH(3) 초과면 DEPTH_EXCEEDED', async () => {
      // 4 worker 모두 다음 worker 로 followUp — 깊이 4 가 되어 throw 예상.
      // 본 spec 은 visited 목록이 distinct 이라 cycle 검출 X, 오직 depth 가드만 동작.
      const chainOrder = [
        AgentType.PM,
        AgentType.WORK_REVIEWER,
        AgentType.IMPACT_REPORTER,
        AgentType.PO_SHADOW,
        AgentType.CODE_REVIEWER,
      ];
      const dispatchers = chainOrder.map((type, idx) =>
        buildDispatcher(type, () => ({
          agentRunId: idx + 1,
          output: {},
          modelUsed: 'mock',
          followUp: chainOrder[idx + 1]
            ? {
                toWorker: chainOrder[idx + 1],
                reason: `${type} → next`,
                passthroughInput: {},
              }
            : undefined,
        })),
      );
      const { usecase } = buildUsecase(dispatchers);

      await expect(
        usecase.dispatch({
          source: 'SLACK_COMMAND',
          slackUserId: 'U1',
          agentTypeHint: AgentType.PM,
        }),
      ).rejects.toMatchObject({
        routerErrorCode: RouterErrorCode.DEPTH_EXCEEDED,
      });
    });

    it('followUp 의 toWorker 가 미등록 dispatcher 면 UNSUPPORTED_AGENT_TYPE (chain 도중 throw)', async () => {
      const pmDispatcher = buildDispatcher(AgentType.PM, () => ({
        agentRunId: 1,
        output: {},
        modelUsed: 'mock',
        followUp: {
          toWorker: AgentType.PO_SHADOW,
          reason: 'PM → BE_TEST',
          passthroughInput: {},
        },
      }));
      // BE_TEST dispatcher 미등록.
      const { usecase } = buildUsecase([pmDispatcher]);

      await expect(
        usecase.dispatch({
          source: 'SLACK_COMMAND',
          slackUserId: 'U1',
          agentTypeHint: AgentType.PM,
        }),
      ).rejects.toMatchObject({
        routerErrorCode: RouterErrorCode.UNSUPPORTED_AGENT_TYPE,
      });
    });
  });

  describe('라우팅 근거를 dispatch 스코프에 싣는다', () => {
    const PM_RUN_ID = 55;

    // 워커가 자기 AgentRun 을 여는 시점에 무엇을 보게 되는지를 본다. 라우터가 dispatch 를
    // 끝낸 뒤 되돌아가 붙이는 방식이었다면 워커가 예외로 끝나는 순간 이 값이 사라졌다.
    const buildSpyDispatcher = (
      agentType: AgentType,
      outcomeFn: (input: DispatchInput) => Partial<DispatchOutcome>,
    ): {
      dispatcher: AgentDispatcher;
      seen: () => RoutingContext | undefined;
    } => {
      let captured: RoutingContext | undefined;
      const dispatcher: AgentDispatcher = {
        agentType,
        dispatch: jest.fn(async (input: DispatchInput) => {
          captured = claimRoutingContext();
          return {
            output: {},
            modelUsed: 'mock-model',
            formattedText: `mock formatted text for ${agentType}`,
            ...outcomeFn(input),
          } as DispatchOutcome;
        }),
      };
      return { dispatcher, seen: () => captured };
    };

    it('분류기를 탄 경로는 원문·대상·확신도를 classifier 로 싣는다', async () => {
      const { dispatcher, seen } = buildSpyDispatcher(AgentType.PM, () => ({
        agentRunId: PM_RUN_ID,
      }));
      const classifier = buildClassifierMock({
        agentType: AgentType.PM,
        confidence: 0.93,
        reason: '계획 수립 요청',
      });
      const { usecase } = buildUsecase([dispatcher], classifier);

      await usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text: '내일 뭐부터 하지?',
      });

      expect(seen()).toEqual({
        text: '내일 뭐부터 하지?',
        routedTo: AgentType.PM,
        routedVia: 'classifier',
        confidence: 0.93,
        // 첫 턴 분류 → 실행이 성공하면 라우팅 예시로 저장한다.
        onRunSucceeded: expect.any(Function),
      });
    });

    // 단축은 분류기 확신도가 아니라 cosine 이라 confidence 를 싣지 않고, 결과를 다시 예시로 쓰지 않는다.
    it('라우팅 기억 단축 경로는 memory 로 싣고 근거만 남기며 예시로 저장하지 않는다', async () => {
      const { dispatcher, seen } = buildSpyDispatcher(AgentType.PM, () => ({
        agentRunId: PM_RUN_ID,
      }));
      const classifier = buildClassifierMock({
        agentType: AgentType.PM,
        confidence: 0.97,
        reason: 'routing memory shortcut',
        memoryShortcut: {
          agentType: AgentType.PM,
          similarity: 0.97,
          applied: true,
        },
      });
      const { usecase } = buildUsecase([dispatcher], classifier);

      await usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text: '오늘 계획 짜줘',
      });

      expect(seen()).toEqual({
        text: '오늘 계획 짜줘',
        routedTo: AgentType.PM,
        routedVia: 'memory',
        memoryHint: { agentType: AgentType.PM, similarity: 0.97 },
      });
    });

    it('shadow 판정은 classifier 경로에 근거로만 얹는다', async () => {
      const { dispatcher, seen } = buildSpyDispatcher(AgentType.PM, () => ({
        agentRunId: PM_RUN_ID,
      }));
      const classifier = buildClassifierMock({
        agentType: AgentType.PM,
        confidence: 0.9,
        reason: 'llm',
        memoryShortcut: {
          agentType: AgentType.SCHEDULE,
          similarity: 0.95,
          applied: false,
        },
      });
      const { usecase } = buildUsecase([dispatcher], classifier);

      await usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text: '오늘 계획 짜줘',
      });

      expect(seen()).toEqual(
        expect.objectContaining({
          routedVia: 'classifier',
          confidence: 0.9,
          memoryHint: { agentType: AgentType.SCHEDULE, similarity: 0.95 },
        }),
      );
    });

    it('성공한 run 이 고른 담당과 같을 때만 마스킹한 원문을 예시로 저장한다', async () => {
      const { dispatcher, seen } = buildSpyDispatcher(AgentType.PM, () => ({
        agentRunId: PM_RUN_ID,
      }));
      const classifier = buildClassifierMock({
        agentType: AgentType.PM,
        confidence: 0.9,
        reason: 'r',
      });
      const { usecase } = buildUsecase([dispatcher], classifier);
      await usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text: '내일 뭐부터 하지?',
      });

      seen()?.onRunSucceeded?.({
        agentRunId: 7,
        agentType: AgentType.HUMANIZER,
      });
      expect(classifier.rememberRoutingExample).not.toHaveBeenCalled();

      seen()?.onRunSucceeded?.({ agentRunId: 8, agentType: AgentType.PM });
      expect(classifier.rememberRoutingExample).toHaveBeenCalledWith({
        text: '내일 뭐부터 하지?',
        agentType: AgentType.PM,
        agentRunId: 8,
      });
    });

    it('직전 대화가 있으면 예시로 저장하지 않는다', async () => {
      const { dispatcher, seen } = buildSpyDispatcher(AgentType.PM, () => ({
        agentRunId: PM_RUN_ID,
      }));
      const classifier = buildClassifierMock({
        agentType: AgentType.PM,
        confidence: 0.9,
        reason: 'r',
      });
      const { usecase } = buildUsecase([dispatcher], classifier);

      await usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text: '응 해줘',
        priorTurns: [
          {
            role: 'user',
            text: '계획 짜줄래?',
            agentType: null,
            agentRunId: null,
          },
        ] as never,
      });

      expect(seen()?.onRunSucceeded).toBeUndefined();
    });

    // DM 은 24시간 Slack 내역이 priorTurns 로 들어온다 — 그것만으로 후속 턴이 되면 DM 에서는
    // 예시가 거의 쌓이지 않는다(#949 후속, 실측 run 11252). 첫 턴은 30분 대화 기억으로 판정한다.
    it('priorTurns 가 있어도 30분 대화 기억에 직전 턴이 없으면 첫 턴으로 저장한다', async () => {
      const { dispatcher, seen } = buildSpyDispatcher(AgentType.PM, () => ({
        agentRunId: PM_RUN_ID,
      }));
      const classifier = buildClassifierMock({
        agentType: AgentType.PM,
        confidence: 0.9,
        reason: 'r',
      });
      const { usecase } = buildUsecase([dispatcher], classifier);
      const transcript = [
        {
          role: 'user',
          text: '어제 한 얘기',
          agentType: null,
          agentRunId: null,
        },
      ] as never;

      await usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text: '오늘 할 일 정리해줘',
        priorTurns: transcript,
        isFirstTurn: true,
      });

      expect(classifier.classify).toHaveBeenCalledWith({
        text: '오늘 할 일 정리해줘',
        priorTurns: transcript,
        isFirstTurn: true,
      });
      expect(seen()?.onRunSucceeded).toBeDefined();
    });

    it('30분 대화 기억에 직전 턴이 있으면 저장하지 않는다', async () => {
      const { dispatcher, seen } = buildSpyDispatcher(AgentType.PM, () => ({
        agentRunId: PM_RUN_ID,
      }));
      const classifier = buildClassifierMock({
        agentType: AgentType.PM,
        confidence: 0.9,
        reason: 'r',
      });
      const { usecase } = buildUsecase([dispatcher], classifier);

      await usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text: '응 해줘',
        isFirstTurn: false,
      });

      expect(classifier.classify).toHaveBeenCalledWith({
        text: '응 해줘',
        isFirstTurn: false,
      });
      expect(seen()?.onRunSucceeded).toBeUndefined();
    });

    it('잘린 원문은 예시로 저장하지 않는다', async () => {
      const { dispatcher, seen } = buildSpyDispatcher(AgentType.PM, () => ({
        agentRunId: PM_RUN_ID,
      }));
      const classifier = buildClassifierMock({
        agentType: AgentType.PM,
        confidence: 0.9,
        reason: 'r',
      });
      const { usecase } = buildUsecase([dispatcher], classifier);
      await usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text: '가'.repeat(600),
      });

      seen()?.onRunSucceeded?.({ agentRunId: 9, agentType: AgentType.PM });

      expect(classifier.rememberRoutingExample).not.toHaveBeenCalled();
    });

    // 슬래시는 분류기를 타지 않는다. confidence 를 실으면 분류기가 낸 값처럼 보여 채점이 오염된다.
    it('슬래시(agentTypeHint) 경로는 hint 로 싣고 confidence 를 싣지 않는다', async () => {
      const { dispatcher, seen } = buildSpyDispatcher(AgentType.PM, () => ({
        agentRunId: PM_RUN_ID,
      }));
      const { usecase } = buildUsecase([dispatcher]);

      await usecase.dispatch({
        source: 'SLACK_COMMAND',
        slackUserId: 'U1',
        text: '오늘 할 일',
        agentTypeHint: AgentType.PM,
      });

      expect(seen()).toEqual({
        text: '오늘 할 일',
        routedTo: AgentType.PM,
        routedVia: 'hint',
      });
    });

    it('text 가 없으면 스코프를 열지 않는다 — 채점할 원문이 없다', async () => {
      const { dispatcher, seen } = buildSpyDispatcher(AgentType.PM, () => ({
        agentRunId: PM_RUN_ID,
      }));
      const { usecase } = buildUsecase([dispatcher]);

      await usecase.dispatch({
        source: 'SLACK_COMMAND',
        slackUserId: 'U1',
        agentTypeHint: AgentType.PM,
      });

      expect(seen()).toBeUndefined();
    });

    // 이 수리의 핵심 — 예전에는 dispatch 가 반환해야만 기록이 붙어서, 분류가 틀려 워커가 죽은
    // 회차(정확도 분석에 가장 필요한 표본)가 통째로 빠졌다.
    it('워커가 예외로 끝나도 근거는 이미 스코프 안에서 전달돼 있다', async () => {
      let captured: RoutingContext | undefined;
      const dispatcher: AgentDispatcher = {
        agentType: AgentType.PM,
        dispatch: jest.fn(async () => {
          captured = claimRoutingContext();
          throw new Error('워커가 입력을 거절했다');
        }),
      };
      const { usecase } = buildUsecase([dispatcher]);

      await expect(
        usecase.dispatch({
          source: 'SLACK_MESSAGE',
          slackUserId: 'U1',
          text: 'PR 리뷰 좀',
          agentTypeHint: AgentType.PM,
        }),
      ).rejects.toThrow('워커가 입력을 거절했다');

      expect(captured).toEqual({
        text: 'PR 리뷰 좀',
        routedTo: AgentType.PM,
        routedVia: 'hint',
      });
    });

    // BLOG 는 즉시 ack 하고 실제 실행을 `void` 로 띄운다. 예전 방식(outcome.agentRunId 로
    // 되돌아가 붙이기)에서는 sentinel 0 이 반환돼 **성공해도** 기록되지 않았다.
    it('dispatch 가 반환한 뒤 도는 백그라운드 실행도 같은 근거를 본다', async () => {
      let backgroundSeen: RoutingContext | undefined;
      let settleBackground: (() => void) | undefined;
      const background = new Promise<void>((resolve) => {
        settleBackground = resolve;
      });
      const dispatcher: AgentDispatcher = {
        agentType: AgentType.BLOG,
        dispatch: jest.fn(async () => {
          void (async () => {
            await Promise.resolve();
            backgroundSeen = claimRoutingContext();
            settleBackground?.();
          })();
          return {
            agentRunId: 0,
            output: {},
            modelUsed: 'mock-model',
            formattedText: 'ack',
          } as DispatchOutcome;
        }),
      };
      const { usecase } = buildUsecase([dispatcher]);

      await usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text: '블로그 초안 써줘',
        agentTypeHint: AgentType.BLOG,
      });
      await background;

      expect(backgroundSeen).toEqual({
        text: '블로그 초안 써줘',
        routedTo: AgentType.BLOG,
        routedVia: 'hint',
      });
    });

    // 스코프당 한 번만 — 한 dispatch 가 run 을 둘 열면 같은 발화가 여러 행에 복사돼
    // 분류 정확도의 분모가 부풀어 오른다.
    it('한 스코프에서 두 번째로 집으려 하면 빈손이다', async () => {
      const captured: (RoutingContext | undefined)[] = [];
      const dispatcher: AgentDispatcher = {
        agentType: AgentType.PM,
        dispatch: jest.fn(async () => {
          captured.push(claimRoutingContext(), claimRoutingContext());
          return {
            agentRunId: PM_RUN_ID,
            output: {},
            modelUsed: 'mock-model',
            formattedText: 'ok',
          } as DispatchOutcome;
        }),
      };
      const { usecase } = buildUsecase([dispatcher]);

      await usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text: '오늘 뭐해',
        agentTypeHint: AgentType.PM,
      });

      expect(captured[0]).toBeDefined();
      expect(captured[1]).toBeUndefined();
    });

    it('handoff chain 의 자식은 자기 원문으로 새 스코프를 연다', async () => {
      const { dispatcher: parent } = buildSpyDispatcher(AgentType.PM, () => ({
        agentRunId: PM_RUN_ID,
        followUp: {
          toWorker: AgentType.WORK_REVIEWER,
          reason: '후속 정리',
          passthroughInput: { text: '오늘 한 일 정리해줘' },
        },
      }));
      const { dispatcher: child, seen: childSeen } = buildSpyDispatcher(
        AgentType.WORK_REVIEWER,
        () => ({ agentRunId: 56 }),
      );
      const { usecase } = buildUsecase([parent, child]);

      await usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text: '내일 뭐부터 하지?',
        agentTypeHint: AgentType.PM,
      });

      expect(childSeen()).toEqual({
        text: '오늘 한 일 정리해줘',
        routedTo: AgentType.WORK_REVIEWER,
        routedVia: 'hint',
      });
    });
  });

  // 과거 실행 id 를 돌려주는 경로(CAREER_MATE 의 RENDER_*)에 이번 chain 의 부모를 적으면
  // 그 행이 다른 요청의 자식으로 둔갑한다.
  it('재사용된 run 에는 parentId 를 쓰지 않는다 — 새 행을 열지 않으니 claim 도 없다', async () => {
    const dispatcher = buildDispatcher(AgentType.CAREER_MATE, () => ({
      agentRunId: 31,
      reusedAgentRun: true,
    }));
    const { usecase, agentRunService } = buildUsecase([dispatcher]);

    await usecase.dispatch({
      source: 'SLACK_MESSAGE',
      slackUserId: 'U1',
      text: '이력서 렌더해줘',
      agentTypeHint: AgentType.CAREER_MATE,
      contextRefs: { agentRunId: 12 },
    });

    expect(agentRunService.setParentId).not.toHaveBeenCalled();
  });

  // 슬랙 대화 메모리는 직전 턴의 0(유효 run 없음)도 그대로 넘긴다. 부모로 쓰면 FK 가 깨진다.
  it('직전 run id 가 0 sentinel 이면 부모로 넘기지 않는다', async () => {
    let claimed: number | undefined = -1;
    const dispatcher = buildDispatcher(AgentType.WORK_REVIEWER, () => {
      claimed = claimParentRun();
      return { agentRunId: 5 };
    });
    const { usecase } = buildUsecase([dispatcher]);

    await usecase.dispatch({
      source: 'SLACK_MESSAGE',
      slackUserId: 'U1',
      text: '회고해줘',
      agentTypeHint: AgentType.WORK_REVIEWER,
      contextRefs: { agentRunId: 0 },
    });

    expect(claimed).toBeUndefined();
  });

  // 이 세 갈래는 워커를 한 번도 부르지 않아 AgentRun 이 아예 없었다 — 분류가 실패한 표본이
  // 원장에 0건이었다는 뜻이고, 정확도를 재려는 쪽에서 가장 필요한 회차가 빠진 것이다.
  // 담당자를 골랐는데 새 AgentRun 이 열리지 않는 회차(캐시 재사용·결정론 워커)는 라우팅 근거를
  // 집어 갈 행이 없어 원장 어디에도 남지 않았다 — 2026-09 조사에서 DELAY_REPORT 는 agentRunId 0
  // 고정이라 사용 여부조차 확인할 수 없었다.
  describe('새 AgentRun 이 열리지 않은 dispatch 는 routing_no_run 에 남긴다', () => {
    const build = (
      dispatcher: AgentDispatcher,
    ): { usecase: IdaeriRouterUsecase; noRun: { record: jest.Mock } } => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const noRun = { record: jest.fn().mockResolvedValue(undefined) };
      const usecase = new IdaeriRouterUsecase(
        [dispatcher],
        buildClassifierMock({
          agentType: AgentType.DELAY_REPORT,
          confidence: 0.9,
          reason: '지연 문의',
        }),
        buildAgentRunServiceMock(),
        noRun,
      );
      return { usecase, noRun };
    };

    it('근거를 아무도 집어 가지 않으면 한 건 남긴다 (0 sentinel · 결정론)', async () => {
      const { usecase, noRun } = build(
        buildDispatcher(AgentType.DELAY_REPORT, () => ({
          agentRunId: 0,
          modelUsed: 'deterministic',
        })),
      );

      await usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text: '오늘 왜 늦었어?',
      });

      expect(noRun.record).toHaveBeenCalledWith({
        routedTo: AgentType.DELAY_REPORT,
        routedVia: 'classifier',
        confidence: 0.9,
        routedText: '오늘 왜 늦었어?',
        agentRunId: 0,
        reusedAgentRun: false,
        modelUsed: 'deterministic',
        memoryAgentType: null,
        memorySimilarity: null,
      });
    });

    // 일정 되묻기처럼 run 이 없는 회차도 shadow 대조에 들어와야 한다(이대리 리뷰 #949).
    it('shadow 판정이 있으면 run 이 없는 회차에도 남긴다', async () => {
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const noRun = { record: jest.fn().mockResolvedValue(undefined) };
      const usecase = new IdaeriRouterUsecase(
        [
          buildDispatcher(AgentType.SCHEDULE, () => ({
            agentRunId: 0,
            modelUsed: 'deterministic',
          })),
        ],
        buildClassifierMock({
          agentType: AgentType.SCHEDULE,
          confidence: 0.9,
          reason: '일정 등록',
          memoryShortcut: {
            agentType: AgentType.SCHEDULE,
            similarity: 0.96,
            applied: false,
          },
        }),
        buildAgentRunServiceMock(),
        noRun,
      );

      await usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text: '회의 잡아줘',
      });

      expect(noRun.record).toHaveBeenCalledWith(
        expect.objectContaining({
          memoryAgentType: AgentType.SCHEDULE,
          memorySimilarity: 0.96,
        }),
      );
    });

    it('재사용한 과거 run 이면 reusedAgentRun 과 그 id 를 남긴다', async () => {
      const { usecase, noRun } = build(
        buildDispatcher(AgentType.DELAY_REPORT, () => ({
          agentRunId: 321,
          reusedAgentRun: true,
        })),
      );

      await usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text: '이력서 보여줘',
      });

      expect(noRun.record).toHaveBeenCalledWith(
        expect.objectContaining({ agentRunId: 321, reusedAgentRun: true }),
      );
    });

    it('워커가 AgentRun 을 열어 근거를 집어 갔으면 남기지 않는다', async () => {
      const dispatcher: AgentDispatcher = {
        agentType: AgentType.DELAY_REPORT,
        dispatch: jest.fn(async () => {
          claimRoutingContext();
          return {
            agentRunId: 7,
            output: {},
            modelUsed: 'codex-cli',
            formattedText: 'ok',
          } as DispatchOutcome;
        }),
      };
      const { usecase, noRun } = build(dispatcher);

      await usecase.dispatch({
        source: 'SLACK_MESSAGE',
        slackUserId: 'U1',
        text: '오늘 왜 늦었어?',
      });

      expect(noRun.record).not.toHaveBeenCalled();
    });
  });

  describe('담당자를 고르지 못한 요청도 원장에 남긴다', () => {
    it('분류기가 UNKNOWN 이면 ROUTER 이름으로 실패 행을 남긴다', async () => {
      const classifier = buildClassifierMock({
        agentType: 'UNKNOWN',
        confidence: 0,
        reason: '의도 불명',
      });
      const { usecase, agentRunService } = buildUsecase([], classifier);

      await expect(
        usecase.dispatch({
          source: 'SLACK_MESSAGE',
          slackUserId: 'U1',
          text: '음 그거 있잖아',
        }),
      ).rejects.toMatchObject({
        routerErrorCode: RouterErrorCode.INTENT_CLASSIFY_FAILED,
      });

      expect(agentRunService.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          agentType: AgentType.ROUTER,
          triggerType: TriggerType.ROUTING_FAILED,
        }),
      );
    });

    // 없는 담당자 이름을 지어내면 나중에 "그 워커로 보냈다" 와 구분되지 않는다.
    it('UNKNOWN 회차의 routedTo 는 분류기 어휘 그대로 UNKNOWN 이다', async () => {
      let seen: RoutingContext | undefined;
      const classifier = buildClassifierMock({
        agentType: 'UNKNOWN',
        confidence: 0,
        reason: '의도 불명',
      });
      const agentRunService = stubOf<jest.Mocked<AgentRunService>>({
        setParentId: jest.fn().mockResolvedValue(undefined),
        execute: jest.fn(async ({ run }: { run: () => unknown }) => {
          seen = claimRoutingContext();
          await run();
        }),
      });
      const { usecase } = buildUsecase([], classifier, agentRunService);

      await expect(
        usecase.dispatch({
          source: 'SLACK_MESSAGE',
          slackUserId: 'U1',
          text: '음 그거 있잖아',
        }),
      ).rejects.toBeDefined();

      expect(seen).toEqual({
        text: '음 그거 있잖아',
        routedTo: 'UNKNOWN',
        routedVia: 'classifier',
        // 0 으로 고정된 계약이 아니다 — 실어야 "낮은 확신으로 포기" 와 "높은데도 못 고름" 이 갈린다.
        confidence: 0,
      });
    });

    // shadow 에서 기억은 담당을 골랐는데 LLM 은 UNKNOWN — 단축을 켜면 잘못 보낼 표본이라 남겨야 한다.
    it('UNKNOWN 회차에도 shadow 판정을 memoryHint 로 남긴다', async () => {
      let seen: RoutingContext | undefined;
      const classifier = buildClassifierMock({
        agentType: 'UNKNOWN',
        confidence: 0.3,
        reason: '잡담',
        memoryShortcut: {
          agentType: AgentType.SCHEDULE,
          similarity: 0.95,
          applied: false,
        },
      });
      const agentRunService = stubOf<jest.Mocked<AgentRunService>>({
        setParentId: jest.fn().mockResolvedValue(undefined),
        execute: jest.fn(async ({ run }: { run: () => unknown }) => {
          seen = claimRoutingContext();
          await run();
        }),
      });
      const { usecase } = buildUsecase([], classifier, agentRunService);

      await expect(
        usecase.dispatch({
          source: 'SLACK_MESSAGE',
          slackUserId: 'U1',
          text: '오늘 회의 너무 길었다',
        }),
      ).rejects.toBeDefined();

      expect(seen).toEqual({
        text: '오늘 회의 너무 길었다',
        routedTo: 'UNKNOWN',
        routedVia: 'classifier',
        confidence: 0.3,
        memoryHint: { agentType: AgentType.SCHEDULE, similarity: 0.95 },
      });
    });

    // 분류기 파서는 AgentType 전체를 허용하므로 dispatcher 없는 워커가 나올 수 있다.
    // 그건 명백한 오분류 표본이라 고른 대상까지 남겨야 한다.
    it('미등록 담당자를 골랐으면 그 이름을 routedTo 로 남긴다', async () => {
      let seen: RoutingContext | undefined;
      const agentRunService = stubOf<jest.Mocked<AgentRunService>>({
        setParentId: jest.fn().mockResolvedValue(undefined),
        execute: jest.fn(async ({ run }: { run: () => unknown }) => {
          seen = claimRoutingContext();
          await run();
        }),
      });
      const { usecase } = buildUsecase([], undefined, agentRunService);

      await expect(
        usecase.dispatch({
          source: 'SLACK_MESSAGE',
          slackUserId: 'U1',
          text: '오늘 할 일',
          agentTypeHint: AgentType.PM,
        }),
      ).rejects.toMatchObject({
        routerErrorCode: RouterErrorCode.UNSUPPORTED_AGENT_TYPE,
      });

      expect(seen).toEqual({
        text: '오늘 할 일',
        routedTo: AgentType.PM,
        routedVia: 'hint',
      });
    });

    // 원문도 hint 도 없는 요청은 아예 남기지 않는다. 채점할 문장이 없어 표본 가치가 0 이고
    // 분류기를 타지도 않았다 — 남겨 봐야 무엇을 잘못 분류했는지 되짚을 수 없다.
    it('text 도 hint 도 없으면 원장에 남기지 않는다', async () => {
      const agentRunService = stubOf<jest.Mocked<AgentRunService>>({
        setParentId: jest.fn().mockResolvedValue(undefined),
        execute: jest.fn(),
      });
      const { usecase } = buildUsecase([], undefined, agentRunService);

      await expect(
        usecase.dispatch({ source: 'SLACK_MESSAGE', slackUserId: 'U1' }),
      ).rejects.toMatchObject({
        routerErrorCode: RouterErrorCode.INTENT_HINT_REQUIRED,
      });

      expect(agentRunService.execute).not.toHaveBeenCalled();
    });

    // 이 PR 의 P1 수정 — 분류기 UNKNOWN 은 운영 실패가 아니다. 시스템은 그걸 잡담으로 보고
    // ConversationalReply 로 정상 응답한다. FAILED 로 적으면 인사 한 마디가 24시간 동안
    // 지연 보고에 "ROUTER 실행 실패" 로 뜬다 — findFailedRunsSince 는 status·endedAt 만 본다.
    it('UNKNOWN 은 정상 종료로 남긴다 — 잡담이 실패 집계를 오염시키면 안 된다', async () => {
      const classifier = buildClassifierMock({
        agentType: 'UNKNOWN',
        confidence: 0.2,
        reason: '인사말',
      });
      let ranWithoutThrowing = false;
      const agentRunService = stubOf<jest.Mocked<AgentRunService>>({
        setParentId: jest.fn().mockResolvedValue(undefined),
        execute: jest.fn(
          async ({
            run,
          }: {
            run: (context: { agentRunId: number }) => Promise<unknown>;
          }) => {
            // execute 는 run 이 정상 반환하면 SUCCEEDED, 던지면 FAILED 로 마감한다.
            await run({ agentRunId: 8787 });
            ranWithoutThrowing = true;
          },
        ),
      });
      const { usecase } = buildUsecase([], classifier, agentRunService);

      await expect(
        usecase.dispatch({
          source: 'SLACK_MESSAGE',
          slackUserId: 'U1',
          text: '안녕하세요',
        }),
      ).rejects.toMatchObject({
        routerErrorCode: RouterErrorCode.INTENT_CLASSIFY_FAILED,
        // 대화 답변이 같은 행에 답을 붙일 수 있게 run id 를 싣는다.
        routingMissRunId: 8787,
      });

      expect(ranWithoutThrowing).toBe(true);
    });

    // 반대쪽 — 미등록 dispatcher 는 진짜 결함이다. 그 워커로 가야 할 요청이 전부 막히므로
    // 실패로 남아 지연 보고에 떠야 한다.
    it('미등록 담당자는 실패로 남긴다', async () => {
      let runRejected = false;
      const agentRunService = stubOf<jest.Mocked<AgentRunService>>({
        setParentId: jest.fn().mockResolvedValue(undefined),
        execute: jest.fn(async ({ run }: { run: () => Promise<unknown> }) => {
          await run().catch(() => {
            runRejected = true;
          });
        }),
      });
      const { usecase } = buildUsecase([], undefined, agentRunService);

      await expect(
        usecase.dispatch({
          source: 'SLACK_MESSAGE',
          slackUserId: 'U1',
          text: '오늘 할 일',
          agentTypeHint: AgentType.PM,
        }),
      ).rejects.toMatchObject({
        routerErrorCode: RouterErrorCode.UNSUPPORTED_AGENT_TYPE,
      });

      expect(runRejected).toBe(true);
    });

    // 기록은 부수 효과다 — 원장이 죽었다고 사용자에게 다른 오류를 보이면 안 된다.
    it('기록이 실패해도 사용자에게는 원래 라우팅 오류가 간다', async () => {
      const agentRunService = stubOf<jest.Mocked<AgentRunService>>({
        setParentId: jest.fn().mockResolvedValue(undefined),
        execute: jest.fn().mockRejectedValue(new Error('DB 연결 끊김')),
      });
      const { usecase } = buildUsecase([], undefined, agentRunService);

      await expect(
        usecase.dispatch({
          source: 'SLACK_MESSAGE',
          slackUserId: 'U1',
          text: '오늘 할 일',
          agentTypeHint: AgentType.PM,
        }),
      ).rejects.toMatchObject({
        routerErrorCode: RouterErrorCode.UNSUPPORTED_AGENT_TYPE,
      });
    });
  });
});
