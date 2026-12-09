import { INestApplicationContext } from '@nestjs/common';

import { stubOf } from '../../common/testing/stub.helper';
import { interruptRunsOnSignal } from './interrupt-runs-on-signal';

type ErrorListener = (error: Error) => void;

const errorListenersOf = (stream: NodeJS.WriteStream): ErrorListener[] =>
  stream.listeners('error') as ErrorListener[];

describe('interruptRunsOnSignal', () => {
  let listeners: Map<string, (signal: NodeJS.Signals) => void>;
  let onceSpy: jest.SpyInstance;
  let killSpy: jest.SpyInstance;
  // 핸들러는 실제 stdout·stderr 에 error 리스너를 붙인다. 같은 워커의 뒤 테스트로 새지 않게
  // 테스트 전 목록을 기록해 두고 그 뒤 추가된 것만 걷어낸다.
  const screens = [process.stdout, process.stderr];
  const errorListenersAtStart = screens.map(errorListenersOf);
  let errorListenersBefore: ErrorListener[][];

  beforeEach(() => {
    errorListenersBefore = screens.map(errorListenersOf);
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
    screens.forEach((stream, index) => {
      const added = errorListenersOf(stream).filter(
        (listener) => !errorListenersBefore[index].includes(listener),
      );
      added.forEach((listener) => stream.removeListener('error', listener));
    });
  });

  // 실측 2026-12-09: `pnpm dev` 터미널을 닫아(SIGHUP) 죽은 프로세스의 run 이 마감 없이 61분 IN_PROGRESS 로 남았다.
  it.each(['SIGTERM', 'SIGINT', 'SIGHUP'] as const)(
    '%s 를 받으면 실행 중 run 을 마감한 뒤 같은 신호로 종료한다',
    async (signal) => {
      const interruptActiveRuns = jest.fn().mockResolvedValue(undefined);
      const application = stubOf<INestApplicationContext>({
        get: () => ({ interruptActiveRuns }),
      });

      interruptRunsOnSignal(application);
      listeners.get(signal)?.(signal);
      await new Promise((resolve) => setImmediate(resolve));

      expect(interruptActiveRuns).toHaveBeenCalledTimes(1);
      expect(killSpy).toHaveBeenCalledWith(process.pid, signal);
    },
  );

  // 위 테스트들이 신호마다 붙인 리스너가 afterEach 로 걷혀, 파일 시작 때와 같은 목록으로 돌아와야 한다.
  it('신호 테스트가 화면 스트림에 붙인 error 리스너는 뒤 테스트로 새지 않는다', () => {
    expect(screens.map(errorListenersOf)).toEqual(errorListenersAtStart);
  });
});
