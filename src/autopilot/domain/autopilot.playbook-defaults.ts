// Daily Eval 기본 스케줄 — 기존 src/daily-eval/domain/daily-eval.type.ts 에서 승계.
// 19:40 — 모의투자 내일 추천(19:30)이 끝난 뒤 저녁 마감 한 통이 "내일 예정" 을 싣도록 (2026-10-08 사용자 결정).
// 추천을 당기지 않는 이유는 DEFAULT_PAPER_RECOMMEND_CRON 주석 — 재료인 유니버스 수집(18:30)과 재시도 여유 뒤라서다.
// 같은 그룹(evening) 네 항목이 이 상수를 함께 쓰므로 그룹 전체가 옮겨진다(validatePlaybook 의 그룹 시각 일치).
export const DEFAULT_DAILY_EVAL_CRON = '40 19 * * *';
export const DEFAULT_DAILY_EVAL_TIMEZONE = 'Asia/Seoul';

// Morning Briefing 기본 스케줄 — 기존 src/morning-briefing/domain/morning-briefing.type.ts 승계.
export const DEFAULT_MORNING_BRIEFING_CRON = '30 8 * * *';
export const DEFAULT_MORNING_BRIEFING_TIMEZONE = 'Asia/Seoul';

// CTO 배정 + PO Shadow 검토 기본 스케줄 — 매일 13:00 KST(점심 직후, 아침 plan 의 오후 태스크 대상).
export const DEFAULT_NOON_REVIEW_CRON = '0 13 * * *';
export const DEFAULT_NOON_REVIEW_TIMEZONE = 'Asia/Seoul';

// Weekly Summary 기본 스케줄 — 기존 src/weekly-summary/domain/weekly-summary.type.ts 승계.
// 매주 금요일 17:00 KST — worklog(주간) + CEO meta 체인.
export const DEFAULT_WEEKLY_SUMMARY_CRON = '0 17 * * 5';
export const DEFAULT_WEEKLY_SUMMARY_TIMEZONE = 'Asia/Seoul';

// Impact Report 기본 스케줄 — 기존 src/impact-report-cron/domain/impact-report-cron.type.ts 승계.
// 매주 토요일 09:00 KST — Weekly Summary(금) / Daily Eval(매일) 과 겹치지 않는 시간대.
export const DEFAULT_AI_TOOL_WEEKLY_CRON = '30 8 * * 1';
export const DEFAULT_AI_TOOL_WEEKLY_TIMEZONE = 'Asia/Seoul';

export const DEFAULT_IMPACT_REPORT_CRON = '0 9 * * 6';
export const DEFAULT_IMPACT_REPORT_TIMEZONE = 'Asia/Seoul';

// Run Retro 기본 스케줄 — 매주 월 09:00 KST(한 주 시작 시점에 지난 7일 실행 통계 회고).
export const DEFAULT_CUJ_CHECK_CRON = '10 9 * * *';
export const DEFAULT_CUJ_CHECK_TIMEZONE = 'Asia/Seoul';

export const DEFAULT_RUN_RETRO_CRON = '0 9 * * 1';
export const DEFAULT_RUN_RETRO_TIMEZONE = 'Asia/Seoul';

// 월요일 목표 점검 — run-retro·idea-triage(09:00)와 cuj-check(09:10)를 피해 09:15에 보낸다.
export const DEFAULT_GOAL_CHECKIN_CRON = '15 9 * * 1';
export const DEFAULT_GOAL_CHECKIN_TIMEZONE = 'Asia/Seoul';

// 월요일 우선순위 결과 확인 — 목표 점검(09:15) 바로 뒤.
export const DEFAULT_PRIORITY_RECORD_CHECKIN_CRON = '20 9 * * 1';
export const DEFAULT_PRIORITY_RECORD_CHECKIN_TIMEZONE = 'Asia/Seoul';

