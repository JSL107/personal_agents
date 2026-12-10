import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';

import { BlogModule } from '../agent/blog/blog.module';
import { BlogDispatcher } from '../agent/blog/infrastructure/blog.dispatcher';
import { BlogPublishDispatcher } from '../agent/blog/infrastructure/blog-publish.dispatcher';
import { CareerMateModule } from '../agent/career-mate/career-mate.module';
import { CareerMateDispatcher } from '../agent/career-mate/infrastructure/career-mate.dispatcher';
import { CeoModule } from '../agent/ceo/ceo.module';
import { CeoDispatcher } from '../agent/ceo/infrastructure/ceo.dispatcher';
import { CodeReviewerModule } from '../agent/code-reviewer/code-reviewer.module';
import { CodeReviewerDispatcher } from '../agent/code-reviewer/infrastructure/code-reviewer.dispatcher';
import { CtoModule } from '../agent/cto/cto.module';
import { DelayReportModule } from '../agent/delay-report/delay-report.module';
import { DelayReportDispatcher } from '../agent/delay-report/infrastructure/delay-report.dispatcher';
import { ImpactReporterModule } from '../agent/impact-reporter/impact-reporter.module';
import { ImpactReporterDispatcher } from '../agent/impact-reporter/infrastructure/impact-reporter.dispatcher';
import { JobApplicationDispatcher } from '../agent/job-application/infrastructure/job-application.dispatcher';
import { JobApplicationModule } from '../agent/job-application/job-application.module';
import { PmDispatcher } from '../agent/pm/infrastructure/pm.dispatcher';
import { PmAgentModule } from '../agent/pm/pm-agent.module';
import { PoEvalDispatcher } from '../agent/po-eval/infrastructure/po-eval.dispatcher';
import { PoEvalModule } from '../agent/po-eval/po-eval.module';
import { PoShadowDispatcher } from '../agent/po-shadow/infrastructure/po-shadow.dispatcher';
import { PoShadowModule } from '../agent/po-shadow/po-shadow.module';
import { VacationDispatcher } from '../agent/vacation/infrastructure/vacation.dispatcher';
import { VacationModule } from '../agent/vacation/vacation.module';
import { VideoWatchDispatcher } from '../agent/video-watch/infrastructure/video-watch.dispatcher';
import { VideoWatchModule } from '../agent/video-watch/video-watch.module';
import { WorkReviewerDispatcher } from '../agent/work-reviewer/infrastructure/work-reviewer.dispatcher';
import { WorkReviewerModule } from '../agent/work-reviewer/work-reviewer.module';
import { AgentRunModule } from '../agent-run/agent-run.module';
import { ArtJobFeedChatModule } from '../art-job-feed-chat/art-job-feed-chat.module';
import { ArtJobFeedDispatcher } from '../art-job-feed-chat/infrastructure/art-job-feed.dispatcher';
import { EpisodicMemoryModule } from '../episodic-memory/episodic-memory.module';
import { ModelRouterModule } from '../model-router/model-router.module';
import { PaperTradeDispatcher } from '../paper-trading/infrastructure/paper-trade.dispatcher';
import { PaperTradingModule } from '../paper-trading/paper-trading.module';
import { PreferenceProfileModule } from '../preference-profile/preference-profile.module';
import { RunRetryDispatcher } from '../run-replay/infrastructure/run-retry.dispatcher';
import { RunReplayModule } from '../run-replay/run-replay.module';
import { ScheduleDispatcher } from '../schedule/infrastructure/schedule.dispatcher';
import { ScheduleModule } from '../schedule/schedule.module';
import { SlackDeliveryModule } from '../slack/slack-delivery.module';
import { ConversationLookupService } from './application/conversation-lookup.service';
import { ConversationMemoryService } from './application/conversation-memory.service';
import { ConversationalReplyUsecase } from './application/conversational-reply.usecase';
import { HandleConversationTurnUsecase } from './application/handle-conversation-turn.usecase';
import { IdaeriRouterUsecase } from './application/idaeri-router.usecase';
import { IntentClassifierUsecase } from './application/intent-classifier.usecase';
import { IDAERI_ROUTER_PORT } from './domain/idaeri-router.port';
import {
  AGENT_DISPATCHER_PORT,
  AgentDispatcher,
} from './domain/port/agent-dispatcher.port';
import { HOME_DIRECTORY_PORT } from './domain/port/home-directory.port';
import { LOCAL_REPO_SNAPSHOT_PORT } from './domain/port/local-repo-snapshot.port';
import { ROUTING_NO_RUN_PORT } from './domain/port/routing-no-run.port';
import { RealHomeDirectory } from './infrastructure/home-directory.adapter';
import { LocalRepoSnapshotService } from './infrastructure/local-repo-snapshot.service';
import { RoutingNoRunPrismaRepository } from './infrastructure/routing-no-run.prisma.repository';

