import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  buildEveningKptPrompt,
  EVENING_KPT_SYSTEM_PROMPT,
  EveningKptSections,
  parseEveningKptOutput,
  RetroDroppedItem,
} from '../../../agent/blog/domain/prompt/evening-kpt.prompt';
import {
  buildEveningBlogCandidatesPrompt,
  EVENING_BLOG_CANDIDATE_SYSTEM_PROMPT,
  EveningBlogCandidatesResult,
  EveningBlogSourcePr,
  EveningPrInput,
  EveningRetroReflection,
  EveningRetroResult,
  formatRetroContext,
  formatRetroPrSection,
  parseEveningBlogCandidatesOutput,
  RETRO_SOURCE_LABEL,
  RetroItem,
} from '../../../agent/blog/domain/prompt/evening-retro.prompt';
import { groupPrRefsByRepo } from '../../../agent/career-mate/domain/group-pr-refs';
import { formatPmPlanQuote } from '../../../agent/pm/domain/pm-plan-quote';
import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import { TriggerType } from '../../../agent-run/domain/agent-run.type';
import { RunVerdictFacet } from '../../../agent-run/domain/run-verdict';
import { wrapUntrustedInput } from '../../../common/llm/untrusted-input.util';
import {
  countKstDaysBetween,
  getKstDateOf,
  kstDayStartOf,
  utcMidnightOf,
} from '../../../common/util/kst-date.util';
import {
  classifyRepoSource,
  parsePersonalRepositories,
  REPO_SOURCE_LABEL,
  RepoSource,
} from '../../../common/util/repo-source.util';
import { escapeSlackMrkdwn } from '../../../common/util/slack-mrkdwn-escape.util';
import { GithubPullRequestSummary } from '../../../github/domain/github.type';
import {
  GITHUB_CLIENT_PORT,
  GithubClientPort,
} from '../../../github/domain/port/github-client.port';
import { HumanizeService } from '../../../humanize/application/humanize.service';
import { humanizeEveningRetro } from '../../../humanize/application/humanize-report.adapter';
import {
  WorkSessionDigestService,
  WorkSessionReadResult,
} from '../../../local-sessions/application/work-session-digest.service';
import {
  estimateWorkSessionActivity,
  formatWorkSessionActivityEstimate,
} from '../../../local-sessions/domain/work-session-activity';
import {
  formatWorkSessionsOverview,
  WORK_SESSION_OVERVIEW_MAX_FILES,
  WorkSessionDigest,
} from '../../../local-sessions/domain/work-session-digest';
import { ModelRouterUsecase } from '../../../model-router/application/model-router.usecase';
import { AgentType } from '../../../model-router/domain/model-router.type';
import { toIncidentLabel } from '../../../notification/domain/autopilot-task-display-name';
import { FindAllOpenPreviewsUsecase } from '../../../preview-gate/application/find-all-open-previews.usecase';
import { PREVIEW_KIND } from '../../../preview-gate/domain/preview-action.type';
import {
  BuildEveningTodoSummaryUsecase,
  EveningTodoSummary,
} from '../../../schedule/application/build-evening-todo-summary.usecase';
import { BuildMorningTodosUsecase } from '../../../schedule/application/build-morning-todos.usecase';
import { normalizeGithubPullRequestUrl } from '../../../schedule/domain/github-source-url';
import {
  SLACK_DELIVERY_REPOSITORY,
  SlackDeliveryRepositoryPort,
} from '../../../slack/domain/port/slack-delivery.repository.port';
import {
  isSafeHttpUrl,
  sanitizeForSlackLink,
} from '../../../slack/format/mrkdwn.util';
import { ReadWorkContextUsecase } from '../../../work-context/application/read-work-context.usecase';
import {
  WORK_CONTEXT_MAX_BYTES,
  WorkContextLoadStatus,
} from '../../../work-context/domain/work-context-load.type';
import { findMorningDelivered } from '../../application/morning-delivery';
import {
  AutopilotPreviewRequest,
  AutopilotRunVerdictRequest,
  AutopilotTask,
  AutopilotTaskContext,
  AutopilotTaskResult,
} from '../../domain/autopilot-task.port';
import {
  DAILY_DIGEST_REPOSITORY_PORT,
  DailyDigestRepositoryPort,
} from '../../domain/port/daily-digest.repository.port';
import {
  EveningCarryContext,
  EveningDigestInput,
  EveningRetroContext,
  formatEveningDigest,
  formatEveningDoneDetail,
  PROJECT_LABEL,
} from '../evening-digest.formatter';
import { MorningIncident } from '../morning-digest.formatter';

const formatSessionAvailability = (result: WorkSessionReadResult): string => {
  const warnings: string[] = [];
  if (result.ownerMismatch) {
    warnings.push('소유자를 확인할 수 없어 세션 활동은 미측정이다.');
  }
  if (result.scanFailed) {
    warnings.push(
      '세션 목록 일부 또는 전체를 읽지 못해 활동 추정이 불완전하다.',
    );
  }
  if (result.failedFileCount > 0) {
    warnings.push(
      `세션 파일 ${result.failedFileCount}개를 읽지 못해 활동 추정이 불완전하다.`,
    );
  }
  if (result.selectionLimited) {
    warnings.push('조회 상한에 걸려 일부 세션이 활동 추정에서 빠질 수 있다.');
  }
  const activity = estimateWorkSessionActivity(result.sessions);
  if (activity.unmeasuredSessionCount > 0) {
    warnings.push(
      `세션 ${activity.unmeasuredSessionCount}개는 활동 시간을 추정하지 못했다.`,
    );
  }
  if (result.sessions.length === 0) {
    warnings.push(
      '조회된 세션 기록이 없어 활동 시간은 미측정이다. 실제 활동이 0이라는 뜻은 아니다.',
    );
  }
  if (warnings.length === 0) {
    return '';
  }
  return warnings.join('\n');
};

const RETRO_PR_LIMIT = 20;
// 넘어가는 장애로 올릴 사건의 관측 창 — 아침 한 통과 같은 기준(morning-briefing INCIDENT_SEEN_WINDOW_DAYS).
const INCIDENT_SEEN_WINDOW_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

const PR_TITLE_PREVIEW_MAX_CHARS = 60;

const formatEveningWorkContextNotice = ({
  status,
  ownerMismatch,
}: {
  status: WorkContextLoadStatus;
  ownerMismatch: boolean;
}): string => {
  if (status === WorkContextLoadStatus.MISSING && ownerMismatch) {
    return '콘솔과 보고서의 사용자 설정이 달라 업무 노트를 적용하지 못했습니다.';
  }
  if (status === WorkContextLoadStatus.MISSING) {
    return '승인된 업무 노트가 없어 이번 회고에 반영하지 못했습니다.';
  }
  if (status === WorkContextLoadStatus.UNAVAILABLE) {
    return '업무 노트를 읽지 못해 이번 회고에 반영하지 못했습니다.';
  }
  if (status === WorkContextLoadStatus.TOO_LARGE) {
    return '업무 노트가 너무 길어 이번 회고에 반영하지 못했습니다.';
  }
  return '';
};

