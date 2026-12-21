import { AgentType } from '../model-router/domain/model-router.type';

/**
 * 에이전트 직무 계약의 단일 소스(SoT).
 *
 * `agent-registry.ts` 가 "문서 메타데이터"(slash / usecase 경로 / 설명) 를 담는다면,
 * 이 파일은 **런타임 검증에 쓰이는 직무 계약**을 담는다 — 소속 부서, 하는 일,
 * 산출물이 반드시 가져야 할 필드, 근거 요구 여부.
 *
 * 두 가지 용도로 소비된다.
 *   1. `contract-inspector.ts` — 산출물이 계약을 지켰는지 결정론 검사 (LLM 미사용)
 *   2. `model-router` — 계약 요약을 프롬프트 머리말로 주입해 모델이 스스로 지키게 함
 *
 * 완전성 보장: `Record<AgentType, ...>` 타입이라 새 에이전트를 enum 에 추가하면
 * 계약 누락이 컴파일 타임에 걸린다 (`AGENT_TO_PROVIDER` 와 동일한 방식).
 *
 * 설계 근거: `docs/superpowers/specs/2026-07-31-idaeri-company-rules-design.md`
 */

/**
 * 부서 구획.
 *
 * 값은 콘솔(Swift) `Department` enum 의 rawValue 와 **일부러 동일하게** 맞췄다.
 * 지금은 Swift 가 자체 하드코딩 매핑(`Department.swift` 의 `department(for:)`)을 쓰지만,
 * 4단계에서 이 API 값을 소비하도록 전환할 때 `Department(rawValue:)` 파싱이 그대로 되게 한다.
 *
 * **배정 근거는 하는 일(`job`) 하나다. 인원 균형이나 화면 배치는 근거가 아니다.**
 *
 * 화면 사정으로 배정을 정하면 직무와 무관한 이동이 생긴다 — 오피스 화면이 있던 시절
 * "여섯 부서 모두에 최소 한 명" 을 강제하자 `CODE_REVIEWER` 가 직무와 상관없이 다른 부서로
 * 옮겨졌다(#479). 그래서 여섯 부서를 직무 축으로 나눴다. 기획은 할 일을 정하고, 품질은
 * 코드·이슈를 읽어 판정하고, 평가는 이미 한 일을 채점하고, 콘텐츠는 대표 명의로 나갈 글을
 * 만들고, 자산은 돈이 걸린 판단을 하고, 총무는 회사 자체를 돌본다.
 *
 * 그래서 워커가 늘거나 줄어도 남을 옮길 이유가 없다. 새 워커는 `job` 이 어느 정의에
 * 들어맞는지만 보고 배정한다. 인원이 0인 부서도 정상 상태다.
 */
export enum Department {
  /** 기획 — 할 일을 정의하고 계획을 검토한다. */
  PLANNING = 'planning',
  /** 품질 — 코드와 이슈를 읽고 판정한다. PR 리뷰가 이 부서의 본업이다. */
  QUALITY = 'quality',
  /** 평가 — 이미 한 일을 사후에 채점한다. 업무 회고·임팩트·총평. */
  EVALUATION = 'evaluation',
  /** 자산 — 투자·모의투자. 돈이 걸린 판단만 모은다. */
  TREASURY = 'treasury',
  /** 콘텐츠 — 대표 개인 명의로 나가는 글: 블로그·이력서·커리어. */
  CONTENT = 'content',
  /** 총무 — 회사 자체를 돌보는 일: 운영 감시·문서·설정·연차. */
  INTERNAL_OPS = 'internalOps',
}

/** 부서의 한글 표시명. 프롬프트 머리말·콘솔 라벨에 쓰인다(Swift `label` 과 동일). */
export const DEPARTMENT_LABEL: Record<Department, string> = {
  [Department.PLANNING]: '기획',
  [Department.QUALITY]: '품질',
  [Department.EVALUATION]: '평가',
  [Department.TREASURY]: '자산',
  [Department.CONTENT]: '콘텐츠',
  [Department.INTERNAL_OPS]: '총무',
};

