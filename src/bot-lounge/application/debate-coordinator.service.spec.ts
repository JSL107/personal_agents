import { ConfigService } from '@nestjs/config';

import { SlackService } from '../../slack/slack.service';
import {
  DebateMode,
  DebateSession,
  Participant,
  PARTICIPANT_TIMEOUT_MS,
} from '../domain/bot-lounge';
import {
  DebateEffect,
  DebateSessionPort,
} from '../domain/port/debate-session.port';
import { TurnTimeoutSchedulerPort } from '../domain/port/turn-timeout-scheduler.port';
import { DebateCoordinator } from './debate-coordinator.service';
import { FinishDebateUsecase } from './finish-debate.usecase';

const createHarness = () => {
  const sessions = new Map<string, DebateSession>();
  const pendingEffects = new Map<string, DebateEffect>();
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
    deferEffect: jest.fn(async () => undefined),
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
  const finish = { execute: finishExecute } as unknown as FinishDebateUsecase;
  const coordinator = new DebateCoordinator(
    repository,
    scheduler,
    config,
    finish,
    slack,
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
  return {
    coordinator,
    sessions,
    pendingEffects,
    repository,
    save,
    schedule,
    postMessage,
    finishExecute,
    start,
  };
};

describe('DebateCoordinator', () => {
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
        { participant: Participant.DOT, task: '안건 초안 작성' },
        { participant: Participant.PICKLE, task: '관련 일정 조회' },
      ],
    });

    const session = [...harness.sessions.values()][0];
    expect(session.awaiting?.participant).toBe(Participant.DOT);
    expect(harness.postMessage.mock.calls[0][0].text).toContain(
      '협업 계획: 1) dot — 안건 초안 작성 2) 피클 — 관련 일정 조회',
    );
    expect(harness.postMessage.mock.calls[1][0].text).toContain('<@UDOT>');
    expect(harness.schedule).toHaveBeenCalledWith(
      expect.objectContaining({ debateId: session.debateId, turnNo: 1 }),
    );
  });

  it('협업은 무응답 단계도 넘기고 계획의 마지막 단계 뒤 보고한다', async () => {
    const harness = createHarness();
    await harness.coordinator.start({
      channelId: 'CLOUNGE',
      rootTs: '123.456',
      topic: '회의 정리',
      starterUserId: 'UHUMAN',
      mode: DebateMode.COLLAB,
      plan: [
        { participant: Participant.PICKLE, task: '일정 조회' },
        { participant: Participant.DOT, task: '안건 작성' },
      ],
    });
    const session = [...harness.sessions.values()][0];

    await harness.coordinator.timeout({
      debateId: session.debateId,
      turnNo: 1,
    });
    expect(harness.sessions.get(session.debateId)?.awaiting?.participant).toBe(
      Participant.DOT,
    );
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
    expect(harness.postMessage.mock.calls[1][0].text).toContain('6턴');
    expect(harness.postMessage.mock.calls[2][0].text).toContain('<@UPICKLE>');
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
    expect(harness.pendingEffects.has(`${session.debateId}:call:1`)).toBe(true);

    await harness.coordinator.stop({
      channelId: session.channelId,
      rootTs: session.rootTs,
    });
    await harness.coordinator.recoverPendingEffects();

    expect(harness.postMessage).toHaveBeenCalledTimes(2);
    expect(harness.pendingEffects.has(`${session.debateId}:call:1`)).toBe(
      false,
    );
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

  it('피클 재게시가 실패하면 dot 호출을 보류하고 재게시 성공 뒤 호출한다', async () => {
    const harness = createHarness();
    const session = await harness.start();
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
    expect(session.awaiting?.participant).toBe(Participant.PICKLE);
    expect(harness.schedule).toHaveBeenCalledWith(
      expect.objectContaining({ debateId: session.debateId, turnNo: 1 }),
    );
    expect(harness.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'CLOUNGE',
        threadTs: '123.456',
        text: expect.stringContaining('6턴'),
      }),
    );
    expect(harness.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('<@UPICKLE>') }),
    );
  });

  it('피클 응답은 Pickle 페르소나로 재게시하고 dot을 호출한다', async () => {
    const harness = createHarness();
    const session = await harness.start();
    await harness.coordinator.receive({
      debateId: session.debateId,
      participant: Participant.PICKLE,
      turnNo: 1,
      text: '의견 <!channel>',
    });
    expect(harness.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        text: '의견 ',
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

  it('표식 없는 dot 발언은 현재 차례 호출 전에 쓰였으면 무시하고 이후 글은 받는다', async () => {
    const harness = createHarness();
    const session = await harness.start();
    await harness.coordinator.timeout({
      debateId: session.debateId,
      turnNo: 1,
    });
    const awaiting = harness.sessions.get(session.debateId)?.awaiting;
    expect(awaiting?.participant).toBe(Participant.DOT);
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

  it('무응답은 한 줄을 게시하고 다음 참가자를 호출하며 늦은 응답을 무시한다', async () => {
    const harness = createHarness();
    const session = await harness.start();
    await harness.coordinator.timeout({
      debateId: session.debateId,
      turnNo: 1,
    });
    expect(harness.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: '피클 무응답, 다음 차례로 넘어갑니다.' }),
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
    const session = await harness.start();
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
        { participant: Participant.DOT, task: '초안' },
        { participant: Participant.DOT, task: '검토' },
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
});
