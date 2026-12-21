import { AgentType } from '../model-router/domain/model-router.type';

/**
 * 에이전트 문서 메타데이터의 단일 소스(SoT).
 *
 * 코드만으로는 agent → slash / usecase / 설명 을 기계적으로 도출할 수 없다
 * (slash 등록이 6+개 핸들러에 흩어져 있음). 이 레지스트리가 그 "문서 메타데이터"를
 * 한곳에 모은다. `scripts/sync-docs.ts` 가 이 파일 + `AGENT_TO_PROVIDER`(model) 를
 * 읽어 `docs/agent-catalog.md` 를 생성한다.
 *
 * model 은 여기 중복 저장하지 않는다 — `model-router.usecase.ts` 의 `AGENT_TO_PROVIDER`
 * 가 SoT 이고, 생성기가 거기서 파생한다.
 *
 * 드리프트 방지: `agent-registry.spec.ts` 가 이 레지스트리의 agentType 집합이
 * `AgentType` enum 과 정확히 일치하는지 강제한다(새 에이전트 추가 후 레지스트리/문서
 * 누락 차단). `AGENT_TO_PROVIDER` 는 `Record<AgentType, ...>` 타입이라 enum 완전성을
 * 컴파일타임에 보장하므로, enum 일치 검사가 곧 provider 일치 검사를 함의한다.
 */
export interface AgentRegistryEntry {
  /** model-router 의 AgentType enum 값. */
  readonly agentType: AgentType;
  /** 사람이 읽는 표시 이름. */
  readonly displayName: string;
  /** 회사 동료처럼 부르는 한글 닉네임. 콘솔 표시와 자연어 직접 호출의 단일 소스. */
  readonly nickname: string;
  /**
   * Slack 메시지에 찍는 "무슨 일을 하는 담당인가" 한국어 이름. enum 원문(`CODE_REVIEWER`)이나
   * 영어 표시 이름이 보고에 그대로 나가면 읽는 사람에게 뜻이 없다(2026-10-14 점심 요약 사례).
   */
  readonly taskLabel: string;
  /**
   * 이 에이전트로 진입하는 Slack 슬래시 커맨드(서브커맨드 포함, 예: `/be plan`).
   * webhook/자동 트리거 전용 에이전트는 빈 배열.
   */
  readonly slashCommands: readonly string[];
  /** 진입 usecase 파일의 repo-상대 경로(spec 이 실재를 검증). */
  readonly usecasePath: string;
  /** 한 줄 설명. */
  readonly description: string;
}