// Run Sweeper 기본 스케줄 — 매시간 :50. 좀비 IN_PROGRESS 를 FAILED 로 정리하고 콘솔에
// run.finished/state.changed 를 발행한다. 주 1회면 SSE 로만 갱신되는 라이브 콘솔이 최대 6일
// "일하는 중" 오표시되므로, 매시간으로 지연을 ~1h 로 단축. 좀비 0건이면 skip(무발송)이라 스팸 없음.
export const DEFAULT_RUN_SWEEPER_CRON = '50 * * * *';
export const DEFAULT_RUN_SWEEPER_TIMEZONE = 'Asia/Seoul';

// 오늘의 공부 체인 — 브리프(07:30, study-brief-cron.type.ts) → 적용 판정(08:05) · 딥다이브(08:10).
// 아침 한 통(08:30)이 "공부" 한 줄로 싣도록 그 전에 끝낸다(2026-10-08 사용자 결정).
// 브리프가 Hermes 12분 + CTO 판정으로 최악 30분(08:00) 걸리므로 뒤 두 단계는 그 뒤에 둔다.
// 두 단계는 서로 기대지 않고 각자 "48시간 안의 가장 오래된 미처리 브리프" 를 집는다 — 브리프가
// 늦게 끝난 날은 다음 날 회차가 처리하고, 브리프가 사라지지는 않는다. 5분 어긋낸 것은 둘 다
// 모델을 불러 같은 순간 출발을 피하려는 것이다.
export const DEFAULT_STUDY_DEEPDIVE_CRON = '10 8 * * *';
export const DEFAULT_STUDY_DEEPDIVE_TIMEZONE = 'Asia/Seoul';
export const DEFAULT_STUDY_APPLICABILITY_CRON = '5 8 * * *';
export const DEFAULT_STUDY_APPLICABILITY_TIMEZONE = 'Asia/Seoul';

// 평일 09:00 KST 아이디어 채널 신규 글 판정.
export const DEFAULT_IDEA_TRIAGE_CRON = '0 9 * * 1-5';
export const DEFAULT_IDEA_TRIAGE_TIMEZONE = 'Asia/Seoul';

// Knowledge Lint 기본 스케줄 — 매주 일 10:00 KST(run-retro 월 09:00 과 시간 분리).
// episodic-memory 규모가 작아 일간은 과함 → 주간 무결성 점검.
export const DEFAULT_KNOWLEDGE_LINT_CRON = '0 10 * * 0';
// 주간 세션 기억 색인 청소. knowledge-lint(10:00) 앞에 단독 그룹으로 둔다 —
// 같은 시각에 붙이면 그룹 첫 항목 id 가 발송 가드 키를 이루어 기존 키가 바뀐다.
export const DEFAULT_MEMORY_VACUUM_CRON = '0 9 * * 0';
export const DEFAULT_MEMORY_VACUUM_TIMEZONE = 'Asia/Seoul';
export const DEFAULT_KNOWLEDGE_LINT_TIMEZONE = 'Asia/Seoul';

// docs-sync-audit 기본 스케줄 — 매주 일 11:00 KST (knowledge-lint 일 10:00 과 1시간 분리).
export const DEFAULT_DOCS_AUDIT_CRON = '0 11 * * 0';
export const DEFAULT_DOCS_AUDIT_TIMEZONE = 'Asia/Seoul';

// Preference Learning 기본 스케줄 — 매주 일 12:00 KST(docs-audit 일 11:00 과 1시간 분리).
export const DEFAULT_PREFERENCE_LEARNING_CRON = '0 12 * * 0';
export const DEFAULT_PREFERENCE_LEARNING_TIMEZONE = 'Asia/Seoul';

// Ops Supervisor 기본 스케줄 — 매월 1일 09:00 KST(지난 30일 품질 리뷰).
export const DEFAULT_OPS_SUPERVISOR_CRON = '0 9 1 * *';
export const DEFAULT_OPS_SUPERVISOR_TIMEZONE = 'Asia/Seoul';

// 주식 모니터링 기본 스케줄 — 국내 장 마감·지연 시세 반영 후 평일 17:10 KST.
export const DEFAULT_STOCK_MONITOR_CRON = '10 17 * * 1-5';
export const DEFAULT_STOCK_MONITOR_TIMEZONE = 'Asia/Seoul';

