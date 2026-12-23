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
import { RecordAgentReportUsecase } from './application/record-agent-report.usecase';
import { SynthesizeDebateUsecase } from './application/synthesize-debate.usecase';
import { AGENT_REPORT_PORT } from './domain/port/agent-report.port';
import { COLLAB_RESULT_FILE_PORT } from './domain/port/collab-result-file.port';
import { DEBATE_SESSION_PORT } from './domain/port/debate-session.port';
import { TURN_TIMEOUT_SCHEDULER_PORT } from './domain/port/turn-timeout-scheduler.port';
import { AgentReportRedisRepository } from './infrastructure/agent-report.redis.repository';
import { CollabResultFileWriter } from './infrastructure/collab-result-file.writer';
import { DebateSessionRedisRepository } from './infrastructure/debate-session.redis.repository';
import { TurnTimeoutConsumer } from './infrastructure/turn-timeout.consumer';
import {
  BOT_LOUNGE_TIMEOUT_QUEUE,
  TurnTimeoutQueue,
} from './infrastructure/turn-timeout.queue';

// 세션 저장소와 보고 저장소가 함께 쓰는 Redis 연결. 종료(quit)는 DebateSessionRedisRepository 가 맡는다.
const BOT_LOUNGE_REDIS = Symbol('BOT_LOUNGE_REDIS');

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
    SynthesizeDebateUsecase,
    PlanCollabUsecase,
    TurnTimeoutQueue,
    TurnTimeoutConsumer,
    { provide: TURN_TIMEOUT_SCHEDULER_PORT, useExisting: TurnTimeoutQueue },
    RecordAgentReportUsecase,
    {
      provide: COLLAB_RESULT_FILE_PORT,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new CollabResultFileWriter(config.get<string>('BOT_LOUNGE_RESULT_DIR')),
    },
    {
      provide: BOT_LOUNGE_REDIS,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new Redis({
          host: config.getOrThrow<string>('REDIS_HOST'),
          port: config.getOrThrow<number>('REDIS_PORT'),
          maxRetriesPerRequest: 3,
        }),
    },
    {
      provide: DEBATE_SESSION_PORT,
      inject: [BOT_LOUNGE_REDIS],
      useFactory: (redis: Redis) => new DebateSessionRedisRepository(redis),
    },
    {
      provide: AGENT_REPORT_PORT,
      inject: [BOT_LOUNGE_REDIS],
      useFactory: (redis: Redis) => new AgentReportRedisRepository(redis),
    },
  ],
  exports: [DebateCoordinator, PlanCollabUsecase, RecordAgentReportUsecase],
})
export class BotLoungeModule {}
