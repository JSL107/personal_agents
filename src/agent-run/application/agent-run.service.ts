import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';

import { evaluateContract } from '../../agent-registry/contract-inspector';
import { DomainException } from '../../common/exception/domain.exception';
import { runWithActiveAgentRun } from '../../common/llm/active-agent-run.context';
import { redactPii } from '../../common/util/pii-redaction.util';
import { bubbleForActiveRun } from '../../console/application/agent-activity-bubble';
import { ConsoleEventBus } from '../../console/application/console-event-bus.service';
import { bubbleForState } from '../../console/application/derive-agent-state';
import {
  ConsoleAgentState,
  ConsoleRun,
} from '../../console/domain/console.type';
import { EPISODIC_MEMORY_PORT } from '../../episodic-memory/domain/port/episodic-memory.port';
import { EpisodicMemoryPort } from '../../episodic-memory/domain/port/episodic-memory.port';
import { AgentType } from '../../model-router/domain/model-router.type';
import {
  AgentRunChainNode,
  AgentRunStatus,
  EvidenceInput,
  STALE_RUN_THRESHOLD_MINUTES,
  TriggerType,
} from '../domain/agent-run.type';
import { classifyFailure } from '../domain/failure-kind';
import {
  ActiveRunSnapshot,
  AGENT_RUN_REPOSITORY_PORT,
  AgentContractScoreRow,
  AgentRetryCountRow,
  AgentRunRepositoryPort,
  AgentRunStatRow,
  AgentSucceededCountRow,
  AgentSweptCountRow,
  CountUnsuccessfulSweepReviewsQuery,
  FailedAgentRunSnapshot,
  FailedRunDetail,
  FindLatestSweepReviewQuery,
  FinishedRunDigest,
  InputSnapshotEquals,
  LatestSweepReview,
  RecentlyFinishedRun,
  SimilarPlanRow,
  SucceededAgentRunSnapshot,
  WorkRunStatus,
} from '../domain/port/agent-run.repository.port';
import { claimParentRun } from './parent-run-context';
import {
  claimRoutingContext,
  RoutingContext,
  toLedgerRoutedText,
} from './routing-context';

// V3 chain (PM → CTO → BE × N → PO_EVAL → CEO) 의 worst-case 가 5-6 단계 — 16 은 사이클
// 안전망 + 미래 확장 여유. 본 상수가 변경되면 chain 회복 결과 크기 (Slack message / DB I/O) 도
// 변동 — production 운영 후 P99 측정 결과 따라 조정 가능. 본 상수가 hard upper bound 도 겸함 —
// caller 가 더 큰 값 넘겨도 service 가 clamp 하여 DoS (recursive CTE 깊이 폭발) 차단.
const DEFAULT_CHAIN_MAX_DEPTH = 16;

// 종료 신호로 끊긴 run 의 마감 사유. errorCode 로 남겨 스위퍼의 'swept: stale IN_PROGRESS'
// (원인 불명 고착)와 원장에서 가를 수 있게 한다.
const SHUTDOWN_INTERRUPTED_ERROR = '프로세스 종료로 중단됨';
const SHUTDOWN_INTERRUPTED_ERROR_CODE = 'PROCESS_SHUTDOWN';
// 마감 기록에 주는 시간. 신호를 받은 프로세스는 곧 죽어야 하므로 DB 가 느리면 포기한다
// (남은 행은 스위퍼가 치운다). `pnpm dev` 의 release_port 가 5초 뒤 SIGKILL 하는 것보다 짧게 둔다.
const SHUTDOWN_MARK_TIMEOUT_MS = 2_000;