// 원장에 남기는 회고 결과 — 코드가 버린 모델 항목까지 남겨, 필터가 너무 세거나 약한지 사후에 본다.
interface EveningRetroLedgerOutput extends EveningRetroResult {
  retroDropped: RetroDroppedItem[];
}

interface TopPickPayload {
  title: string;
  keywords: string[];
  reason: string;
  sourceRefs: string[];
  outline: string[];
}

interface EveningBlogPayload {
  topPick: TopPickPayload;
  sourcePrs: EveningBlogSourcePr[];
  retroContext: string;
  slackUserId: string;
}

// 저녁 회고→발행 후보 — evening 그룹(19:40 KST), daily-eval/work-reviewer 뒤 순서.
// 오늘 머지 PR + 오늘 WORK_REVIEWER/PO_EVAL run 을 재조회해 codex 로 1회 회고→후보 JSON.
// 발송은 orchestrator(T1_PREVIEW) — 여기선 텍스트 + previews 만 만든다.
@Injectable()
export class EveningRetroPublishTask implements AutopilotTask {
  readonly id = 'evening-retro-publish';
  private readonly logger = new Logger(EveningRetroPublishTask.name);

  constructor(
    private readonly agentRunService: AgentRunService,
    @Inject(GITHUB_CLIENT_PORT)
    private readonly githubClient: GithubClientPort,
    private readonly modelRouter: ModelRouterUsecase,
    private readonly humanizeService: HumanizeService,
    private readonly config: ConfigService,
    @Inject(SLACK_DELIVERY_REPOSITORY)
    private readonly deliveryRepository: SlackDeliveryRepositoryPort,
    private readonly findAllOpenPreviews: FindAllOpenPreviewsUsecase,
    @Inject(DAILY_DIGEST_REPOSITORY_PORT)
    private readonly digestRepository: DailyDigestRepositoryPort,
    private readonly buildMorningTodos: BuildMorningTodosUsecase,
    private readonly buildEveningSummary: BuildEveningTodoSummaryUsecase,
    private readonly workSessionDigestService: WorkSessionDigestService,
    private readonly readWorkContext: ReadWorkContextUsecase,
  ) {}

