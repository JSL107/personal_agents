import { Inject, Injectable, Logger } from '@nestjs/common';
import { firstValueFrom, from, timeout } from 'rxjs';

import {
  AGENT_CONTRACTS,
  DEPARTMENT_LABEL,
} from '../../agent-registry/agent-contract';
import { AGENT_REGISTRY } from '../../agent-registry/agent-registry';
import { AgentRunService } from '../../agent-run/application/agent-run.service';
import { STALE_RUN_THRESHOLD_MINUTES } from '../../agent-run/domain/agent-run.type';
import {
  ActiveRunSnapshot,
  AgentSucceededCountRow,
  RecentlyFinishedRun,
} from '../../agent-run/domain/port/agent-run.repository.port';
import { getKstDayStartAsUtc } from '../../common/util/kst-date.util';
import { LocalSessionService } from '../../local-sessions/application/local-session.service';
import {
  MEMORY_VACUUM_PORT,
  MemoryVacuumPort,
} from '../../memory-vacuum/domain/port/memory-vacuum.port';
import { AgentType } from '../../model-router/domain/model-router.type';
import { ApplyPreviewUsecase } from '../../preview-gate/application/apply-preview.usecase';
import { FindAllOpenPreviewsUsecase } from '../../preview-gate/application/find-all-open-previews.usecase';
import { AGENT_DISPATCHER_PORT } from '../../router/domain/port/agent-dispatcher.port';
import {
  ConsoleAgent,
  ConsoleAgentState,
  ConsoleApproval,
  ConsoleEvent,
  ConsoleHousekeeping,
  ConsoleRun,
  ConsoleSnapshot,
} from '../domain/console.type';
import { bubbleForActiveRun } from './agent-activity-bubble';
import { toConsoleApproval, toConsoleSession } from './console-mappers';
import { bubbleForState, deriveAgentState } from './derive-agent-state';

// 재접속 스냅샷 복원 시 "최근 종료 결과"(완료/실패)로 되살릴 시간 창(분).
// SSE 라이브는 이 창과 무관하게 즉시 반영된다.
//
// 이 창은 재접속·재시작으로 방금 끝난 일이 "대기중" 으로 되살아나는 것을 막는 용도라 짧아야
// 한다. 6시간이었을 때는 하루 한 번 도는 에이전트의 그 한 번이 반나절을 완료로 칠하고,
// 5분 주기로 도는 리뷰 스윕은 창이 끊길 틈이 없어 사실상 상시 완료로 보였다.
const FINISHED_SNAPSHOT_WINDOW_MINUTES = 60;

// state.changed 집계 조회의 상한. SSE 는 이 집계를 순서대로 기다리므로, 조회가 멈추면
// 집계와 무관한 이벤트(명령 응답·승인 실패)까지 함께 묶인다. 넘기면 원래 이벤트를 보낸다.
const STATE_AGGREGATE_TIMEOUT_MS = 2_000;

// 상태 파생 입력 — 스냅샷과 `state.changed` 집계가 같은 값으로 상태를 계산하도록 묶는다.
interface AgentStateInputs {
  readonly freshActiveRuns: readonly ActiveRunSnapshot[];
  readonly latestActiveRunByAgentType: ReadonlyMap<string, ActiveRunSnapshot>;
  readonly approvals: ConsoleApproval[];
  readonly openApprovalAgentTypes: ReadonlySet<string>;
  readonly latestFinishedByAgentType: ReadonlyMap<string, RecentlyFinishedRun>;
}

interface AgentStateQuery {
  readonly agentType: string;
  readonly inputs: AgentStateInputs;
}

interface AgentStateView {
  readonly state: ConsoleAgentState;
  readonly bubble: string;
  readonly latestFinished: RecentlyFinishedRun | null;
}

// 콘솔 관제 스냅샷 조립 — agent-registry(문서 메타) + 활성 런 + 열린 승인을 화면 뷰 타입으로 가공.
// 읽기 전용. 도메인 표현(number id, Date)을 여기서만 뷰 표현(string id, ISO 문자열)으로 변환한다.
@Injectable()
export class ConsoleReadService {
  private readonly logger = new Logger(ConsoleReadService.name);
  /** 사용자가 카드에서 직접 업무를 맡길 수 있는 담당자 — RouterModule 등록분. */
  private readonly dispatchableAgentTypes: ReadonlySet<string>;

