import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { BlogModule } from '../agent/blog/blog.module';
import { CareerMateModule } from '../agent/career-mate/career-mate.module';
import { CeoModule } from '../agent/ceo/ceo.module';
import { CtoModule } from '../agent/cto/cto.module';
import { HumanizeResearchModule } from '../agent/humanize-research/humanize-research.module';
import { ImpactReporterModule } from '../agent/impact-reporter/impact-reporter.module';
import { GenerateOpsAdviceUsecase } from '../agent/ops-supervisor/application/generate-ops-advice.usecase';
import { PaperRecommendModule } from '../agent/paper-recommend/paper-recommend.module';
import { PmAgentModule } from '../agent/pm/pm-agent.module';
import { PoEvalModule } from '../agent/po-eval/po-eval.module';
import { PoShadowModule } from '../agent/po-shadow/po-shadow.module';
import { ProductGoalModule } from '../agent/po-shadow/product-goal.module';
import { SyncHoldingsUsecase } from '../agent/stock/application/sync-holdings.usecase';
import { StockMonitorPrismaRepository } from '../agent/stock/infrastructure/stock-monitor.prisma.repository';
import { StockModule } from '../agent/stock/stock.module';
import { WorkReviewerModule } from '../agent/work-reviewer/work-reviewer.module';
import { AgentRunModule } from '../agent-run/agent-run.module';
import { AgentRunService } from '../agent-run/application/agent-run.service';
import { AiCliEnvModule } from '../ai-cli-env/ai-cli-env.module';
import { AiToolWeeklyModule } from '../ai-tool-weekly/ai-tool-weekly.module';
import { SystemWakeGuard } from '../common/system/system-wake-guard.service';
import { DocsAuditModule } from '../docs-audit/docs-audit.module';
import { EpisodicMemoryModule } from '../episodic-memory/episodic-memory.module';
import { GithubModule } from '../github/github.module';
import { HolidayModule } from '../holiday/holiday.module';
import { HumanizeModule } from '../humanize/humanize.module';
import { IdeaTriageModule } from '../idea-triage/idea-triage.module';
import { InstagramModule } from '../instagram/instagram.module';
import { JobFeedModule } from '../job-feed/job-feed.module';
import { LocalSessionsModule } from '../local-sessions/local-sessions.module';
import {
  MARKET_DATA_PORT,
  MarketDataPort,
} from '../market-data/domain/port/market-data.port';
import { MarketDataModule } from '../market-data/market-data.module';
import { MemoryVacuumModule } from '../memory-vacuum/memory-vacuum.module';
import { ModelRouterModule } from '../model-router/model-router.module';
import { NotificationQueueModule } from '../notification/notification-queue.module';
import { NotionModule } from '../notion/notion.module';
import { OPS_SUPERVISOR_ADVISOR_PORT } from '../ops-supervisor/domain/port/ops-supervisor-advisor.port';
import { PaperTradingModule } from '../paper-trading/paper-trading.module';
import { ParamTuneChildLauncher } from '../param-tune/infrastructure/param-tune-child.launcher';
import { ParamTuneLedgerModule } from '../param-tune/param-tune-ledger.module';
import { PrReviewLoopModule } from '../pr-review-loop/pr-review-loop.module';
import { PreferenceProfileModule } from '../preference-profile/preference-profile.module';
import { PreviewGateModule } from '../preview-gate/preview-gate.module';
import { PriorityRecordModule } from '../priority-record/priority-record.module';
import { ScheduleModule } from '../schedule/schedule.module';
import { ScreenerModule } from '../screener/screener.module';
import { SLACK_NOTIFIER_PORT } from '../slack/domain/port/slack-notifier.port';
import { SlackModule } from '../slack/slack.module';
import { SlackService } from '../slack/slack.service';
import { SlackDeliveryModule } from '../slack/slack-delivery.module';
import { SlackCollectorModule } from '../slack-collector/slack-collector.module';
import { StudyApplicabilityModule } from '../study-brief-cron/study-applicability.module';
import { StudyDeepdiveModule } from '../study-brief-cron/study-deepdive.module';
import { WorkContextModule } from '../work-context/work-context.module';
import { AutopilotOrchestrator } from './application/autopilot.orchestrator';
import { AutopilotScheduler } from './application/autopilot.scheduler';
import { AUTOPILOT_CRON_QUEUE } from './domain/autopilot.type';
import { AUTOPILOT_TASKS } from './domain/autopilot-task.port';
import { AUTOPILOT_TASK_TRACE_PORT } from './domain/port/autopilot-task-trace.port';
import { CUJ_LEDGER_READER_PORT } from './domain/port/cuj-ledger.reader.port';
import { DAILY_DIGEST_REPOSITORY_PORT } from './domain/port/daily-digest.repository.port';
import { AutopilotConsumer } from './infrastructure/autopilot.consumer';
import { AutopilotTaskTracePrismaRepository } from './infrastructure/autopilot-task-trace.prisma.repository';
import { CujLedgerPrismaReader } from './infrastructure/cuj-ledger.prisma.reader';
import { DailyDigestPrismaRepository } from './infrastructure/daily-digest.prisma.repository';
import { AiCliEnvApplyAutopilotTask } from './infrastructure/tasks/ai-cli-env-apply.autopilot-task';
import { AiCliEnvSnapshotAutopilotTask } from './infrastructure/tasks/ai-cli-env-snapshot.autopilot-task';
import { AiToolWeeklyAutopilotTask } from './infrastructure/tasks/ai-tool-weekly.autopilot-task';
import { BlogGithubPublishAutopilotTask } from './infrastructure/tasks/blog-github-publish.autopilot-task';
import { BlogRevisionReportAutopilotTask } from './infrastructure/tasks/blog-revision-report.autopilot-task';
import { CujCheckAutopilotTask } from './infrastructure/tasks/cuj-check.autopilot-task';
import { DocsSyncAuditTask } from './infrastructure/tasks/docs-sync-audit.autopilot-task';
import { EveningRetroPublishTask } from './infrastructure/tasks/evening-retro-publish.autopilot-task';
import { GoalCheckinAutopilotTask } from './infrastructure/tasks/goal-checkin.autopilot-task';
import { HolidaySyncAutopilotTask } from './infrastructure/tasks/holiday-sync.autopilot-task';
import { HumanizeResearchAutopilotTask } from './infrastructure/tasks/humanize-research.autopilot-task';
import { IdeaTriageAutopilotTask } from './infrastructure/tasks/idea-triage.autopilot-task';
import { ImpactReportAutopilotTask } from './infrastructure/tasks/impact-report.autopilot-task';
import { InstagramTokenCheckAutopilotTask } from './infrastructure/tasks/instagram-token-check.autopilot-task';
import { JobFeedAutopilotTask } from './infrastructure/tasks/job-feed.autopilot-task';
import { JobFeedGapAutopilotTask } from './infrastructure/tasks/job-feed-gap.autopilot-task';
import { KnowledgeLintAutopilotTask } from './infrastructure/tasks/knowledge-lint.autopilot-task';
import { MemoryVacuumAutopilotTask } from './infrastructure/tasks/memory-vacuum.autopilot-task';
import { MorningBriefingAutopilotTask } from './infrastructure/tasks/morning-briefing.autopilot-task';
import { OpsSupervisorAutopilotTask } from './infrastructure/tasks/ops-supervisor.autopilot-task';
import { PaperIntradayStopAutopilotTask } from './infrastructure/tasks/paper-intraday-stop.autopilot-task';
import { PaperOrderFillAutopilotTask } from './infrastructure/tasks/paper-order-fill.autopilot-task';
import { PaperRecommendAutopilotTask } from './infrastructure/tasks/paper-recommend.autopilot-task';
import { PaperScoreAutopilotTask } from './infrastructure/tasks/paper-score.autopilot-task';
import { PaperTradingAutopilotTask } from './infrastructure/tasks/paper-trading.autopilot-task';
import { ParamTuneAutopilotTask } from './infrastructure/tasks/param-tune.autopilot-task';
import { PoEvalAutopilotTask } from './infrastructure/tasks/po-eval.autopilot-task';
import { PoShadowAutopilotTask } from './infrastructure/tasks/po-shadow.autopilot-task';
import { PortfolioPublishAutopilotTask } from './infrastructure/tasks/portfolio-publish.autopilot-task';
import { PortfolioWarmupAutopilotTask } from './infrastructure/tasks/portfolio-warmup.autopilot-task';
import { PrReviewSweepAutopilotTask } from './infrastructure/tasks/pr-review-sweep.autopilot-task';
import { PreferenceLearningAutopilotTask } from './infrastructure/tasks/preference-learning.autopilot-task';
import { PreviewSweeperAutopilotTask } from './infrastructure/tasks/preview-sweeper.autopilot-task';
import { PriorityRecordCheckinAutopilotTask } from './infrastructure/tasks/priority-record-checkin.autopilot-task';
import { ReelsFormatDecideAutopilotTask } from './infrastructure/tasks/reels-format-decide.autopilot-task';
import { ReelsInsightsCollectAutopilotTask } from './infrastructure/tasks/reels-insights-collect.autopilot-task';
import { ReelsInsightsWeeklyAutopilotTask } from './infrastructure/tasks/reels-insights-weekly.autopilot-task';
import { ReelsPublishOfferAutopilotTask } from './infrastructure/tasks/reels-publish-offer.autopilot-task';
import { RunRetroAutopilotTask } from './infrastructure/tasks/run-retro.autopilot-task';
import { RunSweeperAutopilotTask } from './infrastructure/tasks/run-sweeper.autopilot-task';
import { ScheduleCollectGithubAutopilotTask } from './infrastructure/tasks/schedule-collect-github.autopilot-task';
import { ScheduleCollectNotionAutopilotTask } from './infrastructure/tasks/schedule-collect-notion.autopilot-task';
import { ScheduleCollectSlackAutopilotTask } from './infrastructure/tasks/schedule-collect-slack.autopilot-task';
import { ScheduleReminderAutopilotTask } from './infrastructure/tasks/schedule-reminder.autopilot-task';
import { ScreeningOutcomeScoringAutopilotTask } from './infrastructure/tasks/screening-outcome-scoring.autopilot-task';
import { ScreeningScorecardAutopilotTask } from './infrastructure/tasks/screening-scorecard.autopilot-task';
import { SecretariatAutopilotTask } from './infrastructure/tasks/secretariat.autopilot-task';
import { StockAlertScoringAutopilotTask } from './infrastructure/tasks/stock-alert-scoring.autopilot-task';
import { StockMonitorAutopilotTask } from './infrastructure/tasks/stock-monitor.autopilot-task';
import { StudyApplicabilityAutopilotTask } from './infrastructure/tasks/study-applicability.autopilot-task';
import { StudyDeepdiveAutopilotTask } from './infrastructure/tasks/study-deepdive.autopilot-task';
import { UniverseSweepAutopilotTask } from './infrastructure/tasks/universe-sweep.autopilot-task';
import { VacationYearlyGrantAutopilotTask } from './infrastructure/tasks/vacation-yearly-grant.autopilot-task';
import { WeeklySummaryAutopilotTask } from './infrastructure/tasks/weekly-summary.autopilot-task';
import { WorkReviewerAutopilotTask } from './infrastructure/tasks/work-reviewer.autopilot-task';