// 말풍선 규칙은 `inputSnapshot` 의 키를 읽는다(`#495 리뷰 중` 의 pullNumber 등). execute 가
// 받는 값은 임의의 JSON 이므로, 객체가 아니면(배열·스칼라·null) null 로 접는다 —
// `ActiveRunSnapshot.inputSnapshot` 을 만드는 저장소 경계와 같은 규칙이라, 이벤트로 뜬 문구와
// 다음 스냅샷의 문구가 같은 입력에서 갈리지 않는다.
function toBubbleSnapshot(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

// episodic 인덱스에 적재하지 않는 워커 — output 에 사람이 읽을 서술이 없고 카운트·id·날짜만
// 있는 계측이라, 이 인덱스의 용도(유사 plan 검색·intent few-shot)에 쓸 내용이 없다.
// 게다가 값이 반복되면 문자열까지 같아져 중복만 쌓는다.
//
// 판정은 중복률이 아니라 output 형태로 한다 — 2026-08-31 실측에서 INVEST 는 중복률이 3.4%
// 였는데도 {"marketCountry":"KR","holdingCount":0,...} 로 PAPER_TRADE 와 같은 계측이었다.
// 카운트 값이 매번 조금씩 달랐을 뿐이라, 중복률로 걸렀다면 놓쳤을 것이다.
// 반대로 PAPER_RECOMMEND·SUBCONSCIOUS_GATE 는 계측처럼 보이지만 reason/proposalText 서술을
// 담고 있어 남긴다.
//
// 한 agentType 을 여러 usecase 가 공유하면 제외하지 않는다 — 아래 넷은 전부 cron autopilot
// 전용이라 output 형태가 하나다. VACATION 은 후보였다가 뺐다: 같은 타입을 조회(계측) 외에
// 등록·취소 usecase 가 함께 쓰고 있어, 막으면 사용자 휴가 행위 기록까지 사라진다.
const EPISODIC_EXCLUDED_AGENT_TYPES: ReadonlySet<AgentType> = new Set([
  AgentType.PAPER_TRADE, // {"inspectedCount":6,"priceErrorCount":0,...}
  AgentType.HUMANIZER, // {"humanizedKeys":["retrospective"]}
  AgentType.INVEST, // {"marketCountry":"KR","holdingCount":0,...}
  AgentType.CONTRADICTION_JUDGE, // {"candidates":5,"judged":5,"contradictions":0,...}
]);

// SUBCONSCIOUS_GATE 는 타입째 막지 않고(위: 판정 회차의 reason 서술은 기억할 가치가 있다)
// 판정이 하나도 없는 회차만 거른다. 변화가 없었거나 판정을 못 한 회차라 서술이 없고,
// {"promotedCount":0,"decisions":[]} 가 문자열까지 같아 중복만 쌓는다
// (2026-10-06 실측: 성공 674건 중 91건이 빈 decisions, 9/17~19 사흘에 같은 글 86벌).
// LLM 게이트와 Jev 게이트(output.gate = 'jev')가 같은 타입·같은 decisions 키를 쓴다.
// decisions 키가 없는 낯선 모양은 거르지 않는다 — 모르는 것은 예전처럼 남긴다.
const hasNoGateDecisions = (agentType: AgentType, output: unknown): boolean => {
  if (agentType !== AgentType.SUBCONSCIOUS_GATE) {
    return false;
  }
  const decisions = (output as { decisions?: unknown } | null)?.decisions;
  return Array.isArray(decisions) && decisions.length === 0;
};

export interface AgentRunExecutionResult<T> {
  result: T;
  modelUsed: string;
  // output 은 JSON 직렬화 가능한 임의 데이터 — domain 객체 그대로 전달 가능.
  // Prisma 저장 경계에서만 InputJsonValue 로 cast.
  output: unknown;
  // 계약 검수를 output 이 아닌 이 값으로 한다. output 에 산출물이 아닌 기록을 덧붙일 때만 준다.
  contractOutput?: unknown;
}

export interface AgentRunContext {
  agentRunId: number;
  updateInputSnapshot: (inputSnapshot: unknown) => Promise<void>;
  // 모델 응답 원문을 남긴다. 파싱 **전에** 부르면 파싱 실패 회차에도 남는다. best-effort —
  // 기록 실패가 run 결과를 바꾸지 않는다.
  recordModelResponse: (modelResponse: string) => Promise<void>;
}

export interface ExecuteAgentRunInput<T> {
  agentType: AgentType;
  triggerType: TriggerType;
  inputSnapshot: unknown;
  evidence?: EvidenceInput[];
  // 이 실행이 입력으로 읽어 간 **다른** 직원들(시작 전에 이미 정해진 것만). 콘솔 오피스가
  // 시작 순간 이 사람들을 회의실로 모은다. 계보(parentId)와 다르다 — 그들이 이 실행을
  // 낳은 게 아니라 이 실행이 그들의 지난 결과를 읽을 뿐이고, 출처가 여럿이라 칸 하나에 못 담는다.
  // 감사 기록은 evidence 가 맡는다 — 이 값은 시작 알림에만 실리고 DB 에 남지 않는다.
  participants?: readonly AgentType[];
  run: (context: AgentRunContext) => Promise<AgentRunExecutionResult<T>>;
}

// 시작·종료 알림에 함께 싣는 "이 실행에 엮인 사람들". 스윕처럼 실행 밖에서 내는 알림은 모른다.
interface ConsoleRunLineage {
  parentId: number | undefined;
  participants: readonly AgentType[];
}

const NO_LINEAGE: ConsoleRunLineage = { parentId: undefined, participants: [] };

// execute 의 외부 노출 형태 — 도메인 결과(result) 와 라우팅 메타(modelUsed/agentRunId) 분리.
// SlackService formatter 가 footer 렌더링에 modelUsed/agentRunId 를 사용하고 (PRO-3),
// 후속 OPS-1 Quota Pane 도 동일 outcome 을 재활용한다.
export interface AgentRunOutcome<T> {
  result: T;
  modelUsed: string;
  agentRunId: number;
}

// 모든 에이전트 유스케이스가 공유할 AgentRun 라이프사이클 템플릿.
// begin → run → finish(SUCCEEDED|FAILED) 순서를 강제하고 EvidenceRecord 기록까지 캡슐화한다.
// 기획서 §8 증거 기반 운영 원칙: 모든 에이전트 실행은 DB 에 흔적과 근거를 남겨야 한다.
@Injectable()
export class AgentRunService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AgentRunService.name);
  // 이 프로세스가 begin 하고 아직 finish 하지 않은 run — id → 시작 시각(ms).
  // 같은 DB 를 쓰는 다른 프로세스(worktree 백엔드 등)의 run 은 여기 없으므로 종료 훅이 건드리지 않는다.
  private readonly activeRuns = new Map<number, number>();

  constructor(
    @Inject(AGENT_RUN_REPOSITORY_PORT)
    private readonly repository: AgentRunRepositoryPort,
    // Episodic Memory 는 옵셔널 — AgentRunModule 이 EpisodicMemoryModule 을 import 하면 주입,
    // 미주입(테스트 등) 시 finish hook / findSimilarPlans 는 기존 동작으로 fallback.
    @Optional()
    @Inject(EPISODIC_MEMORY_PORT)
    private readonly episodicMemory?: EpisodicMemoryPort,
    // 콘솔 관제 이벤트 버스 — ConsoleEventBusModule(@Global) 이 production 에 항상 주입.
    // 미주입(단위 테스트) 시 emit 은 no-op (관제는 부가 기능이라 run 흐름을 막지 않는다).
    @Optional()
    private readonly consoleEvents?: ConsoleEventBus,
  ) {}

  // 재기동 직후 한 번 쓸어낸다. 정리를 맡은 run-sweeper 는 매시 50분에만 돌고 임계가 30분이라,
  // 그 사이에 굳은 회차는 다음 정각 50분까지 원장에 "실행 중" 으로 남고 콘솔도 그 워커가 일하는
  // 중으로 그린다 — 재기동해도 최대 한 시간이다. 이 훅은 그 지연만 없앤다.
  //
  // 실측(2026-09-10 조회): `output->>'error' = 'swept: stale IN_PROGRESS'` 인 회차 20건 중
  // 16건이 정기 스윕이고 방치 시간은 31~59분이었다. 나머지 4건은 2026-07-26 23:51 에 한 번
  // 돈 초기 정리로, 5~28일 방치된 오래된 행을 함께 걷어낸 것이다.
  //
  // **왜 finish 가 안 남았는지는 이 훅이 고치지 못한다.** 원장에는 그 원인의 흔적이 없다 —
  // 스위퍼가 덮어쓴 `output` 에는 문구 한 줄뿐이고 `duration_ms` 는 20건 전부 null 이며,
  // `ended_at` 은 멈춘 시각이 아니라 청소한 시각이다(그 값으로 실제 지속시간을 추정하면 오독).
  // 서버 중단 구간이 유력한 후보지만(`worker-options.constant.ts` 주석이 같은 원인을 적어둔다)
  // 이 훅으로 검증되지는 않는다.
  //
  // 30분 임계는 그대로 쓰므로 방금 시작한 회차는 대상이 아니고, 부팅 시점에는 이 프로세스가
  // 띄운 회차 자체가 없다. 실패해도 부팅을 막지 않는다 — 정리는 정각 스윕이 다시 시도한다.
  async onApplicationBootstrap(): Promise<void> {
    try {
      const swept = await this.sweepZombies({
        olderThanMinutes: STALE_RUN_THRESHOLD_MINUTES,
      });
      if (swept > 0) {
        this.logger.log(
          `부팅 스윕 — ${STALE_RUN_THRESHOLD_MINUTES}분+ IN_PROGRESS ${swept}건을 FAILED 로 정리`,
        );
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`부팅 스윕 실패 — 정각 스윕에 맡긴다: ${message}`);
    }
  }

  // 종료 신호(SIGTERM·SIGINT·SIGHUP)에서 아직 끝나지 않은 run 을 그 자리에서 FAILED 로 닫는다.
  // 이 표시가 없던 동안 재시작에 걸린 run 은 30분 뒤 스위퍼가 'swept: stale IN_PROGRESS' 로 닫았고,
  // 그 문구로는 재시작 탓인지 매달림인지 가를 수 없었다(위 부팅 스윕 주석). `pnpm dev` 는 기동할 때
  // 3099 를 쥔 기존 백엔드에 SIGTERM 을 보내므로(`scripts/console-dev.sh` release_port) 이 경로를
  // 실제로 자주 탄다. 이제 스윕에 남는 것은 SIGKILL·크래시·진짜 매달림뿐이다.
  //
  // **아직 IN_PROGRESS 인 행만** 닫는다. 같은 순간 끝나 가던 회차의 finish 가 우리보다 먼저 닿으면
  // 그 결과(SUCCEEDED)가 정답이고, 우리 쓰기는 아무 행도 건드리지 않는다.
  // begin 이 아직 끝나지 않은 회차는 여기에 없다 — 그 행은 종전대로 스위퍼 몫이다.
  // 실패·지연은 삼킨다. 신호를 받은 프로세스는 곧 죽어야 하고, 남은 행은 스위퍼가 치운다.
  async interruptActiveRuns(): Promise<void> {
    const ids = [...this.activeRuns.keys()];
    if (ids.length === 0) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const marked = await Promise.race([
        this.repository.failInProgressRuns({
          ids,
          output: {
            error: SHUTDOWN_INTERRUPTED_ERROR,
            errorCode: SHUTDOWN_INTERRUPTED_ERROR_CODE,
          },
        }),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), SHUTDOWN_MARK_TIMEOUT_MS);
        }),
      ]);
      this.logger.warn(
        marked === null
          ? `종료 신호 — 실행 중이던 run ${ids.length}건 마감이 ${SHUTDOWN_MARK_TIMEOUT_MS}ms 안에 안 끝나 스위퍼에 맡긴다 (${ids
              .map((id) => `#${id}`)
              .join(', ')})`
          : `종료 신호 — 실행 중이던 run ${ids.length}건 중 ${marked}건을 중단으로 마감 (${ids
              .map((id) => `#${id}`)
              .join(', ')})`,
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `종료 신호 — 중단 마감 실패, 스위퍼에 맡긴다: ${message}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  // 콘솔 관제용 ConsoleRun 뷰 조립 — id/시각을 뷰 표현(string/ISO)으로 변환.
  private buildConsoleRun(
    id: number,
    agentType: AgentType,
    status: AgentRunStatus,
    startedAt: Date,
    finishedAt: Date | null,
    lineage: ConsoleRunLineage = NO_LINEAGE,
  ): ConsoleRun {
    return {
      id: String(id),
      agentType,
      status,
      parentId:
        lineage.parentId === undefined ? null : String(lineage.parentId),
      participants: lineage.participants,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt === null ? null : finishedAt.toISOString(),
    };
  }

  async execute<T>({
    agentType,
    triggerType,
    inputSnapshot,
    evidence,
    participants = [],
    run,
  }: ExecuteAgentRunInput<T>): Promise<AgentRunOutcome<T>> {
    // 라우터가 스코프에 놓아 둔 근거를 **행을 만드는 순간** 집어 담는다.
    // begin 은 try 블록보다 먼저라, 이후 워커가 어떻게 죽든(예외·타임아웃·프로세스 종료)
    // 라우팅 근거는 이미 행에 있다 — 되받기가 끊겨 실패 표본이 통째로 빠지던 구멍의 수리.
    // 스코프 밖(cron·슬래시 직접 호출)이면 undefined 이고, 그때는 근거 없이 기록하는 게 맞다.
    const routing = claimRoutingContext();
    // 조용히 빠지면 "라우터를 안 거쳤다" 와 "거쳤는데 못 적었다" 를 나중에 구분할 수 없다.
    if (routing !== undefined && !isMergeableSnapshot(inputSnapshot)) {
      this.logger.warn(
        `라우팅 근거 기록 건너뜀 — ${agentType} (inputSnapshot 이 객체가 아님: ${Array.isArray(inputSnapshot) ? 'array' : typeof inputSnapshot})`,
      );
    }
    // 부모도 행을 만드는 순간 적는다 — 사후에 적으면 아래 run.started 에 실리지 않는다.
    const parentId = claimParentRun();
    const { id, parentId: storedParentId } = await this.repository.begin({
      agentType,
      triggerType,
      inputSnapshot: withRoutingContext(inputSnapshot, routing),
      ...(parentId !== undefined ? { parentId } : {}),
    });
    // 자기 자신은 참여자가 아니다(PM 이 지난 PM 계획을 읽는 경우 등). 순서는 호출부 선언 그대로.
    // 부모는 요청한 값이 아니라 **실제로 저장된** 값을 싣는다 — 부모 행이 없어 빼고 만든 경우
    // 화면에만 위임 계보가 그려지면 DB 와 다른 이야기를 한다.
    const lineage: ConsoleRunLineage = {
      parentId: storedParentId,
      participants: participants.filter(
        (participant, index) =>
          participant !== agentType &&
          participants.indexOf(participant) === index,
      ),
    };

    // OPS-1 Quota Pane — execute 소요 시간을 finish 호출 시 함께 기록.
    // begin 직후 시점부터 측정해 evidence 기록 + run 콜백 + finish 직전까지의 elapsed 가 잡힌다.
    const startMs = Date.now();
    const startedAt = new Date(startMs);
    this.activeRuns.set(id, startMs);

    // 콘솔 관제 — 런 시작 알림(run.started + IN_PROGRESS). emit 은 부가 기능이라 흐름을 막지 않는다.
    this.consoleEvents?.publish({
      type: 'run.started',
      run: this.buildConsoleRun(
        id,
        agentType,
        AgentRunStatus.IN_PROGRESS,
        startedAt,
        null,
        lineage,
      ),
    });
    this.consoleEvents?.publish({
      type: 'state.changed',
      agentType,
      state: ConsoleAgentState.IN_PROGRESS,
      bubble: bubbleForActiveRun({
        agentType,
        triggerType,
        inputSnapshot: toBubbleSnapshot(inputSnapshot),
      }),
    });

    // evidence loop 을 try 안에 둬서 recordEvidence 가 throw 하더라도 AgentRun 이 IN_PROGRESS 에 고착되지 않도록 한다.
    try {
      for (const entry of evidence ?? []) {
        await this.repository.recordEvidence({ agentRunId: id, ...entry });
      }

      // run 콜백 아래의 모델 호출이 model_call 에 이 run id 를 붙이게 한다 — 그게 없는 호출이
      // "원장 밖에서 불렸다" 로 읽힌다(common/llm/active-agent-run.context.ts).
      const execution = await runWithActiveAgentRun(id, () =>
        run({
          agentRunId: id,
          // 이 콜백은 스냅샷을 **통째로 교체**한다(부분 병합이 아니다). 라우팅 근거를 다시
          // 얹지 않으면 begin 에 심어 둔 값이 지워진다 — BLOG_PUBLISH 처럼 라우터가
          // dispatch 하면서 이 콜백도 쓰는 워커가 실제로 있다.
          updateInputSnapshot: async (nextInputSnapshot: unknown) => {
            if (this.repository.updateInputSnapshot) {
              await this.repository.updateInputSnapshot({
                id,
                inputSnapshot: withRoutingContext(nextInputSnapshot, routing),
              });
            }
          },
          recordModelResponse: async (modelResponse: string) => {
            await this.recordModelResponse(id, agentType, modelResponse);
          },
        }),
      );

      // 직무 계약 검수 — LLM 을 쓰지 않는 결정론 검사라 비용·지연이 없다.
      // 1단계는 관측 모드다: 위반이 있어도 SUCCEEDED 를 유지하고 기록만 남긴다.
      // 기존 산출물이 새 계약을 얼마나 지키는지 모르는 상태에서 반려를 걸면
      // 매일 도는 cron 이 무더기로 막히기 때문이다.
      const evaluation = evaluateContract(
        agentType,
        execution.contractOutput ?? execution.output,
      );
      const contractViolations = evaluation.violations;
      if (contractViolations.length > 0) {
        this.logger.warn(
          `[계약 위반] ${agentType} run#${id} — ${contractViolations
            .map((violation) => `${violation.rule}(${violation.detail})`)
            .join(', ')}`,
        );
      }

      await this.repository.finish({
        id,
        status: AgentRunStatus.SUCCEEDED,
        modelUsed: execution.modelUsed,
        output: execution.output,
        cliProvider: execution.modelUsed,
        durationMs: Date.now() - startMs,
        contractViolations:
          contractViolations.length > 0 ? contractViolations : undefined,
        // null(검사 항목 0 개)은 그대로 미지정으로 넘긴다 — 1.0 으로 바꾸면 스텁 계약의
        // 무검사 실행이 만점으로 집계돼 평균을 위로 끌어올린다.
        contractScore: evaluation.score ?? undefined,
      });

      // 콘솔 관제 — 성공 종료 알림(run.finished + COMPLETED).
      this.consoleEvents?.publish({
        type: 'run.finished',
        run: this.buildConsoleRun(
          id,
          agentType,
          AgentRunStatus.SUCCEEDED,
          startedAt,
          new Date(),
          lineage,
        ),
      });
      this.consoleEvents?.publish({
        type: 'state.changed',
        agentType,
        state: ConsoleAgentState.COMPLETED,
        bubble: bubbleForState(ConsoleAgentState.COMPLETED),
      });

      // Episodic Memory 적재 — fire-and-forget(await 안 함). 임베딩 모델 로드/추론이 본 흐름을
      // 지연시키지 않도록 떼어내고, record 내부가 이미 실패 swallow 하지만 unhandled rejection 방지로 catch.
      this.recordEpisode(id, agentType, execution.output);
      // 라우터에게 성공을 알린다 — 부수 기록이라 던져도 성공한 실행을 실패로 바꾸지 않는다.
      try {
        routing?.onRunSucceeded?.({ agentRunId: id, agentType });
      } catch (error: unknown) {
        this.logger.warn(
          `AgentRun #${id} 라우팅 성공 알림 실패 (swallow): ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      return {
        result: execution.result,
        modelUsed: execution.modelUsed,
        agentRunId: id,
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      // cause 는 로그와 원장 **양쪽**에 남긴다 — LLM 응답 파싱 실패류는 cause 에만 raw 응답
      // 앞부분이 실려 있다. 로그만 찍던 동안 실제로 원인 추적이 막혔다: 2026-08-14
      // WORK_REVIEWER 와 08-18 BLOG_PUBLISH 의 파싱 실패는 원장에 문구 한 줄만 남아
      // (`"모델 응답을 JSON 으로 파싱하지 못했습니다."`) 모델이 무엇을 돌려줬는지 사후에
      // 복구할 수 없었다. 로그는 프로세스가 재시작하면 사라지고 원장처럼 조회되지도 않는다.
      const causeText = extractCauseMessage(error);
      this.logger.error(
        `AgentRun #${id} (${agentType}) 실패: ${message}${causeText === null ? '' : ` — cause: ${causeText}`}`,
        error instanceof Error ? error.stack : undefined,
      );

      await this.repository.finish({
        id,
        status: AgentRunStatus.FAILED,
        // 원인 유형(errorCode)을 message 와 함께 남긴다. 문구만 남기면 소비자가 "초안 내용 탓"
        // 과 "모델 쿼터·타임아웃" 을 가리려고 메시지 패턴을 들고 판정하게 되고, 생산자가 문구를
        // 바꾸는 순간 조용히 오분류된다. 모든 도메인 예외는 DomainException 의 abstract
        // errorCode 를 구현하므로 여기서 한 번 꺼내면 에이전트별 분기 없이 전부 남는다.
        // 기존 소비자는 output.error 만 읽으니 키 추가는 하위호환이다.
        output: {
          error: message,
          ...(error instanceof DomainException
            ? { errorCode: error.errorCode }
            : {}),
          ...(causeText === null ? {} : { cause: causeText }),
          // 실패가 "이 워커에 안 맞는 입력" 때문인지 "워커·환경" 때문인지의 갈래.
          // errorCode 만으로는 24개 enum 을 전수로 훑어야 가려지고, 그 판정표는 코드가
          // 늘 때마다 낡는다. 던지는 자리가 이미 고른 DomainStatus 에서 파생한다.
          failureKind: classifyFailure(error),
        },
        // FAILED 시에도 가능한 만큼 duration 기록 — quota 분석 시 실패 비율도 함께 보임.
        // cliProvider 는 run 콜백이 throw 한 경우 모를 수 있어 옵션 (그 경우 'unknown' 으로 집계됨).
        durationMs: Date.now() - startMs,
      });

      // 콘솔 관제 — 실패 종료 알림(run.finished(FAILED) + FAILED).
      // 실패는 유휴(WAITING)와 구분되도록 전용 FAILED 상태로 발행한다.
      this.consoleEvents?.publish({
        type: 'run.finished',
        run: this.buildConsoleRun(
          id,
          agentType,
          AgentRunStatus.FAILED,
          startedAt,
          new Date(),
          lineage,
        ),
      });
      this.consoleEvents?.publish({
        type: 'state.changed',
        agentType,
        state: ConsoleAgentState.FAILED,
        bubble: bubbleForState(ConsoleAgentState.FAILED),
      });

      throw error;
    } finally {
      this.activeRuns.delete(id);
    }
  }

  // 원장 밖에서 만든 답을 이미 끝난 run 에 남긴다 — 담당을 못 고른 회차(ROUTER)의 대화 답변.
  // 기록 실패는 경고만 남긴다(답은 이미 사용자에게 나갔다).
  async attachModelResponse(input: {
    agentRunId: number;
    agentType: AgentType;
    modelResponse: string;
  }): Promise<void> {
    await this.recordModelResponse(
      input.agentRunId,
      input.agentType,
      input.modelResponse,
    );
  }

  private async recordModelResponse(
    id: number,
    agentType: AgentType,
    modelResponse: string,
  ): Promise<void> {
    if (!this.repository.recordModelResponse) {
      return;
    }
    try {
      await this.repository.recordModelResponse({
        id,
        modelResponse: toLedgerModelResponse(modelResponse),
      });
    } catch (error: unknown) {
      this.logger.warn(
        `AgentRun #${id} (${agentType}) 모델 응답 원문 기록 실패 — 실행은 계속한다: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  // SUCCEEDED run 의 output 을 텍스트화해 episodic memory 에 비동기 적재. 미주입 시 noop.
  private recordEpisode(
    agentRunId: number,
    agentType: AgentType,
    output: unknown,
  ): void {
    if (!this.episodicMemory) {
      return;
    }
    if (EPISODIC_EXCLUDED_AGENT_TYPES.has(agentType)) {
      return;
    }
    if (hasNoGateDecisions(agentType, output)) {
      return;
    }
    const content =
      typeof output === 'string' ? output : JSON.stringify(output ?? {});
    void this.episodicMemory
      .record({
        kind: 'agent_run',
        agentRunId,
        agentType,
        content,
        occurredAt: new Date(),
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `Episodic 적재 비동기 실패 (swallow): ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  }

  // V3 비전 봇 쪼개기 step 8 — Router 의 handoff chain 안에서 child run 에 parent.id 기록.
  // (plan: docs/superpowers/plans/2026-05-07-agent-communication-topology.md §4.4)
  // manager 가 dispatcher.dispatch 호출 직후 (child outcome 받은 시점) 에 호출.
  // FAILED row 에도 안전 — id 만 매칭되면 update.
  async setParentId({
    id,
    parentId,
  }: {
    id: number;
    parentId: number;
  }): Promise<void> {
    await this.repository.updateParentId({ id, parentId });
  }

  // 가장 최근 SUCCEEDED AgentRun 1건 조회. slackUserId 옵셔널 — 명시 시 inputSnapshot.slackUserId 매칭.
  async findLatestSucceededRun({
    agentType,
    slackUserId,
  }: {
    agentType: AgentType;
    slackUserId?: string;
  }): Promise<SucceededAgentRunSnapshot | null> {
    return this.repository.findLatestSucceededRun({ agentType, slackUserId });
  }

  // V3-1: 최근 N일간의 성공한 실행 기록 다수 조회.
  async findRecentSucceededRuns(input: {
    agentType: AgentType;
    slackUserId?: string;
    /** `inputSnapshot` 의 한 경로로 조회 단계에서 거른다 — take 가 필터보다 먼저 걸리는 것을 막는다. */
    inputSnapshotEquals?: InputSnapshotEquals;
    triggerType?: TriggerType;
    sinceDays: number;
    limit: number;
  }): Promise<SucceededAgentRunSnapshot[]> {
    return this.repository.findRecentSucceededRuns(input);
  }

  // 최근 N일간 예외로 끝난 실행 기록. 실패한 회차가 무엇을 입력으로 돌았는지 알아야
  // 같은 입력을 다음 회차에서 피할 수 있다.
  async findRecentFailedRuns(input: {
    agentType: AgentType;
    sinceDays: number;
    limit: number;
  }): Promise<FailedAgentRunSnapshot[]> {
    return this.repository.findRecentFailedRuns(input);
  }

  // 최근 sinceDays~untilDays 윈도우 agentType 별 실행 통계 — Run Retro 회고용.
  async aggregateRunStats(input: {
    sinceDays: number;
    untilDays?: number;
  }): Promise<AgentRunStatRow[]> {
    return await this.repository.aggregateRunStats(input);
  }

  async sweepZombies(input: { olderThanMinutes: number }): Promise<number> {
    // 정리 대상(좀비)을 먼저 식별해 콘솔 이벤트를 낸다 — SSE 로만 갱신되는 라이브 콘솔은
    // snapshot 을 재조회하지 않으므로(부팅 1회 후 SSE), 스윕이 좀비를 FAILED 로 바꿀 때
    // run.finished(FAILED)/state.changed(FAILED) 를 발행해야 "일하는 중" 오표시가 즉시 지워진다.
    // (ConsoleReadService 의 조회 시점 필터는 부팅/재오픈/디버그 경로만 커버한다.)
    // 식별↔정리 사이 극소 race(막 끝난 런 포함 가능)는 해당 런 자체의 finished 이벤트가 곧
    // 덮으므로 무시한다.
    const cutoffMs = Date.now() - input.olderThanMinutes * 60 * 1000;
    const active = await this.repository.findActiveRuns();
    const zombies = active.filter((run) => run.startedAt.getTime() < cutoffMs);

    const count = await this.repository.sweepZombies(input);

    const finishedAt = new Date();
    for (const zombie of zombies) {
      this.consoleEvents?.publish({
        type: 'run.finished',
        run: this.buildConsoleRun(
          zombie.id,
          zombie.agentType as AgentType,
          AgentRunStatus.FAILED,
          zombie.startedAt,
          finishedAt,
        ),
      });
      this.consoleEvents?.publish({
        type: 'state.changed',
        agentType: zombie.agentType,
        state: ConsoleAgentState.FAILED,
        bubble: bubbleForState(ConsoleAgentState.FAILED),
      });
    }
    return count;
  }

  // 콘솔 관제 — 현재 진행 중(IN_PROGRESS) 런 전체. deriveAgentState 의 hasActiveRun 입력 조립용.
  async findActiveRuns(): Promise<ActiveRunSnapshot[]> {
    return await this.repository.findActiveRuns();
  }

  // PR 리뷰 루프 — PR 당 리뷰 1회(쿨다운 재시도) 판정 근거. status 기반 재시도 판정은
  // usecase 몫이라 여기서는 repository 위임(최신 1건 사실 조회)만 한다.
  async findLatestSweepReview(
    input: FindLatestSweepReviewQuery,
  ): Promise<LatestSweepReview | null> {
    return await this.repository.findLatestSweepReview(input);
  }

  // PR 리뷰 루프 — 짧은 쿨다운 재시도의 24시간 예산 판정 근거. usecase 가 필요할 때만
  // 조회하도록 여기서는 repository 위임(실패/고착 시도 수 조회)만 한다.
  async countUnsuccessfulSweepReviews(
    input: CountUnsuccessfulSweepReviewsQuery,
  ): Promise<number> {
    return await this.repository.countUnsuccessfulSweepReviews(input);
  }

  // 콘솔 관제 — 재접속 스냅샷 복원용. agentType별 최신 종료 런의 결과(성공/실패).
  async findRecentlyFinishedRuns(input: {
    withinMinutes: number;
    since?: Date;
  }): Promise<RecentlyFinishedRun[]> {
    return await this.repository.findRecentlyFinishedRuns(input);
  }

  // 마스코트 대화 — 끝난 일의 개별 기록을 시각 순으로 읽는다.
  async findFinishedRunsSince(input: {
    since: Date;
    limit: number;
  }): Promise<FinishedRunDigest[]> {
    return await this.repository.findFinishedRunsSince(input);
  }

  // 대화 응답 — 직전 작업의 실제 상태. 대화 기억에 실행 id 가 남은 worker 용.
  async findRunStatus(id: number): Promise<WorkRunStatus | null> {
    return await this.repository.findRunStatus(id);
  }

  // 대화 응답 — 실행 id 를 대화에 못 남기는 비동기 worker(BLOG)용. 대화 한정·시각 경계는
  // repository 가 건다.
  async findLatestConversationRun(input: {
    agentType: string;
    conversationKey: string;
    startedSince: Date;
  }): Promise<WorkRunStatus | null> {
    return await this.repository.findLatestConversationRun(input);
  }

  // 비서실 브리핑 — cutoff 이내 실패 런 전건 + 이유. 반복 실패 판정에 건수가 필요해
  // agentType 별 최신 1건만 주는 findRecentlyFinishedRuns 로는 대체할 수 없다.
  async findFailedRunsSince(input: {
    withinMinutes: number;
    slackUserId?: string;
  }): Promise<FailedRunDetail[]> {
    return await this.repository.findFailedRunsSince(input);
  }

  // 비서실 브리핑 — agentType 별 성공 건수. aggregateRunStats 의 total 은 진행 중인 런까지
  // 포함하므로 "완료" 를 세는 데 쓸 수 없다.
  async aggregateSucceededCounts(input: {
    sinceDays: number;
  }): Promise<AgentSucceededCountRow[]> {
    return await this.repository.aggregateSucceededCounts(input);
  }

  // 콘솔 오피스 서류 더미 — "오늘 자정 이후" 처럼 절대 시각으로 창을 자를 때 쓴다.
  // 롤링 창(sinceDays)으로는 하루가 바뀌어도 어제 새벽 실행이 계속 남아 책상이 안 비워진다.
  async countSucceededSince(input: {
    since: Date;
    until?: Date;
  }): Promise<AgentSucceededCountRow[]> {
    return await this.repository.countSucceededSince(input);
  }

  // 대표 브리핑 퇴근 정산 — 특정 시각 이후 실패로 끝난 런 총수.
  async countFailedSince(input: { since: Date }): Promise<number> {
    return await this.repository.countFailedSince(input);
  }

  async aggregateContractScores(input: {
    sinceDays: number;
    untilDays?: number;
  }): Promise<AgentContractScoreRow[]> {
    return await this.repository.aggregateContractScores(input);
  }

  async aggregateRetryCounts(input: {
    sinceDays: number;
  }): Promise<AgentRetryCountRow[]> {
    return await this.repository.aggregateRetryCounts(input);
  }

  async aggregateSweptCounts(input: {
    sinceDays: number;
  }): Promise<AgentSweptCountRow[]> {
    return await this.repository.aggregateSweptCounts(input);
  }

  // PM-3': 유사 plan 조회. episodic 주입 시 의미검색(임베딩) → agent_run 재조회로 SimilarPlanRow 복원,
  // 미주입 시 기존 FTS('simple') fallback. 한국어는 FTS 매칭이 약해 episodic 경로가 우선.
  async findSimilarPlans(input: {
    query: string;
    agentType: AgentType;
    limit: number;
    excludeRunId?: number;
  }): Promise<SimilarPlanRow[]> {
    if (!this.episodicMemory) {
      return await this.repository.findSimilarPlans({
        ...input,
        agentType: input.agentType as string,
      });
    }

    const hits = await this.episodicMemory.searchRelevant({
      query: input.query,
      kind: 'agent_run',
      agentType: input.agentType as string,
      limit: input.limit,
    });
    const ids = hits
      .map((hit) => hit.agentRunId)
      .filter((id): id is number => id != null && id !== input.excludeRunId);
    if (ids.length === 0) {
      return [];
    }
    const outputs = await this.repository.findSucceededOutputsByIds({
      ids,
      agentType: input.agentType as string,
    });
    const scoreById = new Map(hits.map((hit) => [hit.agentRunId, hit.score]));
    const outputById = new Map(outputs.map((row) => [row.id, row]));
    // episodic score(관련도) 순서 유지하며 재조회로 살아남은 것만 SimilarPlanRow 로 복원.
    return ids
      .map((id) => {
        const found = outputById.get(id);
        if (!found) {
          return null;
        }
        return {
          id: found.id,
          output: found.output,
          endedAt: found.endedAt,
          rank: scoreById.get(id) ?? 0,
        };
      })
      .filter((row): row is SimilarPlanRow => row !== null);
  }

  // V3 phase loop chain audit walk — rootRunId 로부터 parentId chain 의 children 모두 회복.
  // 보안: rootRunId/maxDepth 가 NaN/Infinity 면 빈 배열로 short-circuit (recursive CTE 보호).
  // maxDepth 는 [1, DEFAULT_CHAIN_MAX_DEPTH] 로 clamp — 외부 입력이 비정상적으로 큰 값을 넣어
  // DB recursive 깊이 폭발시키는 DoS 방지 (security-reviewer MEDIUM).
  // Run Retro chain 관측 — 최근 window 의 chain 뿌리 id 목록. 판정/집계는 호출자가 한다.
  async findChainRootsInWindow(input: {
    sinceDays: number;
    limit: number;
  }): Promise<number[]> {
    return await this.repository.findChainRootsInWindow(input);
  }

  async findChainFromRoot(
    rootRunId: number,
    maxDepth = DEFAULT_CHAIN_MAX_DEPTH,
  ): Promise<AgentRunChainNode[]> {
    if (!Number.isFinite(rootRunId) || !Number.isFinite(maxDepth)) {
      return [];
    }
    const clampedDepth = Math.min(
      Math.max(1, Math.trunc(maxDepth)),
      DEFAULT_CHAIN_MAX_DEPTH,
    );
    return this.repository.findChainFromRoot({
      rootRunId,
      maxDepth: clampedDepth,
    });
  }
}

// 원장 상한 — 파싱 실패 경로의 cause 는 `buildJsonParseCauseMessage` 가 raw 응답 앞 300자로
// 이미 자르지만, cause 는 그 경로만 쓰는 필드가 아니다(모델 호출 실패·외부 API 오류도 담는다).
// 상한이 없으면 어느 한 경로가 긴 본문을 실어 보내는 순간 원장 행이 통째로 부풀고, 그 사실은
// 조회할 때까지 드러나지 않는다.
const CAUSE_LEDGER_LIMIT = 1_000;
// 모델 응답 원문 상한. 정상 추천 응답은 수 KB 다 — 모델 출력은 신뢰 경계 밖이라 폭주 응답이
// 원장을 키우지 않게 자르고, 잘린 사실은 꼬리 표식으로 남긴다(비교 측정이 잘린 원문을 원래 답으로
// 오인하지 않게).
const MODEL_RESPONSE_LEDGER_LIMIT = 50_000;
// 폴백 양쪽 사유를 한 줄로 합칠 때 한쪽이 쓸 수 있는 길이. 라벨("primary: " 등)을 더해도
// CAUSE_LEDGER_LIMIT 안에 들어오게 절반보다 조금 작게 잡는다.
const CAUSE_SIDE_LIMIT = 480;

const isMergeableSnapshot = (
  inputSnapshot: unknown,
): inputSnapshot is Record<string, unknown> =>
  typeof inputSnapshot === 'object' &&
  inputSnapshot !== null &&
  !Array.isArray(inputSnapshot);

/**
 * 워커의 inputSnapshot 위에 라우팅 근거를 얹는다.
 *
 * 스냅샷이 객체가 아니면(배열·스칼라 — 포트 계약이 `unknown` 이라 정당한 값이다) **원본을
 * 그대로 돌려준다.** 객체로 갈아끼우면 보조 메타데이터를 붙이려다 워커의 실제 입력을 지우게
 * 된다 — 기록이 빠지는 것보다 나쁘다 (이대리 자동 리뷰 #629 CORRECTNESS 의 판단을 그대로 승계).
 *
 * 원문은 사용자 입력이라 토큰·키가 섞일 수 있어 toLedgerRoutedText 로 마스킹하고, 원장이 대화 로그로
 * 부풀지 않도록 길이를 자른다.
 */
const withRoutingContext = (
  inputSnapshot: unknown,
  routing: RoutingContext | undefined,
): unknown => {
  if (routing === undefined || !isMergeableSnapshot(inputSnapshot)) {
    return inputSnapshot;
  }
  return {
    ...inputSnapshot,
    routedText: toLedgerRoutedText(routing.text),
    routedTo: routing.routedTo,
    routedVia: routing.routedVia,
    ...(routing.confidence !== undefined
      ? { routedConfidence: routing.confidence }
      : {}),
    ...(routing.memoryHint !== undefined
      ? { routedMemoryHint: routing.memoryHint }
      : {}),
  };
};

// DomainException 계열은 파싱 실패의 raw 응답 앞부분을 cause 에만 담는다. 문자열을 돌려주는
// 이유는 소비처가 둘이기 때문이다 — 로그 문장(접미사로 붙는다)과 원장 output.cause.
// tsconfig target 이 ES2022 미만이라 Error.cause 는 타입에 없다.
const describeCause = (cause: unknown): string | null => {
  if (cause instanceof Error) {
    return cause.message;
  }
  if (typeof cause === 'string') {
    return cause;
  }
  // 모델 라우터의 폴백 양쪽 실패는 `{ primaryError, lastError }` 일반 객체로 온다
  // (model-router.usecase.ts wrapCompletionFailed). 생산자 형태를 바꾸지 않는 이유는 쿼터 탐지
  // 3곳(extract-codex-quota 등)이 이 키를 순회하기 때문이다 — 원장 쪽에서 풀어 적는다.
  if (typeof cause === 'object' && cause !== null && 'lastError' in cause) {
    const { primaryError, lastError } = cause as {
      primaryError?: unknown;
      lastError?: unknown;
    };
    const primary = describeCause(primaryError);
    const fallback = describeCause(lastError);
    if (primary === null) {
      return fallback;
    }
    // 양쪽을 각각 자른 뒤 합친다. 합친 뒤에 자르면 primary 가 길 때 fallback 사유가 통째로
    // 잘려 나가, 폴백 양쪽 사유를 남긴다는 목적이 그 회차에서 깨진다.
    return `primary: ${primary.slice(0, CAUSE_SIDE_LIMIT)} / fallback: ${(
      fallback ?? '(사유 없음)'
    ).slice(0, CAUSE_SIDE_LIMIT)}`;
  }
  return null;
};

// CLI 비정상 종료의 cause 는 stderr 끝부분이라 프롬프트 본문(diff·PR 본문)이 섞여 온다 — 원장과
// 로그 양쪽에 남으므로 모델 응답과 같은 마스킹을 건다. 상한은 마스킹된 길이 기준이다.
const extractCauseMessage = (error: unknown): string | null => {
  const cause = (error as { cause?: unknown } | null | undefined)?.cause;
  const described = describeCause(cause);
  return described === null
    ? null
    : redactPii(described).slice(0, CAUSE_LEDGER_LIMIT);
};

// 원장에 남길 모델 응답. 마스킹을 먼저 해야 상한이 마스킹된 길이 기준으로 걸린다.
export const toLedgerModelResponse = (modelResponse: string): string => {
  const redacted = redactPii(modelResponse);
  if (redacted.length <= MODEL_RESPONSE_LEDGER_LIMIT) {
    return redacted;
  }
  return `${redacted.slice(0, MODEL_RESPONSE_LEDGER_LIMIT)}…[truncated ${
    redacted.length - MODEL_RESPONSE_LEDGER_LIMIT
  } chars]`;
};