// 모의투자 일일 평가 기본 스케줄 — 국내 장 마감·시세 적재 이후 평일 17:40 KST.
export const DEFAULT_PAPER_TRADING_CRON = '40 17 * * 1-5';
export const DEFAULT_PAPER_TRADING_TIMEZONE = 'Asia/Seoul';

// KRX 유니버스 동기화·증분 시세 수집 — 감시/모의투자 평가 이후 매일 18:30 KST.
export const DEFAULT_UNIVERSE_SWEEP_CRON = '30 18 * * *';
export const DEFAULT_UNIVERSE_SWEEP_TIMEZONE = 'Asia/Seoul';

// 모의투자 추천 — 평일 유니버스 수집 완료와 재시도 여유 뒤 19:30 KST.
export const DEFAULT_PAPER_RECOMMEND_CRON = '30 19 * * 1-5';
export const DEFAULT_PAPER_RECOMMEND_TIMEZONE = 'Asia/Seoul';

// 모의투자 주문 체결 — 평일 09:00~15:59 10분 주기. 실제 처리 창은 usecase가 판정한다.
export const DEFAULT_PAPER_ORDER_FILL_CRON = '*/10 9-15 * * 1-5';
export const DEFAULT_PAPER_ORDER_FILL_TIMEZONE = 'Asia/Seoul';

// 모의투자 장중 손절 — 평일 09:00~15:59 5분 주기. 실제 처리 창(09:30~15:20)은 usecase가 판정한다.
// 종가 밴드(17:40)만으로는 장중 급락을 못 잡아 -18% 에서야 판정된 사례가 있다.
//
// 🔴 `*/5` 가 아니라 `2-57/5` 인 이유: 바로 위 체결기가 `*/10` 이라 `*/5` 로 두면 정각·10분·
// 20분… 마다 두 슬롯이 동시에 발화한다. 장중 손절은 주문을 만든 뒤 같은 회차 안에서
// 현재가로 체결하는데, 그 찰나에 체결기가 같은 주문을 집어 **시가**로 체결해 버릴 수 있다.
// 2분 어긋내면 두 cron 의 발화 분(0·10·20…과 2·7·12…)이 영원히 겹치지 않는다.
//
// ⚠️ 다만 **발화 시각이 겹치지 않는 것과 실행이 겹치지 않는 것은 다르다.** 오프셋은 두 job 이
// 같은 순간에 큐에 들어가는 것만 막는다. autopilot 워커가 한 번에 하나만 처리하던 동안에는
// 그것으로 충분했지만, 동시 처리 수를 올린 뒤(#530)에는 둘이 긴 작업 뒤에 나란히 밀렸다가
// 같이 출발할 수 있다. 그래서 실행 자체를 아래 목록으로 배타 처리한다.
export const DEFAULT_PAPER_INTRADAY_STOP_CRON = '2-57/5 9-15 * * 1-5';
export const DEFAULT_PAPER_INTRADAY_STOP_TIMEZONE = 'Asia/Seoul';

// 서로 겹쳐 실행되면 안 되는 autopilot 그룹. 위 오프셋이 표현하던 불변식을 실행 단계에서
// 지킨다 — 체결기가 장중 손절이 막 만든 PENDING SELL 을 집으면 현재가가 아니라 당일 시가로
// 체결해(`fill-pending-orders.usecase.ts` 의 `todayBar.open`) 원장에 틀린 가격이 남는다.
//
// 목록에 없는 그룹끼리는 그대로 동시에 돈다 — 굶김을 줄이려고 올린 동시성을 되돌리지 않는다.
export const MUTUALLY_EXCLUSIVE_AUTOPILOT_GROUPS: readonly string[] = [
  'paper-order-fill',
  'paper-intraday-stop',
];

