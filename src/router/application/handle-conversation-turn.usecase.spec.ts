import { stubOf } from '../../common/testing/stub.helper';
import { AgentType } from '../../model-router/domain/model-router.type';
import { DispatchResult, IdaeriRouterPort } from '../domain/idaeri-router.port';
import { RouterException } from '../domain/router.exception';
import { RouterErrorCode } from '../domain/router-error-code.enum';
import { ConversationMemoryService } from './conversation-memory.service';
import { ConversationalReplyUsecase } from './conversational-reply.usecase';
import { HandleConversationTurnUsecase } from './handle-conversation-turn.usecase';

const workerResult: DispatchResult = {
  agentRunId: 42,
  workerType: AgentType.PM,
  output: { plan: 'today' },
  modelUsed: 'mock-model',
  formattedText: '오늘 계획을 정리했습니다.',
};

const buildDependencies = (): {
  router: jest.Mocked<IdaeriRouterPort>;
  conversationMemory: jest.Mocked<ConversationMemoryService>;
  conversationalReply: jest.Mocked<ConversationalReplyUsecase>;
} => ({
  router: {
    dispatch: jest.fn(),
  },
  conversationMemory: stubOf<jest.Mocked<ConversationMemoryService>>({
    getRecentTurns: jest.fn().mockResolvedValue([]),
    appendTurn: jest.fn().mockResolvedValue(undefined),
  }),
  conversationalReply: stubOf<jest.Mocked<ConversationalReplyUsecase>>({
    reply: jest.fn(),
  }),
});