  constructor(
    private readonly agentRunService: AgentRunService,
    private readonly findAllOpenPreviews: FindAllOpenPreviewsUsecase,
    // 반영이 돌고 있는 카드를 목록에서 빼기 위해서만 쓴다(`isApplying`). 조회 전용이다.
    private readonly applyPreview: ApplyPreviewUsecase,
    private readonly localSessions: LocalSessionService,
    @Inject(MEMORY_VACUUM_PORT)
    private readonly memoryVacuum: MemoryVacuumPort,
    @Inject(AGENT_DISPATCHER_PORT)
    dispatchers: readonly { agentType: AgentType }[],
  ) {
    // 라우터가 같은 토큰에서 이미 겪은 회귀(commit cbef813) — NestJS multi-provider 가
    // module 경계를 넘으면 배열이 아니라 단일 객체로 주입될 수 있다. 그때 `.some` 은
    // TypeError 를 던지고, 그 자리가 `getSnapshot()` 안이라 **관제 화면이 통째로 빈다.**
    // 조용히 빈 집합으로 물러서면 28명 전원이 "자동 업무 전용" 으로 보여 더 나쁘다
    // (없는 것이 정상처럼 읽힌다) — 부팅에서 끊는다.
    if (!Array.isArray(dispatchers)) {
      throw new Error(
        `AGENT_DISPATCHER_PORT 가 array 가 아닙니다 (typeof=${typeof dispatchers}). RouterModule 의 exports 와 ConsoleModule 의 imports 를 확인하세요.`,
      );
    }
    this.dispatchableAgentTypes = new Set(
      dispatchers.map((dispatcher) => dispatcher.agentType),
    );
  }

  async getSnapshot(): Promise<ConsoleSnapshot> {
    const now = new Date();
    const [inputs, succeededToday] = await Promise.all([
      this.readAgentStateInputs(now),
      this.countDoneToday(),
    ]);
    // 오늘 성공 건수. 집계에 없는 agentType 은 오늘 한 건도 못 끝냈다는 뜻이라 0 이다.
    const succeededTodayByAgentType = new Map(
      succeededToday.map((row) => [row.agentType, row.succeeded] as const),
    );
    const { freshActiveRuns, approvals } = inputs;

    const agents: ConsoleAgent[] = AGENT_REGISTRY.map((entry) => {
      const { state, bubble, latestFinished } = this.agentStateOf({
        agentType: entry.agentType,
        inputs,
      });
      const contract = AGENT_CONTRACTS[entry.agentType];
      return {
        agentType: entry.agentType,
        displayName: entry.displayName,
        nickname: entry.nickname,
        canDispatch: this.dispatchableAgentTypes.has(entry.agentType),
        slashCommands: entry.slashCommands,
        description: entry.description,
        state,
        bubble,
        department: contract.department,
        departmentLabel: DEPARTMENT_LABEL[contract.department],
        job: contract.job,
        lastFinishedRunId:
          latestFinished === null ? null : String(latestFinished.runId),
        doneToday: succeededTodayByAgentType.get(entry.agentType) ?? 0,
      };
    });

    const runs: ConsoleRun[] = freshActiveRuns.map((run) => ({
      id: String(run.id),
      agentType: run.agentType,
      status: run.status,
      parentId: run.parentId === null ? null : String(run.parentId),
      participants: [],
      startedAt: run.startedAt.toISOString(),
      finishedAt: run.endedAt === null ? null : run.endedAt.toISOString(),
    }));

    const sessions = this.localSessions.list().map(toConsoleSession);

    return {
      agents,
      runs,
      approvals,
      sessions,
      serverTime: now.toISOString(),
      housekeeping: await this.readHousekeeping(),
    };
  }