// 모의투자 추천 성적 — 금요일 20:10 KST 주 1회.
//
// 채점은 당일 종가에 의존한다. 청산일·평가기준일의 `DailyPrice` 와 `BenchmarkDailyClose` 가
// 있어야 그날 청산된 추천의 초과수익과 보유 중 추천의 미실현 수익률이 나온다. 그런데 그 데이터를
// 적재하는 `universe-sweep` 은 18:30 에 시작해 실측 18:39 에 끝난다. 채점을 그보다 앞에 두면
// **매주 성적표에서 그날 몫이 통째로 결손·미산출로 빠진다.**
// 수집(18:39)과 추천(19:30) 이 모두 끝난 뒤로 둔다.
export const DEFAULT_PAPER_SCORE_CRON = '10 20 * * 5';
export const DEFAULT_PAPER_SCORE_TIMEZONE = 'Asia/Seoul';

// 투자 파라미터 주간 자동 조정 — 토요일 02:00 KST. 시세 수집·추천이 모두 끝난 금요일 밤 이후라
// 재생 입력이 확정돼 있고, 탐색이 한 시간 가까이 걸려도 월요일 장 전에 끝난다.
export const DEFAULT_PARAM_TUNE_CRON = '0 2 * * 6';
export const DEFAULT_PARAM_TUNE_TIMEZONE = 'Asia/Seoul';

// Preview Sweeper 기본 스케줄 — 10분마다. 만료 카드는 목록(findAllOpen)에서는 즉시 빠지지만
// 콘솔이 구독하는 approval.resolved 는 이 스위퍼가 돌 때만 발행된다. 매시간이면 SESSION_INJECT
// TTL(30분)이 지난 카드가 최대 1시간 동안 콘솔 화면에 남아, 눌러도 서버가 거절하는 유령 버튼이 됐다.
export const DEFAULT_PREVIEW_SWEEPER_CRON = '*/10 * * * *';
export const DEFAULT_PREVIEW_SWEEPER_TIMEZONE = 'Asia/Seoul';

// 주식 알림 사후 채점 기본 스케줄 — 모니터링 이후 평일 18:00 KST.
export const DEFAULT_STOCK_ALERT_SCORING_CRON = '0 18 * * 1-5';
export const DEFAULT_STOCK_ALERT_SCORING_TIMEZONE = 'Asia/Seoul';

// 스크리닝 사후 채점 기본 스케줄 — 유니버스 시세 수집(18:30) 뒤, 추천(19:30) 앞.
// 수집보다 먼저 돌면 그날 봉이 없어 전건이 미도래로 빠지고 채점이 하루 밀린다.
// 주간 성적 카드. paper-score(금 20:10) 직후에 두어 투자 성적표가 한 자리에 모인다.
export const DEFAULT_SCREENING_SCORECARD_CRON = '20 20 * * 5';
export const DEFAULT_SCREENING_SCORECARD_TIMEZONE = 'Asia/Seoul';
export const DEFAULT_SCREENING_OUTCOME_SCORING_CRON = '0 19 * * 1-5';
export const DEFAULT_SCREENING_OUTCOME_SCORING_TIMEZONE = 'Asia/Seoul';

// 미국 주식 모니터링 기본 스케줄 — 미국 정규장 마감 30분 후 평일 16:30 ET.
export const DEFAULT_STOCK_MONITOR_US_CRON = '30 16 * * 1-5';
export const DEFAULT_STOCK_MONITOR_US_TIMEZONE = 'America/New_York';

