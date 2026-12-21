import { Redis } from 'ioredis';

import { stubOf } from '../../common/testing/stub.helper';
import { DebateMode } from '../domain/bot-lounge';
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
});
