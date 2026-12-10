# Threat model: 이대리 (personal_agents)
<!-- threat-model-format: 1 -->

## System
Slack 기반 개인 업무 자동화 봇. NestJS 앱 하나가 owner 의 맥 한 대에서 돈다 (`PORT=3002`, 운영 인스턴스는 다른 포트를 쓸 수 있다).
Slack 은 Socket Mode 라 인바운드 HTTP 가 필요 없고, HTTP 표면은 웹훅·콘솔·크롤러뿐이다.
LLM 은 `codex`·`claude` CLI 를 자식 프로세스로 실행해 부른다 (API SDK 없음). 되돌리기 어려운 외부 쓰기는 Preview Gate 승인을 거치고, 승인 없이 나가는 쓰기는 G3 에 적는다.
PostgreSQL·Redis 는 같은 맥의 docker 컨테이너다. 단일 사용자 시스템이다 (owner 한 명).
배포하지 않는 것: `**/*.spec.ts`, `test/`, `scripts/`(개발·운영 보조 도구), `docs/`, `clients/idaeri-console/`(별도 macOS 앱, 이 서버의 클라이언트).

## Principals
- P1 GitHub PR·이슈 작성자: 리뷰 대상 레포에 PR 을 여는 누구나. 공개 레포에서는 외부인도 해당한다 (fork PR).
  Controls: PR 제목·본문·diff·파일 경로, 이슈 본문, 커밋 메시지, 리뷰 코멘트. Trusted for: nothing.
- P2 웹 콘텐츠 제공자: 크롤러·아침신문·채용 피드·영상 요약이 읽는 외부 페이지·RSS·API 응답의 작성자.
  Controls: 페이지 HTML·텍스트·링크. Trusted for: nothing.
- P3 같은 네트워크의 호스트: owner 맥과 같은 공유기·Tailscale 망에 있는 기기. Controls: 앱 포트로 보내는 HTTP 요청 전부 (`app.listen` 은 모든 인터페이스에 바인딩된다).
  Trusted for: nothing. 단 `CONSOLE_REMOTE_TOKEN` 을 가진 기기는 콘솔 read 만 허용.
- P4 owner 브라우저에서 열린 임의 웹사이트: 같은 맥에서 돌지만 owner 의 의도가 아니다 (CSRF, DNS rebinding).
  Controls: owner 브라우저가 localhost 로 보내는 요청. Trusted for: nothing.
- P5 Slack 워크스페이스 멤버: 슬래시 커맨드·`@이대리` 멘션·버튼 클릭을 보낼 수 있는 사람.
  Controls: 명령 인자, 멘션 본문, 버튼 action payload. Trusted for: 자기 요청의 실행. 워크스페이스 멤버는 owner 뿐이다.
- P6 웹훅 발신자 (GitHub, 이대리 자체 트리거): 공유 비밀을 아는 쪽. Controls: 웹훅 본문. Trusted for: 서명이 맞을 때 큐 적재.
- P7 LLM 출력: codex·claude 가 돌려주는 텍스트. P1·P2 의 입력에 조종될 수 있으므로 신뢰 경계 밖으로 취급한다.
  Trusted for: 제안. 부작용으로 이어질 때는 코드가 다시 검증해야 한다.
- P8 owner (로컬 셸·`.env`·같은 맥의 비브라우저 프로세스): Trusted for everything.

## Assets
- A1 자격증명: `.env` 의 Slack·GitHub·Notion·Instagram 토큰, `CLAUDE_CODE_OAUTH_TOKEN`, `CODEX_HOME` 인증, 웹훅 비밀. 유출되면 owner 계정으로 외부 서비스를 조작할 수 있다.
- A2 owner 파일 시스템: LLM 자식 프로세스가 읽을 수 있는 디스크 (홈 디렉터리, 다른 레포의 소스, 키 파일).
- A3 원장 DB: `agent_run`·`model_call`·리뷰 결과·업무 기록·투자 기록. 사생활과 업무 기밀이 담긴다.
- A4 외부 쓰기 권한: owner 명의의 GitHub 코멘트·이슈·파일 변경, Notion 페이지, Instagram 게시, Slack 메시지.
- A5 콘솔 스트림: 세션 cwd·pid, 워커 산출물 전문.
- A6 LLM 구독 쿼터: 남용되면 owner 의 업무 자동화가 멈춘다.