export const AGENT_REGISTRY: readonly AgentRegistryEntry[] = [
  {
    agentType: AgentType.PM,
    displayName: 'PM',
    nickname: '김기획',
    taskLabel: '오늘 계획',
    slashCommands: ['/today'],
    usecasePath: 'src/agent/pm/application/generate-daily-plan.usecase.ts',
    description: '오늘 할 일 daily plan 생성',
  },
  {
    agentType: AgentType.CODE_REVIEWER,
    displayName: 'Code Reviewer',
    nickname: '박꼼꼼',
    taskLabel: '코드 리뷰',
    slashCommands: ['/review-pr'],
    usecasePath:
      'src/agent/code-reviewer/application/review-pull-request.usecase.ts',
    description: 'PR 코드 리뷰',
  },
  {
    agentType: AgentType.WORK_REVIEWER,
    displayName: 'Work Reviewer',
    nickname: '정리나',
    taskLabel: '업무 정리',
    slashCommands: ['/worklog'],
    usecasePath:
      'src/agent/work-reviewer/application/generate-worklog.usecase.ts',
    description: '업무 로그 / 주간보고 초안 생성',
  },
  {
    agentType: AgentType.IMPACT_REPORTER,
    displayName: 'Impact Reporter',
    nickname: '이보람',
    taskLabel: 'PR 영향 보고',
    slashCommands: ['/impact-report'],
    usecasePath:
      'src/agent/impact-reporter/application/generate-impact-report.usecase.ts',
    description: 'PR 임팩트 리포트 생성',
  },
  {
    agentType: AgentType.PO_SHADOW,
    displayName: 'PO Shadow',
    nickname: '박보좌',
    taskLabel: 'PO 피드백',
    slashCommands: ['/po-shadow'],
    usecasePath:
      'src/agent/po-shadow/application/generate-po-shadow.usecase.ts',
    description: 'PO 관점 그림자 검토',
  },
  {
    agentType: AgentType.PO_EVAL,
    displayName: 'PO Eval',
    nickname: '최성과',
    taskLabel: '하루 평가',
    slashCommands: ['/po-eval'],
    usecasePath:
      'src/agent/po-eval/application/generate-po-evaluation.usecase.ts',
    description: '단계 평가 합성 + careerLog',
  },
  {
    agentType: AgentType.CEO,
    displayName: 'CEO',
    nickname: '이총평',
    taskLabel: '주간 총평',
    slashCommands: ['/ceo-review'],
    usecasePath: 'src/agent/ceo/application/generate-ceo-meta.usecase.ts',
    description: '메타 회고 (PO_EVAL + PM 합성)',
  },
  {
    agentType: AgentType.VACATION,
    displayName: 'Vacation',
    nickname: '오휴가',
    taskLabel: '휴가 조회',
    slashCommands: ['/휴가'],
    usecasePath: 'src/agent/vacation/application/calculate-balance.usecase.ts',
    description: '휴가 잔여 계산 (자연어 파라미터 추출에만 LLM 사용)',
  },
  {
    agentType: AgentType.BLOG,
    displayName: 'Blog',
    nickname: '문작가',
    taskLabel: '블로그 초안',
    slashCommands: [],
    usecasePath: 'src/agent/blog/application/generate-blog-draft.usecase.ts',
    description: '블로그 초안 릴레이 (자연어 멘션 → Hermes tistory-blog 스킬)',
  },
  {
    agentType: AgentType.BLOG_PUBLISH,
    displayName: 'Blog Publish',
    nickname: '배포해',
    taskLabel: '블로그 발행',
    slashCommands: ['/blog-publish'],
    usecasePath: 'src/agent/blog/application/publish-notion-draft.usecase.ts',
    description: 'Notion 블로그 초안 익명화 + GitHub 발행 승인',
  },
  {
    agentType: AgentType.BLOG_REVISION,
    displayName: 'Blog Revision Report',
    nickname: '한교정',
    taskLabel: '블로그 수정률 보고',
    slashCommands: [],
    usecasePath:
      'src/agent/blog/application/extract-revision-conventions.usecase.ts',
    description:
      '블로그 수정률 주간 보고와 반복 수정 규칙 추출 (슬래시 없음, autopilot 전용)',
  },
  {
    agentType: AgentType.HUMANIZE_RESEARCH,
    displayName: 'Humanize Research',
    nickname: '연규칙',
    taskLabel: '윤문 규칙 연구',
    slashCommands: [],
    usecasePath:
      'src/agent/humanize-research/application/run-humanize-research.usecase.ts',
    description: '윤문 근거를 모아 편집 제안을 내는 주간 dry-run',
  },
  {
    agentType: AgentType.CAREER_MATE,
    displayName: 'Career Mate',
    nickname: '강성장',
    taskLabel: '이력서·포트폴리오',
    slashCommands: [],
    usecasePath:
      'src/agent/career-mate/application/build-career-profile.usecase.ts',
    description:
      '이직용 역량 프로필 허브 + 이력서/포트폴리오 (merged PR 합성, 자연어 멘션)',
  },
  {
    agentType: AgentType.JOB_APPLICATION,
    displayName: 'Job Application',
    nickname: '서지원',
    taskLabel: '지원 기록',
    slashCommands: [],
    usecasePath:
      'src/agent/job-application/application/add-application.usecase.ts',
    description:
      '지원 추적 CRM (회사/직무 지원 기록·상태·조회, 자연어 멘션 + 넛지 cron)',
  },
  {
    agentType: AgentType.SUBCONSCIOUS_GATE,
    displayName: 'Subconscious Gate',
    nickname: '제안나',
    taskLabel: '자율 제안 거르기',
    slashCommands: [],
    usecasePath: 'src/subconscious/infrastructure/llm-subconscious-gate.ts',
    description:
      '내부 proactive 게이트 — 상태 변화를 promote/drop 분류 (슬래시 없음, 내부 전용)',
  },
  {
    agentType: AgentType.CONTRADICTION_JUDGE,
    displayName: 'Contradiction Judge',
    nickname: '차모순',
    taskLabel: '기억 모순 판정',
    slashCommands: [],
    usecasePath:
      'src/agent/contradiction-judge/application/judge-contradiction.usecase.ts',
    description:
      'knowledge-lint L4 — 유사 에피소드 쌍의 의미 충돌 판정 (슬래시 없음, 내부 전용)',
  },
  {
    agentType: AgentType.REVIEW_REPLY_JUDGE,
    displayName: 'Review Reply Judge',
    nickname: '정판단',
    taskLabel: '리뷰 답변 판정',
    slashCommands: [],
    usecasePath:
      'src/agent/review-reply-judge/application/judge-review-reply.usecase.ts',
    description: 'PR 리뷰 답변 수용 여부 판정',
  },
  {
    agentType: AgentType.HUMANIZER,
    displayName: 'Humanizer',
    nickname: '윤다정',
    taskLabel: '보고서 문장 다듬기',
    slashCommands: [],
    usecasePath: 'src/humanize/application/humanize.service.ts',
    description:
      '자동 보고서 서술 필드 윤문 (AI 티 제거, 슬래시 없음, 내부 전용)',
  },
  {
    agentType: AgentType.BOT_LOUNGE,
    displayName: 'Bot Lounge Moderator',
    nickname: '라운지 사회자',
    taskLabel: '봇 토론 사회와 결론 보고',
    slashCommands: [],
    usecasePath: 'src/bot-lounge/application/finish-debate.usecase.ts',
    description: '봇-라운지에서 피클과 dot 토론을 진행하고 결론을 보고',
  },
  {
    agentType: AgentType.DOCS_AUDIT_OPTIMIZER,
    displayName: 'Docs Audit Optimizer',
    nickname: '문고침',
    taskLabel: '문서 수정안 작성',
    slashCommands: [],
    usecasePath: 'src/docs-audit/infrastructure/codex-docs-judge.adapter.ts',
    description:
      'docs-sync-audit Layer 2 — 코드 변경 기준 문서 수정안 생성 (슬래시 없음, 내부 전용)',
  },
  {
    agentType: AgentType.DOCS_AUDIT_EVALUATOR,
    displayName: 'Docs Audit Evaluator',
    nickname: '문바름',
    taskLabel: '문서 수정안 채점',
    slashCommands: [],
    usecasePath: 'src/docs-audit/infrastructure/codex-docs-judge.adapter.ts',
    description:
      'docs-sync-audit Layer 2 — 문서 수정안이 코드 사실과 일치하는지 채점 (슬래시 없음, 내부 전용)',
  },
  {
    agentType: AgentType.PREFERENCE_LEARNING,
    displayName: 'Preference Learning',
    nickname: '최취향',
    taskLabel: '선호 학습',
    slashCommands: [],
    usecasePath:
      'src/preference-profile/application/preference-inference.adapter.ts',
    description:
      '주간 선호 학습 — 신호 배치 → 선호 프로필 diff 추론 (슬래시 없음, 내부 전용)',
  },
  {
    agentType: AgentType.EVENING_RETRO,
    displayName: 'Evening Retro Publish',
    nickname: '하루미',
    taskLabel: '저녁 회고',
    slashCommands: [],
    usecasePath:
      'src/autopilot/infrastructure/tasks/evening-retro-publish.autopilot-task.ts',
    description:
      '저녁 회고→발행 후보 — 오늘 한 일 회고 + 블로그/경력 발행 후보 (슬래시 없음, autopilot 전용)',
  },
  {
    agentType: AgentType.OPS_SUPERVISOR,
    displayName: 'Ops Supervisor',
    nickname: '안정민',
    taskLabel: '운영 품질 점검',
    slashCommands: [],
    usecasePath:
      'src/agent/ops-supervisor/application/generate-ops-advice.usecase.ts',
    description:
      '월간 운영 품질 이상 신호 분석과 개선 제안 생성 (슬래시 없음, autopilot 전용)',
  },
  {
    agentType: AgentType.REELS_FORMAT_PLANNER,
    displayName: 'Reels Format Planner',
    nickname: '형식이',
    taskLabel: '릴스 형식 실험',
    slashCommands: [],
    usecasePath:
      'src/agent/reels-format-planner/application/propose-reels-format.usecase.ts',
    description: '릴스 형식 실험의 다음 후보와 판정 해석 제안 (내부 전용)',
  },
  {
    agentType: AgentType.INVEST,
    displayName: 'Invest Monitor',
    nickname: '주지킴',
    taskLabel: '보유 종목 감시',
    slashCommands: [],
    usecasePath:
      'src/autopilot/infrastructure/tasks/stock-monitor.autopilot-task.ts',
    description:
      '보유 종목 감시 — 장 마감 후 전일 대비·평단 대비 이상 판정 (슬래시 없음, autopilot 전용, LLM 미사용)',
  },
  {
    agentType: AgentType.PAPER_TRADE,
    displayName: 'Paper Trade',
    nickname: '백장부',
    taskLabel: '모의투자 계좌',
    slashCommands: [],
    usecasePath:
      'src/autopilot/infrastructure/tasks/paper-trading.autopilot-task.ts',
    description:
      '모의투자 계좌 — 일일 평가(autopilot) + 자연어 현황 조회(수익률·보유·현금, 읽기 전용) (슬래시 없음, LLM 미사용)',
  },
  {
    agentType: AgentType.DELAY_REPORT,
    displayName: 'Delay Report',
    nickname: '신지연',
    taskLabel: '진행 현황 조회',
    slashCommands: [],
    usecasePath:
      'src/agent/delay-report/application/build-delay-report.usecase.ts',
    description:
      '회사 진행 현황·지연 원인 조회 (승인 대기·진행 중 작업·미해소 실패, 결정론)',
  },
  {
    agentType: AgentType.VIDEO_WATCH,
    displayName: 'Video Watch',
    nickname: '영상봄',
    taskLabel: '유튜브·인스타 릴스 영상 분석',
    slashCommands: [],
    usecasePath: 'src/agent/video-watch/application/watch-video.usecase.ts',
    description:
      '유튜브·인스타그램 릴스 영상 자막과 화면 프레임 분석 (자연어 멘션)',
  },
  {
    agentType: AgentType.ART_JOB_FEED,
    displayName: 'Art Job Feed',
    nickname: '공고담당',
    taskLabel: '원화 공고 관리',
    slashCommands: [],
    usecasePath:
      'src/art-job-feed-chat/infrastructure/art-job-feed.dispatcher.ts',
    description: '원화 공고 키워드 조회·변경과 수동 공고 수집 (자연어 멘션)',
  },
  {
    agentType: AgentType.PAPER_RECOMMEND,
    displayName: 'Paper Recommend',
    nickname: '추천호',
    taskLabel: '모의투자 추천',
    slashCommands: [],
    usecasePath:
      'src/agent/paper-recommend/application/generate-paper-recommendation.usecase.ts',
    description:
      '모의투자 전략별 추천 — 후보와 보유 종목을 함께 LLM 판단 (슬래시 없음, autopilot/CLI 전용)',
  },
  {
    agentType: AgentType.CTO_STUDY,
    displayName: 'CTO Study',
    nickname: '배운이',
    taskLabel: '공부 필요성 판정',
    slashCommands: [],
    usecasePath: 'src/agent/cto/application/evaluate-study-topic.usecase.ts',
    description:
      'Hermes 딥다이브 주제를 개인 레포와 연결해 학습 필요성 판정 (cron 내부 전용)',
  },
  {
    agentType: AgentType.SCHEDULE,
    displayName: 'Schedule',
    nickname: '오마감',
    taskLabel: '마감·일정 등록',
    slashCommands: [],
    usecasePath: 'src/schedule/application/register-schedule.usecase.ts',
    description:
      '마감·신청·예약 등록과 업무 상태·알림·연락할 일·메모 관리 (자연어 멘션, 대화 추출에 LLM 사용)',
  },
  {
    agentType: AgentType.IDEA_TRIAGE,
    displayName: 'Idea Triage',
    nickname: '이심사',
    taskLabel: '아이디어 심사',
    slashCommands: [],
    usecasePath: 'src/idea-triage/application/judge-idea.usecase.ts',
    description:
      '아이디어 채널의 새 글을 판정하고 승인 후 내부 일정을 등록한다',
  },
  {
    agentType: AgentType.RUN_RETRY,
    displayName: 'Run Retry',
    nickname: '재실행',
    taskLabel: '실행 다시 돌리기',
    slashCommands: [],
    usecasePath: 'src/run-replay/infrastructure/run-retry.dispatcher.ts',
    description: '실행 번호를 지목한 실패·보류 실행의 재시도 (자연어 멘션)',
  },
  {
    agentType: AgentType.ROUTER,
    displayName: 'Router',
    // 동료가 아니라 설비다 — 요청을 받아 담당자에게 넘기는 일만 한다. 닉네임으로 불릴 일이
    // 없지만(dispatcher 미등록이라 resolveAgentTypeByNickname 후보에서 걸러진다) 콘솔이
    // 사람 이름으로 표시하므로 비워 둘 수 없다.
    nickname: '길잡이',
    taskLabel: '요청 배분',
    slashCommands: [],
    usecasePath: 'src/router/application/idaeri-router.usecase.ts',
    description:
      '요청을 담당자에게 넘기는 설비 — 넘기지 못한 요청(분류 실패·미등록 담당자)만 기록한다',
  },
];