// V3 비전 봇 쪼개기 — Hierarchical Manager Pattern 진입점.
// (plan: docs/superpowers/plans/2026-05-07-agent-communication-topology.md §4 / §6.1)
//
// AGENT_DISPATCHER_PORT 는 PreviewGate.forRoot 와 동일 패턴으로 한 곳 (RouterModule) 에서 useFactory
// 가 모든 dispatcher 를 inject 받아 array 로 합쳐 등록. 분산 multi-provider 는 NestJS 가 module
// 경계를 넘어 합치지 않는 동작 때문에 array 가 되지 않는다 — runtime DI 회귀의 근본 원인.
//
// 다음 plan 진입 시 추가될 메커니즘:
//   1. Slack message event handler 의 자연어 진입 (이미 step 5 에서 통합).
//   2. handoff chain (이미 step 6 / step 8 에서 통합).
@Module({
  imports: [
    ModelRouterModule,
    AgentRunModule,
    EpisodicMemoryModule,
    PreferenceProfileModule,
    PmAgentModule,
    WorkReviewerModule,
    CodeReviewerModule,
    ImpactReporterModule,
    PoShadowModule,
    CtoModule,
    PoEvalModule,
    CeoModule,
    VacationModule,
    BlogModule,
    CareerMateModule,
    JobApplicationModule,
    PaperTradingModule,
    RunReplayModule,
    DelayReportModule,
    ScheduleModule,
    VideoWatchModule,
    ArtJobFeedChatModule,
    SlackDeliveryModule,
  ],
  providers: [
    IntentClassifierUsecase,
    // intent classifier 가 UNKNOWN 반환 시 RouterMessageHandler 가 fallback 으로 호출 — 자연어 응답.
    ConversationalReplyUsecase,
    ConversationLookupService,
    { provide: HOME_DIRECTORY_PORT, useClass: RealHomeDirectory },
    LocalRepoSnapshotService,
    {
      provide: LOCAL_REPO_SNAPSHOT_PORT,
      useExisting: LocalRepoSnapshotService,
    },
    HandleConversationTurnUsecase,
    // V3 §봇 쪼개기 follow-up — ConversationMemory 는 Redis 백엔드로 multi-instance / 재시작 안전.
    // REDIS_HOST/PORT 는 BullMQ 와 동일 env 재사용 (별도 connection — bullmq 의 maxRetries=null
    // 설정과 분리). 서비스가 OnModuleDestroy 에서 quit() 호출하여 graceful close.
    {
      provide: ConversationMemoryService,
      useFactory: (configService: ConfigService) => {
        const redis = new Redis({
          host: configService.getOrThrow<string>('REDIS_HOST'),
          port: configService.getOrThrow<number>('REDIS_PORT'),
          lazyConnect: false,
          maxRetriesPerRequest: 3,
        });
        return new ConversationMemoryService(redis);
      },
      inject: [ConfigService],
    },
    { provide: IDAERI_ROUTER_PORT, useClass: IdaeriRouterUsecase },
    { provide: ROUTING_NO_RUN_PORT, useClass: RoutingNoRunPrismaRepository },
    {
      provide: AGENT_DISPATCHER_PORT,
      useFactory: (...resolved: AgentDispatcher[]) => resolved,
      inject: [
        PmDispatcher,
        WorkReviewerDispatcher,
        CodeReviewerDispatcher,
        ImpactReporterDispatcher,
        PoShadowDispatcher,
        PoEvalDispatcher,
        CeoDispatcher,
        VacationDispatcher,
        BlogDispatcher,
        BlogPublishDispatcher,
        CareerMateDispatcher,
        JobApplicationDispatcher,
        PaperTradeDispatcher,
        DelayReportDispatcher,
        ScheduleDispatcher,
        VideoWatchDispatcher,
        ArtJobFeedDispatcher,
        RunRetryDispatcher,
      ],
    },
  ],
  exports: [
    IDAERI_ROUTER_PORT,
    AGENT_DISPATCHER_PORT,
    ConversationMemoryService,
    ConversationalReplyUsecase,
    HandleConversationTurnUsecase,
  ],
})
export class RouterModule {}
