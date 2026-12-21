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
    const repository = new AgentReportRedisRepository(
      stubOf<Redis>({ multi: jest.fn().mockReturnValue(chain) }),
    );

    await repository.record({
      participant: Participant.DOT,
      text: '보고',
      reportedAt: 1_000,
    });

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
});