  async run({
    ownerSlackUserId,
    firedAtKst,
  }: AutopilotTaskContext): Promise<AutopilotTaskResult> {
    if (this.config.get<string>('EVENING_RETRO_PUBLISH_ENABLED') === 'false') {
      return { skip: true };
    }

    const now = new Date();
    const ownerId =
      this.config.get<string>('CONSOLE_OWNER_SLACK_USER_ID')?.trim() || null;
    const ownerMismatch = ownerId !== null && ownerId !== ownerSlackUserId;
    const todoOwnerId = ownerMismatch ? null : ownerId;
    await this.buildMorningTodos.reconcileBeforeListing({
      ownerId: todoOwnerId,
      now,
    });
    const author = this.config.get<string>('IMPACT_REPORT_GITHUB_AUTHOR');
    const configuredAuthorLogin = author?.trim();
    const authorLogin = ownerMismatch ? undefined : configuredAuthorLogin;
    // ⚠️ 이 값은 GitHub search 쿼리(`merged:>=<값>`)에 그대로 박힌다. `+09:00` 같은 offset
    // 표기를 쓰면 octokit 이 `+` 를 escape 하지 않아 GitHub 이 공백으로 읽고, 에러 대신
    // **조용히 0건**을 돌려준다("오늘 머지된 PR 없음"으로 위장됨). 항상 UTC(Z) 표기로 넘긴다.
    // 예정일 하루로 자른다 — 늦게 회수된 회차가 실행일 기준으로 읽거나 끝을 열어 두면, 다음 날
    // 머지분이 섞이고 updated desc 정렬의 RETRO_PR_LIMIT 를 먼저 채워 제목 날짜의 PR 이 밀려난다.
    const dayStart = kstDayStartOf(firedAtKst);
    const sinceIsoDate = dayStart.toISOString();
    const untilIsoDate = new Date(dayStart.getTime() + DAY_MS).toISOString();
    const personalRepositories = this.getPersonalRepositories();
    const toPrInput = (
      pullRequest: GithubPullRequestSummary,
    ): EveningPrInput => ({
      repo: pullRequest.repo,
      number: pullRequest.number,
      url: pullRequest.url,
      title: pullRequest.title,
      body: pullRequest.body,
      projectLabel: PROJECT_LABEL[pullRequest.repo.split('/').at(-1) ?? ''],
      source: classifyRepoSource(
        pullRequest.repo,
        personalRepositories,
        authorLogin,
      ),
    });

    // 머지 PR 조회가 깨져도 마감 한 통은 나가야 한다 — worklog·Daily Eval 이 콘솔로 옮겨져 이 task 가
    // 저녁의 유일한 본문이다. 실패는 결과 줄에 "조회 실패" 로 드러내고(0건과 구분), 회고는 남은 재료로 돈다.
    // 그날 경력 카드는 근거 PR 이 없어 만들어지지 않는다 — 실패 줄이 그 사실을 알린다.
    let mergedPrFetchFailed = false;
    const mergedPrs: EveningPrInput[] = authorLogin
      ? await this.githubClient
          .listAuthorMergedPullRequestsSince({
            repo: null,
            author: authorLogin,
            sinceIsoDate,
            untilIsoDate,
            limit: RETRO_PR_LIMIT,
          })
          .then((pullRequests) => pullRequests.map(toPrInput))
          .catch((error: unknown) => {
            const message =
              error instanceof Error ? error.message : String(error);
            this.logger.warn(
              `머지 PR 조회 실패 — 건수 미상으로 진행: ${message}`,
            );
            mergedPrFetchFailed = true;
            return [];
          })
      : [];
    const mergedPrUnavailable = ownerMismatch || mergedPrFetchFailed;

    const foundMorningDelivery = await findMorningDelivered({
      deliveryRepository: this.deliveryRepository,
      firedAtKst,
    });
    // 보냈는지 모르면(null) 아침 목록을 쓰지 않는다. 보내지 않은 목록을 저녁 기준으로 삼지 않기 위해서다.
    const morningDelivered = foundMorningDelivery ?? false;
    const todoSummary = await this.buildEveningSummary.execute({
      ownerId: todoOwnerId,
      kstDate: firedAtKst,
      now,
      mergedPullRequestUrls: mergedPrUnavailable
        ? null
        : mergedPrs.map((pullRequest) =>
            normalizeGithubPullRequestUrl({
              repo: pullRequest.repo,
              number: pullRequest.number,
            }),
          ),
      morningDelivered,
    });

    // carryOver("오늘 못 끝낸 것") 의 근거. 조회가 깨져도 회고는 계속 돈다 — 저녁 보고가
    // 부가 입력 하나 때문에 통째로 막히는 쪽이 더 나쁘다.
    //
    // 실패를 별도로 표시하는 이유: 실패하면 목록이 `[]` 라 `openPrCount` 가 0 이 되는데,
    // 그 0 은 "오늘 다 끝냈다" 와 생김새가 같다. 실패를 남기지 않으면 carryOver 가 비는 날
    // 무엇 때문인지 영영 가릴 수 없다.
    let openPrFetchFailed = false;
    const openPrs: EveningPrInput[] = authorLogin
      ? await this.githubClient
          .listAuthorOpenPullRequests({
            repo: null,
            author: authorLogin,
            sinceIsoDate,
            limit: RETRO_PR_LIMIT,
          })
          .then((pullRequests) => pullRequests.map(toPrInput))
          .catch((error: unknown) => {
            const message =
              error instanceof Error ? error.message : String(error);
            this.logger.warn(
              `열린 PR 조회 실패 — 미완 근거 없이 진행: ${message}`,
            );
            openPrFetchFailed = true;
            return [];
          })
      : [];
    const openPrUnavailable = ownerMismatch || openPrFetchFailed;

    const worklogText = await this.readRunText(
      AgentType.WORK_REVIEWER,
      ownerSlackUserId,
    );
    const dailyEvalText = await this.readRunText(
      AgentType.PO_EVAL,
      ownerSlackUserId,
    );

    // 아침 계획 판정 — 계획이 맞았는지는 하루를 보낸 뒤에야 알 수 있어 저녁 스레드에서 묻는다
    // (사람 피드백 설계 §3-3). 마감 한 통은 회고 재료가 없는 날에도 나가므로 세 경로 모두에 싣는다.
    const pmPlanVerdict = await this.findPmPlanVerdict({
      slackUserId: ownerSlackUserId,
      firedAtKst,
      morningDelivered,
      now,
    });
    const carry = await this.loadCarryContext(ownerSlackUserId, firedAtKst);

    // KPT 회고의 입력 — 하루 전체. PR 은 여러 출처 중 하나다(2026-12 사용자 피드백 "PR 만 준다").
    const sessionRead =
      await this.workSessionDigestService.listSinceWithDiagnosticsAsync({
        since: dayStart,
        until: new Date(Math.min(now.getTime(), dayStart.getTime() + DAY_MS)),
        slackUserId: ownerSlackUserId,
        maxFiles: WORK_SESSION_OVERVIEW_MAX_FILES,
      });
    const sessionAvailability = formatSessionAvailability(sessionRead);
    const workContext = await this.readWorkContext.execute({
      ownerUserId: ownerSlackUserId,
      maxBytes: WORK_CONTEXT_MAX_BYTES,
    });
    const workContextNotice = formatEveningWorkContextNotice({
      status: workContext.status,
      ownerMismatch,
    });
    const todoOwnerNotice = ownerMismatch
      ? '콘솔과 보고서의 사용자 설정이 달라 할 일 목록을 확인하지 못했습니다.'
      : '';
    const githubOwnerNotice = ownerMismatch
      ? '콘솔과 보고서의 사용자 설정이 달라 GitHub PR을 확인하지 못했습니다.'
      : '';
    if (workContextNotice) {
      this.logger.warn(workContextNotice);
    }
    if (todoOwnerNotice) {
      this.logger.warn(todoOwnerNotice);
    }
    if (githubOwnerNotice) {
      this.logger.warn(githubOwnerNotice);
    }
    const buildDigest = (input: EveningRetroContext): string => {
      const digest = formatEveningDigest({
        firedAtKst,
        todoSummary,
        mergedPrCount: mergedPrUnavailable ? null : mergedPrs.length,
        evidenceNotice: mergedPrUnavailable
          ? ''
          : this.buildEvidenceNotice(
              authorLogin,
              mergedPrs.length,
              openPrUnavailable,
            ),
        sessionAvailability,
        ...carry,
        ...input,
      });
      const notices = [workContextNotice, todoOwnerNotice, githubOwnerNotice]
        .filter(Boolean)
        .map((notice) => `_⚠️ ${notice}_`)
        .join('\n');
      if (!notices) {
        return digest;
      }
      return `${digest}\n\n${notices}`;
    };
    const kptSections = this.buildKptSections({
      todoSummary,
      workSessions: sessionRead.sessions,
      dayEnd: new Date(dayStart.getTime() + DAY_MS),
      mergedPrs,
      openPrs,
      worklogText,
      dailyEvalText,
      incidents: carry.incidents,
    });

    // 본문 「한 일」이 "전체 목록은 댓글에" 라고 가리키는 스레드. 회고가 없거나 실패한 날도 싣는다.
    const doneText = formatEveningDoneDetail(todoSummary);
    const doneDetail = doneText
      ? { detailText: doneText, detailIsOnlyCopy: true }
      : {};
    // 회고 재료가 하나도 없는 날도 하루를 닫는 신호(투자·넘어가는 것)는 낸다 — 회고만 건너뛴다.
    // 재료의 기준은 KPT 입력 6갈래 그대로다(할 일·세션·PR·worklog·평가·장애). 따로 목록을 두면
    // 열린 PR·장애만 있는 날처럼 입력에는 실리는데 회고는 건너뛰는 어긋남이 생긴다.
    const hasRetroMaterial = Object.values(kptSections).some(Boolean);
    if (!hasRetroMaterial) {
      return {
        skip: false,
        summaryText: buildDigest({
          keep: null,
          problem: null,
          tryNext: null,
          retroFailure: null,
        }),
        ...doneDetail,
        ...(pmPlanVerdict.length > 0 ? { runVerdicts: pmPlanVerdict } : {}),
      };
    }

    try {
      // 실행 원장에 남긴다. 이 task 는 블로그·경력 카드를 만드는 유일한 경로인데, 원장을
      // 거치지 않으면 카드가 안 온 날 "회고 생성이 실패했는지 / 후보가 0건이었는지 / 아예
      // 돌지 않았는지" 가 전부 똑같이 '기록 없음' 으로 보인다. 실패율·소요시간을 보는 도구는
      // agent_run 하나뿐이라, 여기 없으면 무엇이 느려지거나 깨져도 계측에 잡히지 않는다.
      const outcome = await this.agentRunService.execute<EveningRetroResult>({
        agentType: AgentType.EVENING_RETRO,
        triggerType: TriggerType.AUTOPILOT_EVENING_RETRO_CRON,
        inputSnapshot: {
          taskId: this.id,
          // 사용자 한정 원장 집계(`/quota` 등)는 inputSnapshot.slackUserId JSON path 로만
          // 필터하므로, 이 키가 없으면 새로 남긴 실행이 그 표면에서 통째로 빠진다.
          slackUserId: ownerSlackUserId,
          firedAtKst,
          mergedPrCount: mergedPrs.length,
          // carryOver 가 매일 비면 "정말 다 끝낸 날" 인지 "이 조회가 0건인지" 를 이 값으로 가른다.
          // 다만 실패해도 0 이 되므로 그 셋째 경우는 아래 플래그가 가른다.
          openPrCount: openPrs.length,
          openPrFetchFailed: openPrUnavailable,
          hasWorklog: worklogText !== null,
          hasDailyEval: dailyEvalText !== null,
          workContextStatus: workContext.status,
          workContextVersion: workContext.version,
        },
        run: async () => {
          // 회고와 블로그 후보는 서로의 출력을 쓰지 않아 나란히 부른다. 블로그 후보가 실패해도
          // 회고는 나가야 한다 — 후보 쪽만 비우고 이유를 로그로 남긴다.
          const kptPrompt = [
            workContext.block
              ? `## 승인된 업무 맥락 (회고 해석 기준·인용 근거 아님)\n${workContext.block}`
              : '',
            buildEveningKptPrompt(kptSections),
            sessionAvailability
              ? `## 세션 활동 수집 상태\n${sessionAvailability}`
              : '',
          ]
            .filter((block) => block.length > 0)
            .join('\n\n');
          const [kptCompletion, candidates] = await Promise.all([
            this.modelRouter.route({
              agentType: AgentType.EVENING_RETRO,
              request: {
                prompt: kptPrompt,
                systemPrompt: EVENING_KPT_SYSTEM_PROMPT,
              },
              // EVENING_RETRO 계약 머리말은 조립된 최종 산출물(retrospective·candidates·prNotes)의
              // 규격이다. 나눠 부르는 두 호출에 붙이면 각자의 JSON 스키마와 충돌한다.
              noContractPreamble: true,
            }),
            this.generateBlogCandidates({ mergedPrs, worklogText }),
          ]);
          const { reflection, dropped } = parseEveningKptOutput({
            text: kptCompletion.text,
            sections: kptSections,
          });
          const carryOver = this.formatCarryOver(todoSummary);
          const parsedOutput: EveningRetroLedgerOutput = {
            retrospective: carryOver
              ? { ...reflection, carryOver }
              : reflection,
            ...candidates,
            // 코드가 버린 모델 항목 — 필터가 너무 세거나 약한지 원장에서 사후에 본다.
            retroDropped: dropped,
          };
          return {
            result: parsedOutput,
            modelUsed: kptCompletion.modelUsed,
            output: parsedOutput,
          };
        },
      });
      // 화면에 나가는 서술만 윤문한다. 원장(outcome.result)에는 모델 원문이 그대로 남아
      // 사후에 "무엇을 다듬은 결과인지" 대조할 수 있다. 윤문은 best-effort 라 실패하면
      // HumanizeService 가 입력을 그대로 돌려준다 — 보고가 막히지 않는다.
      const parsed = await humanizeEveningRetro(
        outcome.result,
        this.humanizeService,
      );

      // 채널에는 마감 한 통만 남기고, 회고 전문(KPT·발행 후보)은 스레드로 내린다
      // (docs/superpowers/plans/2026-10-08-daily-message-direction.md §3-2). 판정 버튼은 스레드
      // 첫 댓글이고 판정 대상 문장을 인용으로 싣으므로, 회고가 스레드로 가도 무엇을 판정하는지 보인다.
      const summaryText = buildDigest({
        keep: parsed.retrospective.malformed
          ? null
          : (parsed.retrospective.keep?.trim() ?? null) || null,
        problem: parsed.retrospective.malformed
          ? null
          : parsed.retrospective.problem?.trim() || null,
        tryNext: parsed.retrospective.malformed
          ? null
          : parsed.retrospective.tryNext?.trim() || null,
        retroFailure: null,
        ...(!parsed.retrospective.malformed && parsed.retrospective.items
          ? { problemItems: parsed.retrospective.items.problem }
          : {}),
      });
      // 스레드에는 KPT 만 싣는다. 블로그 후보는 아래 승인 카드(최고점 1건)가 맡고, 나머지 후보는
      // 원장(outcome.result.candidates)에만 남는다 — 회고와 후보가 섞여 메시지가 길었다(2026-12 결정).
      const retroText = `🌙 *오늘의 회고 ${firedAtKst}*\n\n${this.formatReflectionText(
        {
          reflection: parsed.retrospective,
          carryOverCount: todoSummary.loadFailed
            ? 0
            : todoSummary.notDone.length,
        },
      )}`;
      const detailText = [doneText, retroText]
        .filter((part): part is string => Boolean(part))
        .join('\n\n');

      const previews: AutopilotPreviewRequest[] = [];
      // 블로그 카드 — 근거 PR 본문이 있는 후보 중 최고점. 아직 머지되지 않은 PR 만 가리키는 후보는
      // 본문 없이 글을 쓰게 되고, 머지된 날 다시 후보로 올라와 같은 작업이 두 편으로 나갔다(#777).
      const top = parsed.candidates.find(({ sourceRefs }) =>
        this.resolveSourcePrs(sourceRefs, mergedPrs).some(({ body }) =>
          body.trim(),
        ),
      );
      if (top) {
        const sourcePrs = this.resolveSourcePrs(top.sourceRefs, mergedPrs);
        const sourceLabel = this.formatSourceRefsLabel(
          top.sourceRefs,
          authorLogin,
        );
        const sourceRefsText = this.formatSourceRefsText(top.sourceRefs);
        const payload: EveningBlogPayload = {
          topPick: {
            title: top.title,
            keywords: top.keywords,
            reason: top.reason,
            sourceRefs: top.sourceRefs,
            outline: top.outline,
          },
          sourcePrs,
          retroContext: formatRetroContext(parsed.retrospective),
          slackUserId: ownerSlackUserId,
        };
        // 카드는 읽지 않고 눌린다(분석 보고 §5 질문 3) — 첫 줄만으로 판단되게 점수·제목·근거를 싣고,
        // 둘째 줄은 누르면 무엇이 일어나는지만 적는다. 쓸 가치·초안 개요는 회고 스레드의 후보 상세에 있다.
        // payload 는 그대로다 — 승인 시 반영되는 내용은 바뀌지 않는다.
        previews.push({
          kind: PREVIEW_KIND.EVENING_BLOG_PUBLISH,
          payload,
          previewText: `📝 *블로그 후보 ${top.blogValueScore}점* · 「${top.title}」 · 근거 ${sourceLabel} ${sourceRefsText}\n✅ 누르면 이 PR 들로 본문을 써 Notion 초안으로 올립니다. GitHub 공개 발행은 따로 묻습니다.`,
          slackText: `📝 *블로그 발행할까요?*\n제목: ${escapeSlackMrkdwn(top.title)}\n어디로: 노션 블로그\n왜: ${escapeSlackMrkdwn(top.reason.split('\n')[0])}\n_승인하면 초안을 만들어 노션에 올려요._`,
        });
      }
      // 경력 카드 — 저장소별로 나눠 회고한다. 하루치를 한 덩어리로 넘기면 서로 무관한 PR 이
      // 하나의 성과로 합쳐지고(회고 프롬프트가 "이어진 PR" 을 전제한다), 모델이 공통점을 찾아
      // 추상화 단계를 올려 제목이 서로 구분되지 않는다 — group-pr-refs.ts 주석 참고.
      if (mergedPrs.length > 0) {
        const { groups, droppedRefCount } = groupPrRefsByRepo(mergedPrs);
        const groupedRefsText = this.formatGroupedPrRefs(mergedPrs);
        const reflectedCount = groups.reduce(
          (total, group) => total + group.refs.length,
          0,
        );
        const droppedNote =
          droppedRefCount > 0 ? ` · 상한 초과 ${droppedRefCount}건 제외` : '';
        const repoCountLines = groups.map(
          (group) =>
            `• ${escapeSlackMrkdwn(group.repo.split('/').at(-1) ?? group.repo)}: ${group.refs.length}건`,
        );
        previews.push({
          kind: PREVIEW_KIND.EVENING_CAREER_REFLECT,
          payload: {
            prGroups: groups.map((group) => group.refs),
            slackUserId: ownerSlackUserId,
          },
          // 첫 줄만으로 판단되게 건수·저장소 수·반영처를 싣는다. PR 줄은 재서술한 메모 대신 제목+링크로 —
          // 원본은 GitHub 에 있고 메모는 그 사본이었다(분석 보고 §4 3-1).
          // 아래 입력칸 안내는 한 줄로 남긴다. 입력칸의 label·hint 만으로는 "코드에 남지 않는
          // 정보라서 적는다" 는 이유가 전달되지 않는다.
          previewText: `💼 *경력 반영 ${reflectedCount}건* · 저장소 ${groups.length}곳${droppedNote} → 이력서 프로필·포트폴리오 Notion\n${groupedRefsText}\n_(선택) 이 작업이 사용자·비용·처리량에 한 일을 아래 칸에 적으면 이력서 문장이 그 근거를 씁니다. 코드에는 남지 않는 정보입니다._`,
          slackText: `💼 *경력 기록에 반영할까요?*\n머지한 PR ${reflectedCount}건을 이력서 프로필과 포트폴리오에 반영해요.${droppedNote}\n${repoCountLines.join('\n')}`,
        });
      }

      // 판정 버튼 — 문제 칸이 빈 날은 「지어냈나」 를 물을 대상이 없어 그 축을 내지 않는다
      // (KPT 설계 §3-2 의 사람 판정 자리. 형식이 깨진 회차도 문제 칸이 없으니 같다).
      // 인용은 화면에 나간 문장 그대로여야 한다 — 그래서 윤문을 거친 `parsed` 에서 읽는다
      // (원장의 `outcome.result` 는 윤문 전 원문이라 화면과 다르다).
      const problemSentence = parsed.retrospective.problem?.trim();
      const verdictFacets: RunVerdictFacet[] = problemSentence
        ? ['retro_problem', 'overall']
        : ['overall'];

      return {
        skip: false,
        summaryText,
        detailText,
        // 회고 전문은 이제 스레드에만 있다. 스레드가 실패하면 채널에 대신 붙인다(중복 > 유실).
        detailIsOnlyCopy: true,
        previews,
        runVerdicts: [
          {
            agentRunId: outcome.agentRunId,
            facets: verdictFacets,
            ...(problemSentence ? { quote: problemSentence } : {}),
          },
          ...pmPlanVerdict,
        ],
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`저녁 회고 생성 실패 — 텍스트 fallback: ${message}`);
      return {
        skip: false,
        summaryText: buildDigest({
          keep: null,
          problem: null,
          tryNext: null,
          retroFailure: message.slice(0, 120),
        }),
        ...doneDetail,
        ...(pmPlanVerdict.length > 0 ? { runVerdicts: pmPlanVerdict } : {}),
      };
    }
  }

