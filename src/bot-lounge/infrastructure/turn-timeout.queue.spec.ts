import { Queue } from 'bullmq';

import { TurnTimeoutQueue } from './turn-timeout.queue';

describe('TurnTimeoutQueue', () => {
  it('모듈 시작 시 보류 작업 복구용 반복 잡을 등록한다', async () => {
    const add = jest.fn().mockResolvedValue(undefined);
    const queue = new TurnTimeoutQueue({ add } as unknown as Queue);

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
});
