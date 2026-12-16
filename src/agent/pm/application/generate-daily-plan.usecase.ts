import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  AgentRunOutcome,
  AgentRunService,
} from '../../../agent-run/application/agent-run.service';
import { TriggerType } from '../../../agent-run/domain/agent-run.type';
import {
  formatHumanCorrectionBlock,
  HUMAN_CORRECTION_LIMIT,
  HUMAN_CORRECTION_LOOKBACK_DAYS,
  PM_CORRECTION_FACETS,
} from '../../../agent-run/domain/human-correction';
import {
  AGENT_RUN_VERDICT_REPOSITORY_PORT,
  AgentRunVerdictRepositoryPort,
} from '../../../agent-run/domain/port/agent-run-verdict.repository.port';
import { DomainStatus } from '../../../common/exception/domain-status.enum';
import { DailyPlanService } from '../../../daily-plan/application/daily-plan.service';
import { ModelRouterUsecase } from '../../../model-router/application/model-router.usecase';
import { AgentType } from '../../../model-router/domain/model-router.type';
import { AppendDailyPlanUsecase } from '../../../notion/application/append-daily-plan.usecase';
import {
  PREFERENCE_PROFILE_PORT,
  PreferenceProfilePort,
} from '../../../preference-profile/domain/port/preference-profile.port';
import { NotionTaskFilterConfig } from '../../../schedule/domain/notion-task-filter.type';
import { SlackInboxService } from '../../../slack-inbox/application/slack-inbox.service';
import { PmAgentException } from '../domain/pm-agent.exception';
import {
  DailyPlan,
  DailyPlanInputSnapshot,
  DailyPlanResult,
  DailyPlanSource,
  GenerateDailyPlanInput,
  PlanInputTruncation,
} from '../domain/pm-agent.type';
import { PmAgentErrorCode } from '../domain/pm-agent-error-code.enum';
import { parseDailyPlan } from '../domain/prompt/daily-plan.parser';
import { MAX_GITHUB_ITEMS } from '../domain/prompt/github-task-formatter';
import { PM_SYSTEM_PROMPT } from '../domain/prompt/pm-system.prompt';
import {
  collectOpenGithubTaskIds,
  computeConsecutiveDaysById,
  computeStaleTaskIds,
} from '../domain/stale-task.util';
import {
  DailyPlanContext,
  DailyPlanContextCollector,
  RECENT_PLAN_LOOKBACK_DAYS,
  SLACK_MENTION_SINCE_HOURS,
} from './daily-plan-context.collector';
import { DailyPlanEvidenceBuilder } from './daily-plan-evidence.builder';
import {
  DailyPlanPromptBuilder,
  WorkSessionStats,
} from './daily-plan-prompt.builder';
import { applyStaleDemotion } from './stale-demotion.util';

const KST_OFFSET_HOURS = 9;
const DEFAULT_PM_STALE_DEMOTE_DAYS = 5;

// KST (UTC+9) 기준 "오늘 날짜" 를 UTC 00:00:00 Date 로 반환.
// @db.Date 컬럼은 날짜만 저장하므로 시간 정보 제거. 한국 사용자 하루 경계 (00:00 KST) 에 맞춤.
const getKstTodayAsUtcDate = (): Date => {
  const nowMs = Date.now();
  const kstMs = nowMs + KST_OFFSET_HOURS * 60 * 60 * 1000;
  const kstDate = new Date(kstMs);
  return new Date(
    Date.UTC(
      kstDate.getUTCFullYear(),
      kstDate.getUTCMonth(),
      kstDate.getUTCDate(),
    ),
  );
};

// PM Agent `/today` 유스케이스 — orchestration only.
// 실제 책임 분리:
//  - 외부 context 6종 수집: DailyPlanContextCollector
//  - prompt 조립 + byte cap: DailyPlanPromptBuilder
//  - evidence 조립: DailyPlanEvidenceBuilder
//  - plan 저장 (DB + Notion): DailyPlanService + AppendDailyPlanUsecase
@Injectable()
export class GenerateDailyPlanUsecase {
  private readonly logger = new Logger(GenerateDailyPlanUsecase.name);