const STOCK_MONITOR_KR_TASK = Symbol('STOCK_MONITOR_KR_TASK');
const STOCK_MONITOR_US_TASK = Symbol('STOCK_MONITOR_US_TASK');

// Autopilot 골격 — daily-eval.module 패턴(BullMQ repeatable + SlackNotifierPort useExisting).
// CronIdempotencyService 는 @Global(CronIdempotencyModule) 이라 별도 import 불필요.
// SP4: 주간 3종(weekly-summary / ceo-meta / impact-report) task 추가 — CeoModule / ImpactReporterModule import.
@Module({
  imports: [
    ParamTuneLedgerModule,
    BullModule.registerQueue({ name: AUTOPILOT_CRON_QUEUE }),
    GithubModule,
    LocalSessionsModule,
    AiToolWeeklyModule,
    BlogModule,
    HumanizeResearchModule,
    CareerMateModule,
    ModelRouterModule,
    PoEvalModule,
    StockModule,
    MarketDataModule,
    PmAgentModule,
    WorkReviewerModule,
    CeoModule,
    CtoModule,
    ImpactReporterModule,
    PoShadowModule,
    ProductGoalModule,
    PriorityRecordModule,
    AgentRunModule,
    EpisodicMemoryModule,
    MemoryVacuumModule,
    HolidayModule,
    HumanizeModule,
    DocsAuditModule,
    PreferenceProfileModule,
    PreviewGateModule,
    PrReviewLoopModule,
    SlackModule,
    SlackDeliveryModule,
    NotificationQueueModule,
    PaperTradingModule,
    PaperRecommendModule,
    ScreenerModule,
    AiCliEnvModule,
    StudyDeepdiveModule,
    StudyApplicabilityModule,
    JobFeedModule,
    ScheduleModule,
    WorkContextModule,
    SlackCollectorModule,
    NotionModule,
    IdeaTriageModule,
    InstagramModule,
  ],
  providers: [
    AutopilotScheduler,
    AutopilotConsumer,
    AutopilotOrchestrator,
    SystemWakeGuard,
    AutopilotTaskTracePrismaRepository,
    {
      provide: AUTOPILOT_TASK_TRACE_PORT,
      useExisting: AutopilotTaskTracePrismaRepository,
    },
    DailyDigestPrismaRepository,
    {
      provide: DAILY_DIGEST_REPOSITORY_PORT,
      useExisting: DailyDigestPrismaRepository,
    },
    PoEvalAutopilotTask,
    PoShadowAutopilotTask,
    GoalCheckinAutopilotTask,
    PriorityRecordCheckinAutopilotTask,
    SecretariatAutopilotTask,
    MorningBriefingAutopilotTask,
    WorkReviewerAutopilotTask,
    WeeklySummaryAutopilotTask,
    ImpactReportAutopilotTask,
    AiToolWeeklyAutopilotTask,
    CujCheckAutopilotTask,
    CujLedgerPrismaReader,
    { provide: CUJ_LEDGER_READER_PORT, useExisting: CujLedgerPrismaReader },
    RunRetroAutopilotTask,
    RunSweeperAutopilotTask,
    PortfolioPublishAutopilotTask,
    PortfolioWarmupAutopilotTask,
    PreviewSweeperAutopilotTask,
    KnowledgeLintAutopilotTask,
    MemoryVacuumAutopilotTask,
    HolidaySyncAutopilotTask,
    IdeaTriageAutopilotTask,
    DocsSyncAuditTask,
    PreferenceLearningAutopilotTask,
    EveningRetroPublishTask,
    BlogGithubPublishAutopilotTask,
    BlogRevisionReportAutopilotTask,
    HumanizeResearchAutopilotTask,
    OpsSupervisorAutopilotTask,
    StockAlertScoringAutopilotTask,
    ScreeningOutcomeScoringAutopilotTask,
    ScreeningScorecardAutopilotTask,
    PrReviewSweepAutopilotTask,
    ReelsPublishOfferAutopilotTask,
    InstagramTokenCheckAutopilotTask,
    VacationYearlyGrantAutopilotTask,
    ReelsInsightsCollectAutopilotTask,
    ReelsInsightsWeeklyAutopilotTask,
    ReelsFormatDecideAutopilotTask,
    ScheduleReminderAutopilotTask,
    ScheduleCollectNotionAutopilotTask,
    ScheduleCollectSlackAutopilotTask,
    ScheduleCollectGithubAutopilotTask,
    PaperTradingAutopilotTask,
    UniverseSweepAutopilotTask,
    PaperRecommendAutopilotTask,
    PaperOrderFillAutopilotTask,
    PaperIntradayStopAutopilotTask,
    PaperScoreAutopilotTask,
    ParamTuneAutopilotTask,
    ParamTuneChildLauncher,
    AiCliEnvSnapshotAutopilotTask,
    AiCliEnvApplyAutopilotTask,
    StudyDeepdiveAutopilotTask,
    StudyApplicabilityAutopilotTask,
    JobFeedAutopilotTask,
    JobFeedGapAutopilotTask,
    {
      provide: STOCK_MONITOR_KR_TASK,
      useFactory: (
        marketData: MarketDataPort,
        repository: StockMonitorPrismaRepository,
        configService: ConfigService,
        agentRunService: AgentRunService,
        syncHoldings: SyncHoldingsUsecase,
      ) =>
        new StockMonitorAutopilotTask(
          { id: 'stock-monitor', targetMarketCountry: 'KR' },
          marketData,
          repository,
          configService,
          agentRunService,
          syncHoldings,
        ),
      inject: [
        MARKET_DATA_PORT,
        StockMonitorPrismaRepository,
        ConfigService,
        AgentRunService,
        SyncHoldingsUsecase,
      ],
    },
    {
      provide: STOCK_MONITOR_US_TASK,
      useFactory: (
        marketData: MarketDataPort,
        repository: StockMonitorPrismaRepository,
        configService: ConfigService,
        agentRunService: AgentRunService,
        syncHoldings: SyncHoldingsUsecase,
      ) =>
        new StockMonitorAutopilotTask(
          { id: 'stock-monitor-us', targetMarketCountry: 'US' },
          marketData,
          repository,
          configService,
          agentRunService,
          syncHoldings,
        ),
      inject: [
        MARKET_DATA_PORT,
        StockMonitorPrismaRepository,
        ConfigService,
        AgentRunService,
        SyncHoldingsUsecase,
      ],
    },
    GenerateOpsAdviceUsecase,
    {
      provide: OPS_SUPERVISOR_ADVISOR_PORT,
      useExisting: GenerateOpsAdviceUsecase,
    },
    {
      // 플레이북 task 레지스트리 — 신규 task 는 **세 곳 모두** 손대야 한다:
      // useFactory 인자 · 반환 배열 · inject. 인자와 inject 에만 넣고 반환 배열을 빠뜨리면
      // 컴파일도 테스트도 통과하지만, 그 task 의 슬롯이 발화하는 순간 오케스트레이터가
      // `Autopilot: task 미등록` 으로 죽는다(autopilot.orchestrator.ts). 실제로 겪었다.
      // 인자와 배열이 같은 목록을 두 번 적는 구조가 원인이라 `(...tasks) => tasks` 로
      // 접는 편이 낫지만, 이 파일은 병렬 작업이 잦아 별도 변경으로 다룬다.
      provide: AUTOPILOT_TASKS,
      useFactory: (
        poShadow: PoShadowAutopilotTask,
        goalCheckin: GoalCheckinAutopilotTask,
        priorityRecordCheckin: PriorityRecordCheckinAutopilotTask,
        poEval: PoEvalAutopilotTask,
        secretariat: SecretariatAutopilotTask,
        morning: MorningBriefingAutopilotTask,
        workReviewer: WorkReviewerAutopilotTask,
        weeklySummary: WeeklySummaryAutopilotTask,
        impactReport: ImpactReportAutopilotTask,
        aiToolWeekly: AiToolWeeklyAutopilotTask,
        cujCheck: CujCheckAutopilotTask,
        runRetro: RunRetroAutopilotTask,
        runSweeper: RunSweeperAutopilotTask,
        portfolioPublish: PortfolioPublishAutopilotTask,
        portfolioWarmup: PortfolioWarmupAutopilotTask,
        previewSweeper: PreviewSweeperAutopilotTask,
        knowledgeLint: KnowledgeLintAutopilotTask,
        memoryVacuum: MemoryVacuumAutopilotTask,
        holidaySync: HolidaySyncAutopilotTask,
        ideaTriage: IdeaTriageAutopilotTask,
        docsSyncAudit: DocsSyncAuditTask,
        preferenceLearning: PreferenceLearningAutopilotTask,
        eveningRetro: EveningRetroPublishTask,
        blogGithubPublish: BlogGithubPublishAutopilotTask,
        blogRevisionReport: BlogRevisionReportAutopilotTask,
        humanizeResearch: HumanizeResearchAutopilotTask,
        opsSupervisor: OpsSupervisorAutopilotTask,
        stockMonitor: StockMonitorAutopilotTask,
        stockMonitorUs: StockMonitorAutopilotTask,
        stockAlertScoring: StockAlertScoringAutopilotTask,
        screeningOutcomeScoring: ScreeningOutcomeScoringAutopilotTask,
        screeningScorecard: ScreeningScorecardAutopilotTask,
        prReviewSweep: PrReviewSweepAutopilotTask,
        reelsPublishOffer: ReelsPublishOfferAutopilotTask,
        instagramTokenCheck: InstagramTokenCheckAutopilotTask,
        vacationYearlyGrant: VacationYearlyGrantAutopilotTask,
        reelsInsightsCollect: ReelsInsightsCollectAutopilotTask,
        reelsInsightsWeekly: ReelsInsightsWeeklyAutopilotTask,
        reelsFormatDecide: ReelsFormatDecideAutopilotTask,
        scheduleReminder: ScheduleReminderAutopilotTask,
        scheduleCollectNotion: ScheduleCollectNotionAutopilotTask,
        scheduleCollectSlack: ScheduleCollectSlackAutopilotTask,
        scheduleCollectGithub: ScheduleCollectGithubAutopilotTask,
        paperTrading: PaperTradingAutopilotTask,
        universeSweep: UniverseSweepAutopilotTask,
        paperRecommend: PaperRecommendAutopilotTask,
        paperOrderFill: PaperOrderFillAutopilotTask,
        paperIntradayStop: PaperIntradayStopAutopilotTask,
        paperScore: PaperScoreAutopilotTask,
        paramTune: ParamTuneAutopilotTask,
        aiCliEnvSnapshot: AiCliEnvSnapshotAutopilotTask,
        aiCliEnvApply: AiCliEnvApplyAutopilotTask,
        studyDeepdive: StudyDeepdiveAutopilotTask,
        studyApplicability: StudyApplicabilityAutopilotTask,
        jobFeed: JobFeedAutopilotTask,
        jobFeedGap: JobFeedGapAutopilotTask,
      ) => [
        poShadow,
        goalCheckin,
        priorityRecordCheckin,
        poEval,
        secretariat,
        morning,
        workReviewer,
        weeklySummary,
        impactReport,
        aiToolWeekly,
        cujCheck,
        runRetro,
        runSweeper,
        portfolioPublish,
        portfolioWarmup,
        previewSweeper,
        knowledgeLint,
        memoryVacuum,
        holidaySync,
        ideaTriage,
        docsSyncAudit,
        preferenceLearning,
        eveningRetro,
        blogGithubPublish,
        blogRevisionReport,
        humanizeResearch,
        opsSupervisor,
        stockMonitor,
        stockMonitorUs,
        stockAlertScoring,
        screeningOutcomeScoring,
        screeningScorecard,
        prReviewSweep,
        reelsPublishOffer,
        instagramTokenCheck,
        vacationYearlyGrant,
        reelsInsightsCollect,
        reelsInsightsWeekly,
        reelsFormatDecide,
        scheduleReminder,
        scheduleCollectNotion,
        scheduleCollectSlack,
        scheduleCollectGithub,
        paperTrading,
        universeSweep,
        paperRecommend,
        paperOrderFill,
        paperIntradayStop,
        paperScore,
        paramTune,
        aiCliEnvSnapshot,
        aiCliEnvApply,
        studyDeepdive,
        studyApplicability,
        jobFeed,
        jobFeedGap,
      ],
      inject: [
        PoShadowAutopilotTask,
        GoalCheckinAutopilotTask,
        PriorityRecordCheckinAutopilotTask,
        PoEvalAutopilotTask,
        SecretariatAutopilotTask,
        MorningBriefingAutopilotTask,
        WorkReviewerAutopilotTask,
        WeeklySummaryAutopilotTask,
        ImpactReportAutopilotTask,
        AiToolWeeklyAutopilotTask,
        CujCheckAutopilotTask,
        RunRetroAutopilotTask,
        RunSweeperAutopilotTask,
        PortfolioPublishAutopilotTask,
        PortfolioWarmupAutopilotTask,
        PreviewSweeperAutopilotTask,
        KnowledgeLintAutopilotTask,
        MemoryVacuumAutopilotTask,
        HolidaySyncAutopilotTask,
        IdeaTriageAutopilotTask,
        DocsSyncAuditTask,
        PreferenceLearningAutopilotTask,
        EveningRetroPublishTask,
        BlogGithubPublishAutopilotTask,
        BlogRevisionReportAutopilotTask,
        HumanizeResearchAutopilotTask,
        OpsSupervisorAutopilotTask,
        STOCK_MONITOR_KR_TASK,
        STOCK_MONITOR_US_TASK,
        StockAlertScoringAutopilotTask,
        ScreeningOutcomeScoringAutopilotTask,
        ScreeningScorecardAutopilotTask,
        PrReviewSweepAutopilotTask,
        ReelsPublishOfferAutopilotTask,
        InstagramTokenCheckAutopilotTask,
        VacationYearlyGrantAutopilotTask,
        ReelsInsightsCollectAutopilotTask,
        ReelsInsightsWeeklyAutopilotTask,
        ReelsFormatDecideAutopilotTask,
        ScheduleReminderAutopilotTask,
        ScheduleCollectNotionAutopilotTask,
        ScheduleCollectSlackAutopilotTask,
        ScheduleCollectGithubAutopilotTask,
        PaperTradingAutopilotTask,
        UniverseSweepAutopilotTask,
        PaperRecommendAutopilotTask,
        PaperOrderFillAutopilotTask,
        PaperIntradayStopAutopilotTask,
        PaperScoreAutopilotTask,
        ParamTuneAutopilotTask,
        AiCliEnvSnapshotAutopilotTask,
        AiCliEnvApplyAutopilotTask,
        StudyDeepdiveAutopilotTask,
        StudyApplicabilityAutopilotTask,
        JobFeedAutopilotTask,
        JobFeedGapAutopilotTask,
      ],
    },
    {
      provide: SLACK_NOTIFIER_PORT,
      useExisting: SlackService,
    },
  ],
})
export class AutopilotModule {}