  /**
   * KPT 회고 — 항목마다 출처를 달고, 문제 아래에 그 문제의 내일 행동을 붙인다.
   *
   * 빈 칸은 「없음」 으로 찍지 않는다. 근거 검증을 통과한 항목만 남으므로 칸이 비는 것은 정상이고,
   * 둘 다 비면 한 줄로 그 사실만 알린다. 미완은 KPT 밖으로 빼 개수만 적는다 — 목록은 아침이 이어받는다.
   */
  private formatReflectionText({
    reflection,
    carryOverCount,
  }: {
    reflection: EveningRetroReflection;
    carryOverCount: number;
  }): string {
    const carryLine =
      carryOverCount > 0
        ? `➡️ 내일로 넘긴 일 ${carryOverCount}개는 아침 목록이 이어받습니다.`
        : null;
    if (reflection.malformed) {
      const malformedLines = [
        '_⚠️ 회고를 읽지 못했습니다(모델이 형식을 어겼습니다)._',
        carryLine,
      ].filter((line): line is string => line !== null);
      return malformedLines.join('\n');
    }
    const keep = reflection.items?.keep ?? [];
    const problem = reflection.items?.problem ?? [];
    const sourceTag = (item: RetroItem): string =>
      ` _(${RETRO_SOURCE_LABEL[item.source]})_`;
    // 어느 일 얘기인지 굵게 앞에 둔다 — 문장만으로는 무슨 일인지 다시 떠올릴 수 없었다(2026-12-10 피드백).
    const subjectOf = (item: RetroItem): string => {
      if (!item.subject) {
        return '';
      }
      return `*${escapeSlackMrkdwn(item.subject)}*: `;
    };
    const sections: string[] = [];
    if (keep.length === 0 && problem.length === 0) {
      sections.push('_오늘은 회고할 사건이 적었음_');
    }
    if (keep.length > 0) {
      sections.push(
        [
          '*유지*',
          ...keep.map(
            (item) =>
              `• ${subjectOf(item)}${escapeSlackMrkdwn(item.text)}${sourceTag(item)}`,
          ),
        ].join('\n'),
      );
    }
    if (problem.length > 0) {
      sections.push(
        [
          '*문제 → 내일 할 것*',
          ...problem.map(
            (item) =>
              `• ${subjectOf(item)}${escapeSlackMrkdwn(item.text)}${sourceTag(item)}${item.tryNext ? `\n\n내일: ${escapeSlackMrkdwn(item.tryNext)}` : ''}`,
          ),
        ].join('\n'),
      );
    }
    if (carryLine) {
      sections.push(carryLine);
    }
    return sections.join('\n\n');
  }

