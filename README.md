<div align="center">

# 이대리 · personal_agents

**혼자 일하는 개발자 곁에서 회사 동료 여럿의 몫을 대신 해 주는 Slack 봇**

[![CI](https://img.shields.io/github/actions/workflow/status/JSL107/personal_agents/ci.yml?branch=main&style=flat-square&logo=githubactions&logoColor=white&label=CI)](https://github.com/JSL107/personal_agents/actions)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?style=flat-square&logo=nestjs&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-6-2D3748?style=flat-square&logo=prisma&logoColor=white)
![Slack Bolt](https://img.shields.io/badge/Slack%20Bolt-4-4A154B?style=flat-square&logo=slack&logoColor=white)

</div>

## 이대리는 무엇인가

회사에서는 계획을 같이 세워 주는 PM, 코드를 봐 주는 리뷰어, 방향을 점검하는 PO 가 있다. 혼자 일하면 이 역할을 전부 스스로 해야 하고, 대개는 빠뜨린다.

이대리는 그 빈자리를 메우는 봇이다. Slack 에서 동료에게 말 걸듯 `@이대리 오늘 계획 짜줘` 라고 하거나, 정해진 시각에 알아서 일을 해 둔다. GitHub · Notion · 증권 시세를 읽어 오고, 언어 모델(ChatGPT·Claude)이 각 역할을 맡아 결과를 Slack 으로 보낸다.

## 하루는 이렇게 흘러간다

기능을 켜 두면 시키지 않아도 평일 하루가 대략 이렇게 돈다.

| 시각 | 일어나는 일 |
|---|---|
| 07:00 | 백엔드 채용공고를 모아 내 이력과 맞는 공고를 고른다 |
| 08:30 | **아침 한 통** — 오늘 할 일, 승인 기다리는 것, PM 이 짠 오늘 계획, 투자 현황을 한 메시지로 받는다 |
| 13:00 | 오전 동안 계획이 틀어졌으면 PO 가 짚어 준다. 조용한 날은 보내지 않는다 |
| 3분마다 | 새로 올라온 PR 을 리뷰 봇이 읽고 인라인 코멘트를 단다 |
| 19:30 | 모의투자 계좌가 다음 거래일에 살 종목을 고른다 |
| 19:40 | **저녁 마감 한 통** — 오늘 머지한 것, 회고 핵심, 블로그·경력 기록 승인 카드 |

전체 시간표와 끄고 켜는 법은 [운영 문서 — 자동 실행 시간표](./OPERATIONS.md#자동-실행-시간표)에 있다.

## 할 수 있는 일

**업무 비서** — 회사의 역할을 한 사람씩 맡는다.

- PM `/today` 는 GitHub 과 Notion 의 할 일을 모아 오늘 계획을 짠다
- Work Reviewer `/worklog` 는 하루 한 일을 정리하고, PO 평가 `/po-eval` 는 그 하루를 평가한다
- PO Shadow `/po-shadow` 는 지금 하는 일이 목표에 맞는지 따지고, CEO `/ceo-review` 는 한 주를 총평한다

**스스로 배우는 코드 리뷰** — PR 에 인라인 코멘트로 지적을 단다. 내가 👎 를 누르고 반박 답글을 달면, 그 이유를 규약으로 바꿔 다음 리뷰부터 같은 지적을 하지 않는다.

**커리어** — 머지한 PR 을 모아 역량 프로필과 이력서·포트폴리오를 만들고, 채용공고와 내 이력의 차이를 분석한다. 지원 현황 추적과 휴가 계산 `/휴가` 도 한다.

**투자 연습** — 한국거래소(KRX) 전 종목을 훑어 후보를 추리고, 가상 계좌로 사고팔아 추천 규칙이 실제로 돈을 벌었을지 채점한다. 실제 주문은 나가지 않는다.

**그 밖에** — Notion 초안의 블로그 발행, 유튜브 영상 요약, Slack 없이 전체를 보는 macOS 콘솔 앱 등이 있다. 전체 목록은 [에이전트 카탈로그](./docs/agent-catalog.md)에 있다.

## 믿고 맡길 수 있게 만든 장치

- **바깥에 쓰는 일은 반드시 승인을 받는다.** PR 생성, Notion 기록, 블로그 발행처럼 외부에 흔적을 남기는 일은 Slack 에 ✅/❌ 카드가 먼저 오고, ✅ 를 눌러야 실행된다.
- **모든 실행이 기록된다.** 무엇을 근거로 어떤 답을 냈는지 DB 에 남는다. 실패한 실행은 번호로 다시 돌릴 수 있다.
- **언어 모델을 격리해서 부른다.** 모델은 API 가 아니라 구독형 CLI(`codex`, `claude`)를 자식 프로세스로 띄워 쓴다. 임시 폴더와 최소한의 환경변수만 넘겨 비밀값이 새지 않게 한다.

## 어떻게 생겼나

```mermaid
flowchart TD
    subgraph IN["일이 들어오는 곳"]
        direction LR
        S["슬래시 커맨드"]
        M["@이대리 멘션·DM"]
        W["GitHub Webhook"]
        C["정해진 시각 (cron)"]
    end

    R["Router<br/>무슨 요청인지 분류"]
    MR["Model Router<br/>codex · claude CLI"]
    WK["워커<br/>PM · 리뷰어 · PO · CEO<br/>이직 메이트 · 블로그 …"]
    IV["투자 라인<br/>스크리닝 · 모의투자 · 백테스트"]
    PG{"Preview Gate<br/>✅ / ❌ 승인"}
    EXT["Slack · Notion · GitHub"]
    AR[("실행 기록<br/>PostgreSQL")]

    S --> R
    M --> R
    R --> MR --> WK
    W --> WK
    C --> WK
    C --> IV
    IV --> AR
    WK --> PG --> EXT
    WK --> AR
```

처음 보면 헷갈리는 말을 풀어 둔다.

| 용어 | 뜻 |
|---|---|
| 워커 | PM·리뷰어처럼 한 가지 역할을 맡은 에이전트. 요청 하나를 워커 하나가 처리한다 |
| Router | 자연어 요청을 읽고 어느 워커에게 넘길지 고르는 분류기. 직전 대화 5턴을 기억해 "그거 다시 해줘" 도 알아듣는다 |
| Preview Gate | 외부에 쓰기 전에 승인 카드를 띄우고 ✅ 를 기다리는 관문 |
| AgentRun | 실행 한 번의 기록. 입력, 사용한 근거, 결과, 실패 사유가 남는다 |
| Autopilot | 정해진 시각에 워커를 깨우는 자동 실행 엔진 |
| Hermes | 이대리 밖에서 도는 별도 자동화 에이전트. 블로그 초안이나 릴스 영상을 만들어 두면 이대리가 받아 승인·게시한다 |

NestJS 11 · Prisma 6 · PostgreSQL · Redis(BullMQ) · Slack Bolt 4 로 만들었다. 도메인마다 `domain` → `application` → `infrastructure` → `interface` 의 같은 계층을 쓴다. 코드 규칙은 [CODE_RULES.md](./CODE_RULES.md)에 있다.

## 빠른 시작

필요한 것: Node 22.13+, pnpm 9+, Docker, 로그인된 `codex` CLI.

```bash
pnpm install          # 의존성 설치 + Prisma Client 생성
cp .env.example .env  # 환경변수 파일 만들기 (부팅 전 필수)
pnpm db:up            # PostgreSQL(5434) · Redis(6381) 컨테이너 띄우기
pnpm db:push          # DB 스키마 반영
pnpm dev              # 백엔드(3099) + macOS 콘솔 앱 함께 실행
```

처음 띄울 때 `.env` 에서 채울 것은 많지 않다.

| 키 | 없으면 |
|---|---|
| `DATABASE_URL` · `REDIS_HOST` · `REDIS_PORT` | 부팅이 안 된다 |
| `SLACK_BOT_TOKEN` · `SLACK_APP_TOKEN` · `SLACK_SIGNING_SECRET` | Slack 봇이 꺼진다. 셋 다 있어야 켜진다 |
| `GITHUB_TOKEN` · `NOTION_TOKEN` | 해당 연동만 건너뛴다 |
| `AUTOPILOT_OWNER_SLACK_USER_ID` | 자동 실행이 전부 꺼진다 |

나머지 환경변수, Slack 앱 만드는 법, 명령어 전체는 [운영 문서](./OPERATIONS.md)에 있다.

코드를 고쳤다면 `pnpm verify` 하나로 CI 와 같은 검사(lint · test · build · DI 배선 · 문서 동기 등)를 같은 순서로 돌린다.

## 앞으로 만들 것

**투자 라인 — 모의투자 → 실거래 → 추천 서비스.** 지금은 1단계, 모의투자를 실전에 가깝게 만드는 중이다. 1단계의 목표는 모의 성적을 올리는 것이 아니라 모의와 실전의 격차를 줄이는 것이다.

- 진행 중: 청산 기준값을 백테스트로 뽑기, 상장폐지 이력 확보(생존 편향 제거), 추천 규칙을 스스로 고치는 루프
- 아직 시작 전: 증권사 모의계좌로 옮기기, 3단계(추천 서비스)의 법적 요건 확인
- 정해진 제약: 토스증권은 주문 API 를 공개하지 않아 실거래에는 다른 증권사가 필요하다. 추천 서비스는 코드보다 유사투자자문업 같은 법적 요건이 먼저다

자세한 것은 [투자 라인 목표 원장](./tasks/goals-invest-line.md)에 있다.

**코드 리뷰 학습 루프.** 기각 학습을 회사 레포에도 연 효과를 판정하는 일과, 결론 없이 닫힌 PR 의 지적을 채택률 계산에 되살리는 일이 남았다. 자세한 것은 [PR 리뷰 루프 목표 원장](./tasks/goals-pr-review-loop.md)에 있다.

## 더 읽을 문서

| 문서 | 내용 |
|---|---|
| [OPERATIONS.md](./OPERATIONS.md) | 운영 상세 — 기능별 동작, 시간표, 환경변수, Slack 설정, 콘솔 앱, 명령어 |
| [DESIGN-CASES.md](./DESIGN-CASES.md) | 리뷰 재검토·승인 반영에서 다룬 설계 문제와 테스트 범위 |
| [AGENTS.md](./AGENTS.md) · [CODE_RULES.md](./CODE_RULES.md) | 이 레포를 고치는 사람과 코딩 에이전트가 지킬 규칙 |
| [에이전트 카탈로그](./docs/agent-catalog.md) · [환경변수 카탈로그](./docs/env-catalog.md) | 코드에서 자동 생성한 전체 목록 |
| [docs/superpowers/plans/](./docs/superpowers/plans/) | 날짜별 작업 계획과 기록 |