// 산출물 형태 검사(pickBestMatch)가 읽는 부분. AgentContract 가 이를 확장한다.
export interface DeliverableShape {
  /**
   * 산출물 JSON 최상위에 반드시 있어야 할 키.
   *
   * 빈 배열이면 필드 검사를 건너뛴다 — 한 AgentType 이 여러 usecase 를 공유해
   * 산출물 형태가 갈리는 경우(VACATION / CAREER_MATE) 는 공통 필수 키가 성립하지 않는다.
   *
   * 값은 2026-07-31 `agent_run` 실측에서 **성공 실행 전건에 등장한 키**만 골랐다.
   * 추측으로 채우면 프롬프트 머리말이 실제 출력 스키마와 어긋나 모델을 혼란시킨다.
   */
  readonly deliverableFields: readonly string[];
  /**
   * 같은 AgentType 으로 기록하는 **다른 워커의 산출물 형태**.
   *
   * 한 이름을 성격이 다른 워커가 나눠 쓰면 최상위 키가 통째로 갈린다. 지금까지 그 경우는
   * `deliverableFields: []` 로 검사를 포기하는 것이 유일한 선택지였는데(VACATION /
   * CAREER_MATE), 그러면 어느 쪽도 검수되지 않는다. 형태를 나열하면 검사를 유지한 채
   * 양쪽을 모두 인정할 수 있다.
   *
   * 채점은 **가장 부합하는 형태 하나**로 한다 — 산출물만 보고는 어느 워커가 냈는지 알 수
   * 없으므로, 후보 중 충족 **비율**이 가장 높은 것을 그 실행의 계약으로 본다. 후보마다 필드
   * 수가 달라도 된다(개수로 비교하면 다 채운 짧은 형태가 부분만 채운 긴 형태에 진다).
   * 형태끼리 키가 겹치면 판별이 흐려지므로 서로 구별되는 키를 골라 적는다.
   *
   * 프롬프트 머리말에는 `deliverableFields` 만 들어간다. 머리말은 모델에게 "이 형태로
   * 내라" 고 지시하는 자리라 후보를 여럿 주면 형태가 흔들린다.
   */
  readonly deliverableVariants?: readonly (readonly string[])[];
}

export interface AgentContract extends DeliverableShape {
  /** 소속 부서. */
  readonly department: Department;
  /** "오늘 할 일" 한 줄. 프롬프트 머리말에 그대로 들어간다. */
  readonly job: string;
  /**
   * 근거(URL · PR 참조 · `파일:라인` · file/url 구조화 필드) 를 1개 이상 요구하는가.
   *
   * 실측으로 **이미 근거를 담고 있는 에이전트에만** 켠다 (PM 67/67, BLOG 4/4,
   * CODE_REVIEWER 5/6). 근거율이 낮은 곳까지 켜면 위반이 무더기로 쌓여
   * 정작 봐야 할 신호가 묻힌다.
   */
  readonly requireEvidence: boolean;
  /**
   * "주장" 을 담는 목록 필드. 여기 적힌 목록이 **전부 비면** 근거 요구를 면제한다.
   *
   * 지적 없이 승인한 리뷰(`findings: []`)처럼 근거를 붙일 대상 자체가 없는 산출물을
   * 위반으로 잡지 않기 위한 장치다.
   *
   * `deliverableFields` 중 배열인 것을 자동으로 쓰지 않고 따로 적는 이유: PM 은
   * `morning`·`afternoon` 이 빈 배열이어도 `topPriority` 라는 주장이 남는다. 배열만
   * 보고 면제하면 근거 없는 최우선 과제가 통과한다. 반대로 "비배열 필수 필드에 값이
   * 있으면 면제 안 함" 규칙을 쓰면 CODE_REVIEWER 의 `summary`(요약문은 늘 채워진다)가
   * 걸려 원래 잡으려던 오탐이 되살아난다. 어느 필드가 주장인지는 계약이 정한다.
   *
   * 미지정이면 면제하지 않는다 — 근거 요구가 그대로 걸린다.
   */
  readonly claimFields?: readonly string[];
  /** 이 에이전트 고유 금칙어. 회사 공통 금칙어(COMPANY_FORBIDDEN_PHRASES) 에 더해진다. */
  readonly forbidPhrases?: readonly string[];
  /**
   * 산출물 검사는 켜되 프롬프트 머리말 주입은 건너뛴다.
   *
   * **`deliverableFields` 는 두 가지 서로 다른 것에 쓰인다.** 검수기에서는
   * "`agent_run.output` 의 최상위 키" 지만, 프롬프트 머리말에서는 "모델이 낼 응답의 키"
   * 로 읽힌다(`buildContractPreamble` 이 "산출물에 반드시 포함할 것" 으로 적어 보낸다).
   * 두 스키마가 같은 에이전트에서는 문제가 없다 — PM·CODE_REVIEWER 처럼 모델 응답이
   * 그대로 output 이 되는 경우다.
   *
   * 문제는 **output 을 usecase 가 조립하는 에이전트**다. 모델은 도메인 응답을 내고
   * usecase 가 그것을 집계·가공해 다른 모양으로 저장한다. 이런 계약에 머리말을 넣으면
   * 모델에게 **존재하지 않는 스키마를 요구**하게 되고, 원래 기대했던 응답 형태가 깨져
   * 파서가 실패한다. 검사는 output 을 보므로 켜 두는 것이 맞고, 머리말만 꺼야 한다.
   *
   * 판정 기준: `AgentRunService.execute` 의 `run` 이 돌려주는 `result` 가 모델 응답
   * 그대로인가. 조립이면 이 플래그를 켠다.
   *
   * 설계문서 `2026-07-31-idaeri-company-rules-design.md` §5 가 "프롬프트 머리말이 기존
   * 출력 스키마와 충돌한다" 로 예고한 리스크의 구체형이다.
   */
  readonly skipPreamble?: boolean;
}