const TASK_LABELS = new Map<string, string>(
  AGENT_REGISTRY.map((entry) => [entry.agentType, entry.taskLabel]),
);

/**
 * 원장의 agentType 문자열을 Slack 에 찍을 한국어 담당 이름으로 바꾼다.
 * 폐지된 워커처럼 레지스트리에 없는 값은 원문을 둔다 — 지우면 그 런이 있었다는 사실까지 사라진다.
 */
export const toTaskLabel = (agentType: string): string =>
  TASK_LABELS.get(agentType) ?? agentType;

/**
 * 자연어에 회사사람형 닉네임이 명시되면 해당 담당자를 바로 찾는다.
 *
 * 닉네임은 사용자가 직접 대상을 고른 신호라 LLM 분류보다 우선한다. 원문은 바꾸지 않는다 —
 * dispatcher 가 PR 참조나 세부 지시를 그대로 읽어야 하기 때문이다.
 */
export function resolveAgentTypeByNickname(
  text: string,
  routableAgentTypes: Iterable<AgentType>,
): AgentType | undefined {
  const routable = new Set(routableAgentTypes);
  const matches = AGENT_REGISTRY.filter(
    (entry) =>
      routable.has(entry.agentType) &&
      isExplicitNicknameAddress(text, entry.nickname),
  );
  return matches.length === 1 ? matches[0].agentType : undefined;
}

const isExplicitNicknameAddress = (text: string, nickname: string): boolean => {
  const escaped = nickname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const punctuationBoundary = '(?=$|[\\s,.:!?()[\\]{}，。！？])';
  const atMention = new RegExp(`@${escaped}${punctuationBoundary}`, 'u');
  const addressParticle = new RegExp(
    `(?:^|\\s)${escaped}(?:님께서|님께|님에게|님한테|님|에게|한테|과|와)${punctuationBoundary}`,
    'u',
  );
  return atMention.test(text) || addressParticle.test(text);
};