describe('HandleConversationTurnUsecase', () => {
  it('분류 실패 시 persona를 대화 답변으로 전달하고 worker dispatch에는 싣지 않는다', async () => {
    const dependencies = buildDependencies();
    dependencies.router.dispatch.mockRejectedValue(
      new RouterException({
        message: '분류 실패',
        code: RouterErrorCode.INTENT_CLASSIFY_FAILED,
      }),
    );
    dependencies.conversationalReply.reply.mockResolvedValue('안녕');
    const usecase = new HandleConversationTurnUsecase(
      dependencies.router,
      dependencies.conversationMemory,
      dependencies.conversationalReply,
    );
    await usecase.execute({
      slackUserId: 'U1',
      conversationKey: 'U1:CONSOLE',
      text: '안녕',
      source: 'REMOTE_CONSOLE',
      persona: 'USAGI',
    });
    expect(dependencies.conversationalReply.reply).toHaveBeenCalledWith(
      expect.objectContaining({ persona: 'USAGI' }),
    );
    expect(dependencies.router.dispatch.mock.calls[0][0]).not.toHaveProperty(
      'persona',
    );
  });
  it.each([
    [
      '최근 worker turn',
      [
        {
          role: 'assistant' as const,
          text: '결과',
          agentType: AgentType.PM,
          agentRunId: 42,
          timestampMs: 1,
        },
      ],
      { agentRunId: 42 },
    ],
    [
      'null turn만',
      [
        {
          role: 'assistant' as const,
          text: '결과',
          agentType: null,
          agentRunId: null,
          timestampMs: 1,
        },
      ],
      undefined,
    ],
    [
      '0 sentinel만',
      [
        {
          role: 'assistant' as const,
          text: '시작',
          agentType: AgentType.BLOG,
          agentRunId: 0,
          timestampMs: 1,
        },
      ],
      undefined,
    ],
    [
      '최신 sentinel 뒤의 유효 turn',
      [
        {
          role: 'assistant' as const,
          text: '계획 결과',
          agentType: AgentType.PM,
          agentRunId: 7,
          timestampMs: 1,
        },
        {
          role: 'assistant' as const,
          text: '실패한 turn',
          agentType: null,
          agentRunId: null,
          timestampMs: 2,
        },
        {
          role: 'assistant' as const,
          text: '작성 시작',
          agentType: AgentType.BLOG,
          agentRunId: 0,
          timestampMs: 3,
        },
      ],
      { agentRunId: 7 },
    ],
  ])(
    'priorTurns의 %s에서 직전 유효 run id만 contextRefs로 전달한다',
    async (_, priorTurns, contextRefs) => {
      const dependencies = buildDependencies();
      dependencies.router.dispatch.mockResolvedValue(workerResult);
      const usecase = new HandleConversationTurnUsecase(
        dependencies.router,
        dependencies.conversationMemory,
        dependencies.conversationalReply,
      );

      await usecase.execute({
        slackUserId: 'U1',
        conversationKey: 'U1:CONSOLE',
        text: '그거 이어서',
        source: 'REMOTE_CONSOLE',
        priorTurns,
      });

      expect(dependencies.router.dispatch).toHaveBeenCalledWith({
        source: 'REMOTE_CONSOLE',
        slackUserId: 'U1',
        text: '그거 이어서',
        agentTypeHint: undefined,
        priorTurns,
        ...(contextRefs ? { contextRefs } : {}),
      });
    },
  );

  it.each([
    ['초기', [], 0],
    [
      '미해결 2회',
      [
        {
          role: 'assistant' as const,
          text: '첫 질문?',
          agentType: null,
          agentRunId: null,
          timestampMs: 1,
        },
        {
          role: 'assistant' as const,
          text: '두 번째 질문?',
          agentType: null,
          agentRunId: null,
          timestampMs: 2,
        },
      ],
      2,
    ],
  ])(
    '입력 streak가 없으면 priorTurns의 %s를 conversational reply에 전달한다',
    async (_, priorTurns, unresolvedStreak) => {
      const dependencies = buildDependencies();
      dependencies.router.dispatch.mockRejectedValue(
        new RouterException({
          message: '분류 실패',
          code: RouterErrorCode.INTENT_CLASSIFY_FAILED,
        }),
      );
      dependencies.conversationalReply.reply.mockResolvedValue('답변');
      const usecase = new HandleConversationTurnUsecase(
        dependencies.router,
        dependencies.conversationMemory,
        dependencies.conversationalReply,
      );

      await usecase.execute({
        slackUserId: 'U1',
        conversationKey: 'U1:CONSOLE',
        text: '안녕',
        source: 'REMOTE_CONSOLE',
        priorTurns,
      });

      expect(dependencies.conversationalReply.reply).toHaveBeenCalledWith({
        text: '안녕',
        priorTurns,
        unresolvedStreak,
        conversationKey: 'U1:CONSOLE',
        slackUserId: 'U1',
      });
    },
  );

  // 2026-11-05 run 11599~11601 — 콘솔은 조회를 열지 않아 "최근 발송기록 확인해봐" 에 "확인할 수 없어" 만 답했다.
  it.each([
    ['REMOTE_CONSOLE', { slackUserId: 'U1' }],
    ['SLACK_MESSAGE', {}],
  ] as const)(
    '%s 대화 답변의 조회 열기(slackUserId 전달)는 콘솔에서만 한다',
    async (source, expected) => {
      const dependencies = buildDependencies();
      dependencies.router.dispatch.mockRejectedValue(
        new RouterException({
          message: '분류 실패',
          code: RouterErrorCode.INTENT_CLASSIFY_FAILED,
        }),
      );
      dependencies.conversationalReply.reply.mockResolvedValue('답변');
      const usecase = new HandleConversationTurnUsecase(
        dependencies.router,
        dependencies.conversationMemory,
        dependencies.conversationalReply,
      );

      await usecase.execute({
        slackUserId: 'U1',
        conversationKey: 'U1:CONSOLE',
        text: '최근 발송기록 확인해봐.',
        source,
        priorTurns: [],
      });

      const [input] = dependencies.conversationalReply.reply.mock.calls[0];
      expect(input.slackUserId).toBe(
        'slackUserId' in expected ? expected.slackUserId : undefined,
      );
    },
  );

  it('worker 성공 결과와 user/assistant 두 turn을 기억한다', async () => {
    const dependencies = buildDependencies();
    dependencies.router.dispatch.mockResolvedValue(workerResult);
    const usecase = new HandleConversationTurnUsecase(
      dependencies.router,
      dependencies.conversationMemory,
      dependencies.conversationalReply,
    );

    const result = await usecase.execute({
      slackUserId: 'U1',
      conversationKey: 'U1:CONSOLE',
      text: '오늘 계획 짜줘',
      source: 'REMOTE_CONSOLE',
    });

    expect(result).toEqual({ kind: 'WORKER_RAN', result: workerResult });
    expect(dependencies.router.dispatch).toHaveBeenCalledWith({
      slackUserId: 'U1',
      text: '오늘 계획 짜줘',
      source: 'REMOTE_CONSOLE',
      priorTurns: [],
    });
    expect(dependencies.conversationMemory.appendTurn).toHaveBeenCalledTimes(2);
    expect(dependencies.conversationMemory.appendTurn).toHaveBeenNthCalledWith(
      1,
      'U1:CONSOLE',
      expect.objectContaining({
        role: 'user',
        text: '오늘 계획 짜줘',
        agentType: AgentType.PM,
        agentRunId: 42,
      }),
    );
    expect(dependencies.conversationMemory.appendTurn).toHaveBeenNthCalledWith(
      2,
      'U1:CONSOLE',
      expect.objectContaining({
        role: 'assistant',
        // 사용자에게 보인 답변과 같은 텍스트 — buildDispatchReplyText 가 붙인 footer 포함.
        text: '오늘 계획을 정리했습니다.\n_실행 번호 `42` (다시 돌리기·의견 남기기에 써요)_',
        agentType: AgentType.PM,
        agentRunId: 42,
      }),
    );
  });

  it('분류 실패는 ConversationalReply로 답하고 두 turn을 기억한다', async () => {
    const dependencies = buildDependencies();
    const priorTurns = [
      {
        role: 'assistant' as const,
        text: '직전 답변',
        agentType: null,
        agentRunId: null,
        timestampMs: 1,
      },
    ];
    dependencies.router.dispatch.mockRejectedValue(
      new RouterException({
        message: '분류 실패',
        code: RouterErrorCode.INTENT_CLASSIFY_FAILED,
      }),
    );
    dependencies.conversationalReply.reply.mockResolvedValue(
      '대화로 답변했습니다.',
    );
    const usecase = new HandleConversationTurnUsecase(
      dependencies.router,
      dependencies.conversationMemory,
      dependencies.conversationalReply,
    );

    const result = await usecase.execute({
      slackUserId: 'U1',
      conversationKey: 'U1:CONSOLE',
      text: '안녕',
      source: 'REMOTE_CONSOLE',
      priorTurns,
      unresolvedStreak: 2,
    });

    expect(result).toEqual({ kind: 'REPLIED', text: '대화로 답변했습니다.' });
    expect(
      dependencies.conversationMemory.getRecentTurns,
    ).not.toHaveBeenCalled();
    expect(dependencies.conversationalReply.reply).toHaveBeenCalledWith({
      text: '안녕',
      priorTurns,
      unresolvedStreak: 2,
      conversationKey: 'U1:CONSOLE',
      slackUserId: 'U1',
    });
    expect(dependencies.conversationMemory.appendTurn).toHaveBeenCalledTimes(2);
    expect(dependencies.conversationMemory.appendTurn).toHaveBeenNthCalledWith(
      1,
      'U1:CONSOLE',
      expect.objectContaining({
        role: 'user',
        text: '안녕',
        agentType: null,
        agentRunId: null,
      }),
    );
    expect(dependencies.conversationMemory.appendTurn).toHaveBeenNthCalledWith(
      2,
      'U1:CONSOLE',
      expect.objectContaining({
        role: 'assistant',
        text: '대화로 답변했습니다.',
        agentType: null,
        agentRunId: null,
      }),
    );
  });

  it('분류 실패 외 예외는 그대로 throw한다', async () => {
    const dependencies = buildDependencies();
    const error = new RouterException({
      message: '지원하지 않는 worker',
      code: RouterErrorCode.UNSUPPORTED_AGENT_TYPE,
    });
    dependencies.router.dispatch.mockRejectedValue(error);
    const usecase = new HandleConversationTurnUsecase(
      dependencies.router,
      dependencies.conversationMemory,
      dependencies.conversationalReply,
    );

    await expect(
      usecase.execute({
        slackUserId: 'U1',
        conversationKey: 'U1:CONSOLE',
        text: '실행해줘',
        source: 'REMOTE_CONSOLE',
      }),
    ).rejects.toBe(error);
    expect(dependencies.conversationalReply.reply).not.toHaveBeenCalled();
    expect(dependencies.conversationMemory.appendTurn).not.toHaveBeenCalled();
  });
  it('agentTypeHint 지목으로 text 가 비면 빈 user turn 을 남기지 않는다', async () => {
    const dependencies = buildDependencies();
    dependencies.router.dispatch.mockResolvedValue(workerResult);
    const usecase = new HandleConversationTurnUsecase(
      dependencies.router,
      dependencies.conversationMemory,
      dependencies.conversationalReply,
    );

    await usecase.execute({
      slackUserId: 'U1',
      conversationKey: 'U1:CONSOLE',
      text: '',
      source: 'REMOTE_CONSOLE',
      agentTypeHint: AgentType.PM,
    });

    // 빈 user turn 은 분류기 prompt 에 빈 줄로 들어가고 5턴 한도의 한 칸을 먹는다.
    expect(dependencies.conversationMemory.appendTurn).toHaveBeenCalledTimes(1);
    expect(dependencies.conversationMemory.appendTurn).toHaveBeenCalledWith(
      'U1:CONSOLE',
      expect.objectContaining({ role: 'assistant' }),
    );
  });

  it('shouldRemember=false 인 선행 worker turn 은 기억하지 않는다', async () => {
    const dependencies = buildDependencies();
    dependencies.router.dispatch.mockResolvedValue(workerResult);
    const usecase = new HandleConversationTurnUsecase(
      dependencies.router,
      dependencies.conversationMemory,
      dependencies.conversationalReply,
    );

    const result = await usecase.execute({
      slackUserId: 'U1',
      conversationKey: 'U1:CONSOLE',
      text: '--recent 7d',
      source: 'REMOTE_CONSOLE',
      agentTypeHint: AgentType.IMPACT_REPORTER,
      shouldRemember: false,
    });

    expect(result).toEqual({ kind: 'WORKER_RAN', result: workerResult });
    expect(dependencies.conversationMemory.appendTurn).not.toHaveBeenCalled();
  });
  it('기억 기록이 실패해도 worker 성공 결과를 예외로 뒤집지 않는다', async () => {
    const dependencies = buildDependencies();
    dependencies.router.dispatch.mockResolvedValue(workerResult);
    dependencies.conversationMemory.appendTurn.mockRejectedValue(
      new Error('redis down'),
    );
    const usecase = new HandleConversationTurnUsecase(
      dependencies.router,
      dependencies.conversationMemory,
      dependencies.conversationalReply,
    );

    // 여기서 throw 하면 orchestrator 가 rejected 를 발행해, 이미 부수효과를 낸 실행을
    // 사용자가 실패로 읽고 재실행한다.
    const result = await usecase.execute({
      slackUserId: 'U1',
      conversationKey: 'U1:CONSOLE',
      text: '오늘 계획 짜줘',
      source: 'REMOTE_CONSOLE',
    });

    expect(result).toEqual({ kind: 'WORKER_RAN', result: workerResult });
  });
});