  /**
   * KPT 회고 입력 섹션. 비어 있는 출처는 키를 빼서, 모델이 "(입력 없음)" 섹션을 근거로 고르면
   * 코드가 `empty_source` 로 버리게 한다.
   */
  private buildKptSections(input: {
    todoSummary: EveningTodoSummary;
    workSessions: WorkSessionDigest[];
    dayEnd: Date;
    mergedPrs: EveningPrInput[];
    openPrs: EveningPrInput[];
    worklogText: string | null;
    dailyEvalText: string | null;
    incidents: MorningIncident[];
  }): EveningKptSections {
    const sections: EveningKptSections = {};
    const todo = this.formatTodoSection(input.todoSummary);
    if (todo) {
      sections.todo = todo;
    }
    // 늦게 회수된 회차가 다음 날 세션을 섞지 않게 예정일 끝에서 자른다.
    const daySessions = input.workSessions.filter(
      (workSession) => workSession.lastActivityAt < input.dayEnd,
    );
    const activitySessions = daySessions.map((workSession) => ({
      ...workSession,
      repo: PROJECT_LABEL[workSession.repo] ?? workSession.repo,
    }));
    const estimate = estimateWorkSessionActivity(activitySessions);
    const activityByFolder = new Map(
      estimate.repositories.map((entry) => [entry.repo, entry.seconds]),
    );
    const overviewSessions = daySessions.map((workSession) => {
      const ownActivity = estimateWorkSessionActivity([workSession]);
      if (ownActivity.measuredSessionCount === 0) {
        return workSession;
      }
      const folder = PROJECT_LABEL[workSession.repo] ?? workSession.repo;
      const seconds = activityByFolder.get(folder);
      if (!seconds) {
        return workSession;
      }
      const label = seconds < 60 ? '1분 미만' : `${Math.floor(seconds / 60)}분`;
      return { ...workSession, activityEstimateLabel: label };
    });
    const overview = formatWorkSessionsOverview(overviewSessions);
    const activity = formatWorkSessionActivityEstimate(activitySessions);
    const sessionParts = [
      overview,
      activity ? wrapUntrustedInput(activity) : null,
    ].filter((part): part is string => part !== null);
    if (sessionParts.length > 0) {
      sections.session = sessionParts.join('\n\n');
    }
    const pr = formatRetroPrSection({
      mergedPrs: input.mergedPrs,
      openPrs: input.openPrs,
    });
    if (pr) {
      sections.pr = pr;
    }
    // worklog·daily-eval 은 이대리 워커가 만든 우리 산출물이라 경계를 씌우지 않는다.
    if (input.worklogText) {
      sections.worklog = input.worklogText;
    }
    if (input.dailyEvalText) {
      sections.eval = input.dailyEvalText;
    }
    if (input.incidents.length > 0) {
      sections.incident = input.incidents
        .map(
          (incident) =>
            `- ${incident.label}${incident.dayCount ? ` (${incident.dayCount}일째)` : ''}`,
        )
        .join('\n');
    }
    return sections;
  }