/**
 * 회사 공통 금칙어 — 모든 에이전트 산출물에 적용된다.
 *
 * 코드가 단일 소스다. `COMPANY_RULES.md` 는 이 상수를 링크로 가리키기만 한다
 * (문서와 코드 두 곳에 목록을 두면 반드시 어긋난다).
 *
 * 초기값은 대표가 아직 브랜드 문체 기준을 확정하지 않아 일반적인 AI 상투어로 채웠다.
 * 실제 산출물에서 걸러야 할 표현이 관측되면 여기에 추가한다.
 */
export const COMPANY_FORBIDDEN_PHRASES: readonly string[] = [
  '마법 같은',
  '놀라운 변화',
  '함께 알아볼까요',
  '해보시는 건 어떨까요',
];

/**
 * 계약 스텁 — 부서와 직무만 정하고 산출물 검사는 건너뛴다.
 *
 * 대상: 실행 이력이 없어 산출물 형태를 실측할 수 없는 에이전트, 그리고
 * `AgentRunService` 를 경유하지 않는 내부 유틸형. 이들이 실제로 돌기 시작하면
 * 그때 산출물을 실측해 `deliverableFields` 를 채운다.
 */
const stub = (department: Department, job: string): AgentContract => ({
  department,
  job,
  deliverableFields: [],
  requireEvidence: false,
});

/**
 * 「이 워커 다음에 누가 받나」는 여기에 없다 — 찾는다면 두 곳이다.
 *
 * 예전에는 계약에 `nextAgent` 칸이 있었다. 읽는 코드가 0개인 채로 값만 살아 있었고,
 * 그래서 실제 편성과 조용히 어긋나 있었다 — `PO_SHADOW`→`PO_EVAL` 과 `PM`→`CEO` 가
 * 빠진 사본이었다. 아무도 안 읽으니 아무도 안 고친 것이라 지웠다.
 *
 * 1. **순서를 굴리는 것은 `AUTOPILOT_PLAYBOOK` 의 `digestGroup` 선언 순서다.** 같은
 *    그룹은 배열 순서대로 순차 실행된다(`AutopilotOrchestrator`). 저녁 그룹의
 *    `work-reviewer` → `daily-eval` 이 그것이고, 역순이면 `PO_EVAL` 이 그날 worklog run 을
 *    못 봐 매일 `NO_SUB_AGENT_RUNS` 로 skip 된다(플레이북에 그 사고가 주석으로 남아 있다).
 * 2. **누가 누구를 재료로 쓰는지는 받는 쪽 usecase 가 직접 조회한다.**
 *    `generate-po-evaluation.usecase.ts` 가 셋(WORK_REVIEWER·PO_SHADOW·IMPACT_REPORTER),
 *    `generate-ceo-meta.usecase.ts` 가 PO_EVAL(필수)+PM(선택)을 가져간다. 조회하는
 *    코드가 정본이라 어긋날 수가 없다.
 *
 * 막혔을 때 선행을 거꾸로 당기는 것은 또 다른 표다 — `PRECONDITION_CHAIN_MAP`(콘솔 전용).
 */
