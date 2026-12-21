export enum AgentRunStatus {
  IN_PROGRESS = 'IN_PROGRESS',
  SUCCEEDED = 'SUCCEEDED',
  FAILED = 'FAILED',
}

// IN_PROGRESS 런이 이 시간을 넘기면 좀비(앱 크래시/재시작으로 고착)로 간주한다.
// run-sweeper 가 이 임계로 FAILED 정리하고(주 1회), 콘솔은 스윕 전이라도 조회 시점에
// 이 임계를 넘긴 IN_PROGRESS 를 활성에서 제외한다 — 주간 스윕 주기 vs 임계 간극(최대 6일)만큼
// 죽은 런이 "일하는 중" 으로 오표시되던 것을 즉시 교정한다. 두 경로가 같은 값을 쓰도록 단일 소스.
export const STALE_RUN_THRESHOLD_MINUTES = 30;

// 스위퍼가 고착 런을 닫을 때 output.error 에 남기는 값. 원장 조회(`output->>'error'`)가 이 원문에
// 기대므로 바꾸지 않고, 사람에게 보일 때만 describeFailureReason 으로 옮긴다.
export const STALE_RUN_SWEPT_ERROR = 'swept: stale IN_PROGRESS';

// 실패 사유를 Slack 보고에 찍을 문장으로. 스위퍼 원문만 옮기고 나머지는 그대로 둔다 —
// 워커가 남긴 오류는 이미 한국어 도메인 메시지가 대부분이고, 모르는 원문을 지어 옮기면 원인이 가려진다.
export const describeFailureReason = (reason: string): string =>
  reason === STALE_RUN_SWEPT_ERROR
    ? `${STALE_RUN_THRESHOLD_MINUTES}분 넘게 끝나지 않아 자동으로 정리됨`
    : reason;

