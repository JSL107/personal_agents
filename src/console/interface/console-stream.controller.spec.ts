import { firstValueFrom, take, toArray } from 'rxjs';

import { ConsoleEventBus } from '../application/console-event-bus.service';
import { ConsoleReadService } from '../application/console-read.service';
import { ConsoleAgentState, ConsoleEvent } from '../domain/console.type';
import { ConsoleStreamController } from './console-stream.controller';

describe('ConsoleStreamController', () => {
  const finished: ConsoleEvent = {
    type: 'run.finished',
    run: {
      id: '1',
      agentType: 'PM',
      status: 'SUCCEEDED',
      parentId: null,
      participants: [],
      startedAt: '2026-12-09T00:00:00.000Z',
      finishedAt: '2026-12-09T00:01:00.000Z',
    },
  };
  const completed: ConsoleEvent = {
    type: 'state.changed',
    agentType: 'PM',
    state: ConsoleAgentState.COMPLETED,
    bubble: '완료했어요!',
  };
  const closed: ConsoleEvent = { type: 'session.closed', sessionId: 's1' };

  // 앱은 run.finished 가 state.changed 보다 먼저 온다는 순서에 기댄다. 집계가 비동기라도
  // 뒤 이벤트가 앞지르면 안 된다.
  it('state.changed 는 집계 결과로 바뀌고, 집계를 기다리는 동안 순서가 유지된다', async () => {
    const bus = new ConsoleEventBus();
    const aggregated: ConsoleEvent = {
      ...completed,
      state: ConsoleAgentState.IN_PROGRESS,
      bubble: '일하는 중…',
    };
    const read = {
      aggregateStateEvent: jest.fn(async (event: ConsoleEvent) => {
        if (event.type !== 'state.changed') {
          return event;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
        return aggregated;
      }),
    };
    const controller = new ConsoleStreamController(
      bus,
      read as unknown as ConsoleReadService,
    );

    const received = firstValueFrom(
      controller.stream().pipe(take(3), toArray()),
    );
    bus.publish(finished);
    bus.publish(completed);
    bus.publish(closed);

    expect((await received).map((message) => message.data)).toEqual([
      finished,
      aggregated,
      closed,
    ]);
  });

  it('구독자가 둘이어도 집계는 이벤트당 한 번이다', async () => {
    const bus = new ConsoleEventBus();
    const read = {
      aggregateStateEvent: jest.fn(async (event: ConsoleEvent) => event),
    };
    const controller = new ConsoleStreamController(
      bus,
      read as unknown as ConsoleReadService,
    );

    const first = firstValueFrom(controller.stream().pipe(take(1)));
    const second = firstValueFrom(controller.stream().pipe(take(1)));
    bus.publish(completed);
    await Promise.all([first, second]);

    expect(read.aggregateStateEvent).toHaveBeenCalledTimes(1);
  });
});
