import { Redis } from 'ioredis';

import { stubOf } from '../../common/testing/stub.helper';
import {
  advanceDebate,
  DebateMode,
  Participant,
  StepKind,
} from '../domain/bot-lounge';
import { DebateSessionRedisRepository } from './debate-session.redis.repository';

describe('DebateSessionRedisRepository', () => {
  it('예전 세션을 읽을 때 토론 모드와 빈 계획을 채운다', async () => {
    const get = jest
      .fn()
      .mockResolvedValue(JSON.stringify({ debateId: 'old' }));
    const repository = new DebateSessionRedisRepository(stubOf<Redis>({ get }));
    await expect(repository.findById('old')).resolves.toMatchObject({
      mode: DebateMode.DEBATE,
      plan: null,
    });
  });

  it('옛 단수 담당자 협업과 계획 없는 토론을 복원해 기존 진행 규칙을 유지한다', async () => {
    const old = {
      debateId: 'old',
      channelId: 'C1',
      rootTs: '1.1',
      topic: '주제',
      mode: DebateMode.DEBATE,
      plan: null,
      starterUserId: 'U1',
      participants: [Participant.PICKLE, Participant.DOT],
      turns: [],
      awaiting: {
        turnNo: 1,
        participant: Participant.PICKLE,
        deadlineAt: 1000,
      },
      status: 'RUNNING',
      finishReason: null,
    };
    const get = jest.fn().mockResolvedValue(JSON.stringify(old));
    const repository = new DebateSessionRedisRepository(stubOf<Redis>({ get }));
    const restored = await repository.findById('old');
    expect(restored?.awaiting?.participants).toEqual([Participant.PICKLE]);
    const next = advanceDebate({
      session: restored!,
      event: {
        kind: 'RESPONSE',
        turnNo: 1,
        participant: Participant.PICKLE,
        text: '첫 답',
      },
      now: 2000,
    });
    expect(next.session.awaiting?.participants).toEqual([Participant.DOT]);
    expect(next.session.plan).toBeNull();
  });

  it('옛 협업 단계의 단수 담당자를 묶음 단계로 복원한다', async () => {
    const old = {
      debateId: 'old-collab',
      mode: DebateMode.COLLAB,
      plan: [{ participant: Participant.DOT, task: '초안' }],
      awaiting: { turnNo: 1, participant: Participant.DOT, deadlineAt: 1_000 },
    };
    const get = jest.fn().mockResolvedValue(JSON.stringify(old));
    const repository = new DebateSessionRedisRepository(stubOf<Redis>({ get }));
    const restored = await repository.findById('old-collab');
    expect(restored?.plan).toEqual([
      { kind: StepKind.TASK, participants: [Participant.DOT], task: '초안' },
    ]);
    expect(restored?.awaiting?.participants).toEqual([Participant.DOT]);
  });

  it.each([
    [1, 10_000],
    [4, 80_000],
    [8, 600_000],
  ])('%d번째 실패는 %dms 뒤에 다시 시도한다', async (attempts, delay) => {
    jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const zadd = jest.fn().mockResolvedValue(1);
    const repository = new DebateSessionRedisRepository(
      stubOf<Redis>({
        incr: jest.fn().mockResolvedValue(attempts),
        expire: jest.fn().mockResolvedValue(1),
        zadd,
      }),
    );
    await expect(repository.deferEffect('e1')).resolves.toBe(attempts);
    expect(zadd).toHaveBeenCalledWith(
      'bot-lounge:pending-effects',
      1_000_000 + delay,
      'e1',
    );
    jest.restoreAllMocks();
  });
});
