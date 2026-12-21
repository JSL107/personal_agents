import { BullModule } from '@nestjs/bullmq';
import { forwardRef, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';

import { AgentRunModule } from '../agent-run/agent-run.module';
import { ModelRouterModule } from '../model-router/model-router.module';
import { SlackModule } from '../slack/slack.module';
import { DebateCoordinator } from './application/debate-coordinator.service';
import { FinishDebateUsecase } from './application/finish-debate.usecase';
import { PlanCollabUsecase } from './application/plan-collab.usecase';
import { DEBATE_SESSION_PORT } from './domain/port/debate-session.port';
import { TURN_TIMEOUT_SCHEDULER_PORT } from './domain/port/turn-timeout-scheduler.port';
import { DebateSessionRedisRepository } from './infrastructure/debate-session.redis.repository';
import { TurnTimeoutConsumer } from './infrastructure/turn-timeout.consumer';
import {
  BOT_LOUNGE_TIMEOUT_QUEUE,
  TurnTimeoutQueue,
} from './infrastructure/turn-timeout.queue';

@Module({
  imports: [
    AgentRunModule,
    ModelRouterModule,
    forwardRef(() => SlackModule),
    BullModule.registerQueue({ name: BOT_LOUNGE_TIMEOUT_QUEUE }),
  ],
  providers: [
    DebateCoordinator,
    FinishDebateUsecase,
    PlanCollabUsecase,
    TurnTimeoutQueue,
    TurnTimeoutConsumer,
    { provide: TURN_TIMEOUT_SCHEDULER_PORT, useExisting: TurnTimeoutQueue },
    {
      provide: DEBATE_SESSION_PORT,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new DebateSessionRedisRepository(
          new Redis({
            host: config.getOrThrow<string>('REDIS_HOST'),
            port: config.getOrThrow<number>('REDIS_PORT'),
            maxRetriesPerRequest: 3,
          }),
        ),
    },
  ],
  exports: [DebateCoordinator, PlanCollabUsecase],
})
export class BotLoungeModule {}
