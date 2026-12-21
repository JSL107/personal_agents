import { Redis } from 'ioredis';

import { stubOf } from '../../common/testing/stub.helper';
import { Participant } from '../domain/bot-lounge';
import { AgentReportRedisRepository } from './agent-report.redis.repository';

describe('AgentReportRedisRepository', () => {
  it('본 메시지 표시와 목록 저장을 한 스크립트로 처리하고 처음이면 true 를 돌려준다', async () => {
    const evalScript = jest.fn().mockResolvedValue(1);
    const repository = new AgentReportRedisRepository(
      stubOf<Redis>({ eval: evalScript }),
    );

    await expect(
      repository.record({
        report: {
          participant: Participant.DOT,
          text: '보고',
          reportedAt: 1_000,
        },
        messageTs: '700.001',
      }),
    ).resolves.toBe(true);

    expect(evalScript).toHaveBeenCalledWith(
      expect.stringContaining("'NX'"),
      2,
      'bot-lounge:agent-report-seen:700.001',
      'bot-lounge:agent-reports',
      JSON.stringify({ participant: 'DOT', text: '보고', reportedAt: 1_000 }),
      String(48 * 60 * 60),
      '49',
    );
  });

  it('이미 본 메시지면 false 를 돌려준다', async () => {
    const repository = new AgentReportRedisRepository(
      stubOf<Redis>({ eval: jest.fn().mockResolvedValue(0) }),
    );

    await expect(
      repository.record({
        report: {
          participant: Participant.DOT,
          text: '보고',
          reportedAt: 1_000,
        },
        messageTs: '700.001',
      }),
    ).resolves.toBe(false);
  });

  it('저장이 실패하면 예외가 그대로 올라가고, 같은 메시지 재전달은 다시 기록을 시도한다', async () => {
    const evalScript = jest
      .fn()
      .mockRejectedValueOnce(new Error('redis down'))
      .mockResolvedValueOnce(1);
    const repository = new AgentReportRedisRepository(
      stubOf<Redis>({ eval: evalScript }),
    );
    const input = {
      report: { participant: Participant.DOT, text: '보고', reportedAt: 1_000 },
      messageTs: '700.001',
    };

    await expect(repository.record(input)).rejects.toThrow('redis down');
    await expect(repository.record(input)).resolves.toBe(true);
    expect(evalScript).toHaveBeenCalledTimes(2);
  });

  it('기준 시각 이후의 올바른 보고만 돌려주고 깨진 항목은 건너뛴다', async () => {
    const lrange = jest.fn().mockResolvedValue([
      JSON.stringify({
        participant: 'PICKLE',
        text: '새 보고',
        reportedAt: 5_000,
      }),
      JSON.stringify({
        participant: 'DOT',
        text: '오래된 보고',
        reportedAt: 1_000,
      }),
      JSON.stringify({
        participant: 'OTHER',
        text: '모르는 봇',
        reportedAt: 6_000,
      }),
      '{broken',
    ]);
    const repository = new AgentReportRedisRepository(
      stubOf<Redis>({ lrange }),
    );

    await expect(repository.listSince(2_000)).resolves.toEqual([
      { participant: Participant.PICKLE, text: '새 보고', reportedAt: 5_000 },
    ]);
  });

  it('듀엣 보고도 목록에서 돌려준다', async () => {
    const lrange = jest.fn().mockResolvedValue([
      JSON.stringify({
        participant: 'DUET',
        text: '자료 조사 중',
        reportedAt: 5_000,
      }),
    ]);
    const repository = new AgentReportRedisRepository(
      stubOf<Redis>({ lrange }),
    );

    await expect(repository.listSince(0)).resolves.toEqual([
      {
        participant: Participant.DUET,
        text: '자료 조사 중',
        reportedAt: 5_000,
      },
    ]);
  });
});
