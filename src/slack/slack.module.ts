import { forwardRef, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WebClient } from '@slack/web-api';

import { BlogModule } from '../agent/blog/blog.module';
import { CeoModule } from '../agent/ceo/ceo.module';
import { CodeReviewerModule } from '../agent/code-reviewer/code-reviewer.module';
import { CtoModule } from '../agent/cto/cto.module';
import { ImpactReporterModule } from '../agent/impact-reporter/impact-reporter.module';
import { PaperRecommendModule } from '../agent/paper-recommend/paper-recommend.module';
import { PmAgentModule } from '../agent/pm/pm-agent.module';
import { PoEvalModule } from '../agent/po-eval/po-eval.module';
import { PoShadowModule } from '../agent/po-shadow/po-shadow.module';
import { VacationModule } from '../agent/vacation/vacation.module';
import { VideoWatchModule } from '../agent/video-watch/video-watch.module';
import { WorkReviewerModule } from '../agent/work-reviewer/work-reviewer.module';
import { AgentRunModule } from '../agent-run/agent-run.module';
import { ArtJobFeedModule } from '../art-job-feed/art-job-feed.module';
import { BotLoungeModule } from '../bot-lounge/bot-lounge.module';
import { BotLoungeHandler } from '../bot-lounge/interface/bot-lounge.handler';
import { PrepareHerdrReplyUsecase } from '../herdr/application/prepare-herdr-reply.usecase';
import { HerdrTerminalModule } from '../herdr/herdr-terminal.module';
import { HumanizeModule } from '../humanize/humanize.module';
import { PaperTradingModule } from '../paper-trading/paper-trading.module';
import { PreferenceProfileModule } from '../preference-profile/preference-profile.module';
import { HandlePriorityRecordCommandUsecase } from '../priority-record/application/handle-priority-record-command.usecase';
import { PriorityRecordModule } from '../priority-record/priority-record.module';
import { PriorityRecordConsoleModule } from '../priority-record/priority-record-console.module';
import { PushpinTaskModule } from '../pushpin-task/pushpin-task.module';
import { RouterModule } from '../router/router.module';
import { RunReplayModule } from '../run-replay/run-replay.module';
import { SajuFortuneChatModule } from '../saju-fortune-cron/saju-fortune-chat.module';
import { SajuFortuneDayModule } from '../saju-fortune-cron/saju-fortune-day.module';
import { SlackInboxModule } from '../slack-inbox/slack-inbox.module';
import { SubconsciousModule } from '../subconscious/subconscious.module';
import { ProposeWorkContextFromFeedbackUsecase } from '../work-context/application/propose-work-context-from-feedback.usecase';
import { WorkContextModule } from '../work-context/work-context.module';
import {
  SLACK_HANDLER_PORT,
  SlackHandler,
} from './domain/port/slack-handler.port';
import { AgentCommandHandler } from './handler/agent-command.handler';
import { ArtJobExclusionActionHandler } from './handler/art-job-exclusion-action.handler';
import { BlogPublishHandler } from './handler/blog-publish.handler';
import { CareerContextActionHandler } from './handler/career-context-action.handler';
import { DeliveryReactionHandler } from './handler/delivery-reaction.handler';
import { DiagnosisHandler } from './handler/diagnosis.handler';
import {
  DUET_OWNER_SLACK_CLIENT,
  DUET_SLACK_CLIENT,
  DUET_SLACK_CLIENT_OPTIONS,
  DuetRelayHandler,
} from './handler/duet-relay.handler';
import { FeedbackCommandHandler } from './handler/feedback-command.handler';
import { PhaseCommandHandler } from './handler/phase-command.handler';
import { PreferenceReactionHandler } from './handler/preference-reaction.handler';
import { PreviewActionHandler } from './handler/preview-action.handler';
import { RetryRunHandler } from './handler/retry-run.handler';
import { RouterMessageHandler } from './handler/router-message.handler';
import { RunVerdictActionHandler } from './handler/run-verdict-action.handler';
import { RunVerdictNoteActionHandler } from './handler/run-verdict-note-action.handler';
import { SajuMissionActionHandler } from './handler/saju-mission-action.handler';
import { SlackInboxReactionHandler } from './handler/slack-inbox-reaction.handler';
import { SlackPushpinReactionHandler } from './handler/slack-pushpin-reaction.handler';
import { SubconsciousProposalActionHandler } from './handler/subconscious-proposal-action.handler';
import { VacationHandler } from './handler/vacation.handler';
import { WriteBackHandler } from './handler/write-back.handler';
import { SlackConversationReader } from './infrastructure/slack-conversation.reader';
import { SlackImageDownloader } from './infrastructure/slack-image.downloader';
import { SlackService } from './slack.service';
import { SlackDeliveryModule } from './slack-delivery.module';