export const AGENT_CONTRACTS: Record<AgentType, AgentContract> = {
  // ──────────────────────────────── 기획 ────────────────────────────────
  [AgentType.PM]: {
    department: Department.PLANNING,
    job: '오늘 할 일 목록과 우선순위를 정한다',
    deliverableFields: ['topPriority', 'morning', 'afternoon'],
    requireEvidence: true,
  },
  [AgentType.PO_SHADOW]: {
    department: Department.PLANNING,
    job: 'PO 관점에서 기획을 그림자 검토한다',
    // 2026-09-10 원장 실측: 30일 29건 · 최근 7일 7건, 전부 codex-cli. 최상위 키는
    // 두 세대다 — 현행(v2) 21건(마지막 2026-09-10)과 구버전 17건(마지막 2026-08-19
    // 이후 없음, 스키마 v2 도입 전 죽은 형태). 구버전은 죽었으므로 variant 없이
    // 현행 형태 단일 계약으로 둔다.
    //
    // `PoShadowReport` 8개 키 중 6개만 골랐다 — 나머지 둘을 뺀 이유:
    //   - schemaVersion: 리터럴 2 고정. `evaluateContract` 의 `isEmptyValue` 는
    //     문자열/null/undefined 만 "비어 있음"으로 본다. 숫자·불리언은 값과 무관하게
    //     항상 통과하므로, 넣어도 "키가 존재하는가" 이상을 검사하지 못하는 순수
    //     프로토콜 표식이다(PAPER_RECOMMEND 가 `agentRunId` 를 같은 이유로 뺀 전례).
    //   - purposeConflict: 프롬프트 규칙상("headline 이 이미 가리킨 사건이면 null")
    //     정상 실행에서도 흔히 null 이다. `isEmptyValue` 는 null 을 "비어 있음"으로
    //     판정하므로, 필수로 두면 정상 회차마다 missingField 오탐이 쌓인다.
    // quiet 은 같은 불리언(값과 무관하게 통과)이지만 "오늘 개입할 게 있었는가"라는
    // 실제 내용이라 남겼다
    // (BLOG 의 `published` 와 같은 성격). findings·factSummary·degradedSources 는
    // 빈 배열이어도 `isEmptyValue` 가 비어 있다고 보지 않아(주석 참조) quiet 회차에도
    // 안전하게 필수로 둘 수 있다.
    deliverableFields: [
      'quiet',
      'headline',
      'findings',
      'factSummary',
      'droppedFindingCount',
      'degradedSources',
    ],
    // 근거율을 실측하지 않았다 — findings[].factIds 가 사실표 id 를 인용하지만,
    // EVIDENCE_PATTERN(URL·#PR·파일:라인·구조화 file/url/prNumber/line) 어느 것과도
    // 안 맞는 형식이라 무근거로 오판정될 수 있다. 꺼 둔다.
    requireEvidence: false,
  },

  [AgentType.CODE_REVIEWER]: {
    department: Department.QUALITY,
    job: 'PR 을 리뷰하고 머지 가부를 판단한다',
    deliverableFields: ['summary', 'findings', 'approvalRecommendation'],
    requireEvidence: true,
    // 지적이 곧 주장이다. 둘 다 비면 승인 리뷰라 근거를 붙일 대상이 없다.
    claimFields: ['findings', 'mustFix'],
  },
  [AgentType.WORK_REVIEWER]: {
    department: Department.EVALUATION,
    job: '오늘 한 일을 업무 로그로 정리한다',
    deliverableFields: ['summary', 'oneLineAchievement', 'nextActions'],
    requireEvidence: false,
  },
  [AgentType.IMPACT_REPORTER]: {
    department: Department.EVALUATION,
    job: 'PR 이 만든 변화를 정량·정성으로 보고한다',
    deliverableFields: ['headline', 'quantitative', 'qualitative'],
    requireEvidence: false,
  },
  // `CODE_REVIEWER` 가 낸 지적의 채택 여부를 매기는 전속 채점기라 같은 방에 둔다 — 판정
  // 대상이 그 워커의 산출물이고, 학습 신호도 그쪽 리뷰 프롬프트로 되돌아간다.
  [AgentType.REVIEW_REPLY_JUDGE]: stub(
    Department.QUALITY,
    'PR 리뷰 지적에 달린 답변이 수용인지 판정한다',
  ),
  [AgentType.PO_EVAL]: {
    department: Department.EVALUATION,
    job: '기간 성과를 정성 평가하고 커리어 로그를 남긴다',
    deliverableFields: ['qualitative', 'careerLog'],
    requireEvidence: false,
  },

  // ──────────────────────────────── 경영 ────────────────────────────────
  [AgentType.CEO]: {
    department: Department.EVALUATION,
    job: '주간 실행을 메타 관점에서 총평한다',
    deliverableFields: [
      'finalSummary',
      'contextDriftReport',
      'docsQualityReport',
    ],
    requireEvidence: false,
  },

  // ──────────────────────────────── 성장 ────────────────────────────────
  [AgentType.BLOG]: {
    department: Department.CONTENT,
    job: '블로그 초안을 만들어 노션에 적재한다',
    deliverableFields: ['notionUrl', 'published'],
    requireEvidence: true,
  },
  [AgentType.BLOG_REVISION]: {
    // 대상이 블로그 글이고 산출물이 다음 글에 적용할 수정 규칙이라, 글을 만드는 방에 둔다.
    // 채점처럼 보이지만 채점 대상이 우리 워커의 일이 아니라 대표가 손본 글 자체다.
    department: Department.CONTENT,
    job: '블로그 수정률을 집계하고 반복 수정 규칙을 추출한다',
    deliverableFields: [
      'recentAveragePercent',
      'recentPostCount',
      'unmatchedCount',
      'conventions',
    ],
    requireEvidence: false,
    // output 은 주간 태스크가 집계·규칙 추출 결과를 조립한다. 이 키를 모델 응답에
    // 요구하면 규칙 추출 JSON 계약과 충돌하므로 모델 머리말은 넣지 않는다.
    skipPreamble: true,
  },
  [AgentType.HUMANIZE_RESEARCH]: {
    department: Department.CONTENT,
    job: '윤문 근거를 모아 정본 규칙의 편집 제안을 낸다',
    deliverableFields: [
      'sources',
      'droppedForBudget',
      'proposals',
      'skipped',
      'injectionNotices',
      'processed',
    ],
    requireEvidence: false,
    // 원장 output 은 usecase 가 수집 상태와 검증 결과를 조립한다.
    skipPreamble: true,
  },
  [AgentType.CAREER_MATE]: stub(
    Department.CONTENT,
    '머지된 PR 을 합성해 역량 프로필과 이력서를 만든다',
  ),
  [AgentType.JOB_APPLICATION]: stub(
    Department.CONTENT,
    '지원 이력을 기록하고 상태를 추적한다',
  ),
  [AgentType.VACATION]: stub(
    Department.INTERNAL_OPS,
    '연차 잔여일을 계산하고 사용을 기록한다',
  ),
  [AgentType.SCHEDULE]: stub(
    Department.INTERNAL_OPS,
    '마감·신청·예약을 날짜와 함께 등록하고 상태를 관리한다',
  ),
  [AgentType.RUN_RETRY]: stub(
    Department.INTERNAL_OPS,
    '실행 번호를 지목한 실패·보류 실행의 재시도를 판정한다',
  ),
  [AgentType.IDEA_TRIAGE]: stub(
    Department.PLANNING,
    '아이디어의 개발 가치를 판정하고 일정 후보를 제안한다',
  ),
  // 산출물을 내지 않는 설비 타입이라 검사 항목이 없다(stub). LLM 을 거치지 않으므로
  // 프롬프트 머리말도 소비되지 않는다 — 이 항목은 Record 전수 강제를 채우고 콘솔이
  // 부서·직무를 표시하게 하는 용도다.
  [AgentType.ROUTER]: stub(
    Department.INTERNAL_OPS,
    '요청을 알맞은 담당자에게 넘기고, 넘기지 못한 요청을 기록한다',
  ),
  [AgentType.INVEST]: stub(
    Department.TREASURY,
    '보유 종목의 시세 이상을 장 마감 후 점검한다',
  ),
  [AgentType.PAPER_TRADE]: {
    department: Department.TREASURY,
    job: '모의투자 계좌의 포지션과 일일 수익률을 평가한다',
    // 2026-08-24 실측: 성공 실행 8/8 전건. exitBandAccounts 계열은 5/8 로 매도 밴드가
    // 걸린 회차에만 등장해 필수에서 뺐다.
    //
    // 그 표본 8건은 전부 일일 평가 cron 이었다. 이 이름으로 기록하는 워커는 셋인데
    // (`paper-trading` 일일 평가 · `paper-intraday-stop` 장중 손절 · 자연어 dispatcher),
    // 장중 손절은 산출물이 전혀 달라 성공 실행 전건이 "필수 필드 3개 누락" 으로 찍혔다
    // (2026-08-28 실측: 167/167, 계약 점수 0.000. 같은 기간 일일 평가는 4/4 로 1.000).
    // 계약을 실측으로 정할 때는 **그 이름으로 기록하는 주체가 하나인지** 부터 확인해야 한다.
    deliverableFields: ['accounts', 'accountCount', 'failedCount'],
    // 장중 손절(`paper-intraday-stop.autopilot-task.ts` 의 `buildAudit`) 형태.
    // 2026-08-28 실측: 성공 실행 168/168 전건에 열 개 필드가 모두 등장하는 고정 형태이고,
    // 그중 "무엇을 몇 개 보고 몇 개를 처분했나" 를 말하는 셋을 골랐다.
    deliverableVariants: [['inspectedCount', 'decidedCount', 'filledCount']],
    requireEvidence: false,
    // output 은 `buildPaperTradingAudit` 이 계좌 평가를 집계해 만든다. 현재 이 워커는
    // 모델을 부르지 않아 머리말 경로 자체가 없지만, 조립 output 이라는 성질은 그대로다 —
    // 나중에 모델 호출이 붙는 순간 함정이 되므로 미리 끈다.
    skipPreamble: true,
  },
  [AgentType.DELAY_REPORT]: stub(
    Department.PLANNING,
    '승인 대기·진행 중 작업·미해소 실패를 조회해 지연 원인을 귀속한다',
  ),
  [AgentType.VIDEO_WATCH]: {
    department: Department.QUALITY,
    job: '유튜브·인스타그램 릴스 영상의 자막과 화면을 분석해 질문에 답한다',
    deliverableFields: ['answer', 'highlights'],
    requireEvidence: false,
  },
  [AgentType.ART_JOB_FEED]: stub(
    Department.PLANNING,
    '원화 공고 키워드를 관리하고 새 공고 수집 회차를 실행한다',
  ),
  [AgentType.PAPER_RECOMMEND]: {
    department: Department.TREASURY,
    job: '모의투자 후보와 보유 종목을 검토해 매수와 전량 매도를 추천한다',
    // 2026-08-24 실측: 성공 실행 16/16 전건. agentRunId 는 자기 실행 식별자일 뿐
    // 산출물의 내용이 아니라 제외했다(`claimFields` 주석의 taskId 판단과 같은 이유).
    deliverableFields: ['strategy', 'accountId', 'ordersCreated'],
    requireEvidence: false,
    // 모델은 추천 종목을 내고, output 은 usecase 가 계좌·주문 수를 집계해 만든다
    // (`generate-paper-recommendation.usecase.ts` 의 `result` 조립). 머리말이 이 키를
    // 요구하면 모델이 추천 스키마 대신 집계값을 지어낸다.
    skipPreamble: true,
  },

  // ──────────────────────────────── 내부 ────────────────────────────────
  [AgentType.OPS_SUPERVISOR]: {
    department: Department.INTERNAL_OPS,
    job: '운영 이상 징후를 찾아 조치를 제안한다',
    deliverableFields: ['advice'],
    requireEvidence: false,
  },
  [AgentType.REELS_FORMAT_PLANNER]: {
    department: Department.EVALUATION,
    job: '릴스 형식 실험의 다음 후보와 판정 해석을 제안한다',
    deliverableFields: ['interpretation'],
    requireEvidence: false,
  },
  [AgentType.EVENING_RETRO]: {
    department: Department.EVALUATION,
    job: '하루를 회고해 발행 초안을 만든다',
    // 2026-08-24 실측: 성공 실행 14/14 전건.
    // 회고(KPT)와 블로그 후보를 나눠 부르므로 두 호출은 `noContractPreamble` 로 머리말을 끈다
    // (`evening-retro-publish.autopilot-task.ts`). 세 키는 task 가 조립한 최종 산출물의 검수 기준이다.
    deliverableFields: ['prNotes', 'candidates', 'retrospective'],
    requireEvidence: false,
  },
  [AgentType.HUMANIZER]: {
    department: Department.CONTENT,
    job: '기계적인 문장을 사람이 쓴 글로 다듬는다',
    // 2026-08-24 실측: 성공 실행 141/141 전건. 산출물이 이 키 하나뿐이라 검사가
    // 잡아내는 것은 "윤문 결과를 아예 못 담은 회차" 로 좁다. 그래도 켜 두는 이유는
    // 141 회차가 무검사로 남는 쪽이 더 나쁘기 때문이다.
    deliverableFields: ['humanizedKeys'],
    // 건너뛴 회차는 형태가 다르다. 필드 수 상한을 넘으면 모델을 부르지 않고 원본을 내면서
    // `{skipped, fieldCount, limit}` 만 남기므로(`humanize.service.ts` 의 recordSkippedRun),
    // 이 형태를 후보로 등록하지 않으면 의도된 건너뜀이 전부 missingField 위반 + score 0 으로
    // 적재된다. 그러면 위반 표본이 오염돼 "산출물이 실제로 망가진 회차" 를 가리는 신호가
    // 흐려진다 — PAPER_TRADE 가 198 회차를 그렇게 쌓은 선례가 있다.
    //
    // `humanizedKeys: []` 를 대신 넣는 방법은 쓰지 않는다. 위 주석이 말하는 이 검사의 유일한
    // 효용이 "윤문 결과를 아예 못 담은 회차" 를 잡는 것인데, 빈 배열을 정상으로 인정하면
    // 그 좁은 검사마저 무력해진다.
    //
    // codex 쿼터 소진도 건너뜀이다 — 모델을 못 불렀을 뿐 원본이 그대로 발행된다.
    // 형태를 `limit` 대신 `reason` 으로 갈라 두 건너뜀을 구별한다(`deliverableVariants`
    // 규약: 형태끼리 키가 겹치면 판별이 흐려지므로 서로 구별되는 키를 고른다).
    deliverableVariants: [
      ['humanizedKeys'],
      ['skipped', 'fieldCount', 'limit'],
      ['skipped', 'fieldCount', 'reason'],
    ],
    requireEvidence: false,
    // 두 겹으로 위험하다. (1) `humanize.service.ts` 는 `prompt` 에 윤문 대상 JSON 을
    // 그대로 담고 응답도 JSON 파싱을 기대하는데, 머리말이 그 JSON 앞에 붙는다.
    // (2) humanizedKeys 는 모델이 내는 키가 아니라 어댑터가 만드는 메타 필드라
    // 머리말이 모델에게 없는 스키마를 요구한다.
    skipPreamble: true,
  },
  [AgentType.BOT_LOUNGE]: {
    department: Department.INTERNAL_OPS,
    job: '봇-라운지 토론의 결론과 쟁점, 사용자 결정 사항을 정리한다',
    deliverableFields: ['conclusion', 'issues', 'decision'],
    requireEvidence: false,
    skipPreamble: true,
  },
  [AgentType.SUBCONSCIOUS_GATE]: {
    department: Department.INTERNAL_OPS,
    job: '감지된 상태 변화를 제안으로 올릴지 판정한다',
    // 2026-08-24 실측: 성공 실행 102/102 전건. promotedCount 는 0 이 정상값이고
    // `isEmptyValue` 가 숫자 0 을 비어 있다고 보지 않으므로 필수로 둬도 오탐이 없다.
    deliverableFields: ['decisions', 'promotedCount'],
    requireEvidence: false,
    // 모델은 판정 목록만 내고 promotedCount 는 코드가 세어 붙인다
    // (`llm-subconscious-gate.ts` 의 `decisions.filter(...).length`).
    skipPreamble: true,
  },
  [AgentType.CONTRADICTION_JUDGE]: stub(
    Department.INTERNAL_OPS,
    '기록된 지식 사이의 모순을 판정한다',
  ),
  [AgentType.DOCS_AUDIT_OPTIMIZER]: stub(
    Department.INTERNAL_OPS,
    '문서와 코드의 어긋남을 찾아 고칠 곳을 제안한다',
  ),
  [AgentType.DOCS_AUDIT_EVALUATOR]: stub(
    Department.INTERNAL_OPS,
    '문서 감사 결과의 타당성을 채점한다',
  ),
  [AgentType.PREFERENCE_LEARNING]: stub(
    Department.INTERNAL_OPS,
    '대표의 취향을 관찰해 선호 프로필을 갱신한다',
  ),
  [AgentType.BLOG_PUBLISH]: {
    department: Department.CONTENT,
    job: 'Notion 블로그 초안을 익명화해 GitHub 발행 승인을 요청한다',
    // 2026-08-24 실측에서는 성공 실행 5/5 전건에 path·title·notionUrl 이 있었지만,
    // 그 5 건이 전부 'preview'(발행 진행) 분기였을 뿐이다. `PublishNotionDraftResult`
    // 는 4 갈래 union 이고 empty·skipped·blocked 도 정상 SUCCEEDED 로 저장되는데
    // (`publish-notion-draft.usecase.ts` 의 `status !== 'ready'` 조기 반환), 그 셋에는
    // path·title·notionUrl 이 애초에 없다. 넣어 두면 정상 실행마다 missingField 가
    // 찍혀 추이를 오염시킨다 — 네 분기 전부에 있는 것은 status 하나다.
    // 분기별 필수 필드를 따로 검사하는 것은 계약 구조 확장이 필요해 범위 밖으로 둔다.
    deliverableFields: ['status'],
    requireEvidence: false,
    // 모델은 익명화된 본문을 내고, output 의 path·status·notionUrl 은 발행 경로가
    // 만든다. 머리말이 이 키를 요구하면 익명화 응답 형태가 깨진다.
    skipPreamble: true,
  },
  [AgentType.CTO_STUDY]: {
    department: Department.CONTENT,
    job: '딥다이브 주제를 대표의 현재 일과 연결해 학습 필요성을 판정한다',
    // 2026-09-10 원장 실측: 30일 53건 · 최근 7일 15건. 이름 하나를 워커 둘이 나눠 쓴다
    // (`expand-study-brief.usecase.ts` 의 주석 참조: 오피스 방 정원 때문에 별도
    // AgentType 을 안 둔 결정) — 판정
    // (`EvaluateStudyTopicUsecase`, kind 별로 응답 스키마가 갈린다) 과 발행
    // (`ExpandStudyBriefUsecase`, 판정 결과를 딥다이브 글로 펼쳐 Notion 에 적재)이다.
    // 그래서 형태가 넷이다.
    //   - CONCEPT 판정 20건: kind·whyNow·whereItLands·minutes (LLM 산출물)
    //   - TOOL 판정 12건: kind·whatImproves·adoptionCost·minutes (LLM 산출물).
    //     caution 은 프롬프트가 "없으면 필드를 생략한다"고 명시해 일부 회차에만
    //     등장하므로 뺐다 — 성공 실행 전건에 등장하지 않는 키는 필수에서 뺀다는
    //     `deliverableFields` 규약(위 인터페이스 주석) 그대로다.
    //   - 발행 성공 20건: status·briefId·topic·title·tags·bodyLength·notionUrl
    //     (usecase 가 Hermes 확장 결과 + Notion 페이지를 조립)
    //   - 발행 스킵 3건: status·message (오늘 확장할 브리프가 없거나 동시 실행 잠금에
    //     걸린 경우, `expand-study-brief.usecase.ts` 의 `status: 'empty'` 분기)
    // CONCEPT 을 deliverableFields 로 둔다(20건으로 최다, `job` 이 말하는 "판정"의
    // 본 형태). 나머지 셋은 variants.
    //
    // skipPreamble 을 켠다 — 이 계약은 HUMANIZER/PAPER_TRADE 류의 통상적인 "머리말이
    // 조립 스키마를 요구하는" 문제에 더해 한 겹이 더 있다. `buildContractPreamble` 은
    // AgentType 하나에 프롬프트 문구 하나만 낸다. 그런데 CONCEPT 호출은
    // `STUDY_CONCEPT_SYSTEM_PROMPT`, TOOL 호출은 `STUDY_TOOL_SYSTEM_PROMPT` 로 이미
    // 서로 다른 스키마를 못박고 있어(`study-topic.prompt.ts`), deliverableFields 를
    // 어느 한쪽으로 고정해도 반드시 나머지 한쪽 호출에는 모순된 "반드시 포함할 것"
    // 문구가 붙는다(TOOL 호출에 CONCEPT 필드를 요구하거나 그 반대). 게다가 발행 경로
    // (`ExpandStudyBriefUsecase`)는 애초에 modelRouter 를 거치지 않고 Hermes CLI 를 직접
    // 부르므로 머리말이 닿지도 않는다 — 검사만 켜 두고 주입은 끈다.
    deliverableFields: ['kind', 'whyNow', 'whereItLands', 'minutes'],
    //
    // 발행 두 형태에서 공통 키인 `status` 를 뺐다. `pickBestMatch` 는 값이 아니라 충족
    // **비율**만 비교하므로, status 를 양쪽에 두면 깨진 성공 산출물이 짧은 스킵 형태로
    // 매칭된다 — `{status:'created', briefId:10}` 은 성공형 5개가 누락됐는데도 스킵형
    // 기준 1/2 로 채점돼 "message 하나 누락" 으로 기록되고 점수가 2/7 대신 0.5 로 부풀어
    // 계약 이상 감지가 흐려진다. "형태끼리 키가 겹치면 판별이 흐려지므로 서로 구별되는
    // 키를 골라 적는다" 는 `deliverableVariants` 규약(위 인터페이스 주석)이 정확히 이 경우다.
    // status 는 형태를 가르는 표식이지 산출물의 내용도 아니다.
    deliverableVariants: [
      ['kind', 'whatImproves', 'adoptionCost', 'minutes'],
      ['briefId', 'topic', 'title', 'tags', 'bodyLength', 'notionUrl'],
      ['message'],
      // 적용 판정(AUTOPILOT_STUDY_APPLICABILITY_CRON) 요약. 전문은 study_brief 에 저장.
      // rawVerdict 는 뺐다 — 후보가 없어 모델을 부르지 않은 회차는 설계상 null 이고
      // (`notApplicableWithoutModel`), `isEmptyValue` 가 null 을 누락으로 봐 정상 회차가
      // 위반으로 쌓였다(run 5901). PO_SHADOW 의 purposeConflict 와 같은 이유다.
      ['applicability', 'citationCount'],
    ],
    // 근거율을 재보지 않았다. LLM 산출물(판정)은 Hermes 조사 전문을 요약할 뿐 URL·PR·
    // 파일:라인 형태의 근거를 담지 않고, 발행 형태는 사람이 읽을 근거 문장이 아니라
    // 메타데이터다. 켜면 거의 전부 위반으로 잡혀 신호가 묻힌다.
    requireEvidence: false,
    skipPreamble: true,
  },
};