// 에이전트 실행을 촉발한 트리거 출처. 기획서 §11.1 trigger_type 필드에 대응.
export enum TriggerType {
  // 주간 블로그 수정률 집계. 다른 cron 트리거와 마찬가지로 태스크별 고유 값을 둔다 —
  // 범용 'CRON' 하나로 묶으면 trigger_type 으로 어느 cron 이 돌렸는지 가릴 수 없다.
  WEEKLY_BLOG_REVISION_CRON = 'WEEKLY_BLOG_REVISION_CRON',
  WEEKLY_HUMANIZE_RESEARCH_CRON = 'WEEKLY_HUMANIZE_RESEARCH_CRON',
  SLACK_COMMAND_TODAY = 'SLACK_COMMAND_TODAY',
  SLACK_COMMAND_WORKLOG = 'SLACK_COMMAND_WORKLOG',
  SLACK_COMMAND_REVIEW_PR = 'SLACK_COMMAND_REVIEW_PR',
  SLACK_COMMAND_PLAN_TASK = 'SLACK_COMMAND_PLAN_TASK',
  SLACK_COMMAND_IMPACT_REPORT = 'SLACK_COMMAND_IMPACT_REPORT',
  SLACK_COMMAND_PO_SHADOW = 'SLACK_COMMAND_PO_SHADOW',
  // OPS-8: Morning Briefing CRON 자동 발화 — 수동 /today (SLACK_COMMAND_TODAY) 와 분석/Failure Replay 시 구분 가능.
  MORNING_BRIEFING_CRON = 'MORNING_BRIEFING_CRON',
  // PRO-4: Weekly Summary CRON 자동 발화 — 수동 /worklog (SLACK_COMMAND_WORKLOG) 와 구분.
  WEEKLY_SUMMARY_CRON = 'WEEKLY_SUMMARY_CRON',
  SCHEDULED = 'SCHEDULED',
  MANUAL = 'MANUAL',
  FAILURE_REPLAY = 'FAILURE_REPLAY',
  WEBHOOK = 'WEBHOOK',
  // V3 비전 P4 Evaluate — PO 통합 facade (/po-eval 슬래시). 3 sub-agent snapshot 합성 + careerLog.
  SLACK_COMMAND_PO_EVAL = 'SLACK_COMMAND_PO_EVAL',
  // V3 비전 P5 Meta — CEO worker (/ceo-review 슬래시). PO_EVAL + PM snapshot 합성 → drift/docs review.
  SLACK_COMMAND_CEO_REVIEW = 'SLACK_COMMAND_CEO_REVIEW',
  // PRO-4 Weekly Summary CRON 연계 — 매주 금 17:00 worklog 발송 직후 자동 CEO meta 발화 (range=WEEK).
  // WEEKLY_SUMMARY_CRON (worklog) 과 별도 — 분석/Failure Replay 시 trigger 출처 구분 가능.
  WEEKLY_CEO_META_CRON = 'WEEKLY_CEO_META_CRON',
  // 사용자 명시 트리거 1회로 P1 (PM plan) → P2 (CTO 분배) → P3 (BE worker) 자동 chain 호출.
  // 본 trigger 는 chain 의 PM step 에만 명시 — CTO/BE step 은 기존 trigger 유지, chain 추적은 parentId.
  // workflow-phase-definition §5.2 의 Daily Eval — 매일 19:40 KST PO_EVAL (range=TODAY) 자동 트리거.
  // 수동 /po-eval (SLACK_COMMAND_PO_EVAL) 와 구분 — 분석 / Failure Replay 시 trigger 출처 명확.
  DAILY_EVAL_CRON = 'DAILY_EVAL_CRON',
  // 주 1회 자동 /impact-report --recent <N>d 종합 — 본인 작성 머지 PR 종합 보고.
  // 수동 /impact-report (SLACK_COMMAND_IMPACT_REPORT) 와 구분.
  IMPACT_REPORT_RECENT_CRON = 'IMPACT_REPORT_RECENT_CRON',
  // 휴가 계산기 슬래시 (/휴가) + 자연어 멘션 공통 trigger. 동작(조회/등록/내역/취소) 구분은 inputSnapshot.action.
  SLACK_COMMAND_VACATION = 'SLACK_COMMAND_VACATION',
  // 블로그 릴레이 — 자연어 멘션 전용(슬래시 없음)이라 COMMAND 가 아닌 MENTION 명명.
  // BlogDispatcher → GenerateBlogDraftUsecase 가 Hermes tistory-blog 스킬을 hermes -z 로 호출.
  SLACK_MENTION_BLOG = 'SLACK_MENTION_BLOG',
  SLACK_MENTION_BOT_LOUNGE = 'SLACK_MENTION_BOT_LOUNGE',
  SLACK_COMMAND_BLOG_PUBLISH = 'SLACK_COMMAND_BLOG_PUBLISH',
  SLACK_MENTION_BLOG_PUBLISH = 'SLACK_MENTION_BLOG_PUBLISH',
  // 이직 메이트 — 자연어 멘션 전용(슬래시 없음). BuildCareerProfile 의 AgentRun 트리거.
  SLACK_MENTION_CAREER_MATE = 'SLACK_MENTION_CAREER_MATE',
  // 지원 추적 CRM — 자연어 멘션 전용(슬래시 없음). Add/Update 의 AgentRun 트리거 (List 는 비래핑).
  SLACK_MENTION_JOB_APPLICATION = 'SLACK_MENTION_JOB_APPLICATION',
  // Code Reviewer 자연어 멘션 진입 — 수동 slash command와 구분해 집계·감사한다.
  SLACK_MENTION_CODE_REVIEWER = 'SLACK_MENTION_CODE_REVIEWER',
  SLACK_MENTION_VIDEO_WATCH = 'SLACK_MENTION_VIDEO_WATCH',
  SLACK_MENTION_ART_JOB_FEED = 'SLACK_MENTION_ART_JOB_FEED',
  // 일정 워커의 자연어 멘션 — 등록과 질문 답변이 함께 쓴다. 동작 구분은 inputSnapshot.action.
  SLACK_MENTION_SCHEDULE = 'SLACK_MENTION_SCHEDULE',
  AUTOPILOT_SCHEDULE_REMINDER_CRON = 'AUTOPILOT_SCHEDULE_REMINDER_CRON',
  AUTOPILOT_SCHEDULE_COLLECT_CRON = 'AUTOPILOT_SCHEDULE_COLLECT_CRON',
  // 지연 보고("왜 늦어져?") — 결정론 워커라도 AgentRun 을 남긴다. 없으면 원장이 NEVER_RUN 으로 본다.
  SLACK_MENTION_DELAY_REPORT = 'SLACK_MENTION_DELAY_REPORT',
  // 라우터가 담당자를 고르지 못해 dispatch 이전에 끊긴 요청. 워커별 멘션 트리거와 나누는
  // 이유는 집계 때문이다 — 워커 실패와 섞이면 "분류가 안 되는 비율" 을 따로 셀 수 없다.
  ROUTING_FAILED = 'ROUTING_FAILED',
  // 같은 dispatcher 를 콘솔(REMOTE_CONSOLE)도 탄다. 멘션과 한 값으로 묶으면 경로별
  // 집계가 콘솔 실행에서 어긋나므로 분리한다.
  REMOTE_CONSOLE_CODE_REVIEWER = 'REMOTE_CONSOLE_CODE_REVIEWER',
  // PR 리뷰 루프 — cron 스윕이 발사한 리뷰. 수동 /review-pr(SLACK_COMMAND_REVIEW_PR),
  // webhook(WEBHOOK) 과 구분해 집계·감사한다.
  PR_REVIEW_SWEEP = 'PR_REVIEW_SWEEP',
  AUTOPILOT_PO_SHADOW_CRON = 'AUTOPILOT_PO_SHADOW_CRON',
  // 보유 종목 감시 — 국내/미국 두 cron 이 같은 트리거를 공유하고, 시장 구분은
  // inputSnapshot.marketCountry 로 남긴다(트리거를 시장별로 쪼개면 집계가 흩어진다).
  AUTOPILOT_INVEST_CRON = 'AUTOPILOT_INVEST_CRON',
  // 모의투자 계좌 일일 평가 — 결정론 평가 결과와 차단 사유를 원장에 적재한다.
  AUTOPILOT_PAPER_TRADING_CRON = 'AUTOPILOT_PAPER_TRADING_CRON',
  // 모의투자 장중 손절 — 장중 5분 주기로 손절선 이탈을 재고 현재가로 즉시 청산한다.
  AUTOPILOT_PAPER_INTRADAY_STOP_CRON = 'AUTOPILOT_PAPER_INTRADAY_STOP_CRON',
  // 모의투자 추천 — 장 마감 뒤 전략별 후보와 보유 종목을 LLM이 함께 판단한다.
  AUTOPILOT_PAPER_RECOMMEND_CRON = 'AUTOPILOT_PAPER_RECOMMEND_CRON',
  // 저녁 회고→발행 후보 — evening 그룹의 T1_PREVIEW task. 블로그·경력 카드가 안 만들어진 날
  // "회고 생성이 실패했는지, 후보가 없었는지" 를 원장에서 가른다.
  AUTOPILOT_EVENING_RETRO_CRON = 'AUTOPILOT_EVENING_RETRO_CRON',
  AUTOPILOT_BLOG_PUBLISH_CRON = 'AUTOPILOT_BLOG_PUBLISH_CRON',
  // 포트폴리오 초안 발행 뒤 실행하는 이력서 증거력 감사. 발행과 원장을 분리해 감사 실패가
  // 발행 성공을 실패로 덮지 않도록 별도 trigger 로 남긴다.
  AUTOPILOT_RESUME_AUDIT_CRON = 'AUTOPILOT_RESUME_AUDIT_CRON',
  STUDY_BRIEF_CRON = 'STUDY_BRIEF_CRON',
  AUTOPILOT_STUDY_DEEPDIVE_CRON = 'AUTOPILOT_STUDY_DEEPDIVE_CRON',
  AUTOPILOT_STUDY_APPLICABILITY_CRON = 'AUTOPILOT_STUDY_APPLICABILITY_CRON',
  AUTOPILOT_IDEA_TRIAGE_CRON = 'AUTOPILOT_IDEA_TRIAGE_CRON',
  // 잠재의식 변화 감지 tick — 게이트가 죽으면 제안이 0건이 되는데, 그것이 "노이즈가 없어서"
  // 인지 "고장나서" 인지 원장 없이는 구분되지 않는다(fail-closed 라 예외도 안 올라온다).
  SUBCONSCIOUS_TICK = 'SUBCONSCIOUS_TICK',
  // 자동 보고서 윤문 — 실패해도 원본을 그대로 내보내는 best-effort 경로라,
  // 원장이 없으면 "윤문이 안 먹은 날" 이 겉으로 드러나지 않는다.
  REPORT_HUMANIZE = 'REPORT_HUMANIZE',
  // 주간 선호 학습 — 추론 실패도 skip 으로 수렴하는 경로라(task 의 skip 분기 5개 중 하나),
  // 원장이 없으면 "신호가 없어서 조용했다" 와 "모델 호출이 죽었다" 가 집계상 같아진다.
  AUTOPILOT_PREFERENCE_LEARNING_CRON = 'AUTOPILOT_PREFERENCE_LEARNING_CRON',
  // 공고 피드 자동 수집분의 갭 분석 — 수동 멘션(SLACK_MENTION_CAREER_MATE)과 구분해 집계한다.
  // 이 트리거로 들어온 실행은 목표 공고 저장·주제 선택 카드 생성 부수효과를 건너뛴다
  // (자동 수집물을 목표로 저장하면 사용자가 등록한 목표 공고가 밀려나고, 대기 카드가
  // 살아 있으면 사용자의 다음 응답을 가로챈다).
  AUTOPILOT_JOB_FEED_GAP_CRON = 'AUTOPILOT_JOB_FEED_GAP_CRON',
  // CAREER_MATE 의 사람이 직접 부르지 않은 경로 셋 — 이전엔 전부 SLACK_MENTION_CAREER_MATE 로
  // 남아 원장에서 멘션 사용량이 부풀고 cron 실패가 멘션 실패로 집계됐다.
  // 주간 이력서 보정 cron (resume-calibration-cron consumer).
  RESUME_CALIBRATION_CRON = 'RESUME_CALIBRATION_CRON',
  // 저녁 회고 카드의 성과 반영 승인 (evening-career-reflect applier). 사람이 누르지만 멘션이
  // 아니라 카드 소비라, 실패 시 다시 누를 수 없다는 점이 멘션과 다르다.
  EVENING_CAREER_REFLECT_APPROVAL = 'EVENING_CAREER_REFLECT_APPROVAL',
  // 포트폴리오 사이트 발행 autopilot — 프로필이 없어 새로 만들 때만 원장에 남는다.
  AUTOPILOT_PORTFOLIO_PUBLISH_CRON = 'AUTOPILOT_PORTFOLIO_PUBLISH_CRON',
  // 주간 knowledge-lint 의 L4 모순 판정 회차(CONTRADICTION_JUDGE). 판정 usecase 는 모듈 순환으로
  // AgentRunService 를 못 받아, autopilot task 가 회차 단위로 감싼다.
  AUTOPILOT_KNOWLEDGE_LINT_CRON = 'AUTOPILOT_KNOWLEDGE_LINT_CRON',
  // 주간 투자 파라미터 자동 조정. 탐색은 자식 프로세스가 하고, 이 실행은 선점·기동·알림 묶음을 감싼다.
  AUTOPILOT_PARAM_TUNE_CRON = 'AUTOPILOT_PARAM_TUNE_CRON',
  // 주간 docs-sync-audit 의 Layer 2 LLM 호출(DOCS_AUDIT_OPTIMIZER/EVALUATOR) — 호출마다 한 행.
  // `_CRON` 을 붙이지 않는다: 문서 수정 후보가 있는 주에만 호출되는 파생 호출이라, 자율 워커로
  // 분류되면 후보 없는 주가 끼는 순간 원장 정지 판정(stall.ts)이 거짓 경고를 낸다.
  DOCS_AUDIT_LAYER2 = 'DOCS_AUDIT_LAYER2',
  // 실험 판정 시에만 호출하는 내부 제안. 비호출 기간을 정지로 오인하지 않게 cron 접미사를 피한다.
  REELS_FORMAT_DECISION = 'REELS_FORMAT_DECISION',
}

