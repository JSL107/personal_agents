import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { AgentRunService } from '../../agent-run/application/agent-run.service';
import {
  UNTRUSTED_INPUT_END,
  UNTRUSTED_INPUT_NOTICE,
  UNTRUSTED_INPUT_START,
} from '../../common/llm/untrusted-input.util';
import { stubOf } from '../../common/testing/stub.helper';
import { ModelRouterUsecase } from '../../model-router/application/model-router.usecase';
import {
  AgentType,
  CompletionResponse,
  ModelProviderName,
} from '../../model-router/domain/model-router.type';
import { ConversationMemoryService } from '../../router/application/conversation-memory.service';
import { ConsoleTodoKind } from '../domain/briefing.type';
import { CONSOLE_CHANNEL_ID } from '../domain/console-conversation.constant';
import { BuildPresidentBriefingUsecase } from './build-president-briefing.usecase';
import { GenerateMascotChatterUsecase } from './generate-mascot-chatter.usecase';
import { SuggestNextWorkUsecase } from './suggest-next-work.usecase';

const OWNER_ID = 'U_OWNER';
const MEMORY_KEY = `${OWNER_ID}:${CONSOLE_CHANNEL_ID}`;
const FIRST_SUGGESTION = {
  agentType: AgentType.PM,
  displayName: 'PM',
  reason: '오늘 계획을 세울 차례',
};
const SECOND_SUGGESTION = {
  agentType: AgentType.CODE_REVIEWER,
  displayName: '코드 리뷰어',
  reason: '검토할 PR이 남음',
};

const CANDIDATE_SOURCE = `[이 한 마디를 만들 때 본 제안 후보: 오늘 계획(PM) — 오늘 계획을 세울 차례 / 코드 리뷰(CODE_REVIEWER) — 검토할 PR이 남음]`;

// 5분 넘게 걸린 실행으로 만들어 EVENTS 의 「오래 걸린 일」 거름을 통과시킨다.
const LONG_AGO = new Date(Date.now() - 10 * 60_000);

const FINISHED_RUN = {
  runId: 1,
  agentType: AgentType.INVEST,
  triggerType: null,
  status: 'SUCCEEDED',
  startedAt: LONG_AGO,
  endedAt: new Date(),
  summary: null,
};

const completion = (text: string): CompletionResponse => ({
  text,
  modelUsed: 'test-model',
  provider: ModelProviderName.CHATGPT,
});