  /**
   * `state.changed` 이벤트의 상태를 스냅샷과 같은 집계로 바꿔 낸다.
   *
   * 발행자(`AgentRunService`)는 런 한 건의 결과만 안다 — 같은 담당자의 다른 런이 아직
   * 돌거나 승인 카드가 열려 있어도 "완료" 를 보낸다. 화면 상태는 그 사람 전체의 집계라
   * 이벤트와 30초 스냅샷이 갈렸다. 스트림 길목에서 한 번 다시 계산하면 둘이 같은 함수를
   * 지나므로 갈릴 수 없다. 집계 상태가 이벤트와 같으면 발행자가 실은 문구를 그대로 둔다.
   *
   * 조회가 실패하거나 `STATE_AGGREGATE_TIMEOUT_MS` 를 넘기면 원래 이벤트를 보낸다 — 앱의
   * 런·승인 가드와 다음 스냅샷이 정정한다.
   */
  async aggregateStateEvent(event: ConsoleEvent): Promise<ConsoleEvent> {
    if (event.type !== 'state.changed') {
      return event;
    }
    try {
      const inputs = await this.readAgentStateInputsWithin(
        STATE_AGGREGATE_TIMEOUT_MS,
      );
      const { state, bubble } = this.agentStateOf({
        agentType: event.agentType,
        inputs,
      });
      if (state === event.state) {
        return event;
      }
      return { ...event, state, bubble };
    } catch (error) {
      this.logger.warn(
        `state.changed 집계 실패 — 원래 이벤트를 보낸다 (${event.agentType}): ${String(error)}`,
      );
      return event;
    }
  }

  // rxjs `timeout` 은 조회가 먼저 끝나면 타이머를 스스로 정리한다.
  private readAgentStateInputsWithin(
    timeoutMs: number,
  ): Promise<AgentStateInputs> {
    const inputs$ = from(this.readAgentStateInputs(new Date())).pipe(
      timeout(timeoutMs),
    );
    return firstValueFrom(inputs$);
  }

  // 상태 파생에 필요한 조회를 한 번에 모은다. 스냅샷과 이벤트 집계가 이 함수를 같이 쓴다.
  private async readAgentStateInputs(now: Date): Promise<AgentStateInputs> {
    const [activeRuns, openPreviews, recentlyFinished] = await Promise.all([
      this.agentRunService.findActiveRuns(),
      this.findAllOpenPreviews.execute({ now }),
      this.agentRunService.findRecentlyFinishedRuns({
        withinMinutes: FINISHED_SNAPSHOT_WINDOW_MINUTES,
      }),
    ]);

    // run-sweeper(주 1회)가 정리하기 전이라도, 좀비 임계를 넘긴 IN_PROGRESS 는 활성에서 제외한다.
    // (앱 크래시로 고착된 런이 스윕 주기까지 최대 6일 "일하는 중" 으로 오표시되던 것을 즉시 교정.)
    const staleCutoffMs = now.getTime() - STALE_RUN_THRESHOLD_MINUTES * 60_000;
    const freshActiveRuns = activeRuns.filter(
      (run) => run.startedAt.getTime() >= staleCutoffMs,
    );

    const latestActiveRunByAgentType = new Map<string, ActiveRunSnapshot>();
    for (const run of freshActiveRuns) {
      const latestRun = latestActiveRunByAgentType.get(run.agentType);
      if (latestRun === undefined || run.startedAt > latestRun.startedAt) {
        latestActiveRunByAgentType.set(run.agentType, run);
      }
    }

    // kind→agentType 매핑으로 승인 카드를 담당 에이전트에 연결한다(Phase 4 보완).
    //
    // **반영이 돌고 있는 카드는 뺀다.** 이 목록이 뜻하는 바는 "지금 누를 수 있는 승인" 인데,
    // 이미 눌려 실행 중인 것은 누를 수 없다(다시 누르면 ALREADY_APPLYING 으로 막힌다).
    // DB 만으로는 그 구분이 안 된다 — status 는 applier 가 끝날 때까지 PENDING 이고 그
    // 구간이 실측 30분을 넘는다. 걸러내지 않으면 30초 스냅샷 재동기화가 이미 누른 카드를
    // 되돌려 놓고, 사용자는 그것을 "안 눌렸다" 로 읽어 다시 누른다.
    // 실패해서 PENDING 으로 남으면 락이 풀리므로 다음 스냅샷에 자연히 돌아온다(= 재시도 가능).
    const approvals: ConsoleApproval[] = openPreviews
      .filter((preview) => !this.applyPreview.isApplying(preview.id))
      .map(toConsoleApproval);
    // approval.agentType 이 kind→agentType 매핑으로 채워져 AWAITING_APPROVAL 파생에 사용된다.
    const openApprovalAgentTypes = new Set(
      approvals
        .map((approval) => approval.agentType)
        .filter((agentType): agentType is string => agentType !== null),
    );
    // agentType → 최신 종료 결과. 예전에는 실패 여부만 Set 으로 들고 있어 성공을 표현할
    // 방법이 없었고, 그래서 이 경로는 COMPLETED 를 한 번도 만들지 못했다(deriveAgentState 의
    // 완료 분기가 도달 불가였다). 결과적으로 앱을 껐다 켜면 방금 완료한 에이전트가
    // "대기중" 으로 되살아나고 요약의 완료 수가 늘 0 이었다 — SSE 로는 완료가 오는데
    // 스냅샷으로 덮이면 사라지던 불일치.
    const latestFinishedByAgentType = new Map(
      recentlyFinished.map((run) => [run.agentType, run] as const),
    );

    return {
      freshActiveRuns,
      latestActiveRunByAgentType,
      approvals,
      openApprovalAgentTypes,
      latestFinishedByAgentType,
    };
  }

