import {
  plainToInstance,
  Transform,
  TransformFnParams,
  Type,
} from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateIf,
  validateSync,
} from 'class-validator';

// validateEnv 는 plainToInstance 를 `enableImplicitConversion: true` 로 호출한다.
// 이 옵션은 class-transformer 가 design:type 메타데이터(여기서는 Number)로 값을
// 먼저 강제 변환한 뒤에야 커스텀 @Transform 콜백을 부른다 — 그래서 콜백 인자
// `value` 는 이미 Number('')=0 으로 바뀐 뒤의 값이고, `value === ''` 비교는
// 항상 거짓이 된다. (`@Transform(({ value }) => value === '' ? undefined : value)`
// 형태로 먼저 짰다가 ts-node 로 직접 재현해 이 사실을 확인했다 — 빈 문자열이
// 실제로는 전혀 걸러지지 않고 그대로 0 이 나왔다.) 강제 변환 이전의 원본 문자열은
// `obj[key]` 로만 볼 수 있으므로, 판정은 반드시 obj[key] 기준이어야 한다.
const normalizeOptionalNumberEnv = ({
  obj,
  key,
}: TransformFnParams): number | undefined => {
  const raw = obj[key];
  return raw === '' ? undefined : Number(raw);
};

export class EnvironmentVariables {
  // 인스타 릴스 공개 게시 제안·토큰 점검. 명시적으로 true 일 때만 활성화한다.
  @IsOptional()
  @IsString()
  INSTAGRAM_PUBLISH_ENABLED?: string;

  // 활성화 시 필수인 Meta 앱 ID. 토큰 재동의 점검에도 쓴다.
  @ValidateIf(
    (environment: EnvironmentVariables) =>
      environment.INSTAGRAM_PUBLISH_ENABLED === 'true',
  )
  @IsString()
  @IsNotEmpty()
  META_APP_ID?: string;

  // 활성화 시 필수인 Meta 앱 비밀값. 앱 토큰 구성에 쓴다.
  @ValidateIf(
    (environment: EnvironmentVariables) =>
      environment.INSTAGRAM_PUBLISH_ENABLED === 'true',
  )
  @IsString()
  @IsNotEmpty()
  META_APP_SECRET?: string;

  // 활성화 시 필수인 페이지 토큰. Graph 게시·조회에 쓴다.
  @ValidateIf(
    (environment: EnvironmentVariables) =>
      environment.INSTAGRAM_PUBLISH_ENABLED === 'true',
  )
  @IsString()
  @IsNotEmpty()
  META_PAGE_TOKEN?: string;

  // 활성화 시 필수인 인스타 사용자 ID.
  @ValidateIf(
    (environment: EnvironmentVariables) =>
      environment.INSTAGRAM_PUBLISH_ENABLED === 'true',
  )
  @IsString()
  @IsNotEmpty()
  INSTAGRAM_USER_ID?: string;

  // Hermes 릴스 출력 폴더. 비우면 ~/Desktop/skill-jaengyi-reels.
  @IsOptional()
  @IsString()
  SKILL_REELS_OUT_ROOT?: string;

  @IsNumber()
  @Min(1)
  @Max(65535)
  PORT: number = 3000;

  @IsString()
  REDIS_HOST!: string;

  @IsNumber()
  @Min(1)
  @Max(65535)
  REDIS_PORT!: number;

