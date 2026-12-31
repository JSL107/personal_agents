# 이대리 운영 문서

[README](./README.md) 가 "무엇을 하는 서비스인가"를 설명한다면, 이 문서는 직접 띄우고 돌릴 때 필요한 상세를 모아 둔 곳이다. 처음이라면 README 의 「빠른 시작」부터 읽고, 막히는 부분만 여기서 찾아 읽으면 된다.

- [기능별 동작 상세](#기능별-동작-상세)
- [진입 경로](#진입-경로)
- [자동 실행 시간표](#자동-실행-시간표)
- [macOS 콘솔 앱](#macos-콘솔-앱)
- [스킬쟁이 릴스](#스킬쟁이-릴스)
- [환경변수](#환경변수)
- [Slack 봇 최초 설정](#slack-봇-최초-설정)
- [봇-라운지 토론·협업](#봇-라운지-토론협업)
- [다른 PC 로 옮기기](#다른-pc-로-옮기기)
- [인스타 토큰 재동의](#인스타-토큰-재동의)
- [명령어](#명령어)


---

## 기능별 동작 상세

### 기반 — Model Router · AgentRun · Preview Gate

NestJS 11 + DDD/Hexagonal · Prisma 6 + PostgreSQL · Redis/BullMQ · Slack Bolt 4(Socket Mode).

**Model Router** 는 기본 매핑의 primary 요청을 `codex`(ChatGPT) CLI 로 보내고, 실패하면 허용된 요청에 한해 Claude CLI 로 한 번 재시도한다. 호출자가 `provider`를 지정하면 해당 provider를 primary로 쓴다. `noFallback` 요청과 출력 스키마가 있는 요청은 fallback 없이 실패를 전파한다. 이미지가 있는 요청도 `fallbackWithoutAttachments`가 없으면 fallback 하지 않지만, 이를 지정하면 첨부를 떼고 Claude CLI 로 재시도할 수 있다. 프롬프트는 argv 가 아닌 stdin 으로 넘겨 `ps aux` 노출을 막는다.

모든 실행은 **AgentRun** 에 기록되고 근거는 EvidenceRecord 로 따라붙는다. 외부 쓰기는 **Preview Gate** 하나가 공통으로 승인을 받는다.

### 장기 기억 (Episodic Memory)

과거 작업을 pgvector 로 의미 검색하고, 오래된 기록일수록 점수를 낮춘다(`@huggingface/transformers`, Xenova/multilingual-e5-small 384dim).

주로 두 곳이 읽어 간다. **Intent Classifier** 는 비슷한 과거 작업을 예시로 앞에 붙여 분류 정확도를 올린다. **PM** 은 비슷한 과거 계획을 찾아 오늘 계획에 참고로 붙인다 — 한국어는 전문검색 매칭이 약해 의미검색 쪽을 우선한다.

코드 리뷰의 기각 학습은 여기를 쓰지 않는다. 의미검색으로 사례를 찾아 넣어도 행동이 바뀌지 않아 규약 경로로 옮겼다(아래 «스스로 배우는 코드 리뷰»).

### 자동 실행 (Autopilot)

출근·퇴근·주간 cron 이 엔진 하나를 공유한다. 무엇을 언제 돌릴지는 선언형 "워크데이 플레이북"에 적고, 오케스트레이터는 그 선언을 실행만 한다([자동 실행 시간표](#자동-실행-시간표)).

읽기 작업은 바로 발송하고 외부 쓰기는 Preview Gate 를 거친다. 여러 대상에 fan-out 하거나 한 묶음(digest)으로 보낼 수 있고, 같은 날 두 번 돌아도 결과가 같으며, 활동이 0 이면 건너뛴다. 전체 on/off 는 `AUTOPILOT_OWNER_SLACK_USER_ID` 한 값.

### 자연어 라우터

일반 멘션은 Intent Classifier 가 한 번 분류해 등록된 워커 중 하나로 넘긴다. 실행 번호를 지목한 재실행 요청은 규칙으로 바로 담당자를 고른다(목록은 [router.module.ts](src/router/router.module.ts) 의 `inject` 배열).

직전 대화를 기억한다 — 사용자·채널·스레드 단위로 5턴, TTL 30분(Redis, 실패 시 in-memory fallback). 그래서 "그거 분배해" 같은 지시대명사가 직전 실행을 자동으로 가리킨다.

워커끼리 넘긴 기록은 `AgentRun.parentId` 로 남아 체인 전체를 추적할 수 있다.

### 투자 라인

축이 둘이다. **실계좌 감시**는 평일 장 마감 뒤 토스증권 잔고를 읽어 급등락·평단 대비 손익이 임계에 닿으면 알린다. **모의투자**는 KRX 전종목(유니버스)을 훑어 후보를 추리고, 가상 계좌로 사고팔아 추천 규칙의 성적을 남긴다 — 실제 주문은 나가지 않는다.

추천은 스스로를 채점한다. 지난 회차 성적을 다음 회차 프롬프트에 되먹이고, 벤치마크(코스피) 대비 초과 수익으로 규칙의 값어치를 잰다. `pnpm backtest` 는 같은 규칙을 과거 구간에 재생해 LLM 없이 결정론으로 성적을 낸다.

목표와 현재 위치는 [tasks/goals-invest-line.md](./tasks/goals-invest-line.md) 에 있다 — 모의투자 고도화 → 실거래 → 추천 서비스 3단계.

### 스스로 배우는 코드 리뷰

봇이 PR diff 를 읽어 인라인 코멘트로 지적을 달고, 사람이 남긴 👍/👎·답글을 스윕이 수확해 채택/기각을 판정한다. 어느 레포에 무엇을 하는지는 환경변수로 정한다.

| 환경변수 | 하는 일 |
|---|---|
| `PR_REVIEW_INLINE_REPOS` | 인라인 리뷰를 다는 레포(allowlist). 본인 PR 만 리뷰한다 |
| `GITHUB_REVIEW_BOT_REPOS` | 리뷰 봇 계정을 켰을 때, 여기 적은 레포는 누가 올린 PR 이든 리뷰한다 |
| `PR_REVIEW_EXTRA_LEARNING_REPOS` | 기각에서 배운 규약을 자기 레포 말고도 실을 레포(콤마 구분 owner/repo). 비우면 자기 레포만 |
| `PR_REVIEW_REPO_READ_REPOS` | 리뷰 모델이 PR head 시점 레포 사본(비밀 파일 제외)을 읽기 전용으로 열어 diff 밖 호출부·설정까지 확인한다 |

리뷰를 게시하는 모든 레포에서 위험 지도 코멘트 맨 위에 「한눈에 보기」(쓰는 사람의 경험과 업무 규칙이 어떻게 바뀌는지 전/후 그림)를 얹는다. 따로 켜는 스위치는 없다. 게시하는 리뷰마다 모델을 1회 더 부르고, 실패하면 위험 지도만 단다(결과·실패 사유는 원장 `output.glance`). PR 본문에 이미 전/후 그림(`이전`·`이후` 갈래가 있는 mermaid)이 있으면 그림·규칙 표는 빼고 「리뷰어가 판단할 것」·「본문과 다른 점」만 싣고, 그것도 없으면 위험 지도만 단다.

레포 사본 읽기는 스윕뿐 아니라 `/review-pr`·멘션·콘솔·webhook·재실행 리뷰에도 똑같이 적용된다. 사본으로 리뷰한 회차는 이렇게 이어진다.

- 머지 필수(MUST_FIX) 지적을 사본으로 한 번 더 반박 검증한다. 실제로 일어날 수 없거나 원인을 잘못 짚은 지적은 게시 전에 뺀다(뺀 지적과 근거는 원장 `output.mustFixVerification`).
- 사본 리뷰가 실패하면 같은 회차에 사본 없이 다시 리뷰하고, 그 회차는 검증하지 않는다.

기각된 지적은 자기 저장소에 한해 그 기각 이유가 **규약**이 되어 다음 리뷰의 프롬프트에 실린다(유효기간이 지나면 저절로 빠진다). 예시로 덧붙이기만 하던 이전 방식은 같은 지적이 3연속 기각되고도 계속 나왔다 — 그래서 예시가 아니라 규약이다.

리뷰할 레포가 기본 브랜치에 적어 둔 규칙 문서(`AGENTS.md` 등의 `## Code Review Rules`·리뷰 절·컨벤션 절)도 함께 싣는다. 레포에 커밋하지 않고 나만 쓰는 기준은 `~/.idaeri/review-rules/<owner>/<repo>.md`(소문자)에 적는다 — 레포 문서보다 앞에 실리고, 파일을 고치면 다음 리뷰부터 바로 반영된다.

### 에이전트 목록

전체 AgentType 은 내부 자동화까지 포함하며, **종수와 최신 표는 `AGENT_REGISTRY`와 `AGENT_TO_PROVIDER`를 바탕으로 생성한 [docs/agent-catalog.md](./docs/agent-catalog.md) 에서 확인할 수 있다.** 아래는 사용자가 직접 체감하는 것만 추린 것이다.

- **회사 롤플레이** — PM `/today` · Work Reviewer `/worklog` · Code Reviewer `/review-pr` · PO Shadow `/po-shadow` · Impact Reporter `/impact-report` · PO_EVAL `/po-eval` · CEO `/ceo-review`
- **승인형 실행** — 사용자 승인 기반 branch + commit + PR open preview (문서 감사 · 블로그 발행)
- **개인 업무** — 이직 메이트(merged PR 합성 → 역량 프로필 → 이력서/포트폴리오, JD 갭 분석) · 지원 추적 CRM(등록/상태/넛지 cron) · 휴가 `/휴가`(입사일 또는 회사 통보값 기반 결정론 계산) · 블로그 릴레이(Hermes `tistory-blog` 스킬 → Notion 초안)
- **투자** — INVEST(보유 종목 감시, LLM 미사용) · PAPER_RECOMMEND(후보 추천) · PAPER_TRADE(가상 계좌 매매) — 셋 다 cron 발화, PAPER_TRADE 만 자연어 dispatch 가 있다
- **내부 자동화** — Humanizer · Subconscious Gate · Contradiction Judge · Docs Audit Optimizer/Evaluator · Preference Learning · Evening Retro Publish · Ops Supervisor · Review Reply Judge · CTO Study

### 외부 연동

- **GitHub** — issue/PR 이벤트를 webhook 으로 받아 자동 발화 ([이벤트별 매핑](#github-webhook))
- **Notion** — Daily Plan append · PR careerLog 일별 자식 페이지 누적 · 📌 reaction → to-do 적재
- **증권 시세** — 토스증권에서 잔고·일봉·코스피 지수를 읽어 온다(읽기 전용, 주문 API 없음)
- **운영** — `/search-runs`(성공 run ILIKE 검색) · `/retry-run`(실패 run 재실행) · docs-sync-audit · 인증/cron 실패 owner DM 알림

---

## 진입 경로

| 진입 | 무엇 | 인증·게이트 |
|---|---|---|
| **슬래시 커맨드** | 에이전트 호출 · 휴가 · 운영 | Slack Socket Mode |
| **자연어 멘션·DM** | Router 가 워커 중 하나로 분류·dispatch | `app_mention` + `message.im` 구독 |
| **GitHub Webhook** | issue/PR 이벤트로 자동 발화 | HMAC 서명 검증 |
| **Autopilot cron** | 출근·퇴근·주간 정기 실행 | `AUTOPILOT_OWNER_SLACK_USER_ID` |
| **macOS 콘솔 앱** | Slack 없이 회사 전체를 보고 조작 | `CONSOLE_OWNER_SLACK_USER_ID` |

### 슬래시 커맨드

| Command | 설명 | 모델 |
|---|---|:---:|
| `/today` `/worklog` `/po-shadow` `/impact-report` `/review-pr` `/po-eval` `/ceo-review` | 전체 에이전트 (계획 · 회고 · PR 리뷰 · PO · CEO) | 🟢 ChatGPT(codex) |
| `/휴가` | 연차 계산 / 등록 / 취소 (결정론, LLM 미사용) | ⚪ — |
| `/blog-publish [제목일부]` | Notion 초안 익명화 → 승인 후 GitHub 블로그 발행 | 🟢 ChatGPT(codex) |
| `/sync-plan` `/sync-context` `/quota` `/ping` `/retry-run` `/search-runs` `/review-feedback` | 동기화 · 운영 · 검색 · 피드백 | ⚪ — |

### 자연어 멘션 · DM

`@이대리 …`(채널) 또는 DM 으로 보내면 Router 가 워커 중 하나로 분류해 dispatch 한다. 결과는 thread 답글로 오고 푸터에 `agentRunId` 가 붙는다.

- **VIDEO_WATCH** — `@이대리 이 영상의 핵심을 설명해줘 https://youtu.be/<video-id>`처럼 유튜브 또는 인스타그램 릴스(`instagram.com/reel/<code>`) URL과 질문을 함께 보내면 자막·화면 프레임을 분석하고 근거 시각을 답한다. 릴스는 자막이 없어 화면 위주로 보고, 근거 시각에 바로가기 링크가 붙지 않는다. 준비: `brew install yt-dlp ffmpeg`, `git clone --branch v0.3.2 --depth 1 https://github.com/bradautomates/claude-video.git ~/.idaeri/vendor/claude-video`, 그리고 `.env`의 `WATCH_SCRIPT_PATH`를 해당 `skills/watch/scripts/watch.py` 절대 경로로 설정한다. 실행은 로컬 엔진과 `--no-whisper`만 사용한다.

- **BLOG · 이직 메이트 · 지원 추적** — 자연어 전용. 기존 Notion 초안 발행은 `BLOG_PUBLISH`가 자연어와 `/blog-publish`를 모두 지원
- **VACATION** — `/휴가` 와 자연어 둘 다 지원
- **RUN_RETRY** — `실행번호 14034 다시 해줘`처럼 번호를 지목하면 실패 실행은 재시도하고, 질문으로 멈춘 일정 등록은 확인 카드를 띄운다.

**우선순위 기록 (DM·콘솔 탭, 모델 미사용)** — `우선순위 기록` · `우선순위 결과 3` · `우선순위 수정 3` · `우선순위 가림 3` · `우선순위 목록` · `우선순위 내보내기 [3]`. 이 말로 시작하는 DM 은 Router 로 가지 않고 대화 기억에도 남지 않는다. 저장·가림은 확인 카드의 ✅ 적용 버튼으로만 된다(24시간). 채널에서는 DM 으로 안내만 한다. 콘솔 앱의 「우선순위」 탭에서도 같은 규칙으로 적고 확인한 뒤 저장하며, 이 탭의 API(`/v1/console/priority-records`)는 읽기까지 같은 컴퓨터에서만 열린다. 콘솔 지시 입력창에 적으면 탭으로 안내만 한다. 가려도 Slack 에 남은 글과 DB 백업은 지워지지 않는다.

필요한 이벤트 구독과 Bot scope 는 아래 [Slack 봇 최초 설정](#slack-봇-최초-설정)에 모아 두었다.

아이디어 판정은 평일 09:00 KST에 `IDEA_CHANNEL_ID`의 최근 최상위 글을 최대 10건 읽어 개발 가치를 판단한다. 판정 답글과 개발 대상의 ✅/❌ 일정 승인 카드는 원글 스레드에 붙는다. ✅ 승인 뒤 내부 `ScheduleItem`에 일정이 등록된다. 봇을 해당 채널에 초대해야 한다.

### GitHub Webhook

엔드포인트는 `POST /v1/agent/github` 와 `POST /v1/agent/trigger` 두 개다.

`/github` 는 `X-Hub-Signature-256`(`GITHUB_WEBHOOK_SECRET`) 으로, `/trigger` 는 자체 HMAC(`WEBHOOK_SECRET`) 으로 검증한다. `GITHUB_WEBHOOK_DEFAULT_SLACK_USER_ID` 가 없으면 200 OK 만 반환하고 자동 발화는 건너뛴다.

| 이벤트 | 발화 | 추가 활성 env |
|---|---|---|
| `issues.opened` | Impact Reporter | — |
| `pull_request.opened` | Impact Reporter / (조건부) Code Reviewer | `GITHUB_WEBHOOK_OWNER_LOGIN` |
| `pull_request.closed` (merged) | PR careerLog → Notion | `PR_CAREERLOG_AUTO_ENABLED` + `CAREER_LOG_NOTION_PAGE_ID` + `GITHUB_WEBHOOK_OWNER_LOGIN`(본인 PR 판별) |

---

## 자동 실행 시간표

`AUTOPILOT_OWNER_SLACK_USER_ID` 한 값으로 전체가 켜지고, 없으면 전부 비활성이다. 선언의 정본은 [autopilot.playbook.ts](src/autopilot/domain/autopilot.playbook.ts)(기본 시각은 `autopilot.playbook-defaults.ts`)이고, 아래는 그것을 성격별로 묶은 것이다.

**하루 리듬** — 같은 시각의 항목은 digest 로 묶여 메시지 1개로 온다.

| 시간 (Asia/Seoul) | 동작 |
|---|---|
| 💼 평일 07:00 · 07:30 | 백엔드 채용공고 수집 → 상위 매칭 갭 분석 (`JOB_FEED_ENABLED`) — 새 공고는 아침 한 통에 실린다 |
| 🌄 매일 07:30 · 08:05 · 08:10 | 오늘의 공부 브리프 → 적용 판정 · 딥다이브(블로그 초안) — 채널에는 안 보내고 아침 한 통에 한 줄로 실린다 |
| 🌅 매일 08:30 | 아침 한 통 — 할 일(승인 대기·장애·새 공고) + 투자·회사(PM 계획 최우선)·공부·어제 포트폴리오 한 줄씩. PM 계획 전문·공고 목록은 스레드. 비서실 결산은 콘솔 원장 |
| 💡 평일 09:00 | 아이디어 채널 판정 (`IDEA_CHANNEL_ID`) — 원글 스레드에 답글과 일정 승인 카드 |
| 🏖️ 평일 09:05 | 연차 입력 확인 (owner DM, `VACATION_YEARLY_GRANTED_DAYS` 를 쓸 때만) — 12/25 부터 다음 해 값이 없거나 올해 값이 없으면 입력할 때까지 알리고, 새해 첫 근무일에 바뀐 일수를 확인받는다. 평소엔 조용하다 |
| 🚦 매일 09:10 | CUJ 점검 — 전날과 오늘 아침의 여섯 핵심 여정이 깨진 경우에만 Slack 알림 |
| 🕐 매일 13:00 | PO Shadow — 오전 동안 계획이 틀어졌을 때만 발송(조용한 날은 원장에만) |
| 🌆 매일 19:40 | 저녁 마감 한 통 — 오늘 머지·회고 핵심 / 투자(수익률·체결·다음 체결일 예정) / 넘어가는 것 한 줄씩. 회고 전문·발행 후보는 스레드, 승인 카드(블로그·경력·GitHub)는 바로 아래. Worklog·Daily Eval 은 콘솔 원장. 모의투자 추천(19:30) 뒤에 둔다 |
| 🌙 매일 23:00 | 포트폴리오 사이트 발행 — 새 저장소의 카드만 비공개 초안으로 만들고, 사람이 만들었거나 공개한 카드는 건드리지 않는다. 보고는 콘솔 원장, 다음 날 아침 한 통의 "어제" 줄 |

**투자** — 종목 감시·모의계좌 평가·유니버스 수집에는 각각 `STOCK_MONITOR_ENABLED` · `PAPER_TRADING_ENABLED` · `SCREENER_ENABLED` 가 필요하다(기본 OFF). 장중 손절·추천 성적표·스크리닝 주간 성적 카드도 `PAPER_TRADING_ENABLED` 가 꺼져 있으면 건너뛴다. 나머지 슬롯은 전용 스위치 없이 돌되 대상 데이터(열린 계좌·미체결 주문·채점할 알림)가 없으면 조용히 건너뛴다.

| 시간 | 동작 |
|---|---|
| 🇺🇸 평일 16:30 ET | 미국 보유 종목 모니터링 |
| 🇰🇷 평일 17:10 | 국내 보유 종목 모니터링 |
| 평일 17:40 | 모의계좌 일일 평가 |
| 평일 18:00 | 급등락 알림의 사후 성적 채점 |
| 매일 18:30 | KRX 유니버스 동기화 · 증분 시세 수집 |
| 평일 19:00 | 스크리닝 결과의 사후 성적 채점 |
| 평일 19:30 | 다음 거래일 추천 종목 선정 |
| 평일 09:00~15:50 (10분) | 미체결 모의 주문 체결 처리 — 09:30 전 회차는 건너뛰고, 15:30 이후 회차는 마감 처리(체결 후 그날 시세가 있으면 남은 주문 만료) |
| 평일 09:30~15:20 (5분) | 모의계좌 장중 손절 — 손절선 이탈이면 그 시점 현재가로 즉시 청산 |
| 📅 금 20:10 | 추천 성적표 집계 (벤치마크 대비) |
| 📅 금 20:20 | 스크리닝 주간 성적 카드 ("산 것 / 안 산 것" 대조) |

**주간 · 월간**

| 시간 | 동작 |
|---|---|
| 📅 금 17:00 | Weekly Summary (Worklog 1주 + CEO meta) |
| 📅 토 09:00 | Impact Report (`--recent`, 본인 머지 PR 종합) |
| 📅 일 10:00 / 11:00 / 12:00 | Knowledge-Lint · Docs Audit · Preference Learning |
| 📅 일 09:00 | Memory Vacuum (세션 기억 색인 청소 — 색인 백업 후 손실 없는 정리만) |
| 📅 월 05:00 | 한국 공휴일 동기화 (`KOREAN_HOLIDAY_API_KEY` 없으면 건너뜀) |
| 📅 월 09:00 | Run-Retro (주간 실행 통계 회고) |
| 📅 월 09:15 | PO Shadow 주간 목표 점검 (owner DM) |
| 📅 월 09:20 | 우선순위 기록 결과 확인 (owner DM, 확인 날짜가 지났고 결과가 빈 기록의 번호만. 없으면 안 보냄) |
| 📅 월 09:30 | 블로그 수정률 주간 보고 |
| 📅 월 10:00 | 윤문 규칙 연구 및 선택적 PR 승인 카드 (`HUMANIZE_RESEARCH_ENABLED`, `HUMANIZE_RULE_PR_ENABLED`) |
| 📅 매월 1일 09:00 | Ops Supervisor (운영 점검) |
| 🗂️ 매일 19:00 | AI CLI 환경 스냅샷 내보내기 (sync repo 설정 시) |
| 🗂️ 매일 10:00 | 다른 PC의 AI CLI 환경 스냅샷 감지·승인 카드 생성 (sync repo 설정 시) |

**상시 스윕** — 뒷정리·폴링이라 평소엔 조용하다. 처리한 게 0건이면 침묵하고, 1건이라도 있으면 보고한다. 다만 PR 리뷰 스윕·Preview Gate 정리·좀비 run 정리는 **콘솔 경로**라 Slack 에는 나가지 않고 발송 원장에만 남는다. Slack 으로 알리는 것은 워밍업뿐이며, 그것도 연속 실패가 임계(4회, 약 20분)에 닿을 때만이다.

| 주기 | 동작 |
|---|---|
| 3분마다 | PR 리뷰 스윕 (지적 게시 · 채택/기각 수확) |
| 10분마다 | Preview Gate 만료 카드 정리 |
| 매시 50분 | 좀비 run 정리 |
| 08~23시 5분마다 | 포트폴리오 사이트 워밍업 |

> 스케줄·타임존은 `AUTOPILOT_<ID>_SCHEDULE` / `_TIMEZONE` 으로 덮어쓴다. 여기서 `<ID>` 는 **그룹명이 아니라 그룹의 첫 항목 id** 다(morning 그룹은 `SECRETARIAT`, noon 그룹은 `PO_SHADOW`, evening 그룹은 `WORK_REVIEWER`).

> 주식·모의투자 알림은 플레이북에서 `line: 'invest'` 로 묶여 있어 `AUTOPILOT_INVEST_TARGET` 하나로 전용 채널에 보낼 수 있다. 미설정 시 `AUTOPILOT_TARGET`(없으면 owner DM)을 그대로 쓴다. 채널로 보내려면 봇이 그 채널에 초대돼 있어야 한다.
>
> AI 도구 주간 점검(`ai-tool-weekly`)은 `line: 'harness'` 이며 `AUTOPILOT_HARNESS_TARGET` 을 설정한 경우에만 등록한다(미설정 시 공통 대상으로 떨어지지 않는다).
>
> 채용공고 수집(`job-feed`)과 갭 분석(`job-feed-gap`)은 같은 방식으로 `line: 'career'` 이며 `AUTOPILOT_CAREER_TARGET` 을 쓴다. 다만 둘 다 콘솔 경로라 Slack 에는 나가지 않고, 새 공고는 아침 한 통(공통 대상)에 실린다. PR 리뷰 스윕 요약(`pr-review-sweep`)은 `line: 'review'` 로 `AUTOPILOT_REVIEW_TARGET` 을 쓰지만, 역시 콘솔 경로라 평소엔 Slack 에 나가지 않는다.

---

## macOS 콘솔 앱

Slack 없이 회사 전체를 눈으로 보고 조작하는 네이티브 관제 앱(SwiftUI). Xcode 프로젝트 없이 Swift Package 로 빌드한다.

| 탭 | 내용 |
|---|---|
| 캘린더 (기본) | 일정과 등록 폼 |
| 대시보드 | 지금 담당자 · 최근 run · 승인 대기 · 로컬 CLI 세션. 「전체 보기」를 누르면 담당자 전원(`AGENT_REGISTRY`)의 상태·상세와 「업무 맡기기」가 열린다 |
| 보고서 | 콘솔로만 가는 최근 14일 보고(최신 200건). PR 리뷰 점검은 기본으로 숨기고 「PR 리뷰 점검도 보기」로 켠다 |
| 우선순위 | 우선순위 결정과 결과 기록 |

업무 노트는 탭이 아니라 메뉴 막대의 「업무 ▸ 업무 노트…」로 여는 별도 창이다.

우사기(콘솔 앱의 마스코트 캐릭터) 그림과 소리는 저장소 밖의 `~/Library/Application Support/IdaeriConsole/mascot/` 에서 읽는다. 파일이 없으면 그림은 앱의 기본 그림을 쓰고, 소리는 조용히 넘어간다.

- **그림** — 포즈별로 `<포즈>.png` 또는 `<포즈>_1.png`, `_2.png`… 를 둔다. 돌 깎기 옆 보석은 `gem_1.png`·`gem_2.png`, 엉덩이춤의 팔 잔상은 `una_swish.png` 로 같은 폴더에 둔다.
- **소리** — 같은 폴더의 `sounds/` 아래에 `<이벤트>.m4a` 또는 `<이벤트>_1.mp3`, `_2.wav` 처럼 둔다. 지원 형식은 `m4a`, `mp3`, `wav`, `aiff` 이다. 같은 이벤트 파일이 여러 개면 무작위로 하나를 재생한다.

소리 이벤트 이름은 다음과 같다.

| 묶음 | 이벤트 |
|---|---|
| 일반 | `done`, `shout`, `cheer`, `petted`, `angry`, `landing`, `eating`, `approval`, `failed`, `offWork`, `walking` |
| 심심할 때 | `rap`(짧은 랩), `rapLong`(우클릭 「랩 해줘!」 전곡), `ideide`(노동요), `una`(노란 옷 엉덩이춤) |
| 사용자 손길 반응 | `hover`(커서 올림, 30초에 한 번), `poke`(누름·깨움), `dangle`(끌어 올림) |
| 상태가 바뀌는 순간 | `thinking`(지시 답 기다리기 시작), `reading`(답장 쪽지, 완료 소리 뒤), `sleeping`(잠들 때) |
| 하는 일 그림이 새로 보일 때 (10분에 한 번) | `planning`, `reviewing`, `evaluating`, `counting`, `writing`, `fixing` |

우사기는 두 경우에만 먼저 말한다. 15분 넘게 자리를 비웠다 돌아왔는데 그사이 끝난 일이 있을 때와, 5분 넘게 걸린 일이 끝났을 때다. 09~21시에 하루 5번까지이고, 혼잣말·할 일 재촉·작업 제안은 하지 않는다. 문구는 서버(`POST /v1/console/mascot/chatter`)가 모델로 만든다.

퇴근 시계는 `~/Library/Application Support/IdaeriConsole/workday.json` 을 읽는다. 파일이 없으면 우사기 우클릭 → 「퇴근 시계 보기」가 기본값(09:00~18:00, 점심 12:00~13:00, 월~금)으로 파일을 만들어 텍스트 편집기로 연다. `annualSalary`(연봉, 원)를 적으면 260일로 나눠 일급으로 쓰고, 일급을 알면 `dailyWage` 를 대신 적는다(둘 다 있으면 `dailyWage` 우선). 시각은 `09:00` 꼴, 요일은 월=1 … 일=7 이다.

- **읽기** — `GET /v1/console/{snapshot,agents,runs,approvals,briefing,ledger}` + `GET /v1/console/stream`(SSE) 로 실시간 반영. 같은 머신(loopback)은 그대로 통과하고, **원격에서 읽으려면 `CONSOLE_REMOTE_TOKEN` 과 같은 값을 `x-console-token` 헤더로** 보내야 한다(미설정이면 원격은 아예 막힌다). 스냅샷에 세션 경로·pid 가, 스트림에 워커 산출물이 실려 나가기 때문이다.
- **쓰기** — `POST /v1/console/command`(지시) · `approvals/:id/{apply,cancel}`(승인·거절). 기존 dispatch·PreviewGate usecase 에 위임하므로 Slack 경로와 판정이 갈리지 않는다. `CONSOLE_OWNER_SLACK_USER_ID` 가 없으면 쓰기는 503 으로 막힌다.
- 앱 안에는 지능 로직을 두지 않는다. 상태 판정은 전부 백엔드가 하고 앱은 표시·조작만 한다.

```bash
cd clients/idaeri-console
swift build
IDAERI_CONSOLE_URL=http://127.0.0.1:3002 swift run IdaeriConsole
swift run ConsoleCoreTests    # CLT 환경이라 XCTest 가 아닌 실행형 러너

./scripts/build-app.sh                # .app 번들로 감싸 Finder 에서 열 수 있게
./scripts/build-app.sh /Applications  # 만든 뒤 설치까지
```

`.app` 은 Dock 고정과 더블클릭 실행을 위한 껍데기다. 백엔드 주소는 Finder 실행에 셸 env 가
닿지 않으므로 굽는 시점에 번들에 새긴다(`IDAERI_CONSOLE_URL`, 없으면 `.env` 의 `PORT`).
코드사인·공증은 하지 않는다 — 직접 빌드한 앱은 Gatekeeper 가 막지 않는다.

---

## 스킬쟁이 릴스

Hermes 가 매일 08:40 AI 꼭지와 개발 꼭지를 한 편(약 1분)으로 묶어 `~/Desktop/skill-jaengyi-reels/<날짜>/daily/` 에 `reel.mp4`·`caption.txt`·`script.json`·`story.mp4` 를 만든다. 한쪽 꼭지가 소재 없음이나 검사 탈락이면 남은 한 꼭지로 만들고, 그 밖의 실패는 그날 전체를 실패로 보고 DM 에 재실행 명령을 남긴다. 이대리는 `daily` 폴더만 보고 카드 한 장을 낸다. 사실 검증 단계가 원문만으로 확인할 수 없다고 적은 것(당사자 입장, 원 보도 등)이 있으면 카드에 「승인 전에 직접 확인할 것」으로 꼭지당 3개까지 싣는다. 릴스는 당일에만 게시되므로 카드는 그날 자정(KST)에 만료된다. 카드의 ✅ 적용 한 번이 릴스와 「오늘의 한 줄」 스토리를 함께 승인하며, 스토리는 릴스 게시가 확인된 뒤 15분 안에 따로 올라간다. 스토리는 한 번 게시를 시도한 뒤에는 다시 올리지 않고, 그날 끝까지 확인되지 않으면 앱에서 확인하라는 알림을 보낸다. 시험 렌더는 `python3 scripts/hermes-skill-reels.py --worker --date <날짜> --out-root <임시 폴더> --no-notion --no-dm` 처럼 운영 폴더 밖에 만든다. 운영 폴더에 만든 `daily` 는 공개 게시 카드로 올라간다.

릴스 영상은 Meta 업로드 서버로 직접 보내지 않는다. 그 경로는 처리가 약 32초를 넘으면 `ProcessingFailedError` 로 끊겨 1분짜리 릴스가 자주 막힌다. 대신 이대리가 게시하는 동안만 `cloudflared` 임시 터널로 영상 하나를 추측할 수 없는 주소에 열고, Meta 가 `video_url` 로 가져가 처리를 마치면 바로 닫는다. 그래서 릴스 게시에는 `brew install cloudflared` 가 필요하다. 계정은 필요 없다. 스토리는 8초라 기존 업로드 방식을 그대로 쓴다.

게시가 확인되면 이대리가 `published.json` 을 남기고, 다음 제작 전에 Hermes 가 사용한 Notion 후보 행을 「게시완료」와 영상 링크로 갱신한다.
표시를 마친 날짜 폴더는 30일이 지나면 휴지통으로 옮긴다.

게시된 릴스는 이대리가 게시 24시간·3일·7일 뒤에 조회·도달·첫 3초 스킵률·평균 시청 시간·공유·저장을 `instagram_insight_snapshot` 에 기록한다(`reels-insights-collect`, 매시 20분). 스토리는 지표가 24시간 뒤 사라져 만료 전에 한 번 찍고, 조회가 5 미만이면 Meta 가 숫자를 주지 않아 「조회 5 미만」으로 남긴다. 영상 특성(길이·꼭지 수·첫 줄 유형·제목 형태·첫 포즈)은 첫 수집 때 `script.json` 에서 `instagram_post.features` 로 옮겨 둔다. 매주 월요일 09:30 `reels-insights-weekly` 가 지난주 영상별 숫자와 특성별 누적 비교(7일 값, 중앙값, 3편 미만은 표본 부족)를 Slack 으로 보낸다. 어느 쪽이 나은지 결론은 적지 않는다.

매일 07:00 KST `reels-format-decide` 가 형식 실험의 3일 지표를 판정하고 다음 실험을 정해 별도 Slack 메시지로 보고한다. 배포 전 `pnpm db:push` 가 필요하다(실행하지 않으면 07:00 task 가 매일 실패한다).

---

## 환경변수

단일 source-of-truth 는 [app.config.ts](src/config/app.config.ts) 의 `EnvironmentVariables` (class-validator 강제). **전체 목록은 자동 생성 문서 [docs/env-catalog.md](./docs/env-catalog.md)** 에 있고 `pnpm docs:sync` 로 갱신한다. `.env.example` 동기 확인은 `pnpm check:env`.

아래는 처음 띄울 때 실제로 만지는 것만 추렸다.

| 키 | 필수 | 설명 |
|---|:---:|---|
| `DATABASE_URL` · `REDIS_HOST` / `REDIS_PORT` | ✅ | PostgreSQL(5434) · Redis(6381) |
| `SLACK_BOT_TOKEN` / `_APP_TOKEN` / `_SIGNING_SECRET` | ⭕ | 3개 모두 있어야 봇 활성 (Socket Mode) |
| `PICKLE_BOT_USER_ID` | ❌ | 「피클」 Slack 앱의 봇 user ID. 설정하면 `@피클 ...` 멘션 요청에도 📥 접수 표시. 미설정 시 `피클:` 접두 요청만 |
| `BOT_LOUNGE_CHANNEL_ID` / `BOT_LOUNGE_PICKLE_ANSWER_THREAD_TS` / `BOT_LOUNGE_PICKLE_APP_BOT_ID` / `DOT_BOT_USER_ID` | ❌ | 토론 채널, 토론 채널 안 「📝 피클 답안지」 메시지의 ts, 피클 앱이 쓴 글의 `bot_id`, dot 봇 user ID. `PICKLE_BOT_USER_ID`까지 다섯 값이 모두 있어야 봇-라운지 토론 활성 |
| `DUET_BOT_USER_ID` | ❌ | 「듀엣」(Claude Duet) Slack 사용자 ID. 설정하면 `@듀엣 ...` 멘션 요청에 📥 접수 표시. 미설정 시 표시 안 함 |
| `BOT_LOUNGE_DUET_ENABLED` | ❌ | `true` 이고 `DUET_BOT_USER_ID`도 있을 때만 듀엣을 봇-라운지 토론·협업 참가자로 부른다. 기본 꺼짐. 듀엣은 매시 정각에만 라운지를 확인하고, 사람이 지켜보지 않는 예약 실행에서는 Slack 에 직접 글을 쓰지 못해 마감을 맞추지 못한다 |
| `BOT_LOUNGE_RESULT_DIR` | ❌ | 협업이 끝나면 결과와 단계별 답변 전문을 `.md` 로 저장할 폴더의 절대경로. Google Drive 데스크톱 앱의 동기화 폴더를 지정하면 드라이브에 올라간다. 폴더는 미리 만들어 둔다(없으면 만들지 않고 시작자 DM 에 실패를 알림). 미설정 시 저장 안 함 |
| `HERDR_HC_PATH` | ❌ | Herdr 앱 엔진 `hc` 의 절대경로(예: `/Users/me/.local/bin/herdr-core`). 설정하면 Herdr 터미널의 에이전트가 승인·질문 대기나 오류로 1분 넘게 멈췄을 때 owner DM 으로 알리고, 그 스레드의 답장을 ✅ 승인 뒤 터미널로 보낸다(`AUTOPILOT_OWNER_SLACK_USER_ID` 필요). 승인·질문 대기 중이거나 괄호·따옴표·`;` 같은 셸 기호가 든 글은 보내지 않는다. 이대리 상태를 Herdr 사이드바에 띄우려면 Herdr 탭에서 `pnpm herdr:status` 를 실행해 둔다(이 변수와 무관). 미설정 시 꺼짐 |
| `DUET_SLACK_BOT_TOKEN` | ❌ | 「듀엣」 Slack 앱의 봇 토큰. 설정하면 owner 계정으로 쓰인 `[듀엣] ...` 스레드 답을 Duet 앱 계정으로 같은 스레드에 다시 올린다(`AUTOPILOT_OWNER_SLACK_USER_ID` 필요, Duet 앱을 그 채널에 초대). 미설정 시 재게시 안 함 |
| `DUET_OWNER_USER_TOKEN` | ❌ | owner 의 Slack 사용자 토큰(`xoxp-`, Duet 앱 User Token Scopes 에 `chat:write`). 설정하면 Duet 재게시가 성공한 뒤 owner 계정의 원본 `[듀엣] ...` 글을 지운다. 미설정 시 원본을 남김 |
| `GITHUB_TOKEN` · `NOTION_TOKEN` / `NOTION_TASK_DB_IDS` | ⭕ | 미설정 시 해당 연동 skip |
| `NOTION_WORK_TOKEN` / `NOTION_WORK_TASK_DB_IDS` | ⭕ | 다른 워크스페이스(회사) task DB 를 그 워크스페이스 통합으로 읽는다. 조회·상태 확인 전용. 미설정 시 skip |
| `GITHUB_REVIEW_BOT_TOKEN` / `_LOGIN` / `_REPOS` | ❌ | PR 리뷰 봇 전용 계정. `_REPOS` 에 적힌 레포에서만 PR 쓰기를 봇으로 한다. 미설정 시 `GITHUB_TOKEN` 계정 |
| `WATCH_SCRIPT_PATH` | ⭕ | Video Watch의 `watch.py` 경로. 미설정 시 영상 분석 워커 비활성화 |
| `*_WEBHOOK_SECRET` · `GITHUB_WEBHOOK_*` | ⭕ | webhook 검증 · 자동 발화 가드 |
| `AUTOPILOT_OWNER_SLACK_USER_ID` · `AUTOPILOT_TARGET` | ⭕ | cron 전체 게이트 · 발송 대상(콤마 다중) |
| `HERMES_CRON_OUTPUT_DIR` | ❌ | owner 대화 답변이 읽을 Hermes cron 출력 폴더의 절대경로. 미설정 시 조회 안 함 |
| `INSTAGRAM_PUBLISH_ENABLED` | ❌ | `true` 일 때만 릴스 게시 제안과 토큰 점검. 기본 `false` |
| `META_APP_ID` / `META_APP_SECRET` / `META_PAGE_TOKEN` / `INSTAGRAM_USER_ID` | 조건부 | 인스타 게시 활성화 시 4개 모두 필수. 페이지 토큰은 공개하지 않는다 |
| `SKILL_REELS_OUT_ROOT` | ❌ | 릴스 출력 폴더. 비우면 `~/Desktop/skill-jaengyi-reels`; Hermes 출력 경로와 일치해야 한다 |
| `HUMANIZE_RESEARCH_ENABLED` | ❌ | 윤문 규칙 연구 주간 실행. `true` 일 때만 자동 수집·제안을 실행하며 기본 OFF |
| `HUMANIZE_RULE_PR_ENABLED` | ❌ | `true` 일 때 윤문 규칙 제안의 PR 승인 카드를 생성하며 기본 OFF |
| `HUMANIZE_RULES_REPO_PATH` | ❌ | 윤문 규칙 정본 저장소 경로. 기본 `~/.claude/skills/humanize-korean` |
| `SUBCONSCIOUS_GATE_MODE` | ❌ | `legacy`(기존 LLM) · `shadow`(Jev 비교만) · `hybrid`(확신 높은 Jev 우선). 기본 `legacy` |
| `ROUTER_MEMORY_SHORTCUT_MODE` | ❌ | 라우팅 기억 단축. `off`(기본) · `shadow`(판정만 원장에 기록) · `on`(과거 같은 요청이면 분류 LLM 생략) |
| `PARAM_AUTO_TUNE_MODE` | ❌ | 투자 파라미터 주간 자동 조정. `off` · `observe`(기본, 판정·원장만, 값 불변) · `apply`(채택 시 값 반영) |
| `TYPESAFE_API_KEY` · `SUBCONSCIOUS_JEV_MODEL` | ⭕ | Jev 게이트를 켤 때 필요한 TypeSafe 인증키와 모델 버전 |
| `SUBCONSCIOUS_JEV_API_URL` | ⭕ | Jev 호환 엔드포인트. 로컬 Kev(`pnpm kev:start`)로 shadow 비교할 때 지정, 로컬 주소면 키 불필요 |
| `SUBCONSCIOUS_DROP_SAMPLE_RATE` · `_DAILY_CAP` | ⭕ | legacy 가 버린 변경을 사람 판정 카드로 올릴 비율·하루 상한. 기본 `0.1`·`3`, `0` 이면 끔 |
| `AUTOPILOT_INVEST_TARGET` | ⭕ | 투자 라인(주식·모의투자 10항목) 전용 발송 대상. 미설정 시 `AUTOPILOT_TARGET` |
| `AUTOPILOT_CAREER_TARGET` | ⭕ | 커리어 라인(채용공고 수집·갭 분석) 전용 발송 대상. 미설정 시 `AUTOPILOT_TARGET` |
| `AUTOPILOT_HARNESS_TARGET` | ⭕ | AI 도구 주간 점검 전용 채널. 미설정 시 등록하지 않음 |
| `COMPANY_GITHUB_ORG` · `COMPANY_PATH_KEYWORDS` | ⭕ | AI 도구 주간 점검이 회사 작업을 가르는 조직명과, remote 없는 세션 경로용 키워드(콤마 구분). 조직명 미설정 시 회사로 가르지 않음(전부 개인 + 「회사 PR 0건」 경고) |
| `AUTOPILOT_REVIEW_TARGET` | ⭕ | 리뷰 라인(PR 리뷰 스윕 요약) 전용 발송 대상. 미설정 시 `AUTOPILOT_TARGET` |
| `SAJU_FORTUNE_RECIPIENTS` · `SAJU_FORTUNE_CRON` | ❌ | 매일 사주 운세 DM. 타로 78장 중 하루 한 장을 사람마다 다른 순서로 뽑아(78일 동안 겹치지 않음) 7가지 그림풍으로 돌려 그린다. 받는 사람마다 발송 시각을 따로 정할 수 있다. 형식은 [표 아래](#사주-운세-받는-사람-형식) |
| `SAJU_MISSION_CHECK_CRON` | ❌ | 아침 사주 운세에 붙는 「오늘의 미션」을 했는지 저녁에 버튼 DM 으로 묻는다(KST cron, 기본 `0 21 * * *`). 답한 메시지의 「N월 카드 모음」 버튼은 그달 받은 운세 카드를 한 장으로 모아 보여 준다. `off` 면 저녁 확인을 끈다 |
| `IDEA_CHANNEL_ID` | ⭕ | 평일 09:00 KST 아이디어 판정 대상 Slack 채널 ID(`C...`/`G...`). 미설정 시 해당 task 건너뜀 |
| `CONSOLE_OWNER_SLACK_USER_ID` | ❌ | 콘솔 지시·승인 주체 — 없으면 콘솔 쓰기 503 |
| `KOREAN_HOLIDAY_API_KEY` | ❌ | 공공데이터포털 특일 정보 **디코딩** 서비스키 — 없으면 달력에 공휴일이 안 뜬다 |
| `VACATION_HIRE_DATE` · `VACATION_FIRST_YEAR_ADVANCE_DAYS` · `VACATION_YEARLY_GRANTED_DAYS` | ❌ | 휴가 계산 입사일(YYYY-MM-DD)과 1년차 선지급 일수(1~11). 선지급을 설정하면 1년차 부여가 그 값으로 고정되고 2년차 15일은 그대로 — 없으면 한 달에 1일씩 계산. `VACATION_YEARLY_GRANTED_DAYS`(예: `2027:20`)는 회사가 통보한 그 해 총 연차(이월 포함)로, 설정한 해는 입사일 대신 1/1~12/31 기준으로 계산한다. 처음 설정한 해부터는 해마다 새 값을 추가해야 하고, 값이 없는 해는 부여·잔여를 "미입력"으로 표시한다 |
| `CAREER_LOG_NOTION_PAGE_ID` · `CAREER_*_NOTION_PAGE_ID` | ⭕ | careerLog · 이력서/포트폴리오 Notion 적재 대상 |
| `BLOG_PUBLISH_REPO` · `BLOG_PUBLISH_BRANCH` · `BLOG_MASK_FORBIDDEN_TERMS` · `BLOG_NOTION_STATUS_DRAFT_VALUE` · `BLOG_NOTION_STATUS_HOLD_VALUE` · `BLOG_GITHUB_PUBLISH_ENABLED` | ⭕ | `/blog-publish` 대상 저장소·브랜치·익명화 금지어·Notion 초안/보류 상태값과 저녁 GitHub 발행 승인 카드 스위치. 금지어 목록이 비면 발행 차단. 보류 상태값 기본은 `보류` — 편집 단계가 발행 부적합으로 판정한 초안이 여기로 옮겨져 큐를 막지 않는다 |
| `PORTFOLIO_SITE_URL` | ⭕ | 포트폴리오 사이트 주소. autopilot 이 08~23시 5분마다 `/backend/health` 를 불러 무료 플랜에서 잠든 API 를 깨운다. 비우면 워밍업 슬롯이 꺼진다 |
| `AUTOPILOT_SCHEDULE_REMINDER_SCHEDULE` · `_TIMEZONE` | ⭕ | 업무 알림 발화 주기 override(기본 `*/5 * * * *`, Asia/Seoul) |
| `AUTOPILOT_SCHEDULE_COLLECT_NOTION_SCHEDULE` · `_TIMEZONE` | ⭕ | 업무 자동 수집 주기 override(기본 `*/30 9-19 * * 1-5`, Asia/Seoul) |
| `SCHEDULE_NOTION_ASSIGNEE_PROPERTY` · `SCHEDULE_NOTION_ASSIGNEE_VALUE` | ⭕ | Notion 자동 수집 대상 담당자 속성명·완전 일치 값(쉼표로 여러 이름). 둘 중 하나가 비면 수집 꺼짐 |
| `SCHEDULE_NOTION_STATUS_PROPERTY` · `SCHEDULE_NOTION_DONE_VALUES` · `SCHEDULE_NOTION_DROPPED_VALUES` · `SCHEDULE_NOTION_DUE_PROPERTY` | ⭕ | 상태 속성명 목록(쉼표 구분, 기본 `상태` — 값이 있는 첫 칸 하나가 판정하므로 `진행단계` 를 `상태` 앞에)·완료·그만둔 상태값 목록(쉼표 구분)·날짜 속성. 일반 속성명은 마감일로 취급한다. `기존속성명;DB_ID=PROPERTY_ID` 형식은 다른 DB의 마감일을 유지하면서 지정한 DB의 날짜 속성(이름 없는 칸 포함)도 property ID 로 읽어 마감일로 저장한다. 미설정 값은 필터링/날짜 설정을 생략 |
| `SCHEDULE_NOTION_ACTIVE_VALUES` | ⭕ | 아침 「시작 안 한 일」에서 제목을 펼칠 노션 상태값(쉼표 구분, 기본 `진행 중,진행중,테스트`). 나머지는 「시작 전 백로그 N건」 한 줄 |
| `SCHEDULE_WORK_GITHUB_OWNERS` | ⭕ | 캘린더에서 업무로 분류할 GitHub 저장소 owner(쉼표 구분). 미설정 시 GitHub 일정은 개인으로 표시 |
| `AUTOPILOT_PORTFOLIO_WARMUP_SCHEDULE` · `_TIMEZONE` | ⭕ | 워밍업 발화 시각 override(기본 `*/5 8-23 * * *`, Asia/Seoul). 24시간으로 넓히면 Render 무료 플랜 월 시간 한도를 넘는다 |
| `PORTFOLIO_AUTOMATION_TOKEN` | ⭕ | 포트폴리오 사이트 발행용 자동화 토큰(사이트 쪽 `AUTOMATION_TOKEN` 과 같은 값). 비우면 발행 슬롯이 꺼진다 |
| `PORTFOLIO_ANONYMIZED_OWNERS` | ⭕ | 공개 포트폴리오에 저장소 이름을 남기지 않을 GitHub owner 목록(쉼표 구분). 해당 성과는 slug 가 `company-<해시>-pr-<번호>` 가 되고 PR 링크를 싣지 않는다. 비우면 익명화하지 않는다 |
| `AUTOPILOT_PORTFOLIO_PUBLISH_SCHEDULE` · `_TIMEZONE` | ⭕ | 발행 발화 시각 override(기본 `0 23 * * *`, Asia/Seoul) |
| `EPISODIC_EMBED_MODEL` / `_DIM` | ❌ | 임베딩 모델·차원 (기본 384dim) |
| `ART_JOB_FEED_TARGET` · `ART_JOB_FEED_MENTION_USER_ID` | ❌ | 게임잡 원화(2D 캐릭터 원화·컨셉) 공고를 게시할 채널과 머리 메시지 멘션 대상. 채널이 비면 기능 꺼짐. 공고마다 게임 이미지(구글 플레이 → 회사 사진 → 없으면 구글 이미지 검색 링크). 공고 버튼은 멘션 대상과 운영자(`AUTOPILOT_OWNER_SLACK_USER_ID`)가 누를 수 있고, 「관심 있음」을 누른 공고는 마감 전날 09:00·13:00 KST 에 누른 사람에게 DM 으로 알린다 |
| `KAKAO_REST_API_KEY` | ❌ | 원화 공고 피드에서 플레이스토어에 없는(미출시) 게임의 참고 이미지를 카카오 이미지 검색으로 찾는다. 게임 매체 기사 이미지만 채택하고 출처를 표시. 비우면 건너뜀 |
| `ART_JOB_FEED_CRON` · `_TIMEZONE` | ❌ | 게시 시각 override(기본 `0 9,18 * * *`, Asia/Seoul) |
| `JOB_FEED_ENABLED` | ❌ | 백엔드 채용공고 자동 수집(점핏·랠릿·원티드) 마스터 스위치. `true` 가 아니면 수집·채점·알림 자체가 skip |
| `JOB_FEED_YEARS` · `JOB_FEED_LOCATIONS` | ❌ | 연차(0~50)·지역(쉼표 구분) 매칭 축. 미설정 시 각 축을 중립으로 채점 |
| `JOB_FEED_MATCH_THRESHOLD` | ❌ | 알림·상세수집 최소 매칭 점수(0~100, 기본 80) |
| `JOB_FEED_GAP_ANALYSIS_TOP_N` | ❌ | 상위 매칭 몇 건을 커리어 갭 분석 후보로 넘길지(0~2, 기본 1). 실행 시간 예산 때문에 한 회차에 사실상 1건만 처리된다 |
| `JOB_FEED_DETAIL_LIMIT` | ❌ | 실행당 상세 페이지를 가져올 최대 건수(1~100, 기본 20) |
| `JOB_FEED_AVOID_SKILLS` | ❌ | 기피 기술(쉼표 구분). 사전에서 빼지 않고 저장은 그대로 두되, 하나라도 요구하는 공고를 알림 후보에서만 뺀다(설정을 바꾸면 다시 보인다) |
| `STUDY_DIAGRAM_WIDTH_PX` · `STUDY_DIAGRAM_MIN_FONT_PX` · `STUDY_DIAGRAM_MAX_HEIGHT_PX` | ❌ | 오늘의 공부 그림(`STUDY_DIAGRAM_ENABLED`)의 캔버스 폭 · 최소 글자 높이 · 세로 상한(px) |
| `STUDY_APPLY_ISSUE_REPO` | ❌ | 오늘의 공부 적용 판정(매일 08:05)이 APPLY 일 때 승인 카드 → issue 를 만들 레포(`owner/repo`). 미설정이면 판정만 저장한다 |

#### 사주 운세 받는 사람 형식

- 한 사람은 `U123|이름|丙寅 辛卯 壬戌 庚子|07:30|05-17` 꼴이고, 여러 사람은 `;` 로 잇는다.
- 기둥(丙寅 …)은 `pnpm saju:pillars --date 1990-05-17 --time 14:30 [--lunar] --slack U123 --name 이름` 으로 생년월일시에서 뽑는다. 인자 없이 실행하면 옵션 안내가 나온다. 태어난 시각을 모르면 기둥은 3개다.
- 끝의 발송 시각(KST)을 생략하면 `SAJU_FORTUNE_CRON` 을 쓰고, 그것도 없으면 `0 8 * * *` 이다.
- 맨 끝 양력 생일 칸은 선택이다. 채우면 생일·설날·새해·8절기에는 특집이 가고, 월요일에는 주간 운세가 일일 운세 뒤 한 통으로 더 간다. 스크립트에 `--birthday` 를 주면 채워 준다.
- 실패 알림은 `CRON_FAILURE_ALERT_OWNER_SLACK_USER_ID` 로 간다.

**기본 OFF 인 기능 스위치** — `'true'` 로 켠다. `STOCK_MONITOR_ENABLED`(보유 종목 모니터링) · `PAPER_TRADING_ENABLED`(모의투자 평가) · `SCREENER_ENABLED`(KRX 유니버스·시세 수집) · `SUBCONSCIOUS_ENABLED`(proactive engine) · `PR_REVIEW_LOOP_ENABLED`(PR 리뷰 스윕) · `AUTOPILOT_PREFERENCE_LEARNING_ENABLED`(주간 선호 학습) · `PREFERENCE_PROFILE_INJECTION_ENABLED`(학습 프로필 주입) · `JOB_FEED_ENABLED`(채용공고 자동 수집) · `STUDY_DIAGRAM_ENABLED`(오늘의 공부 그림 첨부).

모의투자 추천 성적은 기본적으로 금요일 20:10 KST에 실행한다. `AUTOPILOT_PAPER_SCORE_SCHEDULE`·`AUTOPILOT_PAPER_SCORE_TIMEZONE`으로 별도 override할 수 있다.

스크리닝 주간 성적 카드(회차에 실린 종목을 "산 것 / 안 산 것" 으로 갈라 보여준다)는 금요일 20:20 KST에 그 뒤를 잇는다. `AUTOPILOT_SCREENING_SCORECARD_SCHEDULE`·`AUTOPILOT_SCREENING_SCORECARD_TIMEZONE`으로 override하고, `PAPER_TRADING_ENABLED` 게이트를 함께 쓴다 — 대조군 판정이 모의투자 주문 원장에 의존해서다. 수동 확인은 `pnpm exec ts-node scripts/screener.ts scorecard`.

**기본 ON 이라 끌 때만 만지는 것** — `'false'` 로 끈다. `HUMANIZE_REPORTS_ENABLED`(보고서 자동 윤문) · `BRIEFING_WAITING_SECTION_ENABLED`(아침 브리핑 PR 분류 섹션) · `EVENING_RETRO_PUBLISH_ENABLED`(저녁 회고 발행 후보) · `BLOG_GITHUB_PUBLISH_ENABLED`(저녁 Notion 초안 GitHub 발행 승인 카드) · `STUDY_DEEPDIVE_ENABLED`(오늘의 공부 → 블로그 초안 딥다이브 확장) · `AUTOPILOT_KNOWLEDGE_LINT_L4_ENABLED`(모순 판정).

**Model provider** — 라우팅·폴백 규칙은 위 [기반](#기반--model-router--agentrun--preview-gate) 설명과 같다. Claude 폴백은 `CLAUDE_CODE_OAUTH_TOKEN` 이 있으면 그 토큰으로, 없으면 macOS Keychain 으로 인증한다. 출력 스키마를 강제하는 요청이 폴백하지 않는 이유는 claude CLI 에 `--output-schema` 에 해당하는 인자가 없어 형태 보장이 사라지기 때문이다.

---

## Slack 봇 최초 설정

1. [api.slack.com/apps](https://api.slack.com/apps) 에서 앱 생성 → **Socket Mode** 활성화 → App-Level Token(`connections:write`) = `SLACK_APP_TOKEN`
2. **OAuth & Permissions** → Bot Token Scopes 에 `commands` `chat:write` `app_mentions:read` `im:history` `files:write` `files:read` `reactions:read` `channels:history` `groups:history` → install → Bot Token = `SLACK_BOT_TOKEN`
   - `files:write` · `files:read` — 장마감 리포트 차트 이미지 업로드. `files:write` 가 없으면 그림만 빠지고, `files:read` 가 없으면 그림이 메인 대신 스레드로 간다. 둘 다 에러 없이 경고 로그만 남는다.
   - `channels:history` · `groups:history` — 채널 알림 스레드의 부모 메시지와 채널 메시지에 단 반응의 원문 조회. DM 은 `im:history` 로 충분하다.
   - `reactions:read` — 이모지 반응(👍/👎 선호 신호, ✋ 수집함, 📌 할 일) 수신. 5번의 `reaction_added` 구독도 함께 있어야 한다.
   - 이미 설치한 앱에 스코프를 더했으면 **Reinstall to Workspace** 로 재설치해야 토큰에 반영된다(설정 화면에 추가만 해도 기존 토큰은 그대로다).
3. **Basic Information** → Signing Secret = `SLACK_SIGNING_SECRET`
4. **Slash Commands** 에 위 [슬래시 커맨드](#슬래시-커맨드) 표의 명령 전부 등록 (또는 **App Manifest** 의 `slash_commands` 배열로 일괄 선언 후 Reinstall)
5. **Event Subscriptions** → `app_mention` + `message.im` + `reaction_added` 구독 → Reinstall
   - 피클·듀엣 접수 표시(채널의 `피클:`·`@듀엣` 요청에 📥)를 쓰려면 `message.groups`(비공개 채널)·`message.channels`(공개 채널)도 구독하고 `reactions:write` scope 를 둔다. 이대리를 그 채널에 초대해야 이벤트가 온다.
6. `.env` 채운 뒤 `pnpm dev` → `이대리 Slack 봇이 Socket Mode 로 기동되었습니다.` 로그 확인

> Socket Mode 라 Request URL 은 불필요(UI 가 요구하면 더미 값). 채널 멘션만/DM만 필요하면 해당 이벤트만 켜도 된다.

---

## 봇-라운지 토론·협업

`BOT_LOUNGE_CHANNEL_ID`, `BOT_LOUNGE_PICKLE_ANSWER_THREAD_TS`, `BOT_LOUNGE_PICKLE_APP_BOT_ID`, `PICKLE_BOT_USER_ID`, `DOT_BOT_USER_ID`를 모두 설정하고 이대리·피클·dot을 토론 채널에 초대한다. `BOT_LOUNGE_DUET_ENABLED=true`이고 `DUET_BOT_USER_ID`가 설정돼 있으면 듀엣도 참가하므로 Duet 앱을 채널에 초대한다. 토론 채널에 「📝 피클 답안지」 메시지를 하나 올려 고정하고, 그 메시지의 ts 를 `BOT_LOUNGE_PICKLE_ANSWER_THREAD_TS` 로 둔다. Slack 앱에 `app_mention`과 공개 채널의 `message.channels` 이벤트를 구독하고, 비공개 채널이면 `message.groups`도 구독한다. 피클 이름·아이콘으로 답을 옮겨 게시하려면 `chat:write.customize` scope가 필요하다.

라운지에서 `@이대리 토론: <주제>`를 보내면 세 막으로 진행한다. 먼저 모든 참가자가 같은 주제에 대한 첫 입장과 근거를 동시에 낸다. 이대리가 공통점과 갈리는 쟁점을 정리해 스레드에 올린 뒤, 피클 → dot → 듀엣(설정된 경우) 순서로 각자 한 번씩 상대 근거를 반박하거나 보강한다. 주장마다 자료·경험·수치 등 근거를 붙이고, 근거가 없으면 `추정`이라고 밝힌다. 피클은 사용자 계정으로 글을 쓰므로 토론 스레드가 아니라 답안지 스레드에 `[피클][토론ID#단계]` 형식으로 답하고, 이대리가 그 답을 토론 스레드에 "Pickle" 이름으로 옮겨 싣는다. 답안지 스레드의 글은 `bot_id`가 `BOT_LOUNGE_PICKLE_APP_BOT_ID`와 같은 것(피클 앱이 쓴 글)만 받는다. dot은 약 10분 주기로 라운지를 확인해 토론 스레드에 `[토론 토론ID#단계]` 형식으로 답한다. 듀엣은 토론 스레드에 `[듀엣] [토론 토론ID#단계] …`로 답하고, 재게시된 Duet 앱 계정 글을 이대리가 받는다. 응답 마감은 피클·dot 25분, 듀엣 40분이며 동시 첫 입장 단계의 마감은 가장 긴 참가자 기준이다. 사람이 스레드에 `그만` 또는 `stop`을 쓰면 토론을 마친다. 종료 시 결론·주요 쟁점·사용자 결정 사항을 스레드와 시작자의 DM에 보낸다.

라운지에서 `토론:`이 아닌 내용으로 이대리를 부르면(예: `@이대리 내일 10시 회의 준비해봐`) 협업 요청으로 받는다. `협업:`을 앞에 붙여도 같다. 이대리는 참가자 능력과 최근 24시간 업무 보고(에이전트별 최신 3건)를 참고해 1~4단계 계획을 세운다. 같은 주제로 일하는 참가자는 한 단계에 묶어 같은 할 일을 동시에 보내고, 모두 답하거나 마감이 지나면 결과를 합쳐 다음 단계로 넘긴다. 답의 첫 줄에는 `결과: 성공`·`결과: 미완료`·`결과: 실패` 중 하나를 요구하며, 한 단계가 모두 실패하거나 무응답이면 다음 단계를 부르지 않고 사유와 그때까지 받은 답을 보고한다(마지막 단계만 그러면 앞 단계 결과를 정리해 보고한다). 피클은 답안지 스레드에 `[피클][협업ID#단계]`, dot은 협업 스레드에 `[협업 협업ID#단계]`, 듀엣은 협업 스레드에 `[듀엣] [협업 협업ID#단계] …`로 답한다. 모든 호출에는 주장별 근거 또는 `추정` 표시를 요구한다. 각 호출에 KST 마감 시각이 표시되며 마감이 지나면 답하지 않는다. 결과물·단계별 담당·승인 필요 항목은 스레드와 시작자의 DM에 전달된다. 조회·정리·초안까지만 수행하고 발송·일정 변경·게시 등 외부 행동은 승인 필요 항목으로 남긴다. 같은 스레드에서 다시 시작하려면 채널에 새 메시지를 보내야 한다.

라운지 메시지 발송이 실패하면 간격을 늘려 가며 약 20분 동안 다시 시도하고, 그래도 실패하면 토론·협업을 중단한다. 중단 안내를 포함한 종료 보고는 약 2시간 20분까지 다시 시도하고, 그래도 스레드에 올리지 못하면 시작자에게 DM으로만 보낸다.

각 에이전트는 자기 스케줄대로 일하면서 라운지에 업무 보고를 올린다. 피클은 사용자 계정으로만 쓸 수 있으므로 답안지 스레드에 `[피클][보고] …`로 올리고, 이대리가 채널 본문에 "Pickle" 이름으로 `[피클 보고] …`를 옮겨 싣는다. dot은 채널 본문에 `[dot 보고] …` 새 메시지로 올린다. 듀엣은 답안지 스레드에 `[듀엣] [듀엣 보고] …`로 쓰고, 재게시된 Duet 앱 계정의 `[듀엣 보고] …`를 이대리가 받는다. 이대리는 출처를 확인한 보고만 받아 Redis에 최근 50건(48시간)을 보관하고, 협업 계획을 세울 때 참고 자료로 쓴다. 보고 주기(예: 10:00·17:00)는 각 에이전트 스케줄에서 정한다.

---

## 다른 PC 로 옮기기

이대리 본체와는 별개로, 이 PC 의 AI CLI 환경(플러그인 · MCP · skills · agents · commands · rules · hooks)을 새 PC 에서 재현하는 스크립트다. Claude Code(`~/.claude`) 와 Codex(`~/.codex`) 를 함께 다루고, 설치돼 있지 않은 쪽은 자동으로 건너뛴다.

평소에는 손댈 일이 없다. 이대리가 매일 19시에 스냅샷을 갱신해 비공개 저장소로 올리고(`ai-cli-env-snapshot`), 다른 PC 는 매일 10시에 새 스냅샷을 감지해 Slack 승인 카드를 띄운다(`ai-cli-env-apply`, ✅ 를 눌러야 적용). `AI_CLI_ENV_SYNC_REPO` 를 설정해야 두 태스크가 켜진다.

아래는 이대리 본체가 아직 없는 새 PC 처럼, 손으로 돌려야 할 때의 경로다.

```bash
node scripts/export-ai-cli-env.cjs ./ai-cli-env-export   # 기존 PC 에서 내보내기
# ai-cli-env-export 디렉터리를 새 PC 로 옮긴 뒤 (스냅샷 저장소를 clone 해도 된다)
./ai-cli-env-export/apply.sh --dry-run   # 무엇이 바뀌는지 먼저 확인
./ai-cli-env-export/apply.sh             # 적용
```

`apply.sh` 와 `tools/` 는 export 가 스냅샷 안에 함께 넣는 복원 도구다. 새 PC 가 이 저장소까지 clone 하지 않아도 스냅샷 하나로 복원을 시작할 수 있다. 직접 부를 때는 `node scripts/bootstrap-ai-cli-env.cjs <경로> --all` 과 같다.

| 도구 | 옮기는 것 | 복원 방법 |
|---|---|---|
| Claude Code | 마켓플레이스 · 활성 플러그인 · MCP · `skills` `agents` `commands` `hooks` | `claude plugin marketplace add` → `plugin install` → `mcp add-json` |
| Codex | 마켓플레이스 · 플러그인 · MCP · `agents` `skills` `rules` `AGENTS.md` | `codex plugin marketplace add` → `plugin add` → `mcp add` |

**안 옮기는 것** — 비밀값(MCP 의 `env`·`headers` 는 키 이름과 무관하게 전부 플레이스홀더로 빠진다), 인증 파일과 대화 기록(`~/.codex/auth.json`, `sessions/`, `memories/`, `~/.claude/projects/`), 이 PC 에서만 유효한 것(로컬 경로 마켓플레이스, 데스크톱 앱이 주입한 MCP). 그래서 Codex 홈이 3GB 를 넘어도 실제로 옮기는 자산은 수 MB 다. 무엇을 뺐는지는 실행할 때 목록으로 보여준다.

**새 PC 에서 할 일** — 빠진 환경 변수를 export 하고 대화형 인증(Notion OAuth, `codex login` 등)을 마친다. 필요한 목록은 산출물의 `SECRETS-TODO.md` 에 있다. 없는 채로 두면 그 MCP 만 건너뛰고 알린다. 자동화해도 이 칸은 남는다 — 브라우저 로그인은 파일로 옮길 수 있는 형태의 값이 아니다.

**VS Code 설정은 여기서 다루지 않는다.** VS Code 자체의 Settings Sync(설정 → Backup and Sync Settings)가 설정 · 키바인딩 · 스니펫 · 확장을 GitHub 계정으로 동기화한다. 확장 설치에는 `code` CLI 가 필요한데 이 PC 에는 깔려 있지 않아, 스크립트로 흉내 내면 설정만 옮기고 확장은 빠지는 반쪽이 된다.

**hooks 는 매 세션 실행되는 코드라 따로 취급한다.** 기본값은 건너뛰기이고, `--with-hooks`·`--replace-hooks`·`--replace-global-docs` 를 붙일 때만 적용한다(hooks 는 통째로 교체되는 값이라 기존 훅이 즉시 꺼진다). 내 PC 를 그대로 옮기는 게 목적이면 셋을 한 번에 켜는 `--all` 을 쓴다 — `apply.sh` 와 이대리의 자동 적용이 쓰는 값이며, 덮이는 파일은 타임스탬프를 붙여 백업된다. 남의 PC·공용 머신에는 켜지 말 것. `permissions`·`defaultMode` 는 어느 경우에도 옮기지 않는다. 심볼릭 링크는 실체로 풀어서 복사하고(링크 그대로 옮기면 새 PC 에서 전부 끊어진다), 명령 안의 옛 홈 경로는 새 PC 홈으로 치환한다.

---

## 인스타 토큰 재동의

인스타 토큰 재동의 경고가 오면 Meta 그래프 API 탐색기에서 새 사용자 토큰을 받고 장기 사용자 토큰으로 교환한다. 해당 장기 토큰으로 페이지 토큰을 다시 발급받아 `.env` 의 `META_PAGE_TOKEN` 을 교체하고 앱을 재시작한다. `instagram_content_publish`·`instagram_manage_insights`(인사이트 수집) 권한과 `data_access_expires_at` 을 확인한다. 토큰은 로그나 채팅에 붙이지 않는다.

---

## 명령어

```bash
pnpm dev | dev:server | start | start:prod     # 백엔드+콘솔 앱 | 백엔드 watch | 실행 | 프로덕션
pnpm db:up | db:down | db:push | db:studio     # 로컬 DB/Redis · 스키마 반영 · Studio
pnpm build | test | test:e2e | lint:check | format:check
pnpm docs:sync | docs:check | check:env        # 자동 생성 문서 갱신 · 검사 · .env 동기 확인
pnpm check:invariants                          # 프로젝트 불변식 (TypeORM 금지 · 자율 플래그 등록 등)
pnpm backtest --strategy LONG_TERM --from 2026-01-02 --to 2026-08-14
                                               # 과거 구간 재생으로 매매 규칙 성적 측정 (DB 읽기 전용)
pnpm param-search --from 2021-10-01 --to 2026-08-31 --take-profit 5,10,15 --stop-loss -3,-5,-7
                                               # 파라미터 후보를 창마다 재생해 walk-forward 로 비교 (보고만)
pnpm kev:start | kev:status | kev:stop         # 로컬 Kev(Jev 호환 결정 모델) 서버 — subconscious shadow 비교용
pnpm subconscious:calibrate                    # shadow 원장 × 사람 판정으로 게이트 문턱 보정표 출력 (DB 읽기 전용)
pnpm mutate src/<경로>/<파일>.ts               # 파일 하나 변이 검사 — 테스트가 허술한 곳 찾기 (수동, 약 3~4분)
```

> **DB 변경**: `prisma/schema.prisma` 수정 → `pnpm db:push`(synchronize, Prisma Client 자동 재생성) → 앱 재시작.

> **DB 테스트**: 실제 DB 가 필요한 spec 은 `WORK_CONTEXT_TEST_DATABASE_URL` 이 없으면 로컬에서 건너뛴다(CI 에서는 실패한다). 돌리려면 이대리가 쓰는 DB(5434)와 분리된 시험용 DB 를 띄운다. 호스트는 `127.0.0.1`, DB 이름은 `work_context_test` 만 허용한다.
>
> ```bash
> docker run -d --rm --name idaeri-test-db -p 127.0.0.1:55440:5432 \
>   -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=work_context_test pgvector/pgvector:pg16
> export TEST_DB=postgresql://test:test@127.0.0.1:55440/work_context_test
> # DB 가 뜨는 데 몇 초 걸린다. 접속 오류가 나면 잠시 뒤 다시 실행한다.
> echo 'CREATE EXTENSION IF NOT EXISTS vector;' | DATABASE_URL=$TEST_DB pnpm exec prisma db execute --stdin --schema prisma/schema.prisma
> DATABASE_URL=$TEST_DB pnpm exec prisma db push --skip-generate
> WORK_CONTEXT_TEST_DATABASE_URL=$TEST_DB pnpm test
> docker rm -f idaeri-test-db
> ```

> **변이 검사**: 고친 파일 하나에 수동으로 돌려, 테스트가 못 잡는 코드 변형을 찾는다(CI 미포함). 결과는 `reports/mutation/mutation.html`. 한 번에 하나만 돌린다.

> **백테스트**: 과거 주가를 재생해 규칙의 성적을 계산한다. LLM 없이 결정론으로 돌고 DB 에 쓰지 않는다. 거래정지는 반영하지 않는다. 슬리피지는 기본 0 이고 `--slippage <%>` 로 체결가를 불리하게 밀어 "얼마부터 결론이 무너지나" 를 잴 수 있다(운영 재현이 아니라 민감도 측정). 또 수집 시작 전에 상장폐지된 종목은 표본에 없어 생존 편향이 남는다(성적이 실제보다 좋게 나올 수 있다). 구간이 길면 `NODE_OPTIONS=--max-old-space-size=4096` 을 앞에 붙인다.

> **파라미터 탐색**: 쉼표로 준 후보 조합을 6개월 창마다 재생해 walk-forward 로 비교한다. 값을 주지 않은 축은 현행값으로 고정되고, 활성 파라미터는 바꾸지 않는다(보고만). `NODE_OPTIONS=--max-old-space-size=6144` 을 앞에 붙인다.
