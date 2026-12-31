import { AgentRunService } from '../../agent-run/application/agent-run.service';
import { ModelRouterUsecase } from '../../model-router/application/model-router.usecase';
import { SlackService } from '../../slack/slack.service';
import {
  createDebateSession,
  DebateMode,
  Participant,
  StepKind,
} from '../domain/bot-lounge';
import { DebateFinishReason as FinishReason } from '../domain/bot-lounge';
import { FinishDebateUsecase } from './finish-debate.usecase';

const makeSession = () =>
  createDebateSession({
    debateId: 'abc123',
    channelId: 'CLOUNGE',
    rootTs: '123.456',
    topic: '제품 방향',
    starterUserId: 'UHUMAN',
    now: 1_000,
  });

describe('FinishDebateUsecase', () => {
  const save = jest.fn();

  beforeEach(() => {
    save.mockReset().mockResolvedValue(false);
  });

  it.each([
    ['저장하면 파일명을', async () => true, '파일 저장: `'],
    [
      '저장에 실패하면 실패를',
      async () => {
        throw new Error('ENOENT');
      },
      '파일 저장에 실패했어요',
    ],
  ])('협업 결과를 %s DM에만 알린다', async (_name, saveResult, notice) => {
    save.mockImplementation(saveResult);
    const postMessage = jest.fn().mockResolvedValue(undefined);
    const usecase = new FinishDebateUsecase(
      {
        execute: jest.fn().mockRejectedValue(new Error('실패')),
      } as unknown as AgentRunService,
      { route: jest.fn() } as unknown as ModelRouterUsecase,
      { postMessage } as unknown as SlackService,
      { save },
    );
    await usecase.execute({ ...makeSession(), mode: DebateMode.COLLAB });
    expect(save).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage.mock.calls[0][0].text).not.toContain('파일 저장');
    expect(postMessage.mock.calls[1][0].text).toContain(notice);
  });

  it.each([
    [FinishReason.COLLAB_STEP_FAILED, '쓸 수 있는 결과를 하나도 받지 못해'],
    [FinishReason.DELIVERY_FAILED, '메시지 발송이나 마감 예약이 반복해서'],
  ])(
    '%s 로 멈춘 협업은 모델 없이 사유와 받은 답을 보고한다',
    async (finishReason, reason) => {
      const postMessage = jest.fn().mockResolvedValue(undefined);
      const execute = jest.fn();
      const usecase = new FinishDebateUsecase(
        { execute } as unknown as AgentRunService,
        { route: jest.fn() } as unknown as ModelRouterUsecase,
        { postMessage } as unknown as SlackService,
        { save },
      );
      await usecase.execute({
        ...makeSession(),
        mode: DebateMode.COLLAB,
        finishReason,
        turns: [
          {
            turnNo: 1,
            participant: Participant.PICKLE,
            text: '결과: 성공 - 일정 두 건',
            noResponse: false,
          },
          {
            turnNo: 2,
            participant: Participant.DOT,
            text: null,
            noResponse: true,
          },
        ],
      });
      expect(execute).not.toHaveBeenCalled();
      const { text } = postMessage.mock.calls[0][0];
      expect(text).toContain('*협업 중단*');
      expect(text).toContain(reason);
      expect(text).toContain('일정 두 건');
      expect(text).toContain('1. 피클: 성공');
      expect(text).toContain('2. dot: 무응답');
    },
  );

  it('발송 실패로 멈추면 스레드가 막혀도 DM으로 알리고, DM도 막히면 다시 시도하게 던진다', async () => {
    const postMessage = jest
      .fn()
      .mockRejectedValueOnce(new Error('channel_not_found'))
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new Error('Slack 오류'));
    const usecase = new FinishDebateUsecase(
      { execute: jest.fn() } as unknown as AgentRunService,
      { route: jest.fn() } as unknown as ModelRouterUsecase,
      { postMessage } as unknown as SlackService,
      { save },
    );
    const session = {
      ...makeSession(),
      finishReason: FinishReason.DELIVERY_FAILED,
    };
    await usecase.execute(session);
    expect(postMessage.mock.calls[1][0]).toMatchObject({
      target: 'UHUMAN',
      text: expect.stringContaining('*토론 중단*'),
    });
    await expect(usecase.execute(session)).rejects.toThrow('Slack 오류');
  });

  it('DM 전용 보고는 스레드 없이 결과를 보내고, 실패하면 던진다', async () => {
    const postMessage = jest
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new Error('dm 실패'));
    const usecase = new FinishDebateUsecase(
      {
        execute: jest.fn().mockRejectedValue(new Error('실패')),
      } as unknown as AgentRunService,
      { route: jest.fn() } as unknown as ModelRouterUsecase,
      { postMessage } as unknown as SlackService,
      { save },
    );
    const session = { ...makeSession(), mode: DebateMode.COLLAB };
    await usecase.reportByDm(session);
    expect(save).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage.mock.calls[0][0]).toMatchObject({ target: 'UHUMAN' });
    await expect(usecase.reportByDm(session)).rejects.toThrow('dm 실패');
  });

  it('토론은 파일로 저장하지 않는다', async () => {
    const postMessage = jest.fn().mockResolvedValue(undefined);
    const usecase = new FinishDebateUsecase(
      {
        execute: jest.fn().mockRejectedValue(new Error('실패')),
      } as unknown as AgentRunService,
      { route: jest.fn() } as unknown as ModelRouterUsecase,
      { postMessage } as unknown as SlackService,
      { save },
    );
    await usecase.execute(makeSession());
    expect(save).not.toHaveBeenCalled();
  });

  it('토론 요약 요청에 쟁점 정리와 근거·추정 구분 지시를 포함한다', async () => {
    const postMessage = jest.fn().mockResolvedValue(undefined);
    const route = jest.fn().mockResolvedValue({
      text: JSON.stringify({
        conclusion: '진행',
        issues: ['근거 비교'],
        decisions: ['출시일'],
      }),
      modelUsed: 'test',
    });
    const execute = jest.fn().mockImplementation(async ({ run }) => run());
    const usecase = new FinishDebateUsecase(
      { execute } as unknown as AgentRunService,
      { route } as unknown as ModelRouterUsecase,
      { postMessage } as unknown as SlackService,
      { save },
    );
    const session = Object.assign(makeSession(), {
      synthesis: '피클은 A, dot은 B를 주장하며 근거가 갈립니다.',
    });

    await usecase.execute(session);

    const prompt: string = route.mock.calls[0][0].request.prompt;
    expect(prompt).toContain('피클은 A, dot은 B');
    expect(prompt).toContain('근거가 있는 주장과 추정');
    expect(route.mock.calls[0][0].request.outputSchema).toEqual(
      expect.objectContaining({
        required: ['conclusion', 'issues', 'decisions'],
      }),
    );
  });

  it('협업 결과를 스레드와 시작자의 DM에 협업 라벨로 전송한다', async () => {
    const postMessage = jest.fn().mockResolvedValue(undefined);
    const route = jest.fn().mockResolvedValue({
      text: JSON.stringify({
        result: '초안\n다음 줄',
        assignments: ['dot'],
        approvals: ['발송'],
      }),
      modelUsed: 'test',
    });
    const execute = jest.fn().mockImplementation(async ({ run }) => run());
    const usecase = new FinishDebateUsecase(
      { execute } as unknown as AgentRunService,
      { route } as unknown as ModelRouterUsecase,
      { postMessage } as unknown as SlackService,
      { save },
    );
    const session = createDebateSession({
      ...makeSession(),
      now: 1000,
      mode: DebateMode.COLLAB,
      plan: [
        { kind: StepKind.TASK, participants: [Participant.DOT], task: '초안' },
      ],
    });
    await usecase.execute(session);
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(route.mock.calls[0][0].request.outputSchema).toEqual(
      expect.objectContaining({
        required: ['result', 'assignments', 'approvals'],
      }),
    );
    expect(postMessage.mock.calls[0][0].text).toContain(
      '*결과물*\n초안\n다음 줄',
    );
    expect(postMessage.mock.calls[1][0].text).toContain('*승인 필요*\n- 발송');
  });

  it('협업 요약에 실패하면 마지막 응답으로 기본 보고를 보낸다', async () => {
    const postMessage = jest.fn().mockResolvedValue(undefined);
    const usecase = new FinishDebateUsecase(
      {
        execute: jest.fn().mockRejectedValue(new Error('실패')),
      } as unknown as AgentRunService,
      { route: jest.fn() } as unknown as ModelRouterUsecase,
      { postMessage } as unknown as SlackService,
      { save },
    );
    const session = createDebateSession({
      ...makeSession(),
      now: 1000,
      mode: DebateMode.COLLAB,
      plan: [
        { kind: StepKind.TASK, participants: [Participant.DOT], task: '초안' },
      ],
    });
    session.turns = [
      {
        turnNo: 1,
        participant: Participant.DOT,
        text: '작성한 초안',
        noResponse: false,
      },
    ];
    await usecase.execute(session);
    expect(postMessage.mock.calls[0][0].text).toContain('작성한 초안');
    expect(postMessage.mock.calls[1][0].text).toContain('*승인 필요*');
  });
  it('요약에 성공하면 같은 세 칸을 스레드와 시작자 DM에 보낸다', async () => {
    const postMessage = jest.fn(async (input: { text: string }) => {
      expect(input.text).toBeTruthy();
    });
    const route = jest.fn(async () => ({
      text: JSON.stringify({
        conclusion: '진행',
        issues: ['피클은 A, dot은 B'],
        decisions: ['출시일'],
      }),
      modelUsed: 'test',
    }));
    const execute = jest.fn(
      async ({ run }: { run: () => Promise<{ result: unknown }> }) => run(),
    );
    const usecase = new FinishDebateUsecase(
      { execute } as unknown as AgentRunService,
      { route } as unknown as ModelRouterUsecase,
      { postMessage } as unknown as SlackService,
      { save },
    );
    await usecase.execute(makeSession());
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'CLOUNGE',
        threadTs: '123.456',
        text: expect.stringContaining('*결론*\n진행'),
      }),
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'UHUMAN',
        text: expect.stringContaining('*결론*\n진행'),
      }),
    );
  });

  it('모델 요약이 실패해도 전사 기반 보고를 스레드와 시작자 DM에 보낸다', async () => {
    const postMessage = jest.fn(async (input: { text: string }) => {
      expect(input.text).toBeTruthy();
    });
    const execute = jest.fn(async () => {
      throw new Error('모델 실패');
    });
    const usecase = new FinishDebateUsecase(
      { execute } as unknown as AgentRunService,
      { route: jest.fn() } as unknown as ModelRouterUsecase,
      { postMessage } as unknown as SlackService,
      { save },
    );
    await usecase.execute(makeSession());
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'CLOUNGE',
        threadTs: '123.456',
        text: expect.stringContaining('*결정할 것*'),
      }),
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'UHUMAN',
        text: expect.stringContaining('*결정할 것*'),
      }),
    );
    expect(postMessage.mock.calls[0][0].text).toBe(
      postMessage.mock.calls[1][0].text,
    );
  });
  it.each([
    ['토론', '{"conclusion":"결론","issues":[],"decisions":[]}'],
    [
      '협업',
      JSON.stringify({
        result: '가'.repeat(1_501),
        assignments: [],
        approvals: [],
      }),
    ],
  ])('%s 요약 형식이 틀리면 기본 보고를 게시한다', async (mode, text) => {
    const postMessage = jest.fn().mockResolvedValue(undefined);
    const route = jest.fn().mockResolvedValue({ text, modelUsed: 'test' });
    const execute = jest.fn().mockImplementation(async ({ run }) => run());
    const usecase = new FinishDebateUsecase(
      { execute } as unknown as AgentRunService,
      { route } as unknown as ModelRouterUsecase,
      { postMessage } as unknown as SlackService,
      { save },
    );
    const session = makeSession();
    if (mode === '협업') {
      session.mode = DebateMode.COLLAB;
    }
    await usecase.execute(session);
    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage.mock.calls[0][0].text).toContain(
      mode === '협업' ? '응답한 단계가 없습니다.' : '기록된 발언이 없습니다.',
    );
  });

  it('DM 만 실패하면 던지지 않아 스레드 요약이 재시도로 중복 게시되지 않는다', async () => {
    const postMessage = jest
      .fn()
      .mockResolvedValueOnce({ ts: '1.1' })
      .mockRejectedValueOnce(new Error('dm 실패'));
    const execute = jest.fn(async () => {
      throw new Error('모델 실패');
    });
    const usecase = new FinishDebateUsecase(
      { execute } as unknown as AgentRunService,
      { route: jest.fn() } as unknown as ModelRouterUsecase,
      { postMessage } as unknown as SlackService,
      { save },
    );
    await expect(usecase.execute(makeSession())).resolves.toBeUndefined();
    expect(postMessage).toHaveBeenCalledTimes(2);
  });
  it('스레드 게시가 실패하면 DM 을 보내지 않고 예외를 던져 재시도하게 한다', async () => {
    const postMessage = jest
      .fn()
      .mockRejectedValueOnce(new Error('thread 실패'));
    const execute = jest.fn(async () => {
      throw new Error('모델 실패');
    });
    const usecase = new FinishDebateUsecase(
      { execute } as unknown as AgentRunService,
      { route: jest.fn() } as unknown as ModelRouterUsecase,
      { postMessage } as unknown as SlackService,
      { save },
    );
    await expect(usecase.execute(makeSession())).rejects.toThrow('thread 실패');
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'CLOUNGE' }),
    );
  });

  it('첫 입장 무응답으로 끝난 토론은 모델을 부르지 않고 사유만 알린다', async () => {
    const postMessage = jest.fn().mockResolvedValue({ ts: '1.1' });
    const execute = jest.fn();
    const usecase = new FinishDebateUsecase(
      { execute } as unknown as AgentRunService,
      { route: jest.fn() } as unknown as ModelRouterUsecase,
      { postMessage } as unknown as SlackService,
      { save },
    );

    await usecase.execute({
      ...makeSession(),
      finishReason: FinishReason.NO_OPENING,
    });

    expect(execute).not.toHaveBeenCalled();
    expect(postMessage.mock.calls[0][0].text).toContain(
      '참가자가 아무도 첫 입장을 내지 않아',
    );
  });
});
