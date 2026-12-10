import { firstValueFrom, take, toArray } from 'rxjs';

import { stubOf } from '../../common/testing/stub.helper';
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
      stubOf<ConsoleReadService>(read),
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

  // 구독자가 붙기 전에 발행된 이벤트는 집계가 늦게 끝나도 그 구독자에게 가지 않는다.
  it('집계 중에 붙은 구독자는 연결 전 이벤트를 받지 않는다', async () => {
    const bus = new ConsoleEventBus();
    const read = {
      aggregateStateEvent: jest.fn(async (event: ConsoleEvent) => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return event;
      }),
    };
    const controller = new ConsoleStreamController(
      bus,
      stubOf<ConsoleReadService>(read),
    );

    const early = firstValueFrom(controller.stream().pipe(take(2), toArray()));
    bus.publish(completed);
    const late = firstValueFrom(controller.stream().pipe(take(1)));
    bus.publish(closed);

    expect((await early).map((message) => message.data)).toEqual([
      completed,
      closed,
    ]);
    expect((await late).data).toEqual(closed);
  });
});
