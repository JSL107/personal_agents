import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';

import { TurnTimeoutSchedulerPort } from '../domain/port/turn-timeout-scheduler.port';

export const BOT_LOUNGE_TIMEOUT_QUEUE = 'bot-lounge-turn-timeout';

interface TurnTimeoutJob {
  debateId: string;
  turnNo: number;
  deadlineAt: number;
}

@Injectable()
export class TurnTimeoutQueue
  implements TurnTimeoutSchedulerPort, OnModuleInit
{
  constructor(
    @InjectQueue(BOT_LOUNGE_TIMEOUT_QUEUE) private readonly queue: Queue,
    private readonly config: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    // 기능이 꺼져 있으면 10초 복구 작업을 등록하지 않는다 — 쓰지 않는 기능이 부팅과 Redis 를 붙잡지 않게.
    if (!this.config.get<string>('BOT_LOUNGE_CHANNEL_ID')) {
      return;
    }
    await this.queue.add(
      'recover-effects',
      {},
      {
        jobId: 'bot-lounge-recover-effects',
        repeat: { every: 10_000 },
        removeOnComplete: true,
      },
    );
  }

  async schedule(input: TurnTimeoutJob): Promise<void> {
    await this.queue.add(
      'timeout',
      { debateId: input.debateId, turnNo: input.turnNo },
      {
        jobId: `${input.debateId}-${input.turnNo}`,
        delay: Math.max(0, input.deadlineAt - Date.now()),
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
      },
    );
  }
}