// PR 리뷰 루프 스윕 — 3분 주기. 할 일 없으면 skip 하므로 알림 스팸은 없다.
//
// 15분 → 5분: 이 레포의 PR 수명이 30분 남짓이라(#196 34분, #197 35분) 15분 주기면 리뷰 기회가
// 1~2회뿐이고, 그중 한 번이라도 모델 호출이 실패하면 그 PR 은 리뷰 없이 머지된다
// (2026-07-31 실측: 08:01 스윕 실패 → 다음 기회 08:45 에는 두 PR 다 이미 머지됨).
//
// 5분 → 3분: PR 수명이 더 짧아졌다 — 2026-08-06 실측 8건 중 #250 이 4분(05:29 열림 → 05:33
// 머지), #249 가 8분. 5분 주기는 착수 대기만 27초~4분이라(실측) 리뷰가 머지를 못 따라간다.
// 3분을 하한으로 잡은 근거는 스윕 1회 실측 소요 28~142초 — 주기가 소요를 밑돌면 다음 회차가 앞 회차가
// 끝나기 전에 시작된다(autopilot-cron 큐는 동시 2개, worker-options.constant.ts). 겹친 회차는 스윕 task 의
// running 가드가 skip 하므로 그만큼 리뷰 기회가 빠져 실효 주기가 오히려 흔들린다. 2분은 실측
// 8건 중 2건(130·142초)이 주기를 넘겨 그 상태가 상시화되므로, 최대 소요를 덮는 3분을 쓴다.
// 열린 PR 이 없으면 GitHub 조회만 하고 끝나므로(실측 14~47초, LLM 미호출) 주기를 줄이는 비용은 작다.
export const DEFAULT_PR_REVIEW_SWEEP_CRON = '*/3 * * * *';
export const DEFAULT_PR_REVIEW_SWEEP_TIMEZONE = 'Asia/Seoul';

export const DEFAULT_REELS_PUBLISH_OFFER_CRON = '*/15 9-23 * * *';
export const DEFAULT_REELS_PUBLISH_OFFER_TIMEZONE = 'Asia/Seoul';
export const DEFAULT_INSTAGRAM_TOKEN_CHECK_CRON = '0 9 * * *';
export const DEFAULT_INSTAGRAM_TOKEN_CHECK_TIMEZONE = 'Asia/Seoul';
export const DEFAULT_VACATION_YEARLY_GRANT_CRON = '5 9 * * 1-5';
export const DEFAULT_VACATION_YEARLY_GRANT_TIMEZONE = 'Asia/Seoul';
// 인사이트 수집은 하루 내내 매시 20분. 스토리 지표는 게시 24시간 뒤 사라져 20~24시간 구간이 새벽에 걸린다.
// 20분은 게시 offer(*/15)·토큰 점검(09:00)과 겹치지 않게 고른 값이다.
export const DEFAULT_REELS_INSIGHTS_COLLECT_CRON = '20 * * * *';
export const DEFAULT_REELS_INSIGHTS_COLLECT_TIMEZONE = 'Asia/Seoul';
export const DEFAULT_REELS_INSIGHTS_WEEKLY_CRON = '30 9 * * 1';
export const DEFAULT_REELS_INSIGHTS_WEEKLY_TIMEZONE = 'Asia/Seoul';
export const DEFAULT_REELS_FORMAT_DECIDE_CRON = '0 7 * * *';
export const DEFAULT_REELS_FORMAT_DECIDE_TIMEZONE = 'Asia/Seoul';

// 포트폴리오 사이트 발행 — 매일 23:00 KST.
//
// 저녁 회고(DEFAULT_DAILY_EVAL_CRON, 19:40)가 경력 프로필을 갱신하고 그 승인 카드가 눌릴
// 여유를 4시간 둔 뒤 발행한다. 승인이 안 눌린 날은 이전 프로필을 다시 밀어 넣지만
// slug 멱등이라 중복 항목이 생기지 않는다.
// 워밍업 시간대(08~24시) 안이라 사이트가 깨어 있는 시각이기도 하다.
export const DEFAULT_PORTFOLIO_PUBLISH_CRON = '0 23 * * *';
export const DEFAULT_PORTFOLIO_PUBLISH_TIMEZONE = 'Asia/Seoul';

