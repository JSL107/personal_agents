import { Controller, MessageEvent, Sse, UseGuards } from '@nestjs/common';
import { concatMap, map, Observable, share } from 'rxjs';

import { RawResponse } from '../../common/decorator/raw-response.decorator';
import { ConsoleEventBus } from '../application/console-event-bus.service';
import { ConsoleReadService } from '../application/console-read.service';
import { ConsoleEvent } from '../domain/console.type';
import { ConsoleReadGuard } from './console-read.guard';

// 콘솔 관제 실시간 스트림 — 앱이 부팅 스냅샷 이후 구독하는 SSE 이벤트 소스.
//
// 스냅샷과 같은 가드를 쓴다 — 이쪽이 오히려 더 민감하다. `command.answered` 이벤트에
// 워커 산출물 전문이 실려 나가고, 한 번 붙은 구독은 계속 흘려받는다.
@Controller('v1/console')
@UseGuards(ConsoleReadGuard)
export class ConsoleStreamController {
  // `state.changed` 를 스냅샷과 같은 집계로 바꿔 낸다(`aggregateStateEvent`).
  // concatMap 이라 집계를 기다리는 동안 뒤 이벤트가 앞지르지 않는다 — 앱은 `run.finished` 가
  // `state.changed` 보다 먼저 온다는 순서에 기댄다. share 로 구독자가 여럿이어도 집계는 한 번.
  private readonly events$: Observable<ConsoleEvent>;

  constructor(bus: ConsoleEventBus, read: ConsoleReadService) {
    this.events$ = bus.stream().pipe(
      concatMap((event) => read.aggregateStateEvent(event)),
      share(),
    );
  }

  // @RawResponse: ResponseInterceptor 의 {code,message,data} 래핑을 건너뛴다(SSE 포맷 보존).
  // 각 ConsoleEvent 를 MessageEvent.data 로 감싸면 NestJS 가 `data: <json>\n\n` 으로 직렬화한다.
  @Sse('stream')
  @RawResponse()
  stream(): Observable<MessageEvent> {
    const messages = this.events$.pipe(map((event) => ({ data: event })));
    return messages;
  }
}
