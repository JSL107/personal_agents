import { Redis } from 'ioredis';

import { stubOf } from '../../common/testing/stub.helper';
import { Participant } from '../domain/bot-lounge';
import { AgentReportRedisRepository } from './agent-report.redis.repository';

describe('AgentReportRedisRepository', () => {
  it('보고를 목록 앞에 넣고 50건으로 자르며 만료를 건다', async () => {
    const exec = jest.fn().mockResolvedValue([]);
    const chain = {
      lpush: jest.fn(),
      ltrim: jest.fn(),
      expire: jest.fn(),
      exec,
    };
    chain.lpush.mockReturnValue(chain);
    chain.ltrim.mockReturnValue(chain);
    chain.expire.mockReturnValue(chain);
    const set = jest.fn().mockResolvedValue('OK');
    const repository = new AgentReportRedisRepository(
      stubOf<Redis>({ multi: jest.fn().mockReturnValue(chain), set }),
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

    expect(set).toHaveBeenCalledWith(
      'bot-lounge:agent-report-seen:700.001',
      '1',
      'EX',
      48 * 60 * 60,
      'NX',
    );

    expect(chain.lpush).toHaveBeenCalledWith(
      'bot-lounge:agent-reports',
      JSON.stringify({ participant: 'DOT', text: '보고', reportedAt: 1_000 }),
    );
    expect(chain.ltrim).toHaveBeenCalledWith('bot-lounge:agent-reports', 0, 49);
    expect(chain.expire).toHaveBeenCalledWith(
      'bot-lounge:agent-reports',
      48 * 60 * 60,
    );
    expect(exec).toHaveBeenCalled();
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

  it('이미 본 메시지면 저장하지 않고 false 를 돌려준다', async () => {
    const multi = jest.fn();
    const repository = new AgentReportRedisRepository(
      stubOf<Redis>({ multi, set: jest.fn().mockResolvedValue(null) }),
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
    expect(multi).not.toHaveBeenCalled();
  });
});