// worker 를 고른 경로. 셋을 구분하지 않으면 원장에서 분류기 성적을 낼 수 없다 —
// 슬래시(hint)와 별명(nickname)은 분류기를 아예 타지 않으므로 채점 대상이 아닌데,
// 함께 섞이면 분류기가 실제보다 잘하거나 못하는 것처럼 보인다.
// memory: 과거 같은 요청의 담당으로 LLM 없이 정한 회차(라우팅 기억 단축).
export type RoutedVia =
  // eslint-disable-next-line no-restricted-syntax -- 기존 라우팅 경로 문자열 계약을 확장한다.
  'classifier' | 'hint' | 'nickname' | 'memory' | 'pattern';

// payload 는 JSON 직렬화 가능한 임의 데이터 (object / array / primitive).
// caller 가 domain 객체를 그대로 넘기도록 unknown 으로 두고, Prisma 저장 경계에서만 InputJsonValue 로 cast.
export interface EvidenceInput {
  sourceType: string;
  sourceId: string;
  url?: string;
  title?: string;
  excerpt?: string;
  payload: unknown;
}

// V3 phase loop chain audit — AgentRun.parentId 로 연결된 root → leaf 순회 결과.
// rootRunId = 0 일 때만 자기 자신. children 이 있으면 depth=1, 2 ... 로 깊이 증가.
// 사이클은 schema 상 존재 불가 (parentId → id 단방향) 지만 application 안전망으로 maxDepth 가드.
// Slack chain 메시지 / /retry-run chain replay / CEO drift R&D 입력의 공통 회복 단위.
export interface AgentRunChainNode {
  id: number;
  parentId: number | null;
  agentType: string;
  status: AgentRunStatus;
  startedAt: Date;
  endedAt: Date | null;
  // 0 = root, 1 = direct child, 2 = grandchild ... maxDepth 초과 row 는 결과에서 제외.
  depth: number;
}