@Module({
  imports: [
    forwardRef(() => BotLoungeModule),
    PmAgentModule,
    WorkReviewerModule,
    CodeReviewerModule,
    ImpactReporterModule,
    PoShadowModule,
    // /be plan|schema|test — 사용자-트리거 백엔드 에이전트 3종 통합 진입점 (SRE/FIX 는 webhook 자동 트리거).
    BlogModule,
    PaperRecommendModule,
    PaperTradingModule,
    // V3 비전 P2 Assign — /assign 슬래시 (CTO).
    CtoModule,
    // V3 비전 P4 Evaluate — /po-eval 슬래시 (PO 통합 facade).
    PoEvalModule,
    // V3 비전 P5 Meta — /ceo-review 슬래시 (CEO worker).
    CeoModule,
    // OPS-1 /quota 슬래시 — GetQuotaStatsUsecase 주입.
    AgentRunModule,
    WorkContextModule,
    HumanizeModule,
    PriorityRecordModule,
    PriorityRecordConsoleModule,
    HerdrTerminalModule,
    RunReplayModule,
    SlackDeliveryModule,
    // PO-2 PreviewGate 는 AppModule 에서 forRoot(global: true) 로 한번 등록 — 별도 import 불필요.
    // OPS-3 Slack Reaction → Inbox
    SlackInboxModule,
    // 📌 reaction → Notion task 자동 적재 — AppendPushpinTaskService 의존.
    PushpinTaskModule,
    // 👍/👎 reaction → 선호 학습 신호 저장 — REACTION_SIGNAL_REPOSITORY 의존.
    PreferenceProfileModule,
    // 원화 공고 「관심 없음」 버튼 — ART_JOB_POSTING_REPOSITORY_PORT 의존.
    ArtJobFeedModule,
    SajuFortuneChatModule,
    SajuFortuneDayModule,
    // V3 비전 봇 쪼개기 step 5 — 자연어 진입 (app_mention) 시 IdaeriRouterPort.dispatch 로 위임.
    RouterModule,
    // 휴가 잔여/등록/내역/취소 — 결정론 계산. /휴가 슬래시.
    VacationModule,
    // /retry-run 의 VIDEO_WATCH 재실행 — WatchVideoUsecase 주입.
    VideoWatchModule,
    // Subconscious Proposal — ProposalEmitter 구현체 + 제안 리포지토리.
    // forwardRef: SubconsciousModule 이 SlackModule(SlackService) 을 import 하므로 순환 해소.
    forwardRef(() => SubconsciousModule),
  ],
  providers: [
    SlackService,
    SlackConversationReader,
    SlackImageDownloader,
    // C-4 Phase 1 — SlackHandlerRegistry. 각 handler 가 SLACK_HANDLER_PORT multi-provider 로
    // 등록되면 SlackService 가 부팅 시 handlers.forEach(h => h.register(app)) 만 호출.
    // 후속 Phase 에서 나머지 register fn 도 동일 패턴으로 마이그레이션.
    PreviewActionHandler,
    DiagnosisHandler,
    FeedbackCommandHandler,
    WriteBackHandler,
    BlogPublishHandler,
    AgentCommandHandler,
    PhaseCommandHandler,
    CareerContextActionHandler,
    RetryRunHandler,
    RouterMessageHandler,
    BotLoungeHandler,
    DuetRelayHandler,
    SlackInboxReactionHandler,
    SlackPushpinReactionHandler,
    PreferenceReactionHandler,
    DeliveryReactionHandler,
    ArtJobExclusionActionHandler,
    SajuMissionActionHandler,
    VacationHandler,
    SubconsciousProposalActionHandler,
    RunVerdictActionHandler,
    RunVerdictNoteActionHandler,
    ProposeWorkContextFromFeedbackUsecase,
    HandlePriorityRecordCommandUsecase,
    PrepareHerdrReplyUsecase,
    {
      provide: SLACK_HANDLER_PORT,
      useFactory: (...handlers: SlackHandler[]) => handlers,
      inject: [
        PreviewActionHandler,
        DiagnosisHandler,
        FeedbackCommandHandler,
        WriteBackHandler,
        BlogPublishHandler,
        AgentCommandHandler,
        PhaseCommandHandler,
        CareerContextActionHandler,
        RetryRunHandler,
        RouterMessageHandler,
        BotLoungeHandler,
        DuetRelayHandler,
        SlackInboxReactionHandler,
        SlackPushpinReactionHandler,
        PreferenceReactionHandler,
        DeliveryReactionHandler,
        ArtJobExclusionActionHandler,
        SajuMissionActionHandler,
        VacationHandler,
        SubconsciousProposalActionHandler,
        RunVerdictActionHandler,
        RunVerdictNoteActionHandler,
      ],
    },
    // SLACK_HANDLER_PORT 뒤에 둔다 — slack.module.spec 이 첫 inject 블록을 핸들러 목록으로 읽는다.
    {
      provide: DUET_SLACK_CLIENT,
      useFactory: (configService: ConfigService): WebClient | null => {
        const token = configService.get<string>('DUET_SLACK_BOT_TOKEN');
        if (!token) {
          return null;
        }
        return new WebClient(token, DUET_SLACK_CLIENT_OPTIONS);
      },
      inject: [ConfigService],
    },
    {
      provide: DUET_OWNER_SLACK_CLIENT,
      useFactory: (configService: ConfigService): WebClient | null => {
        const token = configService.get<string>('DUET_OWNER_USER_TOKEN');
        if (!token) {
          return null;
        }
        return new WebClient(token, DUET_SLACK_CLIENT_OPTIONS);
      },
      inject: [ConfigService],
    },
  ],
  exports: [SlackService],
})
export class SlackModule {}