  constructor(
    private readonly modelRouter: ModelRouterUsecase,
    private readonly agentRunService: AgentRunService,
    private readonly dailyPlanService: DailyPlanService,
    private readonly appendDailyPlanUsecase: AppendDailyPlanUsecase,
    private readonly contextCollector: DailyPlanContextCollector,
    private readonly promptBuilder: DailyPlanPromptBuilder,
    private readonly evidenceBuilder: DailyPlanEvidenceBuilder,
    private readonly slackInboxService: SlackInboxService,
    private readonly configService: ConfigService,
    // 학습된 선호 프로필 주입(옵셔널) — PreferenceProfileModule 미주입/게이트 OFF 시 무개인화.
    @Optional()
    @Inject(PREFERENCE_PROFILE_PORT)
    private readonly preferenceProfile?: PreferenceProfilePort,
    // 사람 판정의 「무엇이 틀렸나」 한 줄(옵셔널) — 미주입·조회 실패면 지금처럼 그 블록 없이 만든다.
    @Optional()
    @Inject(AGENT_RUN_VERDICT_REPOSITORY_PORT)
    private readonly verdictRepository?: AgentRunVerdictRepositoryPort,
  ) {}

  async execute({
    tasksText,
    slackUserId,
    triggerType,
    conversationContext,
  }: GenerateDailyPlanInput): Promise<AgentRunOutcome<DailyPlanResult>> {
    const userText = tasksText.trim();
    // OPS-8: 호출자가 명시한 triggerType 사용 (Morning Briefing CRON 등). 미지정시 수동 /today.
    const effectiveTriggerType = triggerType ?? TriggerType.SLACK_COMMAND_TODAY;

    // planDate 는 request 진입 "첫 await 이전" 시점에 고정한다.
    // context collect 과 model completion 합쳐 10~40s 걸리므로 그 사이 midnight 를 넘기면
    // next-day row / Notion page 로 저장되는 regression 방지
    // (codex review b1309omm0 P1 → bi531458d P1 재지적).
    const planDate = getKstTodayAsUtcDate();

    const waitingEnabled =
      this.configService.get<string>('BRIEFING_WAITING_SECTION_ENABLED') !==
      'false';
    const isCron = effectiveTriggerType === TriggerType.MORNING_BRIEFING_CRON;
    const staleDemoteDays = this.resolveStaleDemoteDays();

    const context = await this.contextCollector.collect({
      userText,
      slackUserId,
      classifyWaitingPullRequests: isCron && waitingEnabled,
      // Morning Briefing CRON 에서 waitingEnabled=false 일 때만 APPROVED PR 제외 (기존 동작 유지).
      // waitingEnabled=true(기본) 이면 classifyWaitingPullRequests 분기가 우선 처리하므로 false.
      // 수동 /today / FAILURE_REPLAY 에서는 항상 false.
      excludeApprovedPullRequests: isCron && !waitingEnabled,
    });

    this.assertNonEmptyInput({ context });

    const selectionConfig = this.resolveNotionSelectionConfig();
    const {
      prompt,
      truncated,
      selectedPageIds,
      workSessionStats,
      sectionBytes,
    } = this.promptBuilder.build({
      context,
      conversationContext,
      staleDemoteDays,
      selectionConfig,
    });
    const tailTruncated =
      truncated.droppedSections.includes('__TAIL_TRUNCATED__');
    const inboxDelivered =
      !tailTruncated && !truncated.droppedSections.includes('inboxItems');
    this.assertNonEmptyInput({
      context,
      selectedNotionCount: tailTruncated
        ? context.notionTasks.length
        : selectedPageIds.length,
      inboxCount: inboxDelivered ? context.inboxItems.length : 0,
    });
    const sources = extractSources({ context, selectedPageIds, truncated });
    const evidence = this.evidenceBuilder.build(context);

    // 학습된 업무 선호(우선순위·분량 등)를 시스템 프롬프트에 append — 게이트 OFF/빈 프로필이면 ''.
    const planPreference = this.preferenceProfile
      ? await this.preferenceProfile.getInjectionBlock('plan')
      : '';
    const systemPrompt = planPreference
      ? `${PM_SYSTEM_PROMPT}\n\n${planPreference}`
      : PM_SYSTEM_PROMPT;
    // 사람이 적은 이유는 외부 입력이라 시스템 프롬프트가 아니라 사용자 프롬프트 끝에 경계와 함께 붙인다.
    const corrections = formatHumanCorrectionBlock(
      await this.loadCorrections(),
    );
    const promptWithCorrections = corrections
      ? `${prompt}\n\n${corrections}`
      : prompt;
    const inputSnapshot = this.buildInputSnapshot({
      context,
      combinedPrompt: prompt,
      modelPrompt: promptWithCorrections,
      systemPrompt,
      truncated,
      workSessionStats,
      sectionBytes,
    });

    const outcome = await this.agentRunService.execute<DailyPlan>({
      agentType: AgentType.PM,
      triggerType: effectiveTriggerType,
      inputSnapshot,
      evidence,
      // 실제로 읽어 온 남의 결과만 — 없어서 빈칸으로 들어간 사람은 회의에 부르지 않는다.
      participants: [
        ...(context.previousWorklog ? [AgentType.WORK_REVIEWER] : []),
        ...(context.eveningRetro ? [AgentType.EVENING_RETRO] : []),
      ],
      run: async ({ agentRunId }) => {
        const completion = await this.modelRouter.route({
          agentType: AgentType.PM,
          request: { prompt: promptWithCorrections, systemPrompt },
        });
        const parsedPlan = parseDailyPlan(completion.text);
        const openIds = collectOpenGithubTaskIds(context.githubTasks);
        const staleIds = computeStaleTaskIds(
          context.recentPlanSummaries,
          staleDemoteDays,
          openIds,
        );
        const daysById = computeConsecutiveDaysById(
          context.recentPlanSummaries,
          openIds,
        );
        const innerPlan = applyStaleDemotion({
          plan: parsedPlan,
          staleIds,
          daysById,
        });
        await this.persistPlanGracefully({
          plan: innerPlan,
          sources,
          agentRunId,
          planDate,
        });

        return {
          result: innerPlan,
          modelUsed: completion.modelUsed,
          output: innerPlan,
        };
      },
    });

    // 수집한 Inbox 가 모델 입력에서 빠졌다면 성공한 plan 도 해당 부탁을 처리한 것이 아니다.
    // tail truncate 는 섹션 중간 절단 여부를 특정할 수 없으므로 보수적으로 보류한다.
    if (context.inboxItemIds.length > 0 && inboxDelivered) {
      try {
        await this.slackInboxService.markConsumed(context.inboxItemIds);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Slack Inbox markConsumed 실패 (plan 응답은 정상 반환): ${message}`,
        );
      }
    }

    return {
      result: {
        plan: outcome.result,
        sources,
        waitingItems: context.waitingItems,
        inputTruncation: truncated,
      },
      modelUsed: outcome.modelUsed,
      agentRunId: outcome.agentRunId,
    };
  }

  private assertNonEmptyInput({
    context,
    selectedNotionCount = context.notionTasks.length,
    inboxCount = context.inboxItems.length,
  }: {
    context: DailyPlanContext;
    selectedNotionCount?: number;
    inboxCount?: number;
  }): void {
    const githubItemCount = context.githubTasks
      ? context.githubTasks.issues.length +
        context.githubTasks.pullRequests.length
      : 0;
    if (
      context.userText.length === 0 &&
      githubItemCount === 0 &&
      selectedNotionCount === 0 &&
      inboxCount === 0
    ) {
      throw new PmAgentException({
        code: PmAgentErrorCode.EMPTY_TASKS_INPUT,
        message:
          '오늘 할 일이 비어있고 GitHub / Notion 자동 수집도 비어있습니다. `/today <할 일>` 형식으로 입력하거나 GITHUB_TOKEN / NOTION_TOKEN 을 설정해주세요.',
        status: DomainStatus.BAD_REQUEST,
      });
    }
  }

  private resolveNotionSelectionConfig(): NotionTaskFilterConfig | undefined {
    const assigneeProperty = this.configService
      .get<string>('SCHEDULE_NOTION_ASSIGNEE_PROPERTY')
      ?.trim();
    const assigneeValue = this.configService
      .get<string>('SCHEDULE_NOTION_ASSIGNEE_VALUE')
      ?.trim();
    if (!assigneeProperty || !assigneeValue) {
      return undefined;
    }
    const dueProperty = this.configService
      .get<string>('SCHEDULE_NOTION_DUE_PROPERTY')
      ?.trim();
    return {
      assigneeProperty,
      assigneeValue,
      statusProperties: this.readConfiguredList({
        key: 'SCHEDULE_NOTION_STATUS_PROPERTY',
        fallback: ['상태'],
      }),
      doneValues: this.readConfiguredList({
        key: 'SCHEDULE_NOTION_DONE_VALUES',
        fallback: [],
      }),
      droppedValues: this.readConfiguredList({
        key: 'SCHEDULE_NOTION_DROPPED_VALUES',
        fallback: [],
      }),
      dueProperty,
    };
  }

  private readConfiguredList({
    key,
    fallback,
  }: {
    key: string;
    fallback: string[];
  }): string[] {
    const values = (this.configService.get<string>(key) ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    if (values.length === 0) {
      return fallback;
    }
    return values;
  }

  // 지난 아침 계획에 사람이 👎 와 함께 적은 이유. 실패해도 계획은 만든다 — 없던 블록이 빠질 뿐이다.
  private async loadCorrections(): Promise<string[]> {
    if (!this.verdictRepository) {
      return [];
    }
    try {
      return await this.verdictRepository.findRecentNotes({
        facets: PM_CORRECTION_FACETS,
        sinceDays: HUMAN_CORRECTION_LOOKBACK_DAYS,
        limit: HUMAN_CORRECTION_LIMIT,
      });
    } catch (error) {
      this.logger.warn(
        `판정 이유 조회 실패, 그 블록 없이 진행: ${String(error)}`,
      );
      return [];
    }
  }

  private resolveStaleDemoteDays(): number {
    const configured = this.configService.get<string>('PM_STALE_DEMOTE_DAYS');
    const parsed = configured ? Number.parseInt(configured, 10) : NaN;
    if (Number.isInteger(parsed) && parsed >= 2) {
      return parsed;
    }
    return DEFAULT_PM_STALE_DEMOTE_DAYS;
  }

  // daily_plan 테이블 upsert + Notion Daily Plan 페이지 append.
  // 둘 다 graceful — 어느 하나 실패해도 plan 결과는 사용자에게 정상 반환.
  private async persistPlanGracefully({
    plan,
    sources,
    agentRunId,
    planDate,
  }: {
    plan: DailyPlan;
    sources: DailyPlanSource[];
    agentRunId: number;
    planDate: Date;
  }): Promise<void> {
    try {
      await this.dailyPlanService.recordDailyPlan({
        planDate,
        plan,
        agentRunId,
        evidenceIds: [],
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `daily_plan 기록 실패 (plan 응답은 정상 반환): ${message}`,
      );
    }

    try {
      await this.appendDailyPlanUsecase.execute({ plan, planDate, sources });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Notion Daily Plan 기록 실패 (plan 응답은 정상 반환): ${message}`,
      );
    }
  }