  // 할 일 제목은 GitHub·Notion 에서 온 남의 문자열이라 경계 안에 둔다.
  private formatTodoSection(summary: EveningTodoSummary): string | null {
    if (summary.loadFailed) {
      return null;
    }
    // detail 은 싣지 않는다 — 마감 메시지용 다음 행동 제안("→ 리뷰 요청 보내기")이라, 회고 입력에
    // 들어가면 모델이 "리뷰 요청을 보내지 않았다" 같은 사건으로 오인한다. 제목과 목록 안팎만 사실이다.
    const describe = (line: EveningTodoSummary['done'][number]): string =>
      line.outsideMorningList ? `${line.title} (아침 목록 밖)` : line.title;
    const turnLabels = {
      MY_TURN: '내 차례',
      WAITING_OTHERS: '외부 대기',
      UNKNOWN: '차례 미확인',
    };
    const ratioFor = (line: EveningTodoSummary['done'][number]): string => {
      if (!summary.ratio || !line.inMorningRatio) {
        return '';
      }
      return `, 집계 대상 아침 목록 ${summary.ratio.total}건 중 끝낸 일 ${summary.ratio.done}건`;
    };
    const lines = [
      ...summary.done.map(
        (line) => `- 끝냄: ${describe(line)}${ratioFor(line)}`,
      ),
      ...summary.notDone.map((line) => {
        const turn =
          line.turnObserved && line.turn
            ? turnLabels[line.turn]
            : '차례 미확인';
        const lowerBound = line.consecutiveMorningListAtLeast ? ' 이상' : '';
        const consecutive = line.consecutiveMorningListDays
          ? `, 아침 목록 연속 ${line.consecutiveMorningListDays}일${lowerBound}`
          : '';
        return `- 못 끝냄: ${describe(line)} (${turn}${consecutive}${ratioFor(line)})`;
      }),
    ];
    if (lines.length === 0) {
      return null;
    }
    const header = summary.ratio
      ? `집계 대상 아침 목록 ${summary.ratio.total}건 중 끝낸 일 ${summary.ratio.done}건 (외부 대기·멈춘 일·건너뛴 일·이전 완료 제외)`
      : null;
    const longestWaiting = summary.waiting?.longest
      ? ` (가장 오래: ${summary.waiting.longest})`
      : '';
    const waiting = summary.waiting
      ? `남의 차례로 기다리는 일 ${summary.waiting.count}건${longestWaiting}`
      : null;
    const parts = [header, waiting, wrapUntrustedInput(lines.join('\n'))];
    const filledParts = parts.filter((part): part is string => part !== null);
    return filledParts.join('\n');
  }

  /**
   * 「미완」 칸 — 모델이 아니라 아침 목록의 못 끝낸 일에서 코드가 만든다. 아침 계획(PM)이
   * 이 칸을 다음 날 1차 재료로 읽으므로 제목을 그대로 싣는다.
   */
  private formatCarryOver(summary: EveningTodoSummary): string | undefined {
    if (summary.loadFailed || summary.notDone.length === 0) {
      return undefined;
    }
    const titles = summary.notDone.map((line) => line.title);
    return titles.join('\n');
  }

