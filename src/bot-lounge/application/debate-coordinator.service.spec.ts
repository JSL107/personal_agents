import { ConfigService } from '@nestjs/config';

import { SlackService } from '../../slack/slack.service';
import {
  DebateMode,
  DebateSession,
  Participant,
  PARTICIPANT_TIMEOUT_MS,
  StepKind,
} from '../domain/bot-lounge';
import {
  DebateEffect,
  DebateSessionPort,
} from '../domain/port/debate-session.port';
import { TurnTimeoutSchedulerPort } from '../domain/port/turn-timeout-scheduler.port';
import {
  buildStartAnnouncement,
  DebateCoordinator,
} from './debate-coordinator.service';
import { FinishDebateUsecase } from './finish-debate.usecase';
import { SynthesizeDebateUsecase } from './synthesize-debate.usecase';

const createHarness = () => {
  const sessions = new Map<string, DebateSession>();
  const pendingEffects = new Map<string, DebateEffect>();
  const attempts = new Map<string, number>();
  const save = jest.fn(
    async ({
      session,
      effects = [],
    }: {
      session: DebateSession;
      effects?: DebateEffect[];
      lockToken?: string;
    }) => {
      sessions.set(session.debateId, session);
      for (const effect of effects) {
        pendingEffects.set(effect.id, effect);
      }
      return true;
    },
  );
  const repository: DebateSessionPort = {
    save,
    listPendingEffects: jest.fn(async () => [...pendingEffects.values()]),
    claimEffect: jest.fn(async () => 'effect-token'),
    hasPendingEffect: jest.fn(async (id: string) => pendingEffects.has(id)),
    completeEffect: jest.fn(async (id: string) => {
      pendingEffects.delete(id);
    }),
    deferEffect: jest.fn(async (id: string) => {
      const next = (attempts.get(id) ?? 0) + 1;
      attempts.set(id, next);
      return next;
    }),
    releaseEffect: jest.fn(async () => undefined),
    findById: jest.fn(async (debateId) => sessions.get(debateId) ?? null),
    findByRoot: jest.fn(async ({ channelId, rootTs }) => {
      const found = [...sessions.values()].find(
        (session) =>
          session.channelId === channelId && session.rootTs === rootTs,
      );
      return found ?? null;
    }),
    acquireLock: jest.fn(async () => 'token'),
    releaseLock: jest.fn(async () => undefined),
  };
  const schedule = jest.fn(async () => undefined);
  const scheduler: TurnTimeoutSchedulerPort = { schedule };
  const postMessage = jest.fn(async (input: { text: string }) => {
    expect(input.text).toBeTruthy();
  });
  const slack = { postMessage } as unknown as SlackService;
  const config = {
    get: jest.fn((key: string) =>
      key === 'PICKLE_BOT_USER_ID' ? 'UPICKLE' : undefined,
    ),
    getOrThrow: jest.fn((key: string) => {
      if (key === 'PICKLE_BOT_USER_ID') {
        return 'UPICKLE';
      }
      if (key === 'DOT_BOT_USER_ID') {
        return 'UDOT';
      }
      return 'COUT';
    }),
  } as unknown as ConfigService;
  const finishExecute = jest.fn(async () => undefined);
  const reportByDm = jest.fn(async () => undefined);
  const finish = {
    execute: finishExecute,
    reportByDm,
  } as unknown as FinishDebateUsecase;
  const synthesizeExecute = jest.fn(async () => '공통 쟁점');
  const synthesize = {
    execute: synthesizeExecute,
  } as unknown as SynthesizeDebateUsecase;
  const coordinator = new DebateCoordinator(
    repository,
    scheduler,
    config,
    finish,
    slack,
    synthesize,
  );
  const start = async () => {
    await coordinator.start({
      channelId: 'CLOUNGE',
      rootTs: '123.456',
      topic: '주제',
      starterUserId: 'UHUMAN',
    });
    const session = [...sessions.values()][0];
    return session;
  };
  const startLegacy = async () => {
    const session = await start();
    session.plan = null;
    session.awaiting = {
      turnNo: 1,
      participants: [Participant.PICKLE],
      deadlineAt: Date.now() + PARTICIPANT_TIMEOUT_MS[Participant.PICKLE],
    };
    return session;
  };
  const recover = async (times: number): Promise<void> => {
    if (times === 0) {
      return;
    }
    await coordinator.recoverPendingEffects();
    await recover(times - 1);
  };
  return {
    coordinator,
    recover,
    sessions,
    pendingEffects,
    repository,
    save,
    schedule,
    postMessage,
    finishExecute,
    reportByDm,
    synthesizeExecute,
    start,
    startLegacy,
  };
};