/**
 * 계약을 프롬프트 머리말로 변환한다. 모델이 기준을 모른 채 답하는 것을 막는다.
 *
 * 스텁 계약(산출물 규격도 근거 요구도 없는 계약)은 `null` 을 돌려 주입하지 않는다 —
 * 알릴 기준이 사실상 직무 한 줄뿐이라, 얻는 것보다 프롬프트를 흐릴 위험이 크다.
 * 특히 HUMANIZER 처럼 입력 텍스트를 그대로 다듬는 에이전트는 머리말이 산출물을
 * 오염시킬 수 있다.
 *
 * 길이는 200바이트 안팎이라 프롬프트 상한(16KB)에 실질적 영향이 없다.
 */
export function buildContractPreamble(agentType: AgentType): string | null {
  const contract = AGENT_CONTRACTS[agentType];
  // 계약이 있어도 머리말만 끄는 경우가 있다 — 사유는 `skipPreamble` 주석 참조.
  if (contract.skipPreamble === true) {
    return null;
  }
  const isStub =
    contract.deliverableFields.length === 0 &&
    contract.requireEvidence === false;
  if (isStub) {
    return null;
  }

  const lines = [
    `[사규] 너는 ${DEPARTMENT_LABEL[contract.department]}에서 "${contract.job}" 를 맡고 있다.`,
  ];

  if (contract.deliverableFields.length > 0) {
    lines.push(
      `산출물에 반드시 포함할 것: ${contract.deliverableFields.join(', ')}`,
    );
  }
  if (contract.requireEvidence) {
    lines.push(
      '주장에는 근거(링크·PR 번호·파일 경로)를 붙인다. 확인하지 못한 것은 "미확인"이라고 표시한다.',
    );
  }

  const forbidden = [
    ...COMPANY_FORBIDDEN_PHRASES,
    ...(contract.forbidPhrases ?? []),
  ];
  if (forbidden.length > 0) {
    lines.push(`다음 표현은 쓰지 않는다: ${forbidden.join(' / ')}`);
  }

  return lines.join('\n');
}