  private async generateBlogCandidates({
    mergedPrs,
    worklogText,
  }: {
    mergedPrs: EveningPrInput[];
    worklogText: string | null;
  }): Promise<EveningBlogCandidatesResult> {
    const empty: EveningBlogCandidatesResult = { candidates: [], prNotes: [] };
    // 후보의 재료(머지 PR·worklog)가 둘 다 없으면 부르지 않는다.
    if (mergedPrs.length === 0 && !worklogText) {
      return empty;
    }
    try {
      const completion = await this.modelRouter.route({
        agentType: AgentType.EVENING_RETRO,
        request: {
          prompt: buildEveningBlogCandidatesPrompt({ mergedPrs, worklogText }),
          systemPrompt: EVENING_BLOG_CANDIDATE_SYSTEM_PROMPT,
        },
        noContractPreamble: true,
      });
      return parseEveningBlogCandidatesOutput(completion.text);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`블로그 후보 생성 실패 — 후보 없이 진행: ${message}`);
      return empty;
    }
  }

  // 마감 한 줄의 투자·넘어감 재료. 하나가 실패해도 마감 메시지는 나가야 한다 — 실패한 줄만 빠진다.
  private async loadCarryContext(
    ownerSlackUserId: string,
    firedAtKst: string,
  ): Promise<EveningCarryContext> {
    const now = new Date();
    // paper_* 의 거래일 컬럼은 @db.Date 라 UTC 자정으로 맞춘다.
    const tradeDate = utcMidnightOf(firedAtKst);
    const [invest, carriedApprovalCount, incidents] = await Promise.all([
      this.loadInvest(tradeDate),
      this.findAllOpenPreviews
        .execute({ now })
        .then(
          (previews) =>
            previews.filter(
              (preview) => preview.slackUserId === ownerSlackUserId,
            ).length,
        )
        .catch((error: unknown) => {
          this.logger.warn(`승인 대기 조회 실패 — 줄 생략: ${String(error)}`);
          return 0;
        }),
      this.digestRepository
        .findOpenIncidents({
          seenSince: new Date(
            now.getTime() - INCIDENT_SEEN_WINDOW_DAYS * DAY_MS,
          ),
        })
        .then((rows): MorningIncident[] =>
          rows.map((row) => ({
            label: toIncidentLabel(row.label),
            dayCount: countKstDaysBetween(row.openedAt, now) + 1,
          })),
        )
        .catch((error: unknown) => {
          this.logger.warn(`열린 장애 조회 실패 — 줄 생략: ${String(error)}`);
          return [];
        }),
    ]);
    return { invest, carriedApprovalCount, incidents };
  }

  private async loadInvest(
    tradeDate: Date,
  ): Promise<EveningDigestInput['invest']> {
    try {
      const [returns, filled, next, recommendRuns] = await Promise.all([
        this.digestRepository.findPaperReturns({ tradeDate }),
        this.digestRepository.countPaperTrades({ tradeDate }),
        this.digestRepository.findNextPaperOrders({ tradeDate }),
        this.agentRunService.findRecentSucceededRuns({
          agentType: AgentType.PAPER_RECOMMEND,
          sinceDays: 1,
          limit: 1,
        }),
      ]);
      // 평가·체결·예정이 모두 없던 날(휴장·모의투자 꺼짐)만 줄을 내지 않는다. 평가가 실패해도
      // 추천은 따로 돌아 내일 주문을 만들 수 있으므로, 예정 주문이 있으면 줄을 낸다.
      if (
        returns.length === 0 &&
        filled.buyCount + filled.sellCount === 0 &&
        next === null
      ) {
        return null;
      }
      // 추천(19:30)이 이 회차(19:40)보다 늦게 끝났으면 원장에 오늘 실행이 아직 없다 — "예정 없음" 과 구분한다.
      return {
        returns,
        filled,
        next: recommendRuns.length > 0 ? next : undefined,
      };
    } catch (error: unknown) {
      this.logger.warn(`모의투자 마감 조회 실패 — 줄 생략: ${String(error)}`);
      return null;
    }
  }

  /**
   * 근거 PR 이 0건이라는 사실 자체를 보고에 남긴다.
   *
   * 근거가 없으면 후보도 따라서 사라지는데, "정말 PR 이 없던 날" 과 "조회가 깨진 날" 은
   * 결과가 똑같이 "후보 없음" 이라 구분되지 않는다. 후자는 에러도 알림도 남기지 않아
   * 조용히 몇 주씩 방치된다 — 실제로 `sinceIsoDate` 의 `+09:00` 이 GitHub 검색을
   * 깨뜨려 두 주 가까이 0건이었고, 회고 본문은 그걸 "오늘 머지된 PR이 없고" 라고
   * 자연스럽게 서술해 아무도 이상하게 여기지 않았다.
   *
   * 막지는 않는다. 사실을 한 줄 남겨 사람이 며칠 연속인지 눈치챌 수 있게만 한다.
   */
  private buildEvidenceNotice(
    authorLogin: string | undefined,
    mergedCount: number,
    openPrFetchFailed: boolean,
  ): string {
    if (!authorLogin) {
      return '\n\n_⚠️ `IMPACT_REPORT_GITHUB_AUTHOR` 가 없어 머지 PR 을 조회하지 않았습니다. 근거 없이 쓴 회고입니다._';
    }
    // 열린 PR 조회가 깨지면 「미완」 칸의 근거가 통째로 없는 채로 회고가 나간다. 그 사실을
    // 로그에만 두면 「미완: 없음」 이 "다 끝냈다" 로 읽힌다 — 이 보고에서 유일하게 무시되지
    // 않는 표면이 이 메시지다.
    const openPrNotice = openPrFetchFailed
      ? '\n\n_⚠️ 열린 PR 조회가 실패해 「미완」 칸의 근거가 없습니다. 비어 있어도 다 끝냈다는 뜻이 아닙니다._'
      : '';
    if (mergedCount === 0) {
      return `\n\n_⚠️ 오늘 머지된 PR 이 0건으로 조회됐습니다. 실제로 없었다면 정상이지만, 며칠 연속이면 GitHub 조회 경로를 확인하세요._${openPrNotice}`;
    }
    return openPrNotice;
  }

  // 회차 날짜(KST) 아침 브리핑이 낸 PM 실행. 수동 `/today` 는 아침 보고로 나간 계획이 아니라 제외한다.
  // 아침 PM 이 실패한 날은 판정할 대상이 없어 빈 배열이다. 조회 실패도 회고를 막지 않는다.
  private async findPmPlanVerdict({
    slackUserId,
    firedAtKst,
    morningDelivered,
    now,
  }: {
    slackUserId: string;
    firedAtKst: string;
    morningDelivered: boolean;
    now: Date;
  }): Promise<AutopilotRunVerdictRequest[]> {
    try {
      // 저장소는 "오늘부터 N일 전 0시 이후" 로만 자른다 — 늦게 회수된 회차는 창을 회차 날짜까지
      // 넓히고 아래에서 그날 끝난 실행만 고른다. 넓히지 않으면 다음 날 아침 계획에 판정을 묻는다.
      const sinceDays = countKstDaysBetween(kstDayStartOf(firedAtKst), now) + 1;
      const runs = await this.agentRunService.findRecentSucceededRuns({
        agentType: AgentType.PM,
        slackUserId,
        // 아침 브리핑 실행만 조회 단계에서 고른다 — 수동 /today 가 limit 을 먼저 채워 회차 날짜의
        // 아침 실행이 밀려나지 않게. 하루 한 번이 정상이지만 stalled 재실행으로 여러 번 성공할 수 있어 넉넉히 둔다.
        triggerType: TriggerType.MORNING_BRIEFING_CRON,
        sinceDays,
        limit: 20,
      });
      const found = runs.find(
        (run) =>
          run.triggerType === TriggerType.MORNING_BRIEFING_CRON &&
          getKstDateOf(run.endedAt) === firedAtKst,
      );
      if (!found) {
        return [];
      }
      // 실행이 성공해도 아침 메시지가 나가지 않았으면 사람은 그 계획을 본 적이 없다 — 본 적 없는
      // 계획에 받은 판정이 그 실행의 품질 신호로 쌓이지 않게, 그날 아침 그룹 본문이 실제로
      // 발송(SENT)된 날만 묻는다. 발송 여부는 run() 이 회차 날짜 하루로 이미 조회해 둔 값이다
      // (findMorningDelivered — 조회 실패(null)도 여기서는 미발송으로 본다).
      if (!morningDelivered) {
        this.logger.log(
          `아침 브리핑 발송 기록 없음 — 계획 판정 생략 (agentRunId=${found.id})`,
        );
        return [];
      }
      // 판정 댓글은 저녁에 보이므로 무슨 계획이었는지 인용이 있어야 답할 수 있다(2026-10-28 피드백).
      const quote = formatPmPlanQuote(found.output);
      return [
        {
          agentRunId: found.id,
          facets: ['pm_plan'],
          ...(quote ? { quote } : {}),
        },
      ];
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`아침 계획 실행 조회 실패 — 계획 판정 생략: ${message}`);
      return [];
    }
  }

  private async readRunText(
    agentType: AgentType,
    slackUserId: string,
  ): Promise<string | null> {
    const runs = await this.agentRunService.findRecentSucceededRuns({
      agentType,
      slackUserId,
      sinceDays: 1,
      limit: 1,
    });
    if (runs.length === 0) {
      return null;
    }
    const output = runs[0].output;
    return typeof output === 'string' ? output : JSON.stringify(output);
  }

  private getPersonalRepositories(): string[] {
    const configured = this.config.get<string>('PERSONAL_REPOS');
    return parsePersonalRepositories(configured);
  }

  private formatGroupedPrRefs(pullRequests: EveningPrInput[]): string {
    const lines = (['company', 'personal'] as const)
      .map((source) => {
        const refs = pullRequests
          .filter((pullRequest) => pullRequest.source === source)
          .map((pullRequest) => this.formatCareerPrLine(pullRequest));
        if (refs.length === 0) {
          return null;
        }
        return `• ${REPO_SOURCE_LABEL[source]}:\n${refs.join('\n')}`;
      })
      .filter((line): line is string => line !== null);

    return lines.join('\n');
  }

  private formatCareerPrLine(pullRequest: EveningPrInput): string {
    const ref = this.formatShortRef(
      `${pullRequest.repo}#${pullRequest.number}`,
    );
    const linkedRef = isSafeHttpUrl(pullRequest.url)
      ? `<${sanitizeForSlackLink(pullRequest.url)}|${ref}>`
      : ref;
    const title = pullRequest.title.trim();
    if (!title) {
      return `  • ${linkedRef}`;
    }
    return `  • ${linkedRef} ${escapeSlackMrkdwn(this.truncateText(title, PR_TITLE_PREVIEW_MAX_CHARS))}`;
  }

  private resolveSourcePrs(
    sourceRefs: string[],
    pullRequests: EveningPrInput[],
  ): EveningBlogSourcePr[] {
    return sourceRefs
      .map((sourceRef) =>
        pullRequests.find(
          (pullRequest) =>
            `${pullRequest.repo}#${pullRequest.number}` === sourceRef,
        ),
      )
      .filter(
        (pullRequest): pullRequest is EveningPrInput =>
          pullRequest !== undefined,
      )
      .map((pullRequest) => ({
        repo: pullRequest.repo,
        number: pullRequest.number,
        url: pullRequest.url,
        title: pullRequest.title,
        body: pullRequest.body,
      }));
  }

  private formatSourceRefsLabel(
    sourceRefs: string[],
    authorLogin: string | undefined,
  ): string {
    const sources = new Set<RepoSource>(
      sourceRefs.map((sourceRef) =>
        this.classifySourceRef(sourceRef, authorLogin),
      ),
    );
    if (sources.size > 1) {
      return '회사·개인';
    }
    const source = sources.values().next().value ?? 'company';
    return REPO_SOURCE_LABEL[source];
  }

  private classifySourceRef(
    sourceRef: string,
    authorLogin: string | undefined,
  ): RepoSource {
    const repositoryName = sourceRef.split('#')[0] ?? '';
    return classifyRepoSource(
      repositoryName,
      this.getPersonalRepositories(),
      authorLogin,
    );
  }

  private formatSourceRefsText(sourceRefs: string[]): string {
    if (sourceRefs.length === 0) {
      return '근거 PR 없음';
    }
    return sourceRefs
      .map((sourceRef) => this.formatShortRef(sourceRef))
      .join(', ');
  }

  private formatShortRef(sourceRef: string): string {
    const [repositoryName, number] = sourceRef.split('#');
    const repositoryShortName =
      repositoryName.split('/').at(-1) ?? repositoryName;
    if (!number) {
      return repositoryShortName;
    }
    return `${repositoryShortName}#${number}`;
  }

  private truncateText(text: string, maxLength: number): string {
    if (text.length <= maxLength) {
      return text;
    }
    return `${text.slice(0, maxLength)}...`;
  }
}