  private buildInputSnapshot({
    context,
    combinedPrompt,
    modelPrompt,
    systemPrompt,
    truncated,
    workSessionStats,
    sectionBytes,
  }: {
    context: DailyPlanContext;
    combinedPrompt: string;
    modelPrompt: string;
    systemPrompt: string;
    truncated: PlanInputTruncation;
    workSessionStats: WorkSessionStats;
    sectionBytes: Record<string, number> | null;
  }): DailyPlanInputSnapshot {
    const {
      userText,
      slackUserId,
      githubTasks,
      previousPlan,
      previousWorklog,
      slackMentions,
      notionTasks,
      recentPlanSummaries,
      inboxItems,
      similarPlans,
    } = context;
    const githubItemCount = githubTasks
      ? githubTasks.issues.length + githubTasks.pullRequests.length
      : 0;
    const modelRequestTextBytes =
      Buffer.byteLength(modelPrompt, 'utf8') +
      Buffer.byteLength(systemPrompt, 'utf8');
    return {
      tasksText: userText,
      slackUserId,
      githubItemCount,
      githubFetchAttempted: true,
      githubFetchSucceeded: githubTasks !== null,
      previousPlanReferenced: previousPlan !== null,
      previousPlanAgentRunId: previousPlan ? previousPlan.agentRunId : null,
      previousWorklogReferenced: previousWorklog !== null,
      previousWorklogAgentRunId: previousWorklog
        ? previousWorklog.agentRunId
        : null,
      slackMentionCount: slackMentions.length,
      slackMentionSinceHours: SLACK_MENTION_SINCE_HOURS,
      notionTaskCount: notionTasks.length,
      recentPlanLookbackDays: RECENT_PLAN_LOOKBACK_DAYS,
      recentPlanSampleCount: recentPlanSummaries.length,
      inboxItemCount: inboxItems.length,
      similarPlanCount: similarPlans.length,
      promptByteLength: Buffer.byteLength(combinedPrompt, 'utf8'),
      modelRequestTextBytes,
      workSessionStats,
      sectionBytes,
      truncated: {
        github: truncated.github,
        notion: truncated.notion,
        slackMentions: truncated.slackMentions,
        inboxItems: truncated.inboxItems,
        droppedSections: truncated.droppedSections,
      },
    };
  }
}

