import { INestApplicationContext } from '@nestjs/common';

import { stubOf } from '../../common/testing/stub.helper';
import { interruptRunsOnSignal } from './interrupt-runs-on-signal';

type ErrorListener = (error: Error) => void;

const errorListenersOf = (stream: NodeJS.WriteStream): ErrorListener[] =>
  stream.listeners('error') as ErrorListener[];

describe('interruptRunsOnSignal', () => {
  let listeners: Map<string, (signal: NodeJS.Signals) => void>;
  let onSpy: jest.SpyInstance;
  let removeListenerSpy: jest.SpyInstance;
  let killSpy: jest.SpyInstance;
  // 핸들러는 실제 stdout·stderr 에 error 리스너를 붙인다. 같은 워커의 뒤 테스트로 새지 않게
  // 테스트 전 목록을 기록해 두고 그 뒤 추가된 것만 걷어낸다.
  const screens = [process.stdout, process.stderr];
  const errorListenersAtStart = screens.map(errorListenersOf);
  let errorListenersBefore: ErrorListener[][];

  beforeEach(() => {
    errorListenersBefore = screens.map(errorListenersOf);
    listeners = new Map();
    onSpy = jest.spyOn(process, 'on').mockImplementation(((
      event: string,
      listener: (signal: NodeJS.Signals) => void,
    ) => {
      listeners.set(event, listener);
      return process;
    }) as typeof process.on);
    removeListenerSpy = jest
      .spyOn(process, 'removeListener')
      .mockImplementation(((
        event: string,
        listener: (signal: NodeJS.Signals) => void,
      ) => {
        if (listeners.get(event) === listener) {
          listeners.delete(event);
        }
        return process;
      }) as typeof process.removeListener);
    killSpy = jest.spyOn(process, 'kill').mockImplementation(() => true);
  });

  afterEach(() => {
    onSpy.mockRestore();
    removeListenerSpy.mockRestore();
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

  // 실측 2026-12-31: Ctrl+C 는 터미널과 nest CLI 가 각각 보내 두 번 온다. 두 번째가 마감을 끊으면 안 된다.
  it('마감 중에 온 두 번째 신호는 무시하고, 마감이 끝난 뒤 한 번만 종료한다', async () => {
    let finishMarking: () => void = () => undefined;
    const interruptActiveRuns = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finishMarking = resolve;
        }),
    );
    const application = stubOf<INestApplicationContext>({
      get: () => ({ interruptActiveRuns }),
    });

    interruptRunsOnSignal(application);
    listeners.get('SIGINT')?.('SIGINT');
    await new Promise((resolve) => setImmediate(resolve));
    // 리스너가 남아 있어야 두 번째 신호가 기본 동작(즉시 종료)으로 떨어지지 않는다.
    expect(listeners.has('SIGINT')).toBe(true);
    listeners.get('SIGINT')?.('SIGINT');
    listeners.get('SIGTERM')?.('SIGTERM');
    await new Promise((resolve) => setImmediate(resolve));
    expect(killSpy).not.toHaveBeenCalled();

    finishMarking();
    await new Promise((resolve) => setImmediate(resolve));

    expect(interruptActiveRuns).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
    expect(killSpy).toHaveBeenCalledTimes(1);
    expect(killSpy).toHaveBeenCalledWith(process.pid, 'SIGINT');
  });

  // 위 테스트들이 신호마다 붙인 리스너가 afterEach 로 걷혀, 파일 시작 때와 같은 목록으로 돌아와야 한다.
  it('신호 테스트가 화면 스트림에 붙인 error 리스너는 뒤 테스트로 새지 않는다', () => {
    expect(screens.map(errorListenersOf)).toEqual(errorListenersAtStart);
  });
});