describe('DebateCoordinator', () => {
  it('쟁점 정리 모델이 실행되는 동안 중단하면 정리와 반박을 게시하지 않는다', async () => {
    const harness = createHarness();
    const session = await harness.start();
    let finishSynthesis: (value: string) => void = () => undefined;
    const result = new Promise<string>((resolve) => {
      finishSynthesis = resolve;
    });
    let markStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    harness.synthesizeExecute.mockImplementationOnce(() => {
      markStarted();
      return result;
    });
    await harness.coordinator.receive({
      debateId: session.debateId,
      turnNo: 1,
      participant: Participant.PICKLE,
      text: '첫 입장',
    });
    const receive = harness.coordinator.receive({
      debateId: session.debateId,
      turnNo: 1,
      participant: Participant.DOT,
      text: '다른 입장',
    });
    await started;
    await harness.coordinator.stop({
      channelId: session.channelId,
      rootTs: session.rootTs,
    });
    finishSynthesis('늦은 쟁점');
    await receive;
    expect(harness.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('늦은 쟁점') }),
    );
    expect(harness.finishExecute).toHaveBeenCalledTimes(1);
  });

  it('피클 재게시가 보류되면 다른 참가자가 마지막으로 답해도 쟁점 정리를 기다린다', async () => {
    const harness = createHarness();
    const session = await harness.start();
    harness.postMessage.mockRejectedValueOnce(new Error('Slack 장애'));
    await harness.coordinator.receive({
      debateId: session.debateId,
      turnNo: 1,
      participant: Participant.PICKLE,
      text: '피클 의견',
    });
    await harness.coordinator.receive({
      debateId: session.debateId,
      turnNo: 1,
      participant: Participant.DOT,
      text: 'dot 의견',
    });
    expect(harness.synthesizeExecute).not.toHaveBeenCalled();
    await harness.coordinator.recoverPendingEffects();
    expect(harness.synthesizeExecute).toHaveBeenCalledTimes(1);
  });

  it('첫 참가자의 마감 예약이 실패해도 다른 참가자 호출에서 예약을 재시도한다', async () => {
    const harness = createHarness();
    harness.schedule.mockRejectedValueOnce(new Error('예약 장애'));
    await harness.start();
    expect(harness.schedule).toHaveBeenCalledTimes(2);
    expect(harness.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('<@UDOT>') }),
    );
  });

  it('첫 입장이 모두 도착하면 쟁점을 정리한 뒤 반박을 호출한다', async () => {
    const harness = createHarness();
    const session = await harness.start();
    await harness.coordinator.receive({
      debateId: session.debateId,
      turnNo: 1,
      participant: Participant.PICKLE,
      text: '피클 근거',
    });
    await harness.coordinator.receive({
      debateId: session.debateId,
      turnNo: 1,
      participant: Participant.DOT,
      text: 'dot 근거',
    });
    const messages = harness.postMessage.mock.calls.map(
      ([message]) => message.text,
    );
    const synthesisIndex = messages.findIndex((text) =>
      text.startsWith('*쟁점 정리*\n'),
    );
    const rebuttalIndex = messages.findIndex(
      (text) => text.startsWith('<@') && text.includes('반박'),
    );
    expect(synthesisIndex).toBeGreaterThanOrEqual(0);
    expect(rebuttalIndex).toBeGreaterThan(synthesisIndex);
  });
  it('새 토론의 첫 입장을 모든 참가자에게 호출한다', async () => {
    const harness = createHarness();
    await harness.start();
    expect(harness.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('<@UDOT>') }),
    );
  });

  it('같은 스레드에 이미 세션이 있으면 새 메시지에서 다시 시작하라고 안내한다', async () => {
    const harness = createHarness();
    harness.save.mockResolvedValueOnce(false);

    await harness.coordinator.start({
      channelId: 'CLOUNGE',
      rootTs: '123.456',
      topic: '중복 요청',
      starterUserId: 'UHUMAN',
    });

    expect(harness.postMessage).toHaveBeenCalledWith({
      kind: 'bot-lounge',
      target: 'CLOUNGE',
      threadTs: '123.456',
      text: '이 스레드에서는 이미 토론·협업이 진행됐습니다. 채널에 새 메시지로 시작해 주세요.',
    });
  });
  it('중복 시작 안내 발송이 실패해도 새 세션을 만들지 않는다', async () => {
    const harness = createHarness();
    harness.save.mockResolvedValueOnce(false);
    harness.postMessage.mockRejectedValueOnce(new Error('Slack 일시 오류'));

    await expect(
      harness.coordinator.start({
        channelId: 'CLOUNGE',
        rootTs: '123.456',
        topic: '중복 요청',
        starterUserId: 'UHUMAN',
      }),
    ).resolves.toBeUndefined();

    expect(harness.postMessage).toHaveBeenCalledTimes(1);
    expect(harness.schedule).not.toHaveBeenCalled();
  });
  it('협업 계획을 안내한 뒤 계획의 첫 담당자를 호출한다', async () => {
    const harness = createHarness();
    await harness.coordinator.start({
      channelId: 'CLOUNGE',
      rootTs: '123.456',
      topic: '이번 주 회의 정리',
      starterUserId: 'UHUMAN',
      mode: DebateMode.COLLAB,
      plan: [
        {
          kind: StepKind.TASK,
          participants: [Participant.DOT],
          task: '안건 초안 작성',
        },
        {
          kind: StepKind.TASK,
          participants: [Participant.PICKLE],
          task: '관련 일정 조회',
        },
      ],
    });

    const session = [...harness.sessions.values()][0];
    expect(session.awaiting?.participants).toEqual([Participant.DOT]);
    expect(harness.postMessage.mock.calls[0][0].text).toBe(
      '협업을 시작할게요.\n\n*계획*\n1. dot: 안건 초안 작성\n2. 피클: 관련 일정 조회\n\n중단하려면 이 스레드에 `그만`을 입력하세요.',
    );
    expect(harness.postMessage.mock.calls[1][0].text).toContain('<@UDOT>');
    expect(harness.schedule).toHaveBeenCalledWith(
      expect.objectContaining({ debateId: session.debateId, turnNo: 1 }),
    );
  });

  it('묶인 협업 단계는 모두 호출하고 각 답을 기다린 뒤 두 결과를 다음 단계에 넘긴다', async () => {
    const harness = createHarness();
    await harness.coordinator.start({
      channelId: 'CLOUNGE',
      rootTs: '123.456',
      topic: '회의 준비',
      starterUserId: 'UHUMAN',
      mode: DebateMode.COLLAB,
      plan: [
        {
          kind: StepKind.TASK,
          participants: [Participant.PICKLE, Participant.DOT],
          task: '회의 자료 조사',
        },
        {
          kind: StepKind.TASK,
          participants: [Participant.DOT],
          task: '안건 초안',
        },
      ],
    });
    const session = [...harness.sessions.values()][0];
    const firstCalls = harness.postMessage.mock.calls.filter(([message]) =>
      message.text.includes('단계 1/2'),
    );
    expect(firstCalls).toHaveLength(2);
    expect(firstCalls[0][0].text).toContain('<@UPICKLE>');
    expect(firstCalls[1][0].text).toContain('<@UDOT>');

    await harness.coordinator.receive({
      debateId: session.debateId,
      turnNo: 1,
      participant: Participant.PICKLE,
      text: '일정과 자료 확인',
    });
    expect(
      harness.sessions.get(session.debateId)?.awaiting?.participants,
    ).toEqual([Participant.DOT]);
    expect(
      harness.postMessage.mock.calls.some(([message]) =>
        message.text.includes('단계 2/2'),
      ),
    ).toBe(false);

    await harness.coordinator.receive({
      debateId: session.debateId,
      turnNo: 1,
      participant: Participant.DOT,
      text: '참고 문서 요약',
    });
    const nextCall = harness.postMessage.mock.calls.find(([message]) =>
      message.text.includes('단계 2/2'),
    );
    expect(nextCall?.[0].text).toContain('일정과 자료 확인');
    expect(nextCall?.[0].text).toContain('참고 문서 요약');
  });

  it('협업은 일부만 답한 단계도 넘기고 계획의 마지막 단계 뒤 보고한다', async () => {
    const harness = createHarness();
    await harness.coordinator.start({
      channelId: 'CLOUNGE',
      rootTs: '123.456',
      topic: '회의 정리',
      starterUserId: 'UHUMAN',
      mode: DebateMode.COLLAB,
      plan: [
        {
          kind: StepKind.TASK,
          participants: [Participant.PICKLE, Participant.DOT],
          task: '일정 조회',
        },
        {
          kind: StepKind.TASK,
          participants: [Participant.DOT],
          task: '안건 작성',
        },
      ],
    });
    const session = [...harness.sessions.values()][0];

    await harness.coordinator.receive({
      debateId: session.debateId,
      participant: Participant.PICKLE,
      turnNo: 1,
      text: '결과: 미완료 - 일정 한 건만 확인',
    });
    await harness.coordinator.timeout({
      debateId: session.debateId,
      turnNo: 1,
    });
    expect(
      harness.sessions.get(session.debateId)?.awaiting?.participants,
    ).toEqual([Participant.DOT]);
    expect(harness.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('<@UDOT>') }),
    );
    await harness.coordinator.receive({
      debateId: session.debateId,
      participant: Participant.DOT,
      turnNo: 2,
      text: '안건 초안',
    });
    expect(harness.finishExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: DebateMode.COLLAB,
        finishReason: 'MAX_TURNS',
      }),
    );
  });

  it('협업의 한 단계가 모두 무응답이면 다음 단계를 부르지 않고 끝낸다', async () => {
    const harness = createHarness();
    await harness.coordinator.start({
      channelId: 'CLOUNGE',
      rootTs: '123.456',
      topic: '회의 정리',
      starterUserId: 'UHUMAN',
      mode: DebateMode.COLLAB,
      plan: [
        {
          kind: StepKind.TASK,
          participants: [Participant.PICKLE],
          task: '일정 조회',
        },
        {
          kind: StepKind.TASK,
          participants: [Participant.DOT],
          task: '안건 작성',
        },
      ],
    });
    const session = [...harness.sessions.values()][0];

    await harness.coordinator.timeout({
      debateId: session.debateId,
      turnNo: 1,
    });

    expect(harness.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('<@UDOT>') }),
    );
    expect(harness.finishExecute).toHaveBeenCalledWith(
      expect.objectContaining({ finishReason: 'COLLAB_STEP_FAILED' }),
    );
  });

  it.each([
    ['채널', 'C_OTHER', '123.456'],
    ['스레드', 'CLOUNGE', '999.000'],
  ])(
    'debateId가 맞아도 %s 좌표가 다르면 발언을 무시한다',
    async (_label, channelId, rootTs) => {
      const harness = createHarness();
      const session = await harness.start();
      const messageCount = harness.postMessage.mock.calls.length;

      await harness.coordinator.receive({
        debateId: session.debateId,
        channelId,
        rootTs,
        participant: Participant.PICKLE,
        turnNo: 1,
        text: '다른 토론 발언',
      });

      expect(harness.sessions.get(session.debateId)?.turns).toHaveLength(0);
      expect(harness.postMessage).toHaveBeenCalledTimes(messageCount);
    },
  );
  it('시작 안내 발송이 실패하면 보류 작업을 남겨 재시도 때 안내 뒤 첫 호출을 보낸다', async () => {
    const harness = createHarness();
    harness.postMessage.mockRejectedValueOnce(new Error('Slack 일시 오류'));
    const session = await harness.start();
    expect(harness.pendingEffects.has(`${session.debateId}:start`)).toBe(true);
    expect(harness.postMessage).toHaveBeenCalledTimes(1);

    await harness.coordinator.recoverPendingEffects();
    expect(harness.pendingEffects.size).toBe(0);
    expect(harness.postMessage.mock.calls[1][0].text).toContain('첫 입장');
    expect(harness.postMessage.mock.calls[2][0].text).toContain('<@UPICKLE>');
  });

  it('발송이 8번 실패하면 토론을 중단하고 밀린 호출 없이 종료 보고를 보낸다', async () => {
    const harness = createHarness();
    harness.postMessage.mockRejectedValue(new Error('channel_not_found'));
    const session = await harness.start();
    await harness.recover(6);
    expect(harness.sessions.get(session.debateId)?.status).toBe('RUNNING');

    await harness.coordinator.recoverPendingEffects();
    expect(harness.finishExecute).toHaveBeenCalledWith(
      expect.objectContaining({ finishReason: 'DELIVERY_FAILED' }),
    );
    expect(harness.postMessage).toHaveBeenCalledTimes(8);

    await harness.coordinator.recoverPendingEffects();
    expect(harness.postMessage).toHaveBeenCalledTimes(8);
    expect(harness.pendingEffects.size).toBe(0);
  });

  it('마지막 답의 재게시가 계속 실패해도 정상 종료 보고는 보낸다', async () => {
    const harness = createHarness();
    await harness.coordinator.start({
      channelId: 'CLOUNGE',
      rootTs: '123.456',
      topic: '일정 정리',
      starterUserId: 'UHUMAN',
      mode: DebateMode.COLLAB,
      plan: [
        {
          kind: StepKind.TASK,
          participants: [Participant.PICKLE],
          task: '일정 조회',
        },
      ],
    });
    const session = [...harness.sessions.values()][0];
    harness.postMessage.mockRejectedValue(new Error('Slack 오류'));
    await harness.coordinator.receive({
      debateId: session.debateId,
      participant: Participant.PICKLE,
      turnNo: 1,
      text: '결과: 성공 - 일정 두 건',
    });
    await harness.recover(8);
    expect(harness.finishExecute).toHaveBeenCalledTimes(1);
    expect(harness.finishExecute).toHaveBeenCalledWith(
      expect.objectContaining({ finishReason: 'MAX_TURNS' }),
    );
    expect(harness.pendingEffects.size).toBe(0);
  });

  it('발송한 뒤 정리만 실패하면 같은 글을 다시 보내거나 토론을 중단하지 않는다', async () => {
    const harness = createHarness();
    const complete = harness.repository.completeEffect as jest.Mock;
    const completeNormally = complete.getMockImplementation();
    complete.mockRejectedValue(new Error('정리 실패'));
    const session = await harness.start();
    await harness.recover(10);
    expect(harness.postMessage).toHaveBeenCalledTimes(1);
    expect(harness.sessions.get(session.debateId)?.status).toBe('RUNNING');

    complete.mockImplementation(completeNormally);
    await harness.coordinator.recoverPendingEffects();
    expect(harness.postMessage).toHaveBeenCalledTimes(3);
    expect(harness.pendingEffects.size).toBe(0);
  });

  it('마감 예약이 8번 실패해도 토론을 중단하고 종료 보고를 보낸다', async () => {
    const harness = createHarness();
    harness.schedule.mockRejectedValue(new Error('예약 장애'));
    await harness.start();
    await harness.recover(8);
    expect(harness.finishExecute).toHaveBeenCalledTimes(1);
    expect(harness.finishExecute).toHaveBeenCalledWith(
      expect.objectContaining({ finishReason: 'DELIVERY_FAILED' }),
    );
    expect(harness.pendingEffects.size).toBe(0);
  });

  it('종료 보고는 20번까지만 시도하고 마지막에 DM으로 보낸다', async () => {
    const harness = createHarness();
    const session = await harness.start();
    harness.finishExecute.mockRejectedValue(new Error('Slack 오류'));
    await harness.coordinator.stop({
      channelId: session.channelId,
      rootTs: session.rootTs,
    });
    await harness.recover(25);
    expect(harness.finishExecute).toHaveBeenCalledTimes(20);
    expect(harness.reportByDm).toHaveBeenCalledTimes(1);
    expect(harness.pendingEffects.size).toBe(0);
  });

  it('종료 보고가 실패하면 완료 상태에서도 보류 작업을 재시도한다', async () => {
    const harness = createHarness();
    const session = await harness.start();
    harness.finishExecute.mockRejectedValueOnce(new Error('Slack 일시 오류'));
    await harness.coordinator.stop({
      channelId: session.channelId,
      rootTs: session.rootTs,
    });
    expect(harness.pendingEffects.has(`${session.debateId}:finish`)).toBe(true);

    await harness.coordinator.recoverPendingEffects();
    expect(harness.finishExecute).toHaveBeenCalledTimes(2);
    expect(harness.pendingEffects.size).toBe(0);
  });

  it('중단된 토론의 보류 호출은 복구 때 늦게 발송하지 않는다', async () => {
    const harness = createHarness();
    harness.postMessage
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Slack 일시 오류'));
    const session = await harness.start();
    expect(
      harness.pendingEffects.has(`${session.debateId}:call:1:PICKLE`),
    ).toBe(true);

    await harness.coordinator.stop({
      channelId: session.channelId,
      rootTs: session.rootTs,
    });
    const postCount = harness.postMessage.mock.calls.length;
    await harness.coordinator.recoverPendingEffects();

    expect(harness.postMessage).toHaveBeenCalledTimes(postCount);
    expect(
      harness.pendingEffects.has(`${session.debateId}:call:1:PICKLE`),
    ).toBe(false);
  });

  it('중단으로 종료 보고가 나간 뒤에는 밀려 있던 피클 재게시를 올리지 않는다', async () => {
    const harness = createHarness();
    const session = await harness.start();
    harness.postMessage.mockRejectedValueOnce(new Error('Slack 일시 오류'));
    await harness.coordinator.receive({
      debateId: session.debateId,
      participant: Participant.PICKLE,
      turnNo: 1,
      text: '밀린 피클 의견',
    });
    expect(harness.pendingEffects.has(`${session.debateId}:repost:1`)).toBe(
      true,
    );

    await harness.coordinator.stop({
      channelId: session.channelId,
      rootTs: session.rootTs,
    });
    expect(harness.finishExecute).toHaveBeenCalledTimes(1);
    const postCount = harness.postMessage.mock.calls.length;

    await harness.coordinator.recoverPendingEffects();

    expect(harness.postMessage).toHaveBeenCalledTimes(postCount);
    expect(harness.pendingEffects.has(`${session.debateId}:repost:1`)).toBe(
      false,
    );
  });

  it('협업에서 피클 재게시가 실패하면 다음 dot 호출을 보류한다', async () => {
    const harness = createHarness();
    await harness.coordinator.start({
      channelId: 'CLOUNGE',
      rootTs: '123.456',
      topic: '주제',
      starterUserId: 'UHUMAN',
      mode: DebateMode.COLLAB,
      plan: [
        {
          kind: StepKind.TASK,
          participants: [Participant.PICKLE],
          task: '조사',
        },
        { kind: StepKind.TASK, participants: [Participant.DOT], task: '초안' },
      ],
    });
    const session = [...harness.sessions.values()][0];
    harness.postMessage.mockRejectedValueOnce(new Error('Slack 일시 오류'));

    await harness.coordinator.receive({
      debateId: session.debateId,
      participant: Participant.PICKLE,
      turnNo: 1,
      text: '피클 의견',
    });
    expect(harness.pendingEffects.has(`${session.debateId}:repost:1`)).toBe(
      true,
    );
    expect(harness.postMessage).toHaveBeenCalledTimes(3);

    await harness.coordinator.recoverPendingEffects();
    expect(harness.postMessage.mock.calls[3][0].text).toBe('피클 의견');
    expect(harness.postMessage.mock.calls[4][0].text).toContain('<@UDOT>');
  });
  it('토론을 시작하면 안내와 첫 피클 호출을 스레드에 보내고 마감을 예약한다', async () => {
    const harness = createHarness();
    const session = await harness.start();
    expect(session.awaiting?.participants).toEqual([
      Participant.PICKLE,
      Participant.DOT,
    ]);
    expect(harness.schedule).toHaveBeenCalledWith(
      expect.objectContaining({ debateId: session.debateId, turnNo: 1 }),
    );
    expect(harness.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'CLOUNGE',
        threadTs: '123.456',
        text: expect.stringContaining('첫 입장'),
      }),
    );
    expect(harness.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('<@UPICKLE>') }),
    );
  });

  it('피클 응답은 Pickle 페르소나로 재게시하고 dot을 호출한다', async () => {
    const harness = createHarness();
    const session = await harness.startLegacy();
    await harness.coordinator.receive({
      debateId: session.debateId,
      participant: Participant.PICKLE,
      turnNo: 1,
      text: '의견 <!channel>',
    });
    expect(harness.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        text: '의견',
        persona: {
          username: 'Pickle',
          iconEmoji: ':cucumber:',
          iconUserId: 'UPICKLE',
        },
      }),
    );
    expect(harness.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('<@UDOT>') }),
    );
    expect(harness.schedule).toHaveBeenCalledWith(
      expect.objectContaining({ turnNo: 2 }),
    );
  });

  it('피클 재게시 본문의 긴 대시와 빈 줄을 정리한다', async () => {
    const harness = createHarness();
    const session = await harness.startLegacy();
    await harness.coordinator.receive({
      debateId: session.debateId,
      participant: Participant.PICKLE,
      turnNo: 1,
      text: '첫 의견—근거\n\n\n\n- 항목 -- 상세',
    });
    expect(harness.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: '첫 의견, 근거\n\n- 항목, 상세' }),
    );
  });

  it('새 토론은 단계와 중단 방법을 줄바꿈으로 안내한다', async () => {
    const harness = createHarness();
    await harness.start();
    expect(harness.postMessage.mock.calls[0][0].text).toBe(
      '토론을 시작할게요.\n첫 입장 → 쟁점 정리 → 반박 순서로 진행합니다.\n중단하려면 이 스레드에 `그만`을 입력하세요.',
    );
  });

  it('계획이 없는 옛 6턴 토론도 중단 방법을 줄바꿈으로 안내한다', async () => {
    const harness = createHarness();
    const session = await harness.startLegacy();
    const announcement = buildStartAnnouncement(session);
    expect(announcement).toBe(
      '토론을 시작할게요.\n피클과 dot이 번갈아 6턴 토론합니다.\n중단하려면 이 스레드에 `그만`을 입력하세요.',
    );
  });

  it('표식 없는 dot 발언은 현재 차례 호출 전에 쓰였으면 무시하고 이후 글은 받는다', async () => {
    const harness = createHarness();
    const session = await harness.startLegacy();
    await harness.coordinator.timeout({
      debateId: session.debateId,
      turnNo: 1,
    });
    const awaiting = harness.sessions.get(session.debateId)?.awaiting;
    expect(awaiting?.participants).toEqual([Participant.DOT]);
    const calledAtSeconds =
      (awaiting!.deadlineAt - PARTICIPANT_TIMEOUT_MS[Participant.DOT]) / 1000;

    await harness.coordinator.receive({
      channelId: 'CLOUNGE',
      rootTs: '123.456',
      messageTs: String(calledAtSeconds - 60),
      participant: Participant.DOT,
      text: '지난 턴 글',
    });
    expect(harness.sessions.get(session.debateId)?.turns).toHaveLength(1);

    await harness.coordinator.receive({
      channelId: 'CLOUNGE',
      rootTs: '123.456',
      messageTs: String(calledAtSeconds + 1),
      participant: Participant.DOT,
      text: '이번 턴 글',
    });
    expect(harness.sessions.get(session.debateId)?.turns.at(-1)?.text).toBe(
      '이번 턴 글',
    );
  });

  it('무응답을 자연스럽게 안내하고 다음 참가자를 호출하며 늦은 응답을 무시한다', async () => {
    const harness = createHarness();
    const session = await harness.startLegacy();
    await harness.coordinator.timeout({
      debateId: session.debateId,
      turnNo: 1,
    });
    expect(harness.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        text: '피클이 마감까지 답하지 않아 다음 차례로 넘어갈게요.',
      }),
    );
    expect(harness.schedule).toHaveBeenCalledWith(
      expect.objectContaining({ turnNo: 2 }),
    );
    const messageCount = harness.postMessage.mock.calls.length;
    await harness.coordinator.receive({
      debateId: session.debateId,
      participant: Participant.PICKLE,
      turnNo: 1,
      text: '늦은 의견',
    });
    expect(harness.postMessage).toHaveBeenCalledTimes(messageCount);
  });

  it('6턴을 마치면 한 번 종료하고 추가 타임아웃은 무시한다', async () => {
    const harness = createHarness();
    const session = await harness.startLegacy();
    for (let turnNo = 1; turnNo <= 6; turnNo += 1) {
      const participant =
        turnNo % 2 === 1 ? Participant.PICKLE : Participant.DOT;
      await harness.coordinator.receive({
        debateId: session.debateId,
        participant,
        turnNo,
        text: `의견 ${turnNo}`,
      });
    }
    expect(harness.finishExecute).toHaveBeenCalledTimes(1);
    expect(harness.finishExecute).toHaveBeenCalledWith(
      expect.objectContaining({ finishReason: 'MAX_TURNS' }),
    );
    await harness.coordinator.timeout({
      debateId: session.debateId,
      turnNo: 6,
    });
    expect(harness.finishExecute).toHaveBeenCalledTimes(1);
  });

  it('사람이 중단하면 현재 턴을 끝내고 요약 경로를 실행한다', async () => {
    const harness = createHarness();
    await harness.start();
    await harness.coordinator.stop({ channelId: 'CLOUNGE', rootTs: '123.456' });
    expect(harness.finishExecute).toHaveBeenCalledWith(
      expect.objectContaining({ finishReason: 'STOPPED_BY_HUMAN' }),
    );
  });

  it('협업에서는 단계 표식 없는 dot 답을 받지 않고 표식 있는 답만 받는다', async () => {
    const harness = createHarness();
    await harness.coordinator.start({
      channelId: 'CLOUNGE',
      rootTs: '123.456',
      topic: '요청',
      starterUserId: 'UHUMAN',
      mode: DebateMode.COLLAB,
      plan: [
        { kind: StepKind.TASK, participants: [Participant.DOT], task: '초안' },
        { kind: StepKind.TASK, participants: [Participant.DOT], task: '검토' },
      ],
    });
    const session = [...harness.sessions.values()][0];

    await harness.coordinator.receive({
      channelId: 'CLOUNGE',
      rootTs: '123.456',
      messageTs: String(Date.now() / 1000),
      participant: Participant.DOT,
      text: '표식 없는 답',
    });
    expect(harness.sessions.get(session.debateId)?.turns).toHaveLength(0);

    await harness.coordinator.receive({
      debateId: session.debateId,
      channelId: 'CLOUNGE',
      rootTs: '123.456',
      turnNo: 1,
      participant: Participant.DOT,
      text: '표식 있는 답',
    });
    expect(harness.sessions.get(session.debateId)?.turns[0]?.text).toBe(
      '표식 있는 답',
    );
  });

  it('첫 입장 전원 무응답으로 토론이 끝나면 "다음 차례" 라고 말하지 않는다', async () => {
    const harness = createHarness();
    const session = await harness.start();

    await harness.coordinator.timeout({
      debateId: session.debateId,
      turnNo: 1,
    });

    const texts = harness.postMessage.mock.calls.map(
      (call: [{ text: string }]) => call[0].text,
    );
    const notice = texts.find((text: string) => text.includes('마감까지'));
    expect(notice).toContain('마감까지 답하지 않았어요.');
    expect(notice).not.toContain('다음 차례');
    expect(harness.finishExecute).toHaveBeenCalledTimes(1);
  });
});
