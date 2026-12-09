import { INestApplicationContext } from '@nestjs/common';

import { interruptRunsOnSignal } from './interrupt-runs-on-signal';

describe('interruptRunsOnSignal', () => {
  let listeners: Map<string, (signal: NodeJS.Signals) => void>;
  let onceSpy: jest.SpyInstance;
  let killSpy: jest.SpyInstance;

  beforeEach(() => {
    listeners = new Map();
    onceSpy = jest.spyOn(process, 'once').mockImplementation(((
      event: string,
      listener: (signal: NodeJS.Signals) => void,
    ) => {
      listeners.set(event, listener);
      return process;
    }) as typeof process.once);
    killSpy = jest.spyOn(process, 'kill').mockImplementation(() => true);
  });

  afterEach(() => {
    onceSpy.mockRestore();
    killSpy.mockRestore();
  });

  // 실측 2026-12-09: `pnpm dev` 터미널을 닫아(SIGHUP) 죽은 프로세스의 run 이 마감 없이 61분 IN_PROGRESS 로 남았다.
  it.each(['SIGTERM', 'SIGINT', 'SIGHUP'] as const)(
    '%s 를 받으면 실행 중 run 을 마감한 뒤 같은 신호로 종료한다',
    async (signal) => {
      const interruptActiveRuns = jest.fn().mockResolvedValue(undefined);
      const application = {
        get: () => ({ interruptActiveRuns }),
      } as unknown as INestApplicationContext;

      interruptRunsOnSignal(application);
      listeners.get(signal)?.(signal);
      await new Promise((resolve) => setImmediate(resolve));

      expect(interruptActiveRuns).toHaveBeenCalledTimes(1);
      expect(killSpy).toHaveBeenCalledWith(process.pid, signal);
    },
  );
});
