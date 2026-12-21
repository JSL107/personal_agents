import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';

import { TurnTimeoutQueue } from './turn-timeout.queue';

describe('TurnTimeoutQueue', () => {
  it('모듈 시작 시 보류 작업 복구용 반복 잡을 등록한다', async () => {
    const add = jest.fn().mockResolvedValue(undefined);
    const queue = new TurnTimeoutQueue(
      { add } as unknown as Queue,
      { get: () => 'C_LOUNGE' } as unknown as ConfigService,
    );

    await queue.onModuleInit();

    expect(add).toHaveBeenCalledWith(
      'recover-effects',
      {},
      expect.objectContaining({
        repeat: { every: 10_000 },
        removeOnComplete: true,
      }),
    );
  });

  it('라운지 설정이 없으면 복구 잡을 등록하지 않는다', async () => {
    const add = jest.fn();
    const queue = new TurnTimeoutQueue(
      { add } as unknown as Queue,
      { get: () => undefined } as unknown as ConfigService,
    );

    await queue.onModuleInit();

    expect(add).not.toHaveBeenCalled();
  });
});