// DailyPlanContext 에서 Slack 응답에 노출할 "참조 소스" 엔트리 추출.
// 사용자가 plan 이 어떤 데이터에 근거해 만들어졌는지 즉시 확인할 수 있도록 제목 + URL 을 제공.
// PM-4: notion 모듈의 `let 제거 + 선언적 변환` 컨벤션과 일관 — push 대신 source 별 배열 spread.
const extractSources = ({
  context,
  selectedPageIds,
  truncated,
}: {
  context: DailyPlanContext;
  selectedPageIds: string[];
  truncated: PlanInputTruncation;
}): DailyPlanSource[] => {
  const dropped = new Set(truncated.droppedSections);
  if (dropped.has('__TAIL_TRUNCATED__')) {
    return [];
  }
  const selectedNotionIds = new Set(selectedPageIds);
  const visibleIssues =
    context.githubTasks?.issues.slice(0, MAX_GITHUB_ITEMS) ?? [];
  const visiblePullRequests =
    context.githubTasks?.pullRequests.slice(
      0,
      Math.max(0, MAX_GITHUB_ITEMS - visibleIssues.length),
    ) ?? [];
  const githubSources: DailyPlanSource[] = context.githubTasks
    ? [
        ...visibleIssues.map(
          (issue): DailyPlanSource => ({
            type: 'github_issue',
            label: `${issue.repo}#${issue.number} — ${issue.title}`,
            url: issue.url,
          }),
        ),
        ...visiblePullRequests.map(
          (pr): DailyPlanSource => ({
            type: 'github_pull_request',
            label: `${pr.repo}#${pr.number} — ${pr.title}${pr.draft ? ' [draft]' : ''}`,
            url: pr.url,
          }),
        ),
      ]
    : [];

  const notionSources: DailyPlanSource[] = context.notionTasks
    .filter((task) => selectedNotionIds.has(task.pageId))
    .map(
      (task): DailyPlanSource => ({
        type: 'notion_task',
        label: task.title,
        url: task.url,
      }),
    );

  const slackSources: DailyPlanSource[] =
    context.slackMentions.length > 0 && !dropped.has('slackMentions')
      ? [
          {
            type: 'slack_mention',
            label: `최근 ${SLACK_MENTION_SINCE_HOURS}h 본인 멘션 ${Math.max(0, context.slackMentions.length - truncated.slackMentions)}건`,
          },
        ]
      : [];

  const previousPlanSources: DailyPlanSource[] =
    context.previousPlan && !dropped.has('previousPlan')
      ? [
          {
            type: 'previous_plan',
            label: `직전 PM 실행 #${context.previousPlan.agentRunId} (${context.previousPlan.endedAt.toISOString().slice(0, 10)})`,
          },
        ]
      : [];

  const previousWorklogSources: DailyPlanSource[] =
    context.previousWorklog && !dropped.has('previousWorklog')
      ? [
          {
            type: 'previous_worklog',
            label: `직전 Work Reviewer 실행 #${context.previousWorklog.agentRunId} (${context.previousWorklog.endedAt.toISOString().slice(0, 10)})`,
          },
        ]
      : [];

  return [
    ...githubSources,
    ...notionSources,
    ...slackSources,
    ...previousPlanSources,
    ...previousWorklogSources,
  ];
};