describe('GenerateMascotChatterUsecase', () => {
  let usecase: GenerateMascotChatterUsecase;
  let modelRouter: { route: jest.Mock };
  let briefing: { execute: jest.Mock };
  let suggestions: { execute: jest.Mock };
  let runs: { findFinishedRunsSince: jest.Mock; findActiveRuns: jest.Mock };
  let memory: {
    buildKey: jest.Mock;
    getRecentTurns: jest.Mock;
    appendTurn: jest.Mock;
  };

  beforeEach(async () => {
    modelRouter = {
      route: jest
        .fn()
        .mockResolvedValue(
          completion(
            '{"line":"오늘 할 일을 살펴볼까?","suggestionIndex":1,"asks":true}',
          ),
        ),
    };
    briefing = {
      execute: jest.fn().mockResolvedValue({
        todos: [
          {
            kind: ConsoleTodoKind.APPROVAL,
            label: '승인 1건',
            detail: '',
            targets: [],
          },
        ],
      }),
    };
    suggestions = {
      execute: jest.fn().mockResolvedValue({
        suggestions: [FIRST_SUGGESTION, SECOND_SUGGESTION],
        skippedUnknownCycle: 0,
        alsoDueCount: 0,
      }),
    };
    runs = {
      findFinishedRunsSince: jest.fn().mockResolvedValue([]),
      findActiveRuns: jest.fn().mockResolvedValue([]),
    };
    memory = {
      buildKey: jest.fn().mockReturnValue(MEMORY_KEY),
      getRecentTurns: jest.fn().mockResolvedValue([]),
      appendTurn: jest.fn().mockResolvedValue(undefined),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        GenerateMascotChatterUsecase,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) =>
              key === 'CONSOLE_OWNER_SLACK_USER_ID' ? OWNER_ID : undefined,
            ),
          },
        },
        { provide: BuildPresidentBriefingUsecase, useValue: briefing },
        { provide: ConversationMemoryService, useValue: memory },
        { provide: SuggestNextWorkUsecase, useValue: suggestions },
        { provide: ModelRouterUsecase, useValue: modelRouter },
        { provide: AgentRunService, useValue: runs },
      ],
    }).compile();
    usecase = moduleRef.get(GenerateMascotChatterUsecase);
  });

  it('정상 JSON의 한 마디와 후보를 매핑하고 표시 확인 전에는 기억하지 않는다', async () => {
    const result = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'IDLE',
    });

    expect(result).toEqual({
      chatterId: expect.any(String),
      line: '오늘 할 일을 살펴볼까?',
      suggestion: FIRST_SUGGESTION,
      asks: true,
      hasEvents: false,
    });
    expect(memory.buildKey).toHaveBeenCalledWith({
      slackUserId: OWNER_ID,
      channelId: CONSOLE_CHANNEL_ID,
    });
    expect(memory.appendTurn).not.toHaveBeenCalled();
    expect(await usecase.confirmShown(result.chatterId!)).toBe(true);
    expect(memory.appendTurn).toHaveBeenCalledWith(MEMORY_KEY, {
      role: 'assistant',
      text: `오늘 할 일을 살펴볼까?\n[이 한 마디를 만들 때 본 할 일: APPROVAL: 승인 1건]\n${CANDIDATE_SOURCE}`,
      agentType: null,
      agentRunId: null,
      timestampMs: expect.any(Number),
    });
  });

  // 2026-11-06 run 11773 — "PR #3668 할 일 있어" 를 두 번 말한 뒤 "지금 무슨말이야?" 에 출처를 몰라 사과만 했다.
  it('할 일을 보고 만든 한 마디는 그 할 일의 상세·대상까지 함께 기억한다', async () => {
    briefing.execute.mockResolvedValue({
      todos: [
        {
          kind: ConsoleTodoKind.PR_REVIEW,
          label: 'PR #3668 리뷰 회수',
          detail: '2일째',
          targets: [
            {
              label: 'acme/workspace #3668 · 지적 2건',
              pullNumber: 3668,
              url: 'https://github.com/acme/workspace/pull/3668',
            },
          ],
        },
      ],
    });
    modelRouter.route.mockResolvedValue(
      completion(
        '{"line":"PR #3668 할 일 있어","suggestionIndex":null,"asks":false}',
      ),
    );

    const result = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'IDLE',
    });
    await usecase.confirmShown(result.chatterId!);

    const sourceLine =
      'PR_REVIEW: PR #3668 리뷰 회수 (2일째) — acme/workspace #3668 · 지적 2건';
    const [call] = modelRouter.route.mock.calls[0] as [
      { request: { prompt: string } },
    ];
    expect(call.request.prompt).toContain(sourceLine);
    expect(memory.appendTurn).toHaveBeenCalledWith(
      MEMORY_KEY,
      expect.objectContaining({
        role: 'assistant',
        text: `PR #3668 할 일 있어\n[이 한 마디를 만들 때 본 할 일: ${sourceLine}]\n${CANDIDATE_SOURCE}`,
      }),
    );
  });

  // 리뷰 할 일 대상은 전건이 오는데, 다 실으면 기억 문장이 이전 발화 상한(1,500자)에 잘려 근거가 사라진다.
  it('할 일 대상은 3건까지만 싣고 나머지는 건수로 줄인다', async () => {
    briefing.execute.mockResolvedValue({
      todos: [
        {
          kind: ConsoleTodoKind.PR_REVIEW,
          label: 'PR 리뷰 회수 5건',
          detail: '오늘',
          targets: [1, 2, 3, 4, 5].map((pullNumber) => ({
            label: `acme/workspace #${pullNumber} · 지적 1건`,
            pullNumber,
            url: `https://github.com/acme/workspace/pull/${pullNumber}`,
          })),
        },
      ],
    });

    const result = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'IDLE',
    });
    await usecase.confirmShown(result.chatterId!);

    expect(memory.appendTurn).toHaveBeenCalledWith(
      MEMORY_KEY,
      expect.objectContaining({
        text: expect.stringContaining(
          '— acme/workspace #1 · 지적 1건, acme/workspace #2 · 지적 1건, acme/workspace #3 · 지적 1건 외 2건]',
        ),
      }),
    );
  });

  it('할 일·제안 후보가 없을 때 만든 한 마디는 문장만 기억한다', async () => {
    briefing.execute.mockResolvedValue({ todos: [] });
    suggestions.execute.mockResolvedValue({
      suggestions: [],
      skippedUnknownCycle: 0,
      alsoDueCount: 0,
    });

    const result = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'IDLE',
    });
    await usecase.confirmShown(result.chatterId!);

    expect(memory.appendTurn).toHaveBeenCalledWith(
      MEMORY_KEY,
      expect.objectContaining({ text: '오늘 할 일을 살펴볼까?' }),
    );
  });

  // 2026-11-17 콘솔 — 사용자 답 없이 "Delay Report도 볼까?" → "32일째인 Art Job Feed도 볼까?" 로 제안을 이어
  // 붙였고, "무슨말이야?" 에는 '32일째' 의 출처를 몰라 사과만 했다.
  describe('제안 후보 근거와 연속 제안', () => {
    const ART_JOB_FEED_SUGGESTION = {
      agentType: AgentType.ART_JOB_FEED,
      displayName: 'Art Job Feed',
      reason: '32일째 안 했어요 (보통 1일마다 하던 일)',
    };
    const promptOf = (callIndex: number): string =>
      (
        modelRouter.route.mock.calls[callIndex] as [
          { request: { prompt: string } },
        ]
      )[0].request.prompt;

    beforeEach(() => {
      briefing.execute.mockResolvedValue({ todos: [] });
      suggestions.execute.mockResolvedValue({
        suggestions: [ART_JOB_FEED_SUGGESTION],
        skippedUnknownCycle: 0,
        alsoDueCount: 0,
      });
      modelRouter.route.mockResolvedValue(
        completion(
          '{"line":"32일째인 Art Job Feed도 볼까?","suggestionIndex":null,"asks":true}',
        ),
      );
    });

    it('문장으로만 꺼낸 후보도 이름과 사유를 기억해 되물으면 답할 수 있게 한다', async () => {
      const result = await usecase.execute({
        declinedAgentTypes: [],
        trigger: 'IDLE',
      });
      await usecase.confirmShown(result.chatterId!);

      const [, turn] = memory.appendTurn.mock.calls[0] as [
        string,
        { text: string },
      ];
      expect(turn.text).toBe(
        '32일째인 Art Job Feed도 볼까?\n[이 한 마디를 만들 때 본 제안 후보: 원화 공고 관리(ART_JOB_FEED) — 32일째 안 했어요 (보통 1일마다 하던 일)]',
      );
    });

    it('사용자 답 없이 후보를 본 한 마디가 이미 있으면 다음 한 마디에는 후보를 싣지 않는다', async () => {
      const first = await usecase.execute({
        declinedAgentTypes: [],
        trigger: 'IDLE',
      });
      await usecase.confirmShown(first.chatterId!);
      const [, firstTurn] = memory.appendTurn.mock.calls[0] as [
        string,
        { text: string },
      ];
      memory.getRecentTurns.mockResolvedValue([
        { role: 'user', text: '오늘 뭐 해?', timestampMs: 1 },
        { role: 'assistant', text: firstTurn.text, timestampMs: 2 },
      ]);
      modelRouter.route.mockResolvedValue(
        completion('{"line":"오늘도 힘내","suggestionIndex":1,"asks":false}'),
      );

      const second = await usecase.execute({
        declinedAgentTypes: [],
        trigger: 'IDLE',
      });

      expect(promptOf(0)).toContain('원화 공고 관리 (ART_JOB_FEED)');
      expect(promptOf(1)).not.toContain('ART_JOB_FEED');
      expect(suggestions.execute).toHaveBeenCalledTimes(1);
      expect(second.suggestion).toBeNull();
    });

    it('사용자가 그 뒤에 답했으면 다시 후보를 싣는다', async () => {
      memory.getRecentTurns.mockResolvedValue([
        {
          role: 'assistant',
          text: '리뷰 볼까?\n[이 한 마디를 만들 때 본 제안 후보: PM(PM) — 오늘 계획을 세울 차례]',
          timestampMs: 1,
        },
        { role: 'user', text: '무슨말이야?', timestampMs: 2 },
        { role: 'assistant', text: '내가 헷갈리게 말했어.', timestampMs: 3 },
      ]);

      await usecase.execute({ declinedAgentTypes: [], trigger: 'IDLE' });

      expect(promptOf(0)).toContain('원화 공고 관리 (ART_JOB_FEED)');
    });
  });

  it('코드펜스와 앞뒤 설명이 섞인 JSON도 추출한다', async () => {
    modelRouter.route.mockResolvedValue(
      completion(
        '아래 한 마디야.\n```json\n{"line":"잠깐 쉬어도 좋아!","suggestionIndex":null,"asks":false}\n```\n이상!',
      ),
    );

    const result = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'IDLE',
    });

    expect(result).toEqual({
      chatterId: expect.any(String),
      line: '잠깐 쉬어도 좋아!',
      suggestion: null,
      asks: false,
      hasEvents: false,
    });
  });

  it.each([0, 3, 1.5, '1'])(
    '후보 범위 밖이거나 정수가 아닌 suggestionIndex %s는 버리고 한 마디는 유지한다',
    async (suggestionIndex) => {
      modelRouter.route.mockResolvedValue(
        completion(
          JSON.stringify({
            line: '같이 살펴보자!',
            suggestionIndex,
            asks: false,
          }),
        ),
      );

      const result = await usecase.execute({
        declinedAgentTypes: [],
        trigger: 'IDLE',
      });

      expect(result).toEqual({
        chatterId: expect.any(String),
        line: '같이 살펴보자!',
        suggestion: null,
        asks: false,
        hasEvents: false,
      });
      expect(memory.appendTurn).not.toHaveBeenCalled();
    },
  );

  it('81자인 line은 자르지 않고 INVALID_LINE으로 처리하며 기억하지 않는다', async () => {
    modelRouter.route.mockResolvedValue(
      completion(
        JSON.stringify({
          line: '가'.repeat(81),
          suggestionIndex: 1,
          asks: true,
        }),
      ),
    );

    const result = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'IDLE',
    });

    expect(result).toEqual({
      chatterId: null,
      line: null,
      suggestion: null,
      asks: false,
      hasEvents: false,
      reason: 'INVALID_LINE',
    });
    expect(memory.appendTurn).not.toHaveBeenCalled();
  });

  it('깨진 JSON은 INVALID_JSON으로 돌려주고 기억하지 않는다', async () => {
    modelRouter.route.mockResolvedValue(completion('{"line":'));

    await expect(
      usecase.execute({ declinedAgentTypes: [], trigger: 'IDLE' }),
    ).resolves.toEqual({
      chatterId: null,
      line: null,
      suggestion: null,
      asks: false,
      hasEvents: false,
      reason: 'INVALID_JSON',
    });
    expect(memory.appendTurn).not.toHaveBeenCalled();
  });

  it('line의 CR과 LF를 공백으로 바꾸고 asks가 boolean이 아니면 false로 둔다', async () => {
    modelRouter.route.mockResolvedValue(
      completion(JSON.stringify({ line: '앞\r뒤\n끝', asks: 'true' })),
    );

    const result = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'IDLE',
    });

    expect(result).toEqual({
      chatterId: expect.any(String),
      line: '앞 뒤 끝',
      suggestion: null,
      asks: false,
      hasEvents: false,
    });
  });

  it('모델 호출 예외는 MODEL_FAILED 결과로 돌려준다', async () => {
    modelRouter.route.mockRejectedValue(new Error('model unavailable'));

    await expect(
      usecase.execute({ declinedAgentTypes: [], trigger: 'IDLE' }),
    ).resolves.toEqual({
      chatterId: null,
      line: null,
      suggestion: null,
      asks: false,
      hasEvents: false,
      reason: 'MODEL_FAILED',
    });
    expect(memory.appendTurn).not.toHaveBeenCalled();
  });

  it('알 수 없는 ID와 두 번째 확인은 기억하지 않는다', async () => {
    const result = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'IDLE',
    });

    expect(await usecase.confirmShown('unknown')).toBe(false);
    expect(memory.appendTurn).not.toHaveBeenCalled();
    expect(await usecase.confirmShown(result.chatterId!)).toBe(true);
    expect(await usecase.confirmShown(result.chatterId!)).toBe(false);
    expect(memory.appendTurn).toHaveBeenCalledTimes(1);
  });

  it('5분이 지난 한 마디는 기억하지 않는다', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      const result = await usecase.execute({
        declinedAgentTypes: [],
        trigger: 'IDLE',
      });
      now.mockReturnValue(1_000 + 5 * 60 * 1000);

      expect(await usecase.confirmShown(result.chatterId!)).toBe(false);
      expect(memory.appendTurn).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
    }
  });

  it('새 한 마디가 이전 표시 대기 항목을 대체한다', async () => {
    const first = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'IDLE',
    });
    const second = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'IDLE',
    });

    expect(first.chatterId).not.toBe(second.chatterId);
    expect(await usecase.confirmShown(first.chatterId!)).toBe(false);
    expect(await usecase.confirmShown(second.chatterId!)).toBe(true);
    expect(memory.appendTurn).toHaveBeenCalledTimes(1);
  });

  it('기억 저장이 실패하면 false를 반환하고 재시도해 중복 저장하지 않는다', async () => {
    memory.appendTurn.mockRejectedValue(new Error('memory unavailable'));
    const result = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'IDLE',
    });

    expect(await usecase.confirmShown(result.chatterId!)).toBe(false);
    expect(await usecase.confirmShown(result.chatterId!)).toBe(false);
    expect(memory.appendTurn).toHaveBeenCalledTimes(1);
  });

  it('거절한 후보를 프롬프트에서 빼고 남은 후보를 1번으로 매핑한다', async () => {
    const result = await usecase.execute({
      declinedAgentTypes: [AgentType.PM],
      trigger: 'IDLE',
    });

    expect(result.suggestion).toEqual(SECOND_SUGGESTION);
    const request = modelRouter.route.mock.calls[0][0] as {
      request: { prompt: string };
    };
    expect(request.request.prompt).toContain(SECOND_SUGGESTION.reason);
    expect(request.request.prompt).not.toContain(FIRST_SUGGESTION.reason);
  });

  it('브리핑과 제안 조회가 실패해도 모델의 한 마디는 생성한다', async () => {
    briefing.execute.mockRejectedValue(new Error('briefing unavailable'));
    suggestions.execute.mockRejectedValue(new Error('suggestions unavailable'));

    const result = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'IDLE',
    });

    expect(result.line).toBe('오늘 할 일을 살펴볼까?');
    expect(result.suggestion).toBeNull();
    expect(modelRouter.route).toHaveBeenCalledTimes(1);
  });

  it('진행 중인 두 요청은 모델 호출 하나를 공유한다', async () => {
    let releaseCompletion: (value: CompletionResponse) => void = () =>
      undefined;
    const pendingCompletion = new Promise<CompletionResponse>((resolve) => {
      releaseCompletion = resolve;
    });
    modelRouter.route.mockReturnValue(pendingCompletion);

    const first = usecase.execute({ declinedAgentTypes: [], trigger: 'IDLE' });
    const second = usecase.execute({ declinedAgentTypes: [], trigger: 'IDLE' });
    releaseCompletion(
      completion(
        '{"line":"오늘도 잘하고 있어!","suggestionIndex":null,"asks":false}',
      ),
    );
    const results = await Promise.all([first, second]);

    expect(modelRouter.route).toHaveBeenCalledTimes(1);
    expect(results[0]).toEqual(results[1]);
  });

  it('외부 맥락은 untrusted 마커로 감싸고 systemPrompt에 NOTICE를 둔다', async () => {
    memory.getRecentTurns.mockResolvedValue([
      {
        role: 'user',
        text: '방금 그 작업은 어떻게 됐어?',
        agentType: null,
        agentRunId: null,
        timestampMs: Date.now(),
      },
    ]);

    await usecase.execute({ declinedAgentTypes: [], trigger: 'IDLE' });

    const call = modelRouter.route.mock.calls[0][0] as {
      agentType: AgentType;
      noContractPreamble: boolean;
      request: { prompt: string; systemPrompt: string; outputSchema?: unknown };
    };
    expect(call.agentType).toBe(AgentType.PM);
    expect(call.noContractPreamble).toBe(true);
    expect(call.request.outputSchema).toBeUndefined();
    expect(call.request.prompt).toContain(UNTRUSTED_INPUT_START);
    expect(call.request.prompt).toContain(UNTRUSTED_INPUT_END);
    expect(call.request.prompt).toContain('승인 1건');
    expect(call.request.prompt).toContain('방금 그 작업은 어떻게 됐어?');
    expect(call.request.prompt).toContain(FIRST_SUGGESTION.reason);
    expect(call.request.systemPrompt).toContain(UNTRUSTED_INPUT_NOTICE);
  });

  it('EVENTS에 보고할 종료 작업이 없으면 모델을 호출하지 않는다', async () => {
    runs.findFinishedRunsSince.mockResolvedValue([
      {
        runId: 1,
        agentType: AgentType.HUMANIZER,
        triggerType: 'REPORT_HUMANIZE',
        status: 'SUCCEEDED',
        startedAt: LONG_AGO,
        endedAt: new Date(),
        summary: null,
      },
    ]);

    const result = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'EVENTS',
    });

    expect(result).toEqual({
      chatterId: null,
      line: null,
      suggestion: null,
      asks: false,
      hasEvents: false,
      reason: 'NOTHING_TO_SAY',
    });
    expect(modelRouter.route).not.toHaveBeenCalled();
  });

  it('EVENTS는 최대 6건을 표시명과 함께 untrusted 블록에 넣는다', async () => {
    runs.findFinishedRunsSince.mockResolvedValue(
      Array.from({ length: 8 }, (_, index) => ({
        runId: index + 1,
        agentType: AgentType.PM,
        triggerType: 'SLACK_COMMAND_TODAY',
        status: 'SUCCEEDED',
        startedAt: LONG_AGO,
        endedAt: new Date(),
        summary: `요약${index + 1}`,
      })),
    );

    const result = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'EVENTS',
    });

    expect(result.hasEvents).toBe(true);
    const request = modelRouter.route.mock.calls[0][0].request as {
      prompt: string;
      systemPrompt: string;
    };
    const untrusted = request.prompt
      .split(UNTRUSTED_INPUT_START)[1]
      .split(UNTRUSTED_INPUT_END)[0];
    expect(untrusted).toContain('[끝난 일] 오늘 계획 성공');
    expect(untrusted).toContain('요약6');
    expect(untrusted).not.toContain('요약7');
    expect(request.systemPrompt).toContain('끝난 일');
  });

  // PR #1101 — 한 마디가 PR 번호·오류 원문을 빼고 말하므로, 되물을 때 쓸 근거를 기억에 남긴다.
  it('끝난 작업을 보고 만든 한 마디는 그 작업 줄과 오류 원문까지 함께 기억한다', async () => {
    runs.findFinishedRunsSince.mockResolvedValue([
      {
        runId: 1,
        agentType: AgentType.CODE_REVIEWER,
        triggerType: 'SLACK_COMMAND_REVIEW_PR',
        status: 'FAILED',
        startedAt: LONG_AGO,
        endedAt: new Date(),
        summary: 'PR #1079 조회 실패: other side closed',
      },
    ]);
    modelRouter.route.mockResolvedValueOnce(
      completion(
        JSON.stringify({
          line: '코드 리뷰가 내용을 못 불러왔어, 하아?',
          suggestionIndex: null,
          asks: false,
        }),
      ),
    );

    const result = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'EVENTS',
    });
    expect(await usecase.confirmShown(result.chatterId!)).toBe(true);

    const remembered = memory.appendTurn.mock.calls[0][1].text as string;
    expect(remembered).toContain('[이 한 마디를 만들 때 본 작업: [끝난 일] ');
    expect(remembered).toContain('PR #1079 조회 실패: other side closed');
  });

  it('EVENTS는 5분 넘게 걸린 실행만 알리고 짧은 실행뿐이면 모델을 부르지 않는다', async () => {
    const endedAt = new Date();
    const runOf = (summary: string, seconds: number) => ({
      runId: 1,
      agentType: AgentType.CODE_REVIEWER,
      triggerType: null,
      status: 'FAILED',
      startedAt: new Date(endedAt.getTime() - seconds * 1000),
      endedAt,
      summary,
    });
    runs.findFinishedRunsSince.mockResolvedValue([
      runOf('긴 실행', 300),
      runOf('짧은 실행', 299),
    ]);

    await usecase.execute({ declinedAgentTypes: [], trigger: 'EVENTS' });
    const prompt = modelRouter.route.mock.calls[0][0].request.prompt as string;
    expect(prompt).toContain('긴 실행');
    expect(prompt).not.toContain('짧은 실행');

    modelRouter.route.mockClear();
    runs.findFinishedRunsSince.mockResolvedValue([runOf('짧은 실행', 299)]);
    const quiet = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'EVENTS',
    });
    expect(quiet.reason).toBe('NOTHING_TO_SAY');
    expect(modelRouter.route).not.toHaveBeenCalled();
  });

  it('앱이 알린 것으로 치는 시각 이후와 직접 시킨 실행은 읽지 않는다', async () => {
    const until = new Date('2026-12-30T03:00:00.250Z');
    const at = (runId: number, offsetMs: number) => ({
      ...FINISHED_RUN,
      runId,
      endedAt: new Date(until.getTime() + offsetMs),
      summary: `실행${runId}`,
    });
    runs.findFinishedRunsSince.mockResolvedValue([
      at(1, 0),
      at(2, -1),
      at(3, -2),
    ]);

    await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'RETURN',
      until,
      excludeRunIds: ['3'],
    });

    const prompt = modelRouter.route.mock.calls[0][0].request.prompt as string;
    expect(prompt).toContain('실행2');
    expect(prompt).not.toContain('실행1');
    expect(prompt).not.toContain('실행3');
  });

  // #1073 — 할 일 재촉과 "~도 볼까?" 제안이 방해된다는 지적으로 말 걸기를 껐었다.
  it.each(['EVENTS', 'RETURN'] as const)(
    '%s에는 할 일과 제안 후보를 싣지 않는다',
    async (trigger) => {
      runs.findFinishedRunsSince.mockResolvedValue([FINISHED_RUN]);

      const result = await usecase.execute({ declinedAgentTypes: [], trigger });

      const prompt = modelRouter.route.mock.calls[0][0].request
        .prompt as string;
      expect(prompt).not.toContain('승인 1건');
      expect(prompt).not.toContain(FIRST_SUGGESTION.reason);
      expect(result.suggestion).toBeNull();
      expect(briefing.execute).not.toHaveBeenCalled();
      expect(suggestions.execute).not.toHaveBeenCalled();
    },
  );

  it('RETURN은 그사이 끝난 일이 없으면 인사하지 않는다', async () => {
    const result = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'RETURN',
    });
    expect(result.reason).toBe('NOTHING_TO_SAY');
    expect(modelRouter.route).not.toHaveBeenCalled();
  });

  it('RETURN은 120자를 허용하고 121자는 INVALID_LINE으로 처리한다', async () => {
    runs.findFinishedRunsSince.mockResolvedValue([FINISHED_RUN]);
    modelRouter.route.mockResolvedValueOnce(
      completion(
        JSON.stringify({ line: '가'.repeat(120), suggestionIndex: null }),
      ),
    );
    const valid = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'RETURN',
    });
    expect(valid.line).toHaveLength(120);
    expect(valid.hasEvents).toBe(true);

    modelRouter.route.mockResolvedValueOnce(
      completion(
        JSON.stringify({ line: '가'.repeat(121), suggestionIndex: null }),
      ),
    );
    const invalid = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'RETURN',
    });
    expect(invalid.reason).toBe('INVALID_LINE');
  });

  it('PROGRESS는 2분 넘은 실행이 없으면 모델을 호출하지 않는다', async () => {
    runs.findActiveRuns.mockResolvedValue([
      { agentType: AgentType.PM, startedAt: new Date(Date.now() - 90_000) },
    ]);

    const result = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'PROGRESS',
    });

    expect(result.reason).toBe('NOTHING_TO_SAY');
    expect(modelRouter.route).not.toHaveBeenCalled();
  });

  // PR #1106 — 영어 표시명을 넘기면 모델이 매번 다르게 번역했다. Slack 과 같은 이름표를 넘긴다.
  it('PROGRESS는 2분 넘은 실행을 작업 이름표와 경과 분으로 넘긴다', async () => {
    runs.findActiveRuns.mockResolvedValue([
      {
        agentType: AgentType.PO_SHADOW,
        startedAt: new Date(Date.now() - 12 * 60_000 - 5_000),
      },
    ]);

    await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'PROGRESS',
    });

    const request = modelRouter.route.mock.calls[0][0].request as {
      prompt: string;
    };
    expect(request.prompt).toContain('[진행 중] PO 피드백 12분째');
    expect(request.prompt).not.toContain('PO Shadow');
  });

  it('끝난 일 조회가 실패하면 말할 거리 없음과 구분해 CONTEXT_FAILED 로 답하고 모델을 부르지 않는다', async () => {
    runs.findFinishedRunsSince.mockRejectedValue(new Error('db unavailable'));

    const result = await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'EVENTS',
    });

    expect(result.reason).toBe('CONTEXT_FAILED');
    expect(result.line).toBeNull();
    expect(modelRouter.route).not.toHaveBeenCalled();
  });

  it('since가 미래 또는 24시간보다 오래되면 24시간 전으로 제한한다', async () => {
    const now = Date.now();
    runs.findFinishedRunsSince.mockResolvedValue([]);

    await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'EVENTS',
      since: new Date(now + 60_000),
    });
    await usecase.execute({
      declinedAgentTypes: [],
      trigger: 'EVENTS',
      since: new Date(now - 25 * 60 * 60_000),
    });

    for (const [query] of runs.findFinishedRunsSince.mock.calls) {
      expect(query.limit).toBe(200);
      expect(query.since.getTime()).toBeGreaterThanOrEqual(
        now - 24 * 60 * 60_000 - 1_000,
      );
      expect(query.since.getTime()).toBeLessThanOrEqual(
        now - 24 * 60 * 60_000 + 1_000,
      );
    }
  });

  it('다른 trigger 동시 호출은 각각 생성하고 같은 trigger만 공유한다', async () => {
    let releaseCompletion: (value: CompletionResponse) => void = () =>
      undefined;
    const pendingCompletion = new Promise<CompletionResponse>((resolve) => {
      releaseCompletion = resolve;
    });
    modelRouter.route.mockReturnValue(pendingCompletion);
    runs.findFinishedRunsSince.mockResolvedValue([
      {
        runId: 1,
        agentType: AgentType.PM,
        triggerType: null,
        status: 'FAILED',
        startedAt: LONG_AGO,
        endedAt: new Date(),
        summary: '실패',
      },
    ]);

    const idle = usecase.execute({ declinedAgentTypes: [], trigger: 'IDLE' });
    const events = usecase.execute({
      declinedAgentTypes: [],
      trigger: 'EVENTS',
    });
    const duplicate = usecase.execute({
      declinedAgentTypes: [],
      trigger: 'EVENTS',
    });
    releaseCompletion(completion('{"line":"보고할게","suggestionIndex":null}'));
    await Promise.all([idle, events, duplicate]);

    expect(modelRouter.route).toHaveBeenCalledTimes(2);
  });

  describe('호출 결과 로그', () => {
    let log: jest.SpyInstance;
    let warn: jest.SpyInstance;

    beforeEach(() => {
      log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    });

    afterEach(() => {
      log.mockRestore();
      warn.mockRestore();
    });

    const resultLines = (): string[] =>
      log.mock.calls
        .map(([message]) => String(message))
        .filter((message) => message.startsWith('우사기 한 마디 —'));

    it('성공은 계기와 글자 수를, 실패는 사유를 한 줄 남긴다', async () => {
      modelRouter.route.mockResolvedValueOnce(
        completion('{"line":"안녕","suggestionIndex":null}'),
      );
      await usecase.execute({ declinedAgentTypes: [], trigger: 'IDLE' });
      runs.findFinishedRunsSince.mockResolvedValue([]);
      await usecase.execute({ declinedAgentTypes: [], trigger: 'EVENTS' });

      expect(resultLines()).toEqual([
        '우사기 한 마디 — 계기 IDLE · 성공 2자',
        '우사기 한 마디 — 계기 EVENTS · NOTHING_TO_SAY',
      ]);
    });

    it('진행 중인 요청을 공유한 호출도 한 줄 남기고, 생성 결과는 한 번만 남긴다', async () => {
      let releaseCompletion: (value: CompletionResponse) => void = () =>
        undefined;
      modelRouter.route.mockReturnValue(
        new Promise<CompletionResponse>((resolve) => {
          releaseCompletion = resolve;
        }),
      );

      const first = usecase.execute({
        declinedAgentTypes: [],
        trigger: 'IDLE',
      });
      const shared = usecase.execute({
        declinedAgentTypes: [],
        trigger: 'IDLE',
      });
      releaseCompletion(completion('{"line":"안녕","suggestionIndex":null}'));
      await Promise.all([first, shared]);

      expect(resultLines()).toEqual([
        '우사기 한 마디 — 계기 IDLE · 진행 중인 요청 결과 공유',
        '우사기 한 마디 — 계기 IDLE · 성공 2자',
      ]);
    });

    it('생성이 예외로 끝나면 경고를 남기고 예외를 그대로 던진다', async () => {
      const failure = new Error('boom');
      jest
        .spyOn(
          stubOf<{ generate: () => Promise<unknown> }>(usecase),
          'generate',
        )
        .mockRejectedValueOnce(failure);

      await expect(
        usecase.execute({ declinedAgentTypes: [], trigger: 'IDLE' }),
      ).rejects.toBe(failure);
      expect(warn).toHaveBeenCalledWith(
        '우사기 한 마디 — 계기 IDLE · 예외 Error: boom',
      );
    });
  });
});