// 포트폴리오 사이트(Portfolio OS) 워밍업 — 5분 주기, 08~24시(KST)만.
//
// 사이트 API 는 Render 무료 플랜이라 15분 유휴면 잠들고, 깨어나는 첫 요청이 18.4초 걸린다
// (2026-08-18 실측). 주기가 유휴 기준 15분보다 짧아야 잠들기 전에 깨울 수 있다.
// 10분이 아니라 5분인 이유: 서버 재시작이 정각과 겹쳐 한 회차가 빠지면 10분 주기는 간격이 20분이 돼
// 잠들고, 잠든 뒤에는 429 가 몇 시간씩 이어졌다(2026-12-30 11:20 회차 누락 → 다음 날 08:20 까지 실패).
//
// 시간대를 24시간으로 넓히지 않는 이유 — 무료 플랜은 워크스페이스당 월 750 인스턴스 시간이고,
// 소진하면 그 달이 끝날 때까지 무료 웹 서비스 전체가 정지된다. 잠든 동안은 시간을 소비하지
// 않으므로 워밍업 범위가 곧 과금 시간이다: 24시간 상시는 31일 달에 744시간(여유 6시간)이라
// 무료 서비스를 하나만 더 만들어도 초과하고, 08~24시는 496시간(여유 254시간)이다.
export const DEFAULT_PORTFOLIO_WARMUP_CRON = '*/5 8-23 * * *';
export const DEFAULT_PORTFOLIO_WARMUP_TIMEZONE = 'Asia/Seoul';

// 주 1회였을 때는 스냅샷이 최대 7일 낡은 채로 남아, 그 사이 만든 스킬·규칙은 새 PC 에서 손으로
// 채워야 했다. export 는 변경이 없으면 커밋조차 하지 않으므로 매일 돌려도 히스토리가 늘지 않는다.
export const DEFAULT_AI_CLI_ENV_SNAPSHOT_CRON = '0 19 * * *';
export const DEFAULT_AI_CLI_ENV_SNAPSHOT_TIMEZONE = 'Asia/Seoul';
export const DEFAULT_AI_CLI_ENV_APPLY_CRON = '0 10 * * *';
export const DEFAULT_AI_CLI_ENV_APPLY_TIMEZONE = 'Asia/Seoul';

// 백엔드 채용공고 자동 수집 — 아침 카드(morning-briefing, 08:30)보다 앞서 돌아
// 결과를 미리 적재한다.
export const DEFAULT_JOB_FEED_CRON = '0 7 * * 1-5';
export const DEFAULT_JOB_FEED_TIMEZONE = 'Asia/Seoul';
// 갭 분석은 모델을 부르므로 수집(job-feed)과 다른 슬롯에 둔다 — 같은 슬롯에 묶으면
// 그룹 잠금 시간 예산(모델 호출 1회분)을 넘긴다.
export const DEFAULT_JOB_FEED_GAP_CRON = '30 7 * * 1-5';
export const DEFAULT_JOB_FEED_GAP_TIMEZONE = 'Asia/Seoul';

// 주간 블로그 수정률 보고 — 발행한 글을 사람이 얼마나 다시 썼는지. 주간 실행 회고(월 09:00)
// 뒤에 둔다. 같은 아침에 함께 읽히되 슬롯을 나눠 그룹 잠금 시간을 다투지 않는다.
export const DEFAULT_BLOG_REVISION_REPORT_CRON = '30 9 * * 1';
export const DEFAULT_BLOG_REVISION_REPORT_TIMEZONE = 'Asia/Seoul';

export const DEFAULT_HUMANIZE_RESEARCH_CRON = '0 10 * * 1';
export const DEFAULT_HUMANIZE_RESEARCH_TIMEZONE = 'Asia/Seoul';

// 공휴일 동기화 기본 스케줄 — 매주 월 05:00 KST. 아무도 보지 않는 시각에 둔다(알림을 내는
// 작업이 아니고, 같은 월요일의 Run Retro 09:00 과 겹치지 않는다). 주 1회인 것은 임시공휴일이
// 중간에 지정되기 때문이다 — 연 1회면 그 해의 임시공휴일이 다음 해까지 달력에 안 뜬다.
export const DEFAULT_SCHEDULE_REMINDER_CRON = '*/5 * * * *';
export const DEFAULT_SCHEDULE_REMINDER_TIMEZONE = 'Asia/Seoul';
export const DEFAULT_SCHEDULE_COLLECT_CRON = '*/30 9-19 * * 1-5';
export const DEFAULT_SCHEDULE_COLLECT_TIMEZONE = 'Asia/Seoul';

export const DEFAULT_HOLIDAY_SYNC_CRON = '0 5 * * 1';
export const DEFAULT_HOLIDAY_SYNC_TIMEZONE = 'Asia/Seoul';