  // DATABASE_URL 은 이 프로젝트의 필수 인프라(Prisma + PostgreSQL) 구성요소다.
  // 강제 지점은 앱 부팅 시 class-validator 검증이다. `pnpm install`(prisma generate) 은 schema 파싱만 하므로 DATABASE_URL 없이도 성공한다.
  // 실제 DB 연결은 PrismaService 의 lazy connect 로 처리되므로, DB 가 일시적으로 다운돼도 앱 부팅은 통과하고 첫 쿼리 시점에서 에러가 드러난다.
  @IsString()
  @Matches(/^postgres(ql)?:\/\//, {
    message:
      'DATABASE_URL은 postgres:// 또는 postgresql:// 로 시작해야 합니다.',
  })
  DATABASE_URL!: string;

  // Slack 봇 토큰 (이대리 — Socket Mode). 3개 모두 설정된 경우에만 SlackService 가 기동된다.
  // 미설정 시 앱은 정상 부팅되며 Slack 관련 기능만 비활성화된다.
  @IsOptional()
  @IsString()
  SLACK_BOT_TOKEN?: string;

  @IsOptional()
  @IsString()
  SLACK_APP_TOKEN?: string;

  @IsOptional()
  @IsString()
  SLACK_SIGNING_SECRET?: string;

  // GitHub Personal Access Token. 미설정 시 GitHub 커넥터 호출 시점에 친절한 예외로 빠진다 (앱 부팅엔 영향 없음).
  @IsOptional()
  @IsString()
  GITHUB_TOKEN?: string;

  // PR 리뷰 루프가 PR 에 쓰는 일(인라인 지적·묶음 코멘트·위험 지도·스레드 resolve)만 맡는 봇 계정.
  // 셋 다 있어야 켜지고, GITHUB_REVIEW_BOT_REPOS(콤마 구분 owner/repo)에 적힌 레포에서만 봇으로 쓴다.
  // 그 밖의 레포와 조회는 GITHUB_TOKEN 계정 그대로. 봇은 그 레포에 Write 이상 collaborator 여야 한다.
  // 봇 레포는 PR_REVIEW_INLINE_REPOS 에 없어도 PR 리뷰 스윕 대상이고, 작성자를 가리지 않는다.
  @IsOptional()
  @IsString()
  GITHUB_REVIEW_BOT_TOKEN?: string;

  @IsOptional()
  @IsString()
  GITHUB_REVIEW_BOT_LOGIN?: string;

  @IsOptional()
  @IsString()
  GITHUB_REVIEW_BOT_REPOS?: string;

  // Video Watch 외부 분석 스크립트 경로. 미설정 또는 파일 없음이면 해당 워커만 비활성화된다.
  @IsOptional()
  @IsString()
  WATCH_SCRIPT_PATH?: string;

  // Notion integration token + 조회할 task DB ID 콤마 구분 리스트.
  // 미설정 시 Notion 커넥터 호출 시 친절한 예외 (앱 부팅엔 영향 없음).
  @IsOptional()
  @IsString()
  NOTION_TOKEN?: string;

  @IsOptional()
  @IsString()
  NOTION_TASK_DB_IDS?: string;

  // 다른 워크스페이스(회사) task DB 용 통합 토큰 + DB ID 콤마 리스트. 통합은 자기 워크스페이스만 읽으므로
  // 별도 토큰이 필요하다. 업무 조회·상태 확인에만 쓰고 쓰기에는 쓰지 않는다. 미설정 시 이 DB 들은 skip.
  @IsOptional()
  @IsString()
  NOTION_WORK_TOKEN?: string;

  @IsOptional()
  @IsString()
  NOTION_WORK_TASK_DB_IDS?: string;

  // Daily Plan write back 용 별도 DB (선택). 미설정 시 NOTION_TASK_DB_IDS 첫 번째 DB 를 재사용.
  @IsOptional()
  @IsString()
  NOTION_DAILY_PLAN_DATABASE_ID?: string;

  // BLOG 자연어 초안 발행 enrich — Notion "블로그 초안" DB property 이름.
  // 미설정 시 기존 기본값(상태/발행일/태그/요약, 상태값 발행)을 사용한다.
  @IsOptional()
  @IsString()
  BLOG_NOTION_PROP_STATUS?: string;

  @IsOptional()
  @IsString()
  BLOG_NOTION_PROP_PUBLISHED_AT?: string;

  @IsOptional()
  @IsString()
  BLOG_NOTION_PROP_TAGS?: string;

  @IsOptional()
  @IsString()
  BLOG_NOTION_PROP_SUMMARY?: string;

  @IsOptional()
  @IsString()
  BLOG_NOTION_STATUS_PUBLISHED_VALUE?: string;

  @IsOptional()
  @IsString()
  PORTFOLIO_SITE_URL?: string;

  @IsOptional()
  @IsString()
  PORTFOLIO_AUTOMATION_TOKEN?: string;

  @IsOptional()
  @IsString()
  PORTFOLIO_ANONYMIZED_OWNERS?: string;

  @IsOptional()
  @IsString()
  BLOG_PUBLISH_REPO?: string;

  @IsOptional()
  @IsString()
  BLOG_PUBLISH_BRANCH?: string;

  @IsOptional()
  @IsString()
  BLOG_MASK_FORBIDDEN_TERMS?: string;

  @IsOptional()
  @IsString()
  BLOG_NOTION_STATUS_DRAFT_VALUE?: string;

  // 편집 단계가 '발행 부적합' 으로 판정한 초안을 옮길 Notion 상태값. 미설정이면 '보류'.
  // Notion select 옵션 이름과 글자가 정확히 같아야 한다.
  @IsOptional()
  @IsString()
  BLOG_NOTION_STATUS_HOLD_VALUE?: string;

  // Notion 블로그 초안의 GitHub 발행 승인 카드를 저녁 evening digest에 추가한다.
  // `false` 문자열이면 skip, 미설정이면 활성(기본 ON).
  @IsOptional()
  @IsString()
  BLOG_GITHUB_PUBLISH_ENABLED?: string;

  // 오늘의 공부를 블로그 초안으로 펼치는 딥다이브 확장(매일 08:10).
  // `false` 문자열이면 skip, 미설정이면 활성(기본 ON).
  @IsOptional()
  @IsString()
  STUDY_DEEPDIVE_ENABLED?: string;

  // 오늘의 공부 적용 제안 승인 시 issue 를 만들 레포(owner/repo).
  @IsOptional()
  @IsString()
  STUDY_APPLY_ISSUE_REPO?: string;

  // OPS-6 stale data filter — GitHub assigned issue / Notion task DB 의 컷오프 (일 단위).
  // 미설정 시 default 60일. 사용자가 archive 안 한 long-tail 데이터가 매일 prompt 에 누적되는 것을 차단.
  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, {
    message: 'STALE_DATA_CUTOFF_DAYS 는 양의 정수 (예: "60") 만 허용합니다.',
  })
  STALE_DATA_CUTOFF_DAYS?: string;

  // PM 데일리 플랜 정체 태스크 강등 임계값. 미설정 시 default 5일.
  // 최근 plan history 에서 같은 TaskItem.id 가 N일 연속 재등장하면 stalledTasks 로 강등한다.
  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, {
    message: 'PM_STALE_DEMOTE_DAYS 는 양의 정수 (예: "5") 만 허용합니다.',
  })
  PM_STALE_DEMOTE_DAYS?: string;

  // OPS-3 Slack Reaction → Inbox 큐잉 시 트리거 이모지. 미설정 시 default 'raised_hand' (✋).
  // 사용자가 다른 이모지로 바꾸고 싶으면 이 env 만 변경 (예: 'pushpin', 'eyes').
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9_+-]+(::skin-tone-[2-6])?$/, {
    message:
      'SLACK_INBOX_EMOJI 는 Slack 이모지 이름 (예: "eyes") 만 허용합니다 — 이모지 문자·한글·대문자·콜론으로 감싼 값(":eyes:")은 reaction 이벤트와 영영 일치하지 않습니다.',
  })
  SLACK_INBOX_EMOJI?: string;

  // 📌 reaction → Notion task 자동 적재.
  // - SLACK_PUSHPIN_REACTION_EMOJI: 트리거 이모지. 미설정 시 default 'pushpin' (📌).
  //   SLACK_INBOX_EMOJI 와 다른 이모지 권장 (같은 이모지로 두 handler 가 동시 발화하면 의도 혼동).
  // - SLACK_PUSHPIN_REACTION_NOTION_PAGE_ID: 적재 대상 Notion 부모 페이지 id. 미설정 시 service skip.
  //   같은 페이지 트리를 CAREER_LOG_NOTION_PAGE_ID 와 공유해도 OK — 일별 자식 페이지 (YYYY-MM-DD) 공통 key.
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9_+-]+(::skin-tone-[2-6])?$/, {
    message:
      'SLACK_PUSHPIN_REACTION_EMOJI 는 Slack 이모지 이름 (예: "eyes") 만 허용합니다 — 이모지 문자·한글·대문자·콜론으로 감싼 값(":eyes:")은 reaction 이벤트와 영영 일치하지 않습니다.',
  })
  SLACK_PUSHPIN_REACTION_EMOJI?: string;

  @IsOptional()
  @IsString()
  SLACK_PUSHPIN_REACTION_NOTION_PAGE_ID?: string;

  // OPS-2 Webhook 수신부.
  // - WEBHOOK_SECRET: 자체 포맷(/v1/agent/trigger) HMAC-SHA256 키. 미설정 시 모든 요청 거부.
  // - GITHUB_WEBHOOK_SECRET: GitHub 표준(/v1/agent/github) HMAC-SHA256 키. 미설정 시 모든 요청 거부.
  // - GITHUB_WEBHOOK_DEFAULT_SLACK_USER_ID: GitHub payload 에 slackUserId 가 없으므로 자동
  //   발화될 impact-report 의 사용자 컨텍스트 매핑. 미설정 시 GitHub webhook 수신은 200 OK 지만
  //   impact-report 자동 발화는 skip.
  @IsOptional()
  @IsString()
  WEBHOOK_SECRET?: string;

  @IsOptional()
  @IsString()
  GITHUB_WEBHOOK_SECRET?: string;

  @IsOptional()
  @IsString()
  GITHUB_WEBHOOK_DEFAULT_SLACK_USER_ID?: string;

  // Autopilot SP1~SP4 — 선언적 워크데이 + 주간 플레이북 엔진.
  // - AUTOPILOT_OWNER_SLACK_USER_ID: Autopilot 전체 게이트. 미설정 시 비활성.
  // - AUTOPILOT_TARGET: 발송 대상 슬랙 user(U...)/channel(C.../G...) ID. 콤마로 다중 타깃 지원.
  //   미설정 시 OWNER DM. 예: "C1234567890,U9876543210".
  // - AUTOPILOT_INVEST_TARGET: 투자 라인(플레이북 line: 'invest' 10개 항목) 전용 발송 대상.
  //   미설정 시 AUTOPILOT_TARGET. 주식·모의투자 알림만 전용 채널로 뺄 때 쓴다.
  // - AUTOPILOT_CAREER_TARGET: 커리어 라인(line: 'career' — job-feed, job-feed-gap) 전용
  //   발송 대상. 미설정 시 AUTOPILOT_TARGET. 채용공고 카드만 전용 채널로 뺄 때 쓴다.
  // - AUTOPILOT_HARNESS_TARGET: 하네스 라인(line: 'harness' — ai-tool-weekly) 전용 발송 채널.
  //   미설정 시 그 라인은 등록하지 않는다(공통 TARGET 으로 떨어지지 않음).
  // - AUTOPILOT_REVIEW_TARGET: 리뷰 라인(line: 'review' — pr-review-sweep) 전용 발송 대상.
  //   미설정 시 AUTOPILOT_TARGET. PR 리뷰 스윕 요약만 전용 채널로 뺄 때 쓴다.
  // 스케줄 override (각 항목): AUTOPILOT_<ID>_SCHEDULE / _TIMEZONE.
  //   ID = 플레이북 entry id 대문자 + 언더스코어 변환:
  //     daily-eval → DAILY_EVAL, morning-briefing → MORNING_BRIEFING,
  //     weekly-summary → WEEKLY_SUMMARY, impact-report → IMPACT_REPORT.
  //   미설정 시 playbook-defaults.ts 의 DEFAULT_* 상수 사용.
  @IsOptional()
  @IsString()
  AUTOPILOT_OWNER_SLACK_USER_ID?: string;

  // 「피클」 Slack 앱의 봇 user ID. 설정하면 #pickle 등에서 "@피클 ..." 멘션 요청에도 📥 접수 표시를 단다.
  @IsOptional()
  @IsString()
  PICKLE_BOT_USER_ID?: string;

  // 봇-라운지 토론 채널 ID. 토론은 BOT_LOUNGE_PICKLE_ANSWER_THREAD_TS·BOT_LOUNGE_PICKLE_APP_BOT_ID·DOT_BOT_USER_ID·PICKLE_BOT_USER_ID 까지 다섯 값이 모두 있을 때만 활성화된다.
  @IsOptional()
  @IsString()
  BOT_LOUNGE_CHANNEL_ID?: string;

  @IsOptional()
  @IsString()
  BOT_LOUNGE_PICKLE_ANSWER_THREAD_TS?: string;

  @IsOptional()
  @IsString()
  BOT_LOUNGE_PICKLE_APP_BOT_ID?: string;

  @IsOptional()
  @IsString()
  DOT_BOT_USER_ID?: string;

  // 「듀엣」(Claude Duet) Slack 사용자 ID. 설정하면 "@듀엣 ..." 멘션 요청에 📥 접수 표시를 단다.
  @IsOptional()
  @IsString()
  DUET_BOT_USER_ID?: string;

  // 듀엣을 봇-라운지 토론·협업 기본 참가자로 넣는다. 명시적으로 true 일 때만 켠다.
  @IsOptional()
  @IsString()
  BOT_LOUNGE_DUET_ENABLED?: string;

  // 봇-라운지 협업 결과를 .md 로 저장할 폴더의 절대경로. 미설정 시 저장하지 않는다.
  @IsOptional()
  @IsString()
  BOT_LOUNGE_RESULT_DIR?: string;

  // Herdr 앱 엔진 hc(herdr-core) 의 절대경로. 설정하면 Herdr 터미널의 에이전트가 사람을 기다리거나 오류로
  // 멈췄을 때 owner DM 으로 알린다. AUTOPILOT_OWNER_SLACK_USER_ID 도 필요하다. 미설정 시 꺼짐.
  @IsOptional()
  @IsString()
  HERDR_HC_PATH?: string;

  // 「듀엣」 Slack 앱(Duet)의 봇 토큰(xoxb-). 설정하면 owner 계정으로 쓰인 "[듀엣] ..." 스레드 답을
  // Duet 앱 계정으로 같은 스레드에 다시 올린다. AUTOPILOT_OWNER_SLACK_USER_ID 도 필요하다.
  @IsOptional()
  @IsString()
  DUET_SLACK_BOT_TOKEN?: string;

  // owner 의 Slack 사용자 토큰(xoxp-, user scope chat:write). 설정하면 Duet 재게시가 성공한 뒤
  // owner 계정의 원본 "[듀엣] ..." 글을 지운다. 미설정 시 원본을 남긴다.
  @IsOptional()
  @IsString()
  DUET_OWNER_USER_TOKEN?: string;

  // owner 대화 답변이 열 수 있는 Hermes cron 출력 폴더. 미설정 시 조회하지 않는다.
  @IsOptional()
  @IsString()
  HERMES_CRON_OUTPUT_DIR?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_TARGET?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_INVEST_TARGET?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_CAREER_TARGET?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_REVIEW_TARGET?: string;

  @IsOptional()
  @ValidateIf(
    (_, value: unknown) => typeof value === 'string' && value.trim() !== '',
  )
  @IsString()
  @Matches(/^[CG][A-Z0-9]+$/, {
    message:
      'AUTOPILOT_HARNESS_TARGET 는 C 또는 G 로 시작하는 Slack 채널 ID 하나여야 합니다.',
  })
  AUTOPILOT_HARNESS_TARGET?: string;

  // AI 도구 주간 점검(ai-tool-weekly)이 회사 작업을 가르는 기준. 공개 저장소라 코드에 두지 않는다.
  // - COMPANY_GITHUB_ORG: 회사 GitHub 조직명. 머지 PR 소유자·세션 레포 remote 를 이 조직과 비교한다.
  //   미설정 시 회사로 가르지 않는다 — 전부 개인으로 세고 보고서에 "회사 PR 0건" 경고가 뜬다.
  // - COMPANY_PATH_KEYWORDS: remote 를 못 읽은 세션 경로를 회사로 추정할 키워드(콤마 구분, 대소문자 무시).
  //   미설정 시 그런 세션은 회사로 추정하지 않는다(~/worktrees 아래면 개인, 그 밖은 미분류).
  //   조직명이 없으면 키워드도 쓰지 않는다 — 한쪽만 회사로 세면 보고서 안의 회사 수치가 서로 어긋난다.
  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== '')
  @IsString()
  @Matches(/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/, {
    message: 'COMPANY_GITHUB_ORG 는 유효한 GitHub 조직명이어야 합니다.',
  })
  COMPANY_GITHUB_ORG?: string;

  @IsOptional()
  @IsString()
  COMPANY_PATH_KEYWORDS?: string;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== '')
  @IsString()
  @Matches(/^[CG][A-Z0-9]+$/, {
    message:
      'IDEA_CHANNEL_ID 는 C 또는 G 로 시작하는 Slack 채널 ID 여야 합니다.',
  })
  IDEA_CHANNEL_ID?: string;

  // AI CLI 환경 스냅샷 동기화. AI_CLI_ENV_SYNC_REPO 미설정 시 export/apply task 모두 skip.
  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== '')
  @IsString()
  @Matches(/^[^/\s]+\/[^/\s]+$/, {
    message: 'AI_CLI_ENV_SYNC_REPO 는 "owner/repo" 형식이어야 합니다.',
  })
  AI_CLI_ENV_SYNC_REPO?: string;

  // Snapshot repo의 로컬 clone 경로. 미설정 시 ~/.ai-cli-env-sync.
  @IsOptional()
  @IsString()
  AI_CLI_ENV_SYNC_DIR?: string;

  // 스냅샷 export cron. 미설정 시 매일 19:00(Asia/Seoul).
  @IsOptional()
  @IsString()
  AI_CLI_ENV_SNAPSHOT_CRON?: string;

  // 스냅샷 export timezone. 미설정 시 Asia/Seoul.
  @IsOptional()
  @IsString()
  AI_CLI_ENV_SNAPSHOT_TIMEZONE?: string;

  // 다른 PC snapshot 감지·승인 카드 cron. 미설정 시 매일 10:00(Asia/Seoul).
  @IsOptional()
  @IsString()
  AI_CLI_ENV_APPLY_CRON?: string;

  // 다른 PC snapshot 감지·승인 카드 timezone. 미설정 시 Asia/Seoul.
  @IsOptional()
  @IsString()
  AI_CLI_ENV_APPLY_TIMEZONE?: string;

  // 보유 종목 모니터링. 명시적으로 'true' 일 때만 실행하며 기본값은 비활성이다.
  @IsOptional()
  @IsIn(['true', 'false'])
  STOCK_MONITOR_ENABLED?: string;

  // 모의투자 일일 평가. 명시적으로 'true' 일 때만 실행하며 기본값은 비활성이다.
  @IsOptional()
  @IsIn(['true', 'false'])
  PAPER_TRADING_ENABLED?: string;

  // KRX 유니버스 동기화·증분 시세 수집. 명시적으로 'true' 일 때만 실행한다.
  @IsOptional()
  @IsIn(['true', 'false'])
  SCREENER_ENABLED?: string;

  // 토스증권 잔고 동기화. client id/secret 미설정 시 동기화 호출 시점에 명시 오류.
  // account seq 미설정 시 첫 BROKERAGE 계좌를 자동 선택한다.
  @IsOptional()
  @IsString()
  TOSS_CLIENT_ID?: string;

  @IsOptional()
  @IsString()
  TOSS_CLIENT_SECRET?: string;

  @IsOptional()
  @IsString()
  TOSS_ACCOUNT_SEQ?: string;

  // 포트폴리오 사이트 발행 슬롯. 워밍업과 마찬가지로 단독 그룹이다.
  @IsOptional()
  @IsString()
  AUTOPILOT_PORTFOLIO_PUBLISH_SCHEDULE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_PORTFOLIO_PUBLISH_TIMEZONE?: string;

  // 포트폴리오 사이트 워밍업 슬롯. 단독 그룹이라 그룹 대표 키가 자기 id 그대로다.
  @IsOptional()
  @IsString()
  AUTOPILOT_PORTFOLIO_WARMUP_SCHEDULE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_PORTFOLIO_WARMUP_TIMEZONE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_DAILY_EVAL_SCHEDULE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_DAILY_EVAL_TIMEZONE?: string;

  // morning 그룹(비서실 + 아침 브리핑) 스케줄. 스케줄러가 그룹 **첫 항목 id** 로 키를
  // 만들므로 이 그룹의 대표 키는 secretariat 이다.
  @IsOptional()
  @IsString()
  AUTOPILOT_SCHEDULE_REMINDER_SCHEDULE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_SCHEDULE_REMINDER_TIMEZONE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_SCHEDULE_COLLECT_NOTION_SCHEDULE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_SCHEDULE_COLLECT_NOTION_TIMEZONE?: string;

  @IsOptional()
  @IsString()
  SCHEDULE_NOTION_ASSIGNEE_PROPERTY?: string;

  @IsOptional()
  @IsString()
  SCHEDULE_NOTION_ASSIGNEE_VALUE?: string;

  @IsOptional()
  @IsString()
  SCHEDULE_NOTION_STATUS_PROPERTY?: string;

  @IsOptional()
  @IsString()
  SCHEDULE_NOTION_DONE_VALUES?: string;

  @IsOptional()
  @IsString()
  SCHEDULE_NOTION_DROPPED_VALUES?: string;

  @IsOptional()
  @IsString()
  SCHEDULE_NOTION_ACTIVE_VALUES?: string;

  @IsOptional()
  @IsString()
  SCHEDULE_NOTION_DUE_PROPERTY?: string;

  @IsOptional()
  @IsString()
  SCHEDULE_WORK_GITHUB_OWNERS?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_SECRETARIAT_SCHEDULE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_SECRETARIAT_TIMEZONE?: string;

  // deprecated — morning 그룹 첫 항목이 secretariat 으로 바뀌면서 더 이상 읽히지 않는다.
  // 기존 .env 에 남아 있어도 부팅이 막히지 않도록 선언만 유지한다(값은 무시된다).
  @IsOptional()
  @IsString()
  AUTOPILOT_MORNING_BRIEFING_SCHEDULE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_MORNING_BRIEFING_TIMEZONE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_PO_SHADOW_SCHEDULE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_PO_SHADOW_TIMEZONE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_WEEKLY_SUMMARY_SCHEDULE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_WEEKLY_SUMMARY_TIMEZONE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_IMPACT_REPORT_SCHEDULE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_IMPACT_REPORT_TIMEZONE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_RUN_RETRO_SCHEDULE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_RUN_RETRO_TIMEZONE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_STOCK_MONITOR_US_SCHEDULE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_STOCK_MONITOR_US_TIMEZONE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_PAPER_TRADING_SCHEDULE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_PAPER_TRADING_TIMEZONE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_PAPER_SCORE_SCHEDULE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_PAPER_SCORE_TIMEZONE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_SCREENING_SCORECARD_SCHEDULE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_SCREENING_SCORECARD_TIMEZONE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_UNIVERSE_SWEEP_SCHEDULE?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_UNIVERSE_SWEEP_TIMEZONE?: string;

  // 세션 기억 색인 청소(memory-vacuum)가 훑을 프로젝트 루트.
  // 미설정 시 `~/.claude/projects`. Claude 프로젝트를 홈 밖에 두는 배포에서만 쓴다.
  @IsOptional()
  @IsString()
  MEMORY_VACUUM_PROJECTS_ROOT?: string;

  // L4 knowledge-lint contradiction — 주간 codex 모순 판정 가드.
  // - AUTOPILOT_KNOWLEDGE_LINT_L4_MAX_PAIRS: 주 1회 LLM 판정 쌍 상한(기본 5). codex 쿼터 보호.
  // - AUTOPILOT_KNOWLEDGE_LINT_L4_ENABLED: 'false' 면 L4 만 끄고 L1/L2(결정론)는 유지. 미설정 시 활성.
  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, {
    message: 'AUTOPILOT_KNOWLEDGE_LINT_L4_MAX_PAIRS 는 양의 정수여야 합니다.',
  })
  AUTOPILOT_KNOWLEDGE_LINT_L4_MAX_PAIRS?: string;

  @IsOptional()
  @IsString()
  AUTOPILOT_KNOWLEDGE_LINT_L4_ENABLED?: string;

  // docs-sync-audit — 주간 문서↔코드 점검 (Layer1 결정론 docs:check/check:env + Layer2 codex 자기수정 루프).
  // DOCS_AUDIT_ENABLED: 'false' 면 task 전체 skip. 미설정 시 활성.
  @IsOptional()
  @IsString()
  DOCS_AUDIT_ENABLED?: string;

  // DOCS_AUDIT_MAX_FILES: Layer2 가 점검할 최대 SoT 파일 수(codex 쿼터 가드, 기본 5).
  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, {
    message: 'DOCS_AUDIT_MAX_FILES 는 양의 정수여야 합니다.',
  })
  DOCS_AUDIT_MAX_FILES?: string;

  // DOCS_AUDIT_MAX_ITERATIONS: Layer2 자기수정 반복 캡(기본 3).
  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, {
    message: 'DOCS_AUDIT_MAX_ITERATIONS 는 양의 정수여야 합니다.',
  })
  DOCS_AUDIT_MAX_ITERATIONS?: string;

  // AUTOPILOT_DOCS_SYNC_AUDIT_SCHEDULE: docs-sync-audit cron override (id=docs-sync-audit → DOCS_SYNC_AUDIT). 미설정 시 playbook-defaults.
  @IsOptional()
  @IsString()
  AUTOPILOT_DOCS_SYNC_AUDIT_SCHEDULE?: string;

  // AUTOPILOT_DOCS_SYNC_AUDIT_TIMEZONE: 위 스케줄의 timezone override. 미설정 시 Asia/Seoul.
  @IsOptional()
  @IsString()
  AUTOPILOT_DOCS_SYNC_AUDIT_TIMEZONE?: string;

  // docs-sync-audit Phase 2 — 확정 제안 docs PR 자동 개설.
  // DOCS_AUDIT_PR_ENABLED: 'true' 일 때만 preview→PR. 미설정 시 Phase 1 텍스트 보고.
  @IsOptional()
  @IsString()
  DOCS_AUDIT_PR_ENABLED?: string;

  // DOCS_AUDIT_PR_REPO: docs PR 대상 "owner/repo". 미설정 시 "JSL107/personal_agents".
  @IsOptional()
  @IsString()
  @Matches(/^[^/\s]+\/[^/\s]+$/, {
    message: 'DOCS_AUDIT_PR_REPO 는 "owner/repo" 형식이어야 합니다.',
  })
  DOCS_AUDIT_PR_REPO?: string;

  // DOCS_AUDIT_PR_BASE_BRANCH: PR base. 미설정 시 main.
  @IsOptional()
  @IsString()
  DOCS_AUDIT_PR_BASE_BRANCH?: string;

  // V3 §P4 careerLog Notion 적재 — /po-eval 결과 후 사용자가 "📝 Notion 적재" 버튼
  // 누를 때 append 대상 Notion 페이지 id. 미설정 시 /po-eval 응답은 기존 텍스트만 (버튼 X).
  // 한 사람 = 한 careerLog 페이지 가정 (1인 봇). 향후 멀티 사용자 시 owner→pageId map 으로 확장.
  @IsOptional()
  @IsString()
  CAREER_LOG_NOTION_PAGE_ID?: string;

  // Career Mate — 포트폴리오 미러용 Notion 부모 페이지 id (RenderPortfolio 의 자식 페이지 생성 대상).
  // 미설정 시 "포트폴리오 정리" 요청은 CONFIG_MISSING 으로 친절히 끊긴다. 1인 봇 단일 페이지.
  // (owner GitHub login 은 기존 IMPACT_REPORT_GITHUB_AUTHOR 재사용 — 별도 env 신설 안 함.)
  @IsOptional()
  @IsString()
  CAREER_PORTFOLIO_NOTION_PAGE_ID?: string;

  // Career Mate — 이력서 미러용 Notion 부모 페이지 id (RenderResume 의 날짜별 자식 페이지 생성 대상).
  // 미설정 시 이력서는 Slack 렌더만 (Notion 미러 skip). 1인 봇 단일 페이지.
  @IsOptional()
  @IsString()
  CAREER_RESUME_NOTION_PAGE_ID?: string;

  // `/impact-report --recent <N>d` — 다중 PR 종합 조회 시 author(GitHub login) + repo (선택).
  // - IMPACT_REPORT_GITHUB_AUTHOR: GitHub username (예: "JSL107") — **필수**. slackUserId →
  //   GitHub login 매핑 인프라 없는 1인 봇 임시 정책.
  // - IMPACT_REPORT_GITHUB_REPO: "owner/repo" (예: "JSL107/personal_agents") — **선택**.
  //   - 설정 시: 해당 repo 의 author 머지 PR 한정.
  //   - 미설정/빈 값 시: author 가 머지한 모든 repo PR (본인 작성 PR 만, contributor 로 다른
  //     repo 에 머지한 것도 포함). GitHub search query 의 `repo:` qualifier 제거.
  // AUTHOR 미설정 시 recent mode 호출 → 명시 에러 (기존 single PR mode 는 영향 없음).
  @IsOptional()
  @IsString()
  @Matches(/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/, {
    message:
      'IMPACT_REPORT_GITHUB_AUTHOR 는 유효한 GitHub 사용자명이어야 합니다 (영숫자+하이픈, 1~39자, GitHub 정책 준수).',
  })
  IMPACT_REPORT_GITHUB_AUTHOR?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[^/\s]+\/[^/\s]+$/, {
    message: 'IMPACT_REPORT_GITHUB_REPO 는 "owner/repo" 형식이어야 합니다.',
  })
  IMPACT_REPORT_GITHUB_REPO?: string;

  // IMPACT_REPORT_RECENT_DAYS: Autopilot impact-report task 가 `--recent <N>d` 의 N 으로 사용.
  // (default 7, 범위 1~365). owner/target/cron/tz 는 AUTOPILOT_* 로 통합.
  @IsOptional()
  @IsString()
  @Matches(/^([1-9][0-9]?|[12][0-9]{2}|3[0-5][0-9]|36[0-5])$/, {
    message: 'IMPACT_REPORT_RECENT_DAYS 는 1~365 사이 정수여야 합니다.',
  })
  IMPACT_REPORT_RECENT_DAYS?: string;

  // claude CLI 가 인증 만료 / 쿼터 소진으로 침묵 실패 (exit=1 + 빈/인증 키워드 stderr) 시 owner DM
  // 으로 즉시 알릴 Slack user ID (`U...`). 미설정 시 NoopClaudeAuthAlerter (stdout warn 만).
  // 2026-05-30 Daily Eval 실패 사고와 같은 primary 침묵 실패를 5초 안 owner 가 인지하기 위한 surface.
  @IsOptional()
  @IsString()
  CLAUDE_AUTH_ALERT_OWNER_SLACK_USER_ID?: string;

  // `claude setup-token` 발급 OAuth subscription token (`sk-ant-oat01-...`). 설정 시
  // ClaudeCliProvider 가 spawn 시 자식 env 의 `CLAUDE_CODE_OAUTH_TOKEN` 으로 forward.
  // docs precedence 의 priority 5 = OAUTH_TOKEN > priority 6 = keychain 이라 keychain 시도
  // 자체가 안 일어나, ACL 미등록 환경 (nest start --watch 등 PID 변동) 의 침묵 exit=1 자연 우회.
  // 발급: terminal 에서 `claude setup-token` (Claude Max 구독자 전용 long-lived token, 1년 TTL).
  // 미설정 시 기존 keychain 경로 fallback (ACL 등록된 환경만 동작).
  @IsOptional()
  @IsString()
  CLAUDE_CODE_OAUTH_TOKEN?: string;

  // CLAUDE_CODE_OAUTH_TOKEN 의 backward-compat alias — PR #71 시점에 (잘못된 가정으로)
  // `ANTHROPIC_API_KEY` 로 안내됐던 사용자 .env 호환. CLAUDE_CODE_OAUTH_TOKEN 이 우선이고
  // 미설정 시 이 값을 OAuth token 으로 forward. 신규 설정은 CLAUDE_CODE_OAUTH_TOKEN 권장.
  // (참고: docs 의 ANTHROPIC_API_KEY 는 본래 Claude Console 발급 API key sk-ant-api03- 용이지만,
  // 봇에서는 봇은 항상 OAuth token 으로만 사용하므로 alias 로 활용.)
  @IsOptional()
  @IsString()
  ANTHROPIC_API_KEY?: string;

  // ClaudeCliProvider 가 spawn 시 사용할 claude 모델 별칭 (예: 'opus', 'sonnet').
  // 미설정 시 DEFAULT_CLAUDE_MODEL = 'opus' (claude-cli.provider.ts). ConfigService 로 읽으므로
  // 여기 EnvironmentVariables 에 선언해 검증·문서(.env.example) 동기 대상에 포함시킨다.
  @IsOptional()
  @IsString()
  CLAUDE_MODEL?: string;

  // pull_request.opened webhook 자동 /review-pr 활성 — payload.pull_request.user.login 과
  // 일치하는 PR (본인 작성) + bot 작성 제외. 미설정 시 자동 review 비활성 (impact-report / BE-FIX 자동은 그대로).
  // 결과는 GITHUB_WEBHOOK_DEFAULT_SLACK_USER_ID 사용자에게 Slack DM 으로 발송.
  @IsOptional()
  @IsString()
  GITHUB_WEBHOOK_OWNER_LOGIN?: string;

  // ====== Resume Calibration Cron — 주 1회 이력서 보정 점검 (Phase 4) ======
  // - RESUME_CALIBRATION_OWNER_SLACK_USER_ID: 점검 주체. 미설정 시 모듈 비활성.
  // - RESUME_CALIBRATION_TARGET: 발송 대상 (Slack user/channel). 미설정 시 OWNER DM.
  // - RESUME_CALIBRATION_CRON: BullMQ cron (default 월 10:00 — `0 10 * * 1`).
  // - RESUME_CALIBRATION_TIMEZONE: default Asia/Seoul.
  @IsOptional()
  @IsString()
  RESUME_CALIBRATION_OWNER_SLACK_USER_ID?: string;

  @IsOptional()
  @IsString()
  RESUME_CALIBRATION_TARGET?: string;

  @IsOptional()
  @IsString()
  RESUME_CALIBRATION_CRON?: string;

  @IsOptional()
  @IsString()
  RESUME_CALIBRATION_TIMEZONE?: string;

  // ====== Hermes Watchdog — 외부 프로세스(Hermes) cron 건강 점검 ======
  // Hermes 는 이대리와 별개 프로세스라 그 안의 cron 이 죽어도 이대리는 모른다.
  // ~/.hermes/cron/jobs.json 을 읽어 실행 실패 / 전달 실패 / 스케줄러 멈춤을 찾아
  // NOTIFICATION_QUEUE 의 CRON_FAILURE 알람으로 올린다.
  // (2026-09-18 Hermes 아침신문이 codex 쿼터 소진으로 실패했는데 아무 알림도 없었다.
  //  감시를 Hermes 안에 두면 Hermes 가 죽을 때 같이 죽으므로 밖인 여기에 둔다.)
  // - HERMES_WATCHDOG_OWNER_SLACK_USER_ID: 점검 주체. 미설정 시 모듈 비활성.
  //   ⚠️ 실제 DM 수신자는 이 값이 아니라 CRON_FAILURE_ALERT_OWNER_SLACK_USER_ID 다
  //   (NotificationConsumer 가 알람 종류별 owner 를 그쪽에서 읽는다). 이 값은 모듈 스위치이자
  //   알람 본문의 `_owner_` 표기다 — 둘 다 설정해야 알림이 실제로 도착한다.
  // - HERMES_WATCHDOG_CRON: BullMQ cron (default 매일 08:30 — `30 8 * * *`, 아침신문 08:00 직후).
  // - HERMES_WATCHDOG_TIMEZONE: default Asia/Seoul.
  // - HERMES_HOME: Hermes 홈 디렉터리. 미설정 시 `~/.hermes`.
  @IsOptional()
  @IsString()
  HERMES_WATCHDOG_OWNER_SLACK_USER_ID?: string;

  @IsOptional()
  @IsString()
  HERMES_WATCHDOG_CRON?: string;

  @IsOptional()
  @IsString()
  HERMES_WATCHDOG_TIMEZONE?: string;

  @IsOptional()
  @IsString()
  HERMES_HOME?: string;

  // ====== Job Application Nudge Cron — 매일 지원 넛지 (Phase 3) ======
  // 마감 임박(≤3일)/팔로업 지난 진행 중 지원 건을 SQL 조회 → Slack DM.
  // - JOB_APPLICATION_NUDGE_OWNER_SLACK_USER_ID: 넛지 주체. 미설정 시 모듈 비활성.
  // - JOB_APPLICATION_NUDGE_TARGET: 발송 대상 (Slack user/channel). 미설정 시 OWNER DM.
  // - JOB_APPLICATION_NUDGE_CRON: BullMQ cron (default 매일 09:00 — `0 9 * * *`).
  // - JOB_APPLICATION_NUDGE_TIMEZONE: default Asia/Seoul.
  @IsOptional()
  @IsString()
  JOB_APPLICATION_NUDGE_OWNER_SLACK_USER_ID?: string;

  @IsOptional()
  @IsString()
  JOB_APPLICATION_NUDGE_TARGET?: string;

  @IsOptional()
  @IsString()
  JOB_APPLICATION_NUDGE_CRON?: string;

  @IsOptional()
  @IsString()
  JOB_APPLICATION_NUDGE_TIMEZONE?: string;

  // ====== Saju Fortune Cron — 매일 사주 운세 DM ======
  // 유효한 받는 사람이 있어야 켜진다. 실패 알림은 공용 CRON_FAILURE_ALERT_OWNER_SLACK_USER_ID 로 간다.
  // - SAJU_FORTUNE_RECIPIENTS: `U123|이름|丙寅 辛卯 壬戌 庚子|07:30;U456|이름|...` — 기둥은 만세력에서
  //   확인한 년·월·일(·시)주. 시각을 모르면 3개. 발송 시각(HH:MM)은 생략 가능.
  //   다섯째 칸은 선택인 양력 생일(MM-DD, 생일 특집용) — 시각 없이 생일만이면 `…|기둥||05-17`.
  //   다섯째 칸은 새 파서가 배포된 뒤에 넣는다(옛 파서는 5칸 항목을 뺀다).
  //   형식이 틀린 항목은 부팅 로그에 번호만 남기고 뺀다.
  // - SAJU_FORTUNE_CRON: 발송 시각을 안 적은 사람의 BullMQ cron (default 매일 08:00 — `0 8 * * *`).
  //   시간대는 KST 고정이다(일진·발송 가드가 KST 날짜 기준).
  @IsOptional()
  @IsString()
  SAJU_FORTUNE_RECIPIENTS?: string;

  @IsOptional()
  @IsString()
  SAJU_FORTUNE_CRON?: string;

  // - SAJU_MISSION_CHECK_CRON: 저녁 미션 확인 DM 의 BullMQ cron (default 매일 21:00 — `0 21 * * *`, KST).
  //   아침 운세의 "오늘의 미션"을 했는지 버튼으로 묻는다. `off` 면 저녁 확인을 끈다.
  @IsOptional()
  @IsString()
  SAJU_MISSION_CHECK_CRON?: string;

  // ====== 게임잡 원화 공고 피드 — 하루 2회 채널 게시 ======
  // 2D 캐릭터 원화·컨셉 공고를 채점 없이 전부 보낸다. 남에게 가는 발송이라 기본은 꺼짐.
  // - ART_JOB_FEED_TARGET: 게시 채널(`C...`). 미설정 시 모듈 비활성.
  // - ART_JOB_FEED_MENTION_USER_ID: 머리 메시지에서 멘션할 사용자(`U...`). 비우면 멘션 없음.
  // - ART_JOB_FEED_CRON: BullMQ cron (default `0 9,18 * * *` — 09:00·18:00).
  // - ART_JOB_FEED_TIMEZONE: default Asia/Seoul.
  @IsOptional()
  @IsString()
  ART_JOB_FEED_TARGET?: string;

  @IsOptional()
  @IsString()
  ART_JOB_FEED_MENTION_USER_ID?: string;

  @IsOptional()
  @IsString()
  ART_JOB_FEED_CRON?: string;

  @IsOptional()
  @IsString()
  ART_JOB_FEED_TIMEZONE?: string;

  // - KAKAO_REST_API_KEY: 카카오(다음) 이미지 검색 키. 플레이스토어에 없는(미출시) 게임의
  //   참고 이미지를 게임 매체 기사에서 찾는다. 비우면 이 보강을 건너뛴다(무료 일 30,000건).
  @IsOptional()
  @IsString()
  KAKAO_REST_API_KEY?: string;

  // Daily Eval / Impact Report Recent / CEO Meta Cron 등 cron consumer 가 graceful skip (NO_xxx) 외
  // throw 직전에 owner 에게 DM 으로 알릴 Slack user ID (`U...`). 미설정 시 NoopCronFailureAlerter
  // (stdout warn 만). CLAUDE_AUTH_ALERT_OWNER 와 별도로 둬 cron 알람만 분리 구독 가능.
  // 같은 cron 의 연쇄 실패는 사건 단위로 묶고, 원장 접근 실패 시 30분 메모리 dedupe 를 쓴다.
  @IsOptional()
  @IsString()
  CRON_FAILURE_ALERT_OWNER_SLACK_USER_ID?: string;

  // pull_request.closed (merged=true) webhook 시 본인 PR 의 메타를 Notion careerLog 페이지에 자동 적재.
  // `true` (string) 일 때만 활성. 추가 조건: CAREER_LOG_NOTION_PAGE_ID + GITHUB_WEBHOOK_OWNER_LOGIN 모두 설정.
  // 미설정 / `false` 시 webhook 분기 자체 skip (impact-report / BE-FIX / review 자동은 그대로).
  @IsOptional()
  @IsString()
  PR_CAREERLOG_AUTO_ENABLED?: string;

  // 저녁 회고→발행 후보 (매일 19:40 KST evening 그룹). `false` 문자열이면 task 전체 skip.
  // 미설정 = 활성(기본 ON). task 가 내부적으로 `!== 'false'` 로 판정.
  @IsOptional()
  @IsString()
  EVENING_RETRO_PUBLISH_ENABLED?: string;

  // 블로그 발행 대상 Notion "블로그 초안" DB ID. 미설정 시 블로그 카드 승인은 명시 에러.
  // EveningBlogPublishApplier 가 이 DB 에 행을 생성하고 속성(출처유형/카테고리/상태/태그)을 채운다.
  // 자연어 블로그 경로와 같은 DB 를 쓰면 두 경로 결과가 한곳에 모인다.
  @IsOptional()
  @IsString()
  EVENING_RETRO_BLOG_NOTION_DATABASE_ID?: string;

  // Optional override CSV of owner/repo | owner/* | owner. 기본은 repo owner 가 IMPACT_REPORT_GITHUB_AUTHOR 본인이면 개인 프로젝트로 자동 라벨, 조직 소유 개인 프로젝트 등 예외만 추가.
  @IsOptional()
  @IsString()
  PERSONAL_REPOS?: string;

  // 휴가 계산기 — 본인 입사일 (YYYY-MM-DD). 미설정 시 /휴가 명령에서 친절한 에러.
  // 1인 봇이라 단일 입사일. 향후 멀티 사용자 시 테이블로 승격.
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message:
      'VACATION_HIRE_DATE 는 YYYY-MM-DD 형식이어야 합니다 (예: "2024-01-15").',
  })
  VACATION_HIRE_DATE?: string;

  // 휴가 계산기 — 1년차 연차를 입사 때 선지급받은 일수. 설정하면 1년차 부여를 이 값으로 고정한다.
  // 미설정 시 기본 정책(만 1개월당 1일, 최대 11일). 2년차 15일에서는 차감하지 않는다.
  @IsOptional()
  @Transform(normalizeOptionalNumberEnv)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(11)
  VACATION_FIRST_YEAR_ADVANCE_DAYS?: number;

  // 휴가 계산기 — 회사가 통보한 연도별 총 연차(이월 포함). 설정한 해는 1/1~12/31 회기로 계산한다.
  @IsOptional()
  @IsString()
  @Matches(/^(\d{4}:\d+(\.\d+)?(,\d{4}:\d+(\.\d+)?)*)?$/, {
    message:
      'VACATION_YEARLY_GRANTED_DAYS 는 "연도:일수" 를 공백 없이 쉼표로 이어야 합니다 (예: "2027:20,2028:18").',
  })
  VACATION_YEARLY_GRANTED_DAYS?: string;

  // Episodic Memory — 로컬 임베딩 모델 id + 차원. spec 2026-06-18.
  // 미설정 시 EpisodicMemoryModule 이 default('Xenova/multilingual-e5-small', 384) 사용.
  // 모델 변경 시 차원도 함께 변경하고 episodic_memory.embedding 컬럼/인덱스를 재생성해야 한다.
  @IsOptional()
  @IsString()
  EPISODIC_EMBED_MODEL?: string;

  // Episodic Memory 임베딩 차원 (기본 384). 모델 변경 시 함께 갱신 + embedding 컬럼/인덱스 재생성.
  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, {
    message: 'EPISODIC_EMBED_DIM 는 양의 정수여야 합니다 (예: "384").',
  })
  EPISODIC_EMBED_DIM?: string;

  // Subconscious Proposal TTL — 사용자가 DM 버튼(✅실행/❌무시)을 누를 수 있는 유효 시간 (ms).
  // 미설정 시 default 3600000 (1시간). 만료 후 apply/dismiss 는 거부된다.
  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, {
    message:
      'SUBCONSCIOUS_PROPOSAL_TTL_MS 는 양의 정수 (밀리초, 예: "3600000") 만 허용합니다.',
  })
  SUBCONSCIOUS_PROPOSAL_TTL_MS?: string;

  // Subconscious proactive engine 활성 게이트. 'true' 문자열일 때만 활성.
  // AUTOPILOT_OWNER_SLACK_USER_ID 도 함께 설정해야 실제로 동작한다.
  // 미설정/false → SubconsciousScheduler 비활성(기존 repeatable 정리 후 로그만).
  @IsOptional()
  @IsString()
  SUBCONSCIOUS_ENABLED?: string;

  // Subconscious 판단기 모드. legacy(기존 LLM), shadow(Jev 비교), hybrid(확신 높은 Jev 우선).
  // 판정부는 모르는 값을 legacy 로 접고 legacy 경로는 모드를 로그에 안 찍으므로, 오타가
  // "켠 줄 알았는데 안 켜진" 상태로 숨는다 — 부팅에서 막는다. 빈 값은 미설정(legacy)으로 둔다.
  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== '')
  @IsIn(['legacy', 'shadow', 'hybrid'])
  SUBCONSCIOUS_GATE_MODE?: string;

  // 라우팅 기억 단축. off(기본) · shadow(판정만 원장에 기록, LLM 으로 라우팅) · on(확신하면 LLM 생략).
  // 오타가 "켠 줄 알았는데 꺼진" 상태로 숨지 않도록 부팅에서 막는다. 빈 값은 off.
  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== '')
  @IsIn(['off', 'shadow', 'on'])
  ROUTER_MEMORY_SHORTCUT_MODE?: string;

  // 투자 파라미터 주간 자동 조정. off · observe(기본, 판정과 원장만, 값은 안 바꿈) · apply(채택 시 값 반영).
  // 오타가 "켠 줄 알았는데 꺼진" 상태로 숨지 않도록 부팅에서 막는다.
  @IsOptional()
  @IsIn(['off', 'observe', 'apply'])
  PARAM_AUTO_TUNE_MODE?: string;

  // TypeSafe Jev API 인증키. 게이트 모드가 legacy이면 필요하지 않다.
  @IsOptional()
  @IsString()
  TYPESAFE_API_KEY?: string;

  // Jev 모델 버전. 임계값을 튜닝할 때 결과 재현성을 위해 고정한다.
  @IsOptional()
  @IsString()
  SUBCONSCIOUS_JEV_MODEL?: string;

  // Jev API 호출 timeout (밀리초).
  @IsOptional()
  @IsString()
  @Matches(/^0*[1-9]\d*$/, {
    message: 'SUBCONSCIOUS_JEV_TIMEOUT_MS 는 양의 정수여야 합니다.',
  })
  SUBCONSCIOUS_JEV_TIMEOUT_MS?: string;

  // Jev가 자동 승격할 최소 promote 확률 (0보다 크고 1 이하).
  @IsOptional()
  @IsString()
  @Matches(/^(?:0?\.\d*[1-9]\d*|1(?:\.0+)?)$/, {
    message:
      'SUBCONSCIOUS_JEV_PROMOTE_THRESHOLD 는 0보다 크고 1 이하인 소수여야 합니다.',
  })
  SUBCONSCIOUS_JEV_PROMOTE_THRESHOLD?: string;

  // Jev가 담당 에이전트를 선택했다고 볼 최소 confidence (0보다 크고 1 이하).
  @IsOptional()
  @IsString()
  @Matches(/^(?:0?\.\d*[1-9]\d*|1(?:\.0+)?)$/, {
    message:
      'SUBCONSCIOUS_JEV_CONFIDENCE_THRESHOLD 는 0보다 크고 1 이하인 소수여야 합니다.',
  })
  SUBCONSCIOUS_JEV_CONFIDENCE_THRESHOLD?: string;

  // Jev 호환 System One 엔드포인트. 미설정 시 TypeSafe 공식 URL. 로컬 Kev 를 shadow 로 붙일 때
  // `pnpm kev:start` 가 안내하는 주소(http://127.0.0.1:8009/v1/systemone)를 넣는다. 로컬 주소면
  // TYPESAFE_API_KEY 없이 호출한다.
  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== '')
  @IsString()
  @Matches(/^https?:\/\/\S+$/, {
    message: 'SUBCONSCIOUS_JEV_API_URL 은 http(s) URL 이어야 합니다.',
  })
  SUBCONSCIOUS_JEV_API_URL?: string;

  // legacy 게이트가 버린 변경을 사람 판정 카드로 올릴 비율 (0~1). 미설정 시 0.1, 0 이면 비활성.
  // 버린 영역의 정답을 모아 게이트끼리 비교하려는 표본이다 — 근거는 subconscious.engine.ts.
  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== '')
  @IsString()
  @Matches(/^(?:0(?:\.\d+)?|0?\.\d+|1(?:\.0+)?)$/, {
    message:
      'SUBCONSCIOUS_DROP_SAMPLE_RATE 는 0 이상 1 이하인 소수여야 합니다.',
  })
  SUBCONSCIOUS_DROP_SAMPLE_RATE?: string;

  // 위 표본 카드의 KST 하루 상한. 미설정 시 3. 시간당 승격 예산과는 별도로 센다.
  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== '')
  @IsString()
  @Matches(/^\d+$/, {
    message: 'SUBCONSCIOUS_DROP_SAMPLE_DAILY_CAP 는 0 이상 정수여야 합니다.',
  })
  SUBCONSCIOUS_DROP_SAMPLE_DAILY_CAP?: string;

  // 선호 프로필 자가학습 — 주간 학습 cron 게이트(미설정=OFF).
  // 'true' 일 때만 PreferenceLearningAutopilotTask 가 실행되고, 미설정/false 시 task 가 skip.
  @IsOptional()
  @IsString()
  AUTOPILOT_PREFERENCE_LEARNING_ENABLED?: string;

  // 학습된 프로필을 브리핑/윤문/라우팅에 주입(미설정=OFF).
  // 'true' 일 때만 PreferenceProfileService 가 프로필 블록을 LLM 프롬프트에 삽입.
  @IsOptional()
  @IsString()
  PREFERENCE_PROFILE_INJECTION_ENABLED?: string;

  // HUMANIZE_REPORTS_ENABLED: 'false' 면 자동 보고서 윤문 OFF(기존 동작). 미설정 시 활성(기본 ON).
  @IsOptional()
  @IsString()
  HUMANIZE_REPORTS_ENABLED?: string;

  // 윤문 규칙 연구 dry-run. 'true' 일 때만 주간 cron 이 수집과 모델 호출을 시작한다.
  @IsOptional()
  @IsString()
  HUMANIZE_RESEARCH_ENABLED?: string;

  // 윤문 규칙 제안의 승인 카드 생성 게이트(기본 OFF).
  @IsOptional()
  @IsString()
  HUMANIZE_RULE_PR_ENABLED?: string;

  // 정본 humanize-korean 저장소. 미설정 시 ~/.claude/skills/humanize-korean.
  @IsOptional()
  @IsString()
  HUMANIZE_RULES_REPO_PATH?: string;

  // BRIEFING_WAITING_SECTION_ENABLED: 'false' 면 아침 브리핑 완료/대기 PR 분류 섹션 OFF. 미설정 시 활성(기본 ON).
  @IsOptional()
  @IsString()
  BRIEFING_WAITING_SECTION_ENABLED?: string;

  // Subconscious tick BullMQ cron 표현식 (Asia/Seoul 기준).
  // 미설정 시 default '0 9 * * *' (아침 브리핑 08:30 직후 1회).
  // 제안 DM 이 업무 시간에 불시에 끼어들지 않게 하려는 값이다 — 근거는 subconscious.scheduler.ts.
  @IsOptional()
  @IsString()
  SUBCONSCIOUS_SCHEDULE?: string;

  // Subconscious 시간당 최대 proposal 건수 (슬라이딩 1시간 윈도우, Redis ZSET).
  // 미설정 시 default 4. 양의 정수여야 한다.
  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, {
    message:
      'SUBCONSCIOUS_PROMOTION_BUDGET_PER_HOUR 는 양의 정수 (예: "4") 만 허용합니다.',
  })
  SUBCONSCIOUS_PROMOTION_BUDGET_PER_HOUR?: string;

  // 콘솔 리모컨 2A.2 — PO_EVAL 자동 체이닝 시 IMPACT_REPORTER --recent 조회 일수. 기본 7.
  @IsOptional()
  @IsString()
  CONSOLE_CHAIN_IMPACT_RECENT_DAYS?: string;

  // 콘솔 리모컨 write — 지시/승인 실행 주체 owner. 미설정 시 write 요청은 503(ServiceUnavailable).
  // 1인 봇이라 owner 는 항상 본인. ApplyPreviewUsecase 의 owner 매칭에 이 값을 slackUserId 로 주입.
  @IsOptional()
  @IsString()
  CONSOLE_OWNER_SLACK_USER_ID?: string;

  // 공공데이터포털 「한국천문연구원 특일 정보」 서비스키(**디코딩 키**).
  // 주 1회 공휴일 동기화(`holiday-sync`)가 이 키로 조회해 달력에 공휴일을 넣는다.
  // 미설정이면 동기화가 조용히 건너뛰고(로그만) 달력에 공휴일이 한 건도 뜨지 않는다 —
  // 앱 부팅과 나머지 일정 기능에는 영향이 없다.
  @IsOptional()
  @IsString()
  KOREAN_HOLIDAY_API_KEY?: string;

  // 콘솔 인증 토큰. 두 가드가 같은 값을 본다 (헤더는 x-console-token).
  // - write(LoopbackOnlyGuard): loopback 만 받으므로 토큰은 선택.
  // - read(ConsoleReadGuard): loopback 은 통과, **원격은 이 토큰이 있어야만** 통과.
  //   미설정 + 원격 = 거부(fail-closed) — 스냅샷·스트림이 세션 경로와 워커 산출물을 실어 나른다.
  // 앱은 env IDAERI_CONSOLE_TOKEN(맥) / 서버 설정 화면(윈도우) 으로 주입.
  @IsOptional()
  @IsString()
  CONSOLE_REMOTE_TOKEN?: string;

  // PR 리뷰 루프 마스터 스위치. `true` (string) 일 때만 스윕이 동작한다.
  // 미설정/false → autopilot task 가 즉시 skip (기존 동작 그대로).
  @IsOptional()
  @IsString()
  PR_REVIEW_LOOP_ENABLED?: string;

  // 인라인 코멘트 게시를 허용할 repo allowlist (콤마 구분 "owner/repo").
  // 미설정/빈 값 → 게시 안 함 + 스윕 자체 skip. 게시는 외부에 보이는 행위라
  // 명시적 옵트인만 인정한다 (issue 자동 라벨링의 allowlist 와 기본값 방향이 반대).
  @IsOptional()
  @IsString()
  PR_REVIEW_INLINE_REPOS?: string;

  // 기각에서 학습한 규약을 실을 추가 레포 (콤마 구분 "owner/repo"). 자기 레포는 항상 대상이다.
  // 미설정/빈 값 → 자기 레포만 학습하고, 스윕 요약의 채택률도 자기 레포만 낸다.
  // 공개 저장소라 회사 레포 이름을 코드에 두지 않으려고 env 로 뺐다.
  @IsOptional()
  @IsString()
  PR_REVIEW_EXTRA_LEARNING_REPOS?: string;

  // 리뷰 모델이 PR head 시점 레포 사본을 읽기 전용으로 열 레포 (콤마 구분 "owner/repo").
  // 미설정/빈 값 → 꺼짐. 켜기 전 레포 tarball 압축 크기 256MB 이하 확인. 변경은 재시작 후 반영.
  @IsOptional()
  @IsString()
  PR_REVIEW_REPO_READ_REPOS?: string;

  // 위험 지도 코멘트 위에 PR 「한눈에 보기」(사용성·업무 규칙의 전/후)를 얹을 레포 (콤마 구분 "owner/repo").
  // 미설정/빈 값 → 꺼짐(모델 호출도 하지 않는다). 게시하는 리뷰마다 모델 호출이 1회 늘어난다. 변경은 재시작 후 반영.
  @IsOptional()
  @IsString()
  PR_REVIEW_GLANCE_REPOS?: string;

  // 연습 모드가 기본값 — `false` (string) 일 때만 실제 게시하고, 미설정을 포함한 그 외에는 GitHub 게시도 카드 저장도 없이 Slack 요약만 낸다.
  @IsOptional()
  @IsString()
  PR_REVIEW_INLINE_DRYRUN?: string;

  // PR 당 게시 상한. MUST_FIX 우선 정렬 후 절단. 미설정/비정상 값 → 4.
  @IsOptional()
  @IsString()
  PR_REVIEW_INLINE_MAX?: string;

  // 게시된 리뷰 카드의 owner 반응 수확 + 상태 전이. `true`일 때만 동작한다.
  // 자율 기능이므로 미설정/false면 기존 리뷰 생성만 유지한다.
  @IsOptional()
  @IsString()
  PR_REVIEW_HARVEST_ENABLED?: string;

  // ====== Daily Study Brief Cron — 매일 AI·에이전트 딥다이브 ======
  // - STUDY_BRIEF_OWNER_SLACK_USER_ID: 학습 주체. 미설정 시 모듈 비활성.
  // - STUDY_BRIEF_TARGET: 발송 대상 (Slack user/channel). 미설정 시 OWNER DM.
  // - STUDY_BRIEF_CRON: BullMQ cron (default 매일 07:30 — `30 7 * * *`).
  // - STUDY_BRIEF_TIMEZONE: default Asia/Seoul.
  // - STUDY_BRIEF_NOTION_DATABASE_ID: 발행 대상 DB. 미설정 시 Slack 전체 카드 fallback.
  @IsOptional()
  @IsString()
  STUDY_BRIEF_OWNER_SLACK_USER_ID?: string;

  @IsOptional()
  @IsString()
  STUDY_BRIEF_TARGET?: string;

  @IsOptional()
  @IsString()
  STUDY_BRIEF_CRON?: string;

  @IsOptional()
  @IsString()
  STUDY_BRIEF_TIMEZONE?: string;

  @IsOptional()
  @IsString()
  STUDY_BRIEF_NOTION_DATABASE_ID?: string;

  // ====== 오늘의 공부 그림 첨부 ======
  // - STUDY_DIAGRAM_ENABLED: 'true' 일 때만 그림을 그려 노션 페이지에 붙인다. 기본 꺼짐.
  // - STUDY_DIAGRAM_WIDTH_PX: 캔버스 가로 = 노션 본문 폭. 이 값을 넘겨 그리면
  //   노션이 이미지를 축소해 글자가 뭉개진다. 실측으로 확정한 값을 넣는다.
  // - STUDY_DIAGRAM_MIN_FONT_PX: 화면에서 보이는 글자 높이의 하한. 미달이면 재작업.
  // - STUDY_DIAGRAM_MAX_HEIGHT_PX: 세로 상한. 축소와 무관하며 "한눈에 들어오는가" 기준이다.
  @IsOptional()
  @IsString()
  STUDY_DIAGRAM_ENABLED?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, {
    message: 'STUDY_DIAGRAM_WIDTH_PX 는 양의 정수 (예: "700") 만 허용합니다.',
  })
  STUDY_DIAGRAM_WIDTH_PX?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, {
    message: 'STUDY_DIAGRAM_MIN_FONT_PX 는 양의 정수 (예: "14") 만 허용합니다.',
  })
  STUDY_DIAGRAM_MIN_FONT_PX?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, {
    message:
      'STUDY_DIAGRAM_MAX_HEIGHT_PX 는 양의 정수 (예: "1600") 만 허용합니다.',
  })
  STUDY_DIAGRAM_MAX_HEIGHT_PX?: string;

  // ====== 백엔드 채용공고 자동 수집 (점핏 · 랠릿 · 원티드) ======
  // 전부 선택 항목이다 — 하나도 없어도 부팅되고, 기능은 꺼진 상태가 기본이다.
  // - JOB_FEED_ENABLED: 'true' 일 때만 수집·채점·알림 autopilot task 가 동작한다.
  // - JOB_FEED_YEARS: 연차 매칭 축(0~50). 미설정 시 중립으로 채점.
  // - JOB_FEED_LOCATIONS: 지역 매칭 축(쉼표 구분). 미설정 시 중립으로 채점.
  // - JOB_FEED_MATCH_THRESHOLD: 알림·상세수집 대상 최소 매칭 점수(0~100). 미설정 시 코드 기본값.
  // - JOB_FEED_GAP_ANALYSIS_TOP_N: 상위 매칭 몇 건을 커리어 갭 분석 후보로 넘길지(0~2).
  // - JOB_FEED_DETAIL_LIMIT: 실행당 상세 페이지를 가져올 최대 건수(1~100, 소스별 HTTP 호출 상한).
  // - JOB_FEED_AVOID_SKILLS: 기피 기술(쉼표 구분). 사전에서 빼지 않는다 — 빼면 그 요구사항이
  //   채점에서 사라져 오히려 만점을 받는다. 대신 하나라도 요구하는 공고를 알림 후보에서만 뺀다.
  @IsOptional()
  @IsString()
  JOB_FEED_ENABLED?: string;

  // 연차 0년차 오채점(빈 문자열이 0으로 읽힘)으로 이어진 실제 사고 — 정규화는
  // 위 normalizeOptionalNumberEnv 참고.
  @IsOptional()
  @Transform(normalizeOptionalNumberEnv)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(50)
  JOB_FEED_YEARS?: number;

  @IsOptional()
  @IsString()
  JOB_FEED_LOCATIONS?: string;

  @IsOptional()
  @Transform(normalizeOptionalNumberEnv)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  JOB_FEED_MATCH_THRESHOLD?: number;

  // 상한이 2인 이유 — 순차 모델 호출 1건의 worst-case(MODEL_ROUTER_WORST_CASE_MS=908초)가
  // 이미 autopilot consumer lock 예산(AUTOPILOT_WORKER_OPTIONS.lockDuration=1,178초)의
  // 60%를 넘는다. 3건 이상이면 job-feed-gap.autopilot-task.ts 의 경과 시간 가드가 사실상 항상 1건만 처리해 나머지가 매 회차 밀리므로, 설정 가능한
  // 상한 자체를 예산 안에서 의미 있는 값(2)으로 막는다.
  @IsOptional()
  @Transform(normalizeOptionalNumberEnv)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2)
  JOB_FEED_GAP_ANALYSIS_TOP_N?: number;

  // 빈 문자열을 정규화하지 않으면 @Min(1) 위반으로 앱 부팅 자체가 실패한다(실측 확인).
  @IsOptional()
  @Transform(normalizeOptionalNumberEnv)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  JOB_FEED_DETAIL_LIMIT?: number;

  @IsOptional()
  @IsString()
  JOB_FEED_AVOID_SKILLS?: string;
}

export const validateEnv = (config: Record<string, unknown>) => {
  const validated = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });
  const errors = validateSync(validated, { skipMissingProperties: false });

  if (errors.length > 0) {
    throw new Error(errors.toString());
  }

  return validated;
};