  private agentStateOf({ agentType, inputs }: AgentStateQuery): AgentStateView {
    const latestFinished =
      inputs.latestFinishedByAgentType.get(agentType) ?? null;
    const activeRun = inputs.latestActiveRunByAgentType.get(agentType);
    const state = deriveAgentState({
      hasOpenApproval: inputs.openApprovalAgentTypes.has(agentType),
      hasActiveRun: activeRun !== undefined,
      latestFinishedStatus: latestFinished?.status ?? null,
      isIntegrationBlocked: false,
      isQueuedWaiting: false,
    });
    // 진행 중이면 무슨 일을 하는지(`#495 리뷰 중`)를, 아니면 상태 문구를 싣는다.
    if (state === ConsoleAgentState.IN_PROGRESS && activeRun !== undefined) {
      return { state, bubble: bubbleForActiveRun(activeRun), latestFinished };
    }
    return { state, bubble: bubbleForState(state), latestFinished };
  }

  // 청소 실태는 화면의 장식이지 관제의 본체가 아니다. 위 Promise.all 에 끼우면 이 조회
  // 하나가 실패했을 때 스냅샷 전체가 죽는다(같은 사고가 있었다) — 그래서 밖에서 따로
  // 읽고, 실패하면 필드를 비운 채 나머지를 내보낸다.
  private async readHousekeeping(): Promise<ConsoleHousekeeping | undefined> {
    try {
      const state = await this.memoryVacuum.lastState();
      if (state === null) {
        return { ranAt: null, cleanedCount: 0, pendingProjects: 0 };
      }
      return {
        ranAt: state.ranAtIso,
        cleanedCount: state.cleanedCount,
        pendingProjects: state.pendingProjects,
      };
    } catch (error) {
      this.logger.warn(`청소 실태를 읽지 못했습니다: ${String(error)}`);
      return undefined;
    }
  }

  // 오늘(KST 자정 이후) 성공으로 끝낸 실행을 agentType 별로 센다. 책상 위 서류 더미의 재료다.
  //
  // **KST 경계를 서버 timezone 과 무관하게 만든다.** setHours(0,0,0,0) 은 프로세스 로컬
  // timezone 기준이라, TZ 가 UTC 인 환경에서는 KST 00:00~08:59 에 끝난 실행이 오늘 집계에서
  // 빠지고 전날 것이 책상에 남는다. 같은 리포지토리의 다른 집계도 이 유틸을 쓴다.
  //
  // **실패해도 스냅샷을 죽이지 않는다.** Promise.all 은 하나가 reject 하면 전체가 reject 하는데,
  // 이 집계는 장식(서류 더미)을 위한 것이다. 그 쿼리 하나가 실패해서 진행 중인 런·승인 대기까지
  // 못 보게 되면 장식이 관제를 죽이는 셈이다. 앱이 doneToday 를 옵셔널로 받는 것과 같은 이유다.
  //
  // 빈 배열로 떨어질 때 반드시 로그를 남긴다 — 조용히 0장이 되면 "오늘 아무도 일을 안 했다" 와
  // 구별되지 않아 집계가 고장 난 것을 아무도 모른다.
  private async countDoneToday(): Promise<AgentSucceededCountRow[]> {
    try {
      return await this.agentRunService.countSucceededSince({
        since: getKstDayStartAsUtc(),
      });
    } catch (error) {
      this.logger.warn(
        `오늘 처리량 집계 실패 — 서류 더미 없이 스냅샷을 낸다: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return [];
    }
  }
}