## Wanted
- W1 P1 의 PR 내용(diff·본문·파일명)이 LLM 을 조종해 owner 명의로 GitHub·Slack·Notion 에 의도하지 않은 쓰기를 하게 만드는 경로. 특히 Preview Gate 를 거치지 않는 쓰기. Where: S3, S5, S6. Why: 공개 레포라 P1 이 가장 쉽게 닿는 공격자다.
- W3 비밀 파일 원문이나 PII 가 LLM 프롬프트·원장·로그·Slack·PR 코멘트에 남는 경로. Where: S3, S4, S7. Why: 과거에 실제로 고친 결함 계열이다 (#946).
- W2 LLM 자식 프로세스가 workDir 밖의 파일(A1·A2)을 읽거나, 자식 env·argv 로 비밀이 넘어가는 경로. Where: S4. Why: 레포 불변식 1순위.
- W4 P3·P4 가 인증 없이 콘솔 write, 크롤러, 일정 API 를 부르거나 콘솔 read 데이터를 읽는 경로. Where: S2.
- W6 Preview Gate 승인을 다른 사람이 하거나, 승인한 내용과 실제 적용 내용이 달라지는 경로. Where: S5.
- W5 서명 없이, 또는 서명을 재사용해 웹훅이 큐 작업을 일으키는 경로. Where: S1.

## Not wanted
- N1 `scripts/` 아래 개발·운영 보조 스크립트의 결함. Reason: 배포하지 않고 owner(P8)만 실행한다. Source: owner 결정 (2026-12-10).
- N2 owner 가 `.env` 값을 잘못 넣어야만 생기는 결함. Reason: 신뢰 주체(P8)의 설정 실수다. Source: owner 결정 (2026-12-10).
- N3 loopback 전용 경로에 같은 맥의 비브라우저 프로세스가 거는 서비스 거부. Reason: 그 프로세스는 P8 이다. 브라우저(P4) 경유는 여전히 Wanted(W4)다. Source: owner 결정 (2026-12-10).

## Validation
- V1 지적은 P1~P7 중 누가 어떤 입력을 보내는지, 그 입력이 지나는 파일:심볼 경로, 빠진 통제를 이름으로 밝힌다.
- V2 프롬프트 주입 지적은 주입된 텍스트가 실제 부작용(쓰기·파일 읽기·비밀 노출)까지 닿는 코드 경로를 보여야 한다. 모델이 "그렇게 답할 수 있다" 는 것만으로는 부족하다. Preview Gate 를 거치는 쓰기라면 승인 카드에 무엇이 보이는지까지 밝힌다.
- V3 네트워크 노출 지적은 해당 경로에 걸린 가드(`LoopbackOnlyGuard`·`ConsoleReadGuard`·웹훅 서명)를 확인한 뒤에만 낸다.
- V4 확인 명령: `pnpm test` (단위), `pnpm check:invariants` (레포 불변식 검사), `pnpm verify` (CI 와 같은 게이트 전부).

## Surfaces
### S1 웹훅 수신
- paths: `src/webhook/**`, `src/main.ts`
- reached by: P1 (GitHub 이벤트 본문을 통해), P3, P6
- input: raw body (최대 1mb), `X-Webhook-Signature`·`X-Hub-Signature-256`·`X-GitHub-Event` 헤더, issue·PR payload
- invariants:
  - I1 두 웹훅 경로 모두 본문을 JSON 으로 파싱하기 전에 HMAC-SHA256 서명을 상수 시간 비교로 검증한다. Enforced: `src/webhook/interface/webhook.controller.ts` `verifySignature`.
  - I2 비밀이 설정되지 않았으면 모든 요청을 거부한다 (fail-closed). Enforced: `src/webhook/interface/webhook.controller.ts` `verifySignature`.
  - I3 서명 계산은 express 가 파싱하기 전의 raw text 로 한다. Enforced: `src/main.ts` `express.text` 마운트.
  - I4 큐 작업은 jobId 로 중복을 제거한다. 단 완료·실패 작업은 큐별 최근 50개만 남으므로(`removeOnComplete`·`removeOnFail: 50`), 그보다 오래된 이벤트가 재전달되면 다시 실행된다. Enforced: `src/webhook/interface/webhook.controller.ts`.
- sinks: impact-report·code-reviewer·pr-careerlog 큐 적재 → LLM 호출

### S2 로컬 HTTP 콘솔·일정·크롤러
- paths: `src/console/interface/**`, `src/schedule/interface/**`, `src/crawler/interface/**`, `src/common/guard/**`
- reached by: P3, P4, P8
- input: HTTP 요청 전부 (body, path param, Host·Origin·`Sec-Fetch-Site` 헤더)
- invariants:
  - I5 부작용이 있는 경로(콘솔 write, 승인 적용·취소, 재실행, 세션 주입, 크롤 작업, 일정 쓰기)는 `LoopbackOnlyGuard` 를 거친다. 출발지 IP 와 Host 헤더가 모두 loopback 이어야 하고, 원격 요청은 토큰이 있어도 열어 주지 않는다. Enforced: `src/common/guard/loopback-only.guard.ts` `LoopbackOnlyGuard`.
  - I6 loopback 이어도 교차 사이트 브라우저 요청은 거부한다. Enforced: `src/common/guard/loopback.util.ts` `isCrossSiteBrowserRequest`.
  - I7 콘솔 read 는 loopback 이면 통과시키고, 원격이면 `CONSOLE_REMOTE_TOKEN` 을 상수 시간 비교한다. 토큰이 설정되지 않았으면 원격 요청을 거부한다 (fail-closed). Enforced: `src/console/interface/console-read.guard.ts` `ConsoleReadGuard`.
  - I8 `trust proxy` 는 꺼져 있다. 켜면 `request.ip` 를 `X-Forwarded-For` 로 위조할 수 있어 I5·I7 이 무너진다. Enforced: `src/common/guard/loopback.util.ts` 주석의 전제 (강제하는 코드는 없음).
  - I22 이 표면의 모든 라우트는 클래스나 메서드 단위로 `LoopbackOnlyGuard`·`ConsoleReadGuard` 중 하나를 단다. 가드 없는 라우트를 새로 추가하지 않는다. Enforced: 각 controller 의 `@UseGuards`.
  - I9 모든 DTO 는 whitelist 검증을 거친다. Enforced: `src/main.ts` `ValidationPipe({ whitelist, forbidNonWhitelisted })`.
- sinks: 승인 적용(외부 쓰기), 세션 주입, 재실행(LLM 호출), Puppeteer 크롤

### S3 PR 리뷰 (코드 리뷰어·리뷰 스윕)
- paths: `src/agent/code-reviewer/**`, `src/pr-review-loop/**`, `src/github/**`, `src/webhook/infrastructure/code-reviewer.consumer.ts`
- reached by: P1, P7
- input: PR diff, 제목, 본문, 파일 경로, 리뷰 코멘트, 레포 스냅샷 파일 내용
- invariants:
  - I10 PR 본문·diff·숨은 유니코드 목록은 `<untrusted-input>` 경계로 감싸서 프롬프트에 싣고, 본문 안의 경계 마커는 치환해 경계를 빠져나가지 못하게 한다. Enforced: `src/common/llm/untrusted-input.util.ts` `wrapUntrustedInput`, `src/agent/code-reviewer/application/review-pull-request.usecase.ts`.
  - I11 비밀 파일(`.env`·키·인증서 등)은 diff 섹션과 레포 스냅샷에서 빼고 프롬프트에 싣지 않는다. rename 이면 옛 경로와 새 경로 중 하나만 비밀이어도 뺀다. Enforced: `src/common/util/secret-file.util.ts` `isSecretFilePath`, `src/github/infrastructure/octokit-github.client.ts` `isSecretSection`, `src/agent/code-reviewer/infrastructure/repo-snapshot.ts` `extractRepoSnapshot`.
  - I12 GitHub 클라이언트는 리뷰 경로에서 read-only 로 쓴다. 쓰기는 리뷰 코멘트 게시와 Preview Gate 를 거친 적용뿐이다. Enforced: `src/pr-review-loop/application/publish-findings.service.ts`, `src/preview-gate/**`.
  - I13 봇 리뷰는 설정에 적힌 레포에서만 돈다. Enforced: `src/config/app.config.ts` `GITHUB_REVIEW_BOT_REPOS`·`PR_REVIEW_INLINE_REPOS`.
- sinks: LLM 프롬프트, PR 인라인 코멘트 게시, Slack 리뷰 보고, 원장 기록

### S4 LLM CLI 실행
- paths: `src/model-router/**`
- reached by: P7, 그리고 프롬프트에 실린 P1·P2·P5 의 텍스트
- input: 프롬프트 문자열, 작업 디렉터리, CLI 의 stdout·stderr
- invariants:
  - I14 자식 프로세스 env 는 `buildSafeChildEnv` allowlist 로만 만든다. Enforced: `src/model-router/infrastructure/cli-process.util.ts` `buildSafeChildEnv`.
  - I15 프롬프트는 argv 가 아니라 stdin 으로 넘긴다 (`ps` 노출 방지). Enforced: `src/model-router/infrastructure/codex-cli.provider.ts`, `claude-cli.provider.ts`.
  - I16 codex 읽기 허용 경로는 workDir, 호출자가 넘긴 `readableRoots`(현재 코드 리뷰어의 레포 스냅샷), `~/.local/bin`, `$CODEX_HOME/packages` 다. `/private/tmp` 는 거부한다. 이 목록에 경로를 더하는 변경은 이 불변식의 변경이다. 권한 프로필은 `--sandbox` 와 섞지 않는다. 부팅 canary 가 실패하면 통과할 때까지 codex 호출을 막는다. Enforced: `src/model-router/infrastructure/codex-cli.provider.ts` `buildCodexPermissionArgs`·`verifyCodexReadLock`.
  - I17 CLI 실패 출력의 꼬리는 로그·예외·원장에 싣기 전에 마스킹한다. Enforced: `src/common/util/pii-redaction.util.ts` `redactPii` (각 provider, `model-router.usecase.ts`).
  - I18 `outputSchema` 를 건 요청과 `noFallback` 요청은 claude 로 폴백하지 않는다. Enforced: `src/model-router/application/model-router.usecase.ts`.
- sinks: 자식 프로세스 spawn, 파일 시스템 읽기 (claude 폴백 경로는 I16 의 권한 프로필 대상이 아니다)

### S5 외부 부작용 승인 (Preview Gate)
- paths: `src/preview-gate/**`, `src/slack/handler/**`
- reached by: P5, P7 (승인 카드 내용을 만든다), P3·P4 (콘솔 승인 경로, S2 가드 뒤)
- input: 승인·취소 버튼 action, preview id, payload 수정
- invariants:
  - I19 승인·취소·payload 수정은 preview 를 만든 Slack 사용자 본인만 할 수 있다. Enforced: `src/preview-gate/application/apply-preview.usecase.ts`·`cancel-preview.usecase.ts`·`update-preview-payload.usecase.ts` (`preview.slackUserId !== slackUserId`).
  - I20 적용 직전에 GitHub 대상(PR·이슈·파일) 상태를 다시 검증한다. Enforced: `src/preview-gate/infrastructure/github-pr.verifier.ts`·`github-issue.verifier.ts`·`github-file.verifier.ts`.
- sinks: GitHub·Notion·Instagram 쓰기, Slack 메시지

### S6 자연어 라우터와 외부 콘텐츠 워커
- paths: `src/router/**`, `src/crawler/**`, `src/agent/**`, `src/instagram/**`, `src/notion/**`
- reached by: P2, P5, P7
- input: 멘션 본문, 크롤링·피드 텍스트, Notion 페이지 내용
- invariants:
  - I21 외부 콘텐츠는 `wrapUntrustedInput` 으로 감싸서 프롬프트에 싣는다. Enforced: `src/common/llm/untrusted-input.util.ts` (31개 파일에서 사용).
- sinks: LLM 프롬프트, Preview Gate 생성, Slack 응답

### S7 인프라 설정
- paths: `docker-compose.yml`, `prisma/schema.prisma`, `src/config/**`
- reached by: P3
- input: 네트워크 연결
- invariants:
  - I23 Postgres(5434)·Redis(6381) 포트는 `127.0.0.1` 에만 바인딩한다. Redis 는 인증이 없다. Enforced: `docker-compose.yml`.
  - I24 credential 은 하드코딩하지 않고 env interpolation(`${VAR:?}`)으로 받는다. Enforced: `docker-compose.yml`.
- sinks: DB·큐 직접 접근

## Global invariants
- G1 ORM 은 Prisma 만 쓴다. `$queryRawUnsafe`·`$executeRawUnsafe` 에는 변수 보간이나 문자열 결합을 넣지 않는다 (동적 값은 `Prisma.sql` 태그). Enforced: `scripts/check-invariants.cjs` `checkNoUnsafeRawSql`.
- G3 LLM 출력은 명령이 아니라 제안이다. 되돌리기 어려운 외부 쓰기(GitHub 파일·이슈·PR 변경, Instagram 게시)는 Preview Gate 승인을 거친다. 예외로 리뷰 코멘트 게시(I12)와 Slack 메시지는 승인 없이 나간다. Notion 쓰기는 둘로 갈린다. 블로그 발행 본문 적재·PM 작업 회신·PO 평가 커리어로그는 승인을 거친다(`*.applier.ts`). 일일 계획·업무일지(`src/notion/application/`), PR 커리어로그(`src/pr-careerlog/`), 학습 브리프(`src/study-brief-cron/`), 이력서·포트폴리오 렌더(`src/agent/career-mate/application/render-*.usecase.ts`), 고정 작업(`src/pushpin-task/`), 블로그 초안 속성(`src/agent/blog/application/generate-blog-draft.usecase.ts`), 블로그 발행 후보 선정 중 LLM 편집 단계가 발행 부적합으로 판정한 초안의 보류 상태 변경(`src/agent/blog/application/publish-notion-draft.usecase.ts` `holdDraft`)은 승인 없이 owner 의 Notion 에 쓴다. Enforced: `src/preview-gate/**`.
