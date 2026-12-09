# 머지 PR 후속 항목 전수 판정 (2026-12-09)

머지된 PR 989건의 「범위 밖 / 후속」 섹션과 `2026-10-23-remaining-work-inventory.md`·`tasks/todo.md` 의 열린 항목 1,701건을 현재 main 기준으로 판정한 스냅샷이다. 이 문서는 사후 갱신하지 않는다.

## 판정 결과

| 상태 | 건수 | 뜻 |
|---|---|---|
| OPEN | 111 | 지금 코드에서 손댈 수 있음 |
| UNSURE | 193 | 판정하지 못함(코드 정독 안 함) |
| RESOLVED | 378 | 뒤에 나온 커밋·PR 이 처리함 |
| OBSOLETE | 102 | 대상 코드가 사라졌거나 하지 않기로 함 |
| NOT_ACTIONABLE | 917 | 관찰 메모·사람이 할 일·데이터 대기 |

판정 대부분은 PR 본문과 grep 으로 했다. 코드 규칙 항목은 다시 확인했는데, 그 과정에서 OPEN 으로 판정된 #1010 이 이미 해결된 것으로 드러났다. 다른 항목에도 같은 정도의 오차가 있을 수 있으니 착수 전에 코드로 다시 확인한다.

#1114 에서 처리한 항목(#1046 이름, #295·#299 파일명 검사, #776 에러 코드 파일명, #1109 규칙 확장·`type-assertion` 승격 판단)과 이미 해결된 #1010 은 아래 목록에서 뺐다. 그래서 OPEN 목록은 104건이다. 규모 칸이 빈 항목은 판정할 때 규모를 적지 않은 것이다.

## 코드 규칙 관련 OPEN

| 출처 | 항목 | 영역 | 규모 | 근거 |
|---|---|---|---|---|
| #297 | application→infrastructure 직접 참조 36곳 | src/**/application | L | 2026-12-09 재측정: infrastructure 를 import 하는 application 파일 46개(spec 제외) |
| #1066 | spec 의 as unknown as 반복을 spec 헬퍼로 | src/**/*.spec.ts | M | check-style type-assertion 은 WARN 유지, spec 헬퍼 통합 미실시 |
| #1104 | unknown 허용 기준을 CODE_RULES 에 명시 | CODE_RULES.md + code-reviewer 규칙 주입 | S | CODE_RULES.md 에 unknown 허용 기준 절 없음(grep 1줄만) |

## 그 밖의 OPEN

| 출처 | 항목 | 영역 | 규모 | 근거 |
|---|---|---|---|---|
| #22 | IORedis commandTimeout/retryStrategy 튜닝 | router/router.module.ts | S | router.module.ts:114 maxRetriesPerRequest 만 설정 |
| #22 | error.message 의 host/port 노출 방지(error.code) | router/application/conversation-memory.service.ts | S | conversation-memory.service.ts:73,91 error.message 로깅 |
| #29 | --limit N 사용자 인자 | agent/impact-reporter | S | generate-impact-report.usecase.ts:38-39 limit 고정 |
| #105 | LocalEmbedder 모델 로드 실패 reject promise 캐시 | episodic-memory/infrastructure/local-embedder.adapter.ts | S | local-embedder.adapter.ts:46-59 실패 시 pipelinePromise 재설정 없음 |
| #119 | slack.service app.start() timeout 가드 | slack/slack.service.ts | S | slack.service.ts:197 await app.start() 무가드(워치독은 별개) |
| #175 | stdin-only 등 정적 불변식 | scripts/check-invariants.cjs | M | scripts/check-invariants.cjs 에 stdin/argv 검사 없음 |
| #215 | scripts/token-analyzer/savings.test.ts jest 미실행 | package.json jest / scripts/token-analyzer | S | package.json:165-166 rootDir src + testRegex spec 만 |
| #218 | @types/node ^20 → ^22 | package.json | S | package.json:110 @types/node ^20.3.1, engines Node 22 |
| #224 | @types/node ^20 → ^22 | package.json | S | package.json:110 |
| #248 | check-notion-child-page.ts 편입/폐기 판단 | scripts/check-notion-child-page.ts | S | scripts/check-notion-child-page.ts 아직 존재(일회성 PR#54 스크립트, 실제 Notion 부작용) |
| #261 | 나머지 dispatcher의 대화 맥락(userInstruction) 미사용 | src/*/infrastructure/*dispatcher.ts | M | userInstruction 소비는 blog/video-watch/code-reviewer/pm 등 일부뿐(grep) |
| #262 | 전멸 실패 안내의 재시도 중복 제거(시도 횟수 전달) | src/autopilot/application/autopilot.orchestrator.ts | M | orchestrator에 시도 횟수 전달 흔적 없음(grep attempt) |
| #275 | 쿼터 실패 후 자동 재실행(QUOTA_BLOCK_MAX_MS 24h clamp) | src/model-router/infrastructure/codex-cli.provider.ts | M | codex-cli.provider.ts:74,137 clamp 그대로 |
| #323 | expireDuePendingOrders 대상 id 미반환 | src/paper-trading/infrastructure/paper-trading.prisma.repository.ts | S | paper-trading.prisma.repository.ts:2156 {attempted,expired} 건수만 반환 |
| #362 | 대화 키 직렬화(동시 전송 순서 역전) | src/router/application/conversation-memory.service.ts | M | conversation-memory 직렬화 흔적 미확인(best-effort 구조) |
| #378 | PreviewCanceller 를 다른 kind 에 붙이기 | src/preview-gate, 각 kind 모듈 | M | 구현체가 preference-profile 하나뿐(grep) |
| #393 | Department.swift 주석 '28개 에이전트' 하드코딩(낡음) | clients/idaeri-console/ConsoleCore/Department.swift | S | Department.swift:3 개수 주석 여전히 박혀 있음 |
| #400 | sideLabel(BUY→매수) 중복 정의 | src/autopilot/infrastructure/tasks | S | paper-order-fill...:117 / paper-recommend...:233 중복 확인 |
| #402 | EpisodeKind 'conversation'/'manual' 미사용 잔재 | src/episodic-memory/domain/episode.type.ts | S | episode.type.ts:10-11 정의만 있고 적재 경로 grep 0건 |
| #421 | CLI digest 기준점 0 (운영 80과 불일치) | scripts/job-feed.ts | S | scripts/job-feed.ts:134 digest 명령 존재, 기준값 정렬 미확인 |
| #433 | BLOG_SLACK_NOTIFIER_PORT 동명 포트 정리 | src/agent/blog | S | blog.module.ts:17,51 여전히 별도 포트 |
| #450 | BUILD_PROFILE 전체 재합성 윤문 한계 | src/agent/career-mate | M | preserve-impact-context.ts:7 에 한계 명시, BUILD_PROFILE 경로 존재 |
| #452 | docs 링크 존재 검사 게이트(docs:check) | scripts/sync-docs.ts | M | sync-docs.ts 는 카탈로그만 점검, 링크 검사 확인 못함(재확인 필요) |
| #453 | 문서 링크 게이트(예외 처리 정의 필요) | scripts/sync-docs.ts | M | #452와 동일, 게이트 미구현으로 보임 |
| #461 | 큐 옵션 4종 공통화 | src (queue 등록 모듈) | M | removeOnComplete 20곳 중복(grep) |
| #473 | PRECONDITION_CHAIN_MAP 중복 합치기 | src/console/domain, src/agent-registry | M | precondition-chain.map.ts 와 agent-contract.ts 에 병존 |
| #524 | '오늘 거래가 없는 종목 N건' 에 종목명 없음 | src/autopilot/infrastructure/tasks/paper-intraday-stop.autopilot-task.ts | S | src/autopilot/infrastructure/tasks/paper-intraday-stop.autopilot-task.ts:162 |
| #525 | HarvestOutcome judged·skipped 카운터를 읽는 코드 없음 | src/pr-review-loop/application/harvest-review-signals.usecase.ts | S | src/pr-review-loop/application/harvest-review-signals.usecase.ts:108 judged 미사용 |
| #527 | ISSUE_COMMENT 강등 카드의 학습 누락 | src/pr-review-loop/application/publish-findings.service.ts | M | src/pr-review-loop/application/publish-findings.service.ts:355 github_comment_id null |
| #527 | 쿼터 중단 시 skipped 이중 계상 | harvest-review-signals.usecase.ts | S | harvest-review-signals.usecase.ts:175 groups.slice(index) 현재 그룹 포함 |
| #530 | 미실행 슬롯 계측(굶은 회차가 원장에 행조차 안 남음) | src/common/queue/worker-options.constant.ts | M | src/common/queue/worker-options.constant.ts:44-57 주석뿐, 계측 없음 |
| #531 | createPreview 선행 생성으로 PENDING 행 잔존 |  | M | preview 단위 멱등 가드 후속 주석(preview-gate) |
| #534 | 미실행 슬롯 계측 / 결정론 큐 분리 / 스윕 4553초 |  | M | #530 항목과 동일, worker-options.constant.ts |
| #538 | 백업(.bak-*) 파일 자동 정리 | src/memory-vacuum/infrastructure/memory-store.fs.adapter.ts | S | src/memory-vacuum/infrastructure/memory-store.fs.adapter.ts:67 백업만 생성 |
| #538 | 색인 동시 쓰기 잠금 | memory-store.fs.adapter.ts | S | memory-store.fs.adapter.ts 락 없음 |
| #552 | episodic_correction 신호원 미구현 | src/preference-profile/domain/preference-signal.type.ts | M | src/preference-profile/domain/preference-signal.type.ts:4 타입만 있음 |
| #559 | 성과 무한 누적 병합·보관 정책 | src/agent/career-mate/domain/prompt/resume-audit.prompt.ts | M | src/agent/career-mate/domain/prompt/resume-audit.prompt.ts accomplishments 전량 순회 |
| #586 | graceful drain(진행 중 job 완료 후 종료) | src/agent-run/interface/interrupt-runs-on-signal.ts | L | src/agent-run/interface/interrupt-runs-on-signal.ts 시그널 시 중단 사유만 기록 |
| #590 | exit≠0 시 stdout JSON result 를 읽어 사유 노출(알람 오진) | src/model-router/infrastructure/claude-cli.provider.ts | S | src/model-router/infrastructure/claude-cli.provider.ts:338 stderr 만 사용 |
| #593 | 채점 코드 4벌 통합 |  | M | 기록 §3-2 소재만 남김, 블로그 채점 4곳 |
| #599 | PREVIEW_KIND_TO_AGENT 누락 검사가 toBeDefined 로 느슨 | src/console/application/console-mappers.spec.ts | S | src/console/application/console-mappers.spec.ts:45 (null 도 통과) |
| #601 | slack-send.jsonl 파일 로테이션 없음 | src/slack/format/slack-send-length.recorder.ts | S | src/slack/format/slack-send-length.recorder.ts:95 appendFileSync 만 사용 |
| #602 | 런타임 크롭을 빌드 타임으로(SpriteLoader) | clients/idaeri-console/Sources/IdaeriConsole/SpriteLoader.swift | L | clients/idaeri-console/Sources/IdaeriConsole/SpriteLoader.swift:220 |
| #604 | 사본 오차 벌림(slack) 제거 | SpriteLoader.swift | S | SpriteLoader.swift 크롭 slack, #616 도 후속으로 유지 |
| #604 | 메인 스레드 동기 크롭 경로 비동기화·사전 워밍 | SpriteLoader.swift | M | SpriteLoader.swift:115 동기 크롭 |
| #606 | 어제 이월 항목 링크(rolledOverTasks 가 string[]) | src/agent/pm/domain/pm-agent.type.ts | S | src/agent/pm/domain/pm-agent.type.ts:52 |
| #606 | Blocker 줄 133자 문장 길이 지시 PM 프롬프트에 없음 |  | S | src/agent/pm/domain/prompt 에 길이 지시 없음(60자는 회고에만) |
| #614 | contradicted 가 건수라 같은 수 두 번이면 묻힘 | src/autopilot/infrastructure/tasks/pr-review-sweep.autopilot-task.ts | M | src/autopilot/infrastructure/tasks/pr-review-sweep.autopilot-task.ts:142 ⚠️ 주석 유지 |
| #616 | 런타임 크롭 제거·여백 벌림 제거 | SpriteLoader.swift | L | SpriteLoader.swift:220 (#602·#604 항목과 동일) |
| #617 | /sync-context 출력에 저녁 회고 추가 | src/agent/pm/application/sync-context.usecase.ts | S | src/agent/pm/application/sync-context.usecase.ts 에 회고 참조 없음 |
| #620 | 한국어 인젝션 변형 redactInjectionPhrases | src/common/llm/untrusted-input.util.ts | S | src/common/llm/untrusted-input.util.ts:25 영어만 |
| #621 | 한국어 인젝션 변형 | untrusted-input.util.ts | S | untrusted-input.util.ts:25 (#620 항목과 동일) |
| #623 | 보유 종목 업종을 position.ticker.sector 에서 직접 가져오기 | src/agent/paper-recommend | M | generate-paper-recommendation.usecase.ts:306 아직 sectorsByCode 경유 |
| #625 | 기본 캐릭터 agent-0~19 20장 크기 검사 없음 | clients/idaeri-console CozyAssetCheck.swift | S | CozyAssetCheck.swift:33-69 존재·알파·불투명만, 크기 검사 없음(pose만 :101) |
| #636 | ApplyPreviewUsecase '2분 창' 주석이 실측(30분)과 불일치 | src/preview-gate/application/apply-preview.usecase.ts | S | apply-preview.usecase.ts:41 주석 그대로 |
| #635 | redactPii → redactSecrets 이름 변경(호출부 6곳) | src/common/util/pii-redaction.util.ts | S | pii-redaction.util.ts:70 아직 redactPii |
| #637 | render-resume.usecase.ts mirrorToNotion 이 best-effort 인데 await | src/agent/career-mate/application/render-resume.usecase.ts | S | render-resume.usecase.ts:45 await this.mirrorToNotion |
| #642 | render-resume.usecase.ts:45 await 미러 | src/agent/career-mate/application/render-resume.usecase.ts | S | render-resume.usecase.ts:45 여전히 await |
| #646 | 계약 검사 isEmptyValue 필드 단위 구분 | src/agent-registry/contract-inspector.ts | M | contract-inspector.ts:82-91 빈 배열은 비어있지 않음 그대로 |
| #648 | isEmptyValue 미접촉, 빈 배열=비어있지않음 별건 | src/agent-registry/contract-inspector.ts | M | contract-inspector.ts:82 유지(#646과 동일) |
| #657 | isEmptyValue 수정(점수 시계열 변동) | src/agent-registry/contract-inspector.ts | M | contract-inspector.ts:82 동일 |
| #689 | llm-json-extract.util.ts 주석 '4개 worker parser' → 5개 | src/common/util/llm-json-extract.util.ts | S | llm-json-extract.util.ts:71 아직 4개 |
| #691 | 백테스트 nextWeekdayText 가 주말만 건너뜀 | src/backtest/application/replay-backtest.usecase.ts | S | replay-backtest.usecase.ts:268-274 weekend만 |
| #691 | 공휴일을 별도 테이블로 분리(스키마 변경) | prisma/schema.prisma + src/holiday | L | schema.prisma:1392 schedule_item.is_holiday 로 아직 혼재 |
| #697 | 반응 핸들러 진입 로그 | src/slack/handler/delivery-reaction.handler.ts, slack.service.ts | S | delivery-reaction.handler.ts logger.log 없음 |
| #700 | 반응 핸들러 진입 로그 | src/slack/handler/delivery-reaction.handler.ts | S | delivery-reaction.handler.ts 로그 없음(#697 동일) |
| #701 | 반응 핸들러 진입 로그 | src/slack/handler/delivery-reaction.handler.ts | S | #697 동일 |
| #702 | 백테스트 CLI 모르는 인자 무시 | src/backtest/interface/backtest-cli.parser.ts | S | backtest-cli.parser.ts 알 수 없는 키 검사 없음(readOption만) |
| #728 | expirePendingOlderThan 포트 주석 'DISMISSED' vs 구현 EXPIRED | src/subconscious/domain/port/subconscious-proposal.repository.port.ts | S | subconscious-proposal.repository.port.ts:66 주석 DISMISSED |
| #732 | screener-rule.ts:138 가 가리키는 plans 문서가 메인 트리에 없음 | src/screener/domain/screener-rule.ts | S | screener-rule.ts:138 참조, docs/superpowers/plans/2026-09-30-investor* 파일 없음 |
| #751 | 원장 밖 경로 반응(postPreviewMessage 등) | src/slack/slack.service.ts | M | postPreviewMessage 등 slack_delivery 밖(#810) |
| #752 | 랠릿 제목 앞 '#' 로 공고 지문 변경(dedupe.ts stripSymbols) | src/job-feed/domain/dedupe.ts | S | job-feed/domain/dedupe.ts stripSymbols 정규식에 '#' 없음 |
| #754 | 공고 제목 # 정규화(dedupe.ts:17) | src/job-feed/domain/dedupe.ts | S | #752 동일, stripSymbols 미수정 |
| #758 | 전역 override form-data·ws 한정화 | package.json overrides | S | package.json:142,155 전역 키 그대로 |
| #761 | Prisma 7·form-data·ws 한정화 | package.json overrides | S | #758 동일 package.json overrides |
| #767 | agent_run.contract_score 컬럼명·스키마 주석 변경 | prisma/schema.prisma | S | schema.prisma:34 contract_score 그대로 |
| #810 | 승인 카드 postPreviewMessage slack_delivery 미기록 | src/slack/slack.service.ts | M | slack.service.ts postPreviewMessage 원장 밖, #815도 같은 한계 |
| #815 | say() 답글 12곳·직접 WebClient 2곳 원장 밖 | src/slack/handler/router-message.handler.ts, schedule-slack.notifier.ts | M | router-message.handler.ts say 경로 slack_delivery 밖 |
| #826 | mention_receipt 보존 기간 정리 | src/slack/infrastructure/mention-receipt.prisma.repository.ts | S | mention-receipt.prisma.repository.ts 정리 로직 없음(grep) |
| #830 | mention_receipt 보존 기간 정리 미구현 | slack/infrastructure/mention-receipt.prisma.repository.ts | S | mention-receipt.prisma.repository.ts 에 deleteMany/보존 정리 없음 |
| #832 | holiday-sync 실행 이력이 남지 않음 | autopilot/infrastructure/tasks/holiday-sync.autopilot-task.ts | S | holiday-sync.autopilot-task.ts 에 ledger/agentRun 기록 없음(grep) |
| #875 | office 접두 심볼 미개명(officeArrivalHour 등) | clients/idaeri-console ConsoleCore | S | clients/.../ConsoleTimeTests.swift 에 officeArrivalHour 잔존 |
| #925 | stripCodeFence 복사본 16개 통합 | src/** (parser 들) | M | grep 결과 function stripCodeFence 16곳 잔존(동작 4갈래) |
| #942 | Notion append 결과 검증(appendBlocks 가 id 미반환) | notion/domain/port/notion-client.port.ts | M | notion-client.port.ts:198 appendBlocks(): Promise<void> 그대로 |
| #953 | formatScheduleFacts 폴백이 PENDING 원문 노출 | schedule/application/answer-schedule-question.usecase.ts | S | answer-schedule-question.usecase.ts:151 폴백 존재(상태 원문 출력 확인 안 함) |
| #981 | toDateOnly 호출부 축소 | paper-trading/application/evaluate-paper-account.usecase.ts | S | evaluate-paper-account.usecase.ts:217 래퍼 잔존 |
| #994 | 라벨표 한 곳 통합(서버 제공) | clients/idaeri-console Deliveries.swift + notification/domain/autopilot-task-display-name.ts | M | Deliveries.swift:122 reportKindLabel 별도 표 잔존 |
| #1031 | claude 잠금 canary | model-router/infrastructure/claude-cli.provider.ts | M | grep 결과 claude canary 부재(verifyCodexReadLock 만 있음) |
| #1035 | NO_NEW 시 원장 기록 없음(수집 미실행과 구분 불가) | art-job-feed-cron/infrastructure/art-job-feed-cron.consumer.ts | S | art-job-feed-cron.consumer.ts:244 NO_NEW 반환 시 원장 기록 없음 |
| #1042 | run-delivery.ts 저녁·PO 좌표 정리 | autopilot/domain/run-delivery.ts | S | src/autopilot/domain/run-delivery.ts 잔존(아침 계획만 사용 주장 — 사용처 미재확인) |
| #1073 | 서버 혼잣말 엔드포인트 정리 | console 서버 mascot talk endpoint | S | 콘솔/서버 혼잣말 엔드포인트 후속 명시 — 코드 존치 미확인 |
| #1102 | 자정 후 세션이 회고 입력에서 통째 누락(parseClaudeTranscript 상한) | local-sessions parseClaudeTranscript/parseCodexRollout | M | /today·/worklog 공용 파서에 상한 시각 없음(후속 명시) |
| #1104 | owner 직접 코멘트를 학습 재료로 수확하는 루프 | pr-review-loop/harvest | M | 후속 명시, pr-review-loop 수확 경로 확장 필요 |
| #1110 | 100건 상한 도달 시 경고 로그(warnOnTruncation 옵션) | notion/infrastructure/notion-api.client.ts | S | notion-api.client.ts 에 warnOnTruncation 있으나 블로그 초안 조회 경로 적용 미확인 |
| #1110 | Markdown 펜스 ```plain text``` 출력 | blog 발행 변환(notion→markdown) | S | 블로그 발행 변환 미수정(발행본 32건) |
| inventory §3-2 | 이벤트 상태(state.changed)와 집계 상태가 갈린다 | agent-run/console | M | agent-run.service.ts:429,503,665 가 여전히 단일 런 상태로 bubbleForState 발행 |
| todo 977 | 위험 지도 판정을 줄 단위(SZZ)로 | agent/code-reviewer risk-calibration | L | risk-calibration.ts 이후 변경 없음; git blame 로컬 clone 필요 |
| todo 980 | 의미상 위험: diff 내용 패턴(인가 장식자 변경 등) 규칙 | agent/code-reviewer risk-map | L | risk-map.ts 에 해당 규칙 없음(10-26 이후 커밋 없음) |
| todo 981 | 보안 MUST_FIX 지적을 등급 사유로 표시 | agent/code-reviewer risk-map | M | 10-26 이후 반영 커밋 없음; 점수 불포함 원칙 |
| todo 990 | 봇 미적용 레포 422(pending review) 재시도 | pr-review-loop publish-findings | M | publish-findings.service.ts 에 pending 422 전용 처리 없음 |
| code-comment src/crawler/infrastructure/crawler.parser.ts:7 | TODO: 크롤링 타겟 DOM 셀렉터 구성 | crawler | S | 보일러플레이트 TODO, title 만 추출; 타겟 정해지면 구현 |

## UNSURE — 판정하지 못한 항목

대부분 Swift 콘솔·scripts 항목이다. 근거 칸은 확인한 범위다.

| 출처 | 항목 | 근거 |
|---|---|---|
| #2 | RouterModule testing module bootstrap spec 부재 | router.module.spec.ts 존재(내용 미확인, 실 bootstrap 여부 불명) |
| #7 | CEO cron 을 WEEKLY_SUMMARY 와 통합 | autopilot playbook 변경 이력 미확인 |
| #14 | Daily Eval cron 자동화 | autopilot playbook daily-eval 여부 #165 에서 언급돼 존재 추정, 미확인 |
| #28 | Slack handler 통합(chain replay) | findChainFromRoot 소비처만 console 확인 |
| #28 | IN_PROGRESS chain node 처리 | consumer 별 확인 필요 |
| #29 | wrapRequestFailed Slack 출력 sanitize | octokit-github.client.ts wrapRequestFailed 존재, sanitize 여부 미확인 |
| #51 | README env 표 갱신 | README cron 표 최신성 미확인 |
| #77 | 나머지 9개 워커 통로 + priorAgentRunId 주입 | 계획 §Task1.4 진행 여부 미확인 |
| #105 | .env.example 문서화 | EPISODIC env 문서화 여부 미확인 |
| #113 | 비동기 시 실제 agentRunId 가시성 | blog.dispatcher.ts:24 sentinel 0 사용 중, 이후 개선 여부 미확인 |
| #118 | .env.example 키 추가 | CONTRADICTION env .env.example 여부 미확인 |
| #125 | 전부 WAITING 시 대기 섹션만 노출 | pm 브리핑 현 코드 미확인 |
| #125 | PR당 listReviews 2회 호출 | agent/pm 에서 grep 0건, 이동 가능 |
| #130 | 포폴 replace 시맨틱/중복 항목 | career-mate 코드 미확인 |
| #138 | 하트비트 '무장애' 문구 | 문구 현 코드 미확인 |
| #143 | sourceRefs 미기입 시 라벨 기본값 | evening-retro 코드 미확인 |
| #153 | 자연어 경로 속성 부재(buildBlogPublishProperties) | #157/#209 에서도 후속 지목, 현 상태 미확인 |
| #157 | B 경로 ephemeral 버튼 수명 / fan-out / 크래시 복구 | preview-gate 현 코드 미확인 |
| #162 | WORK_REVIEWER fallback 합성(2A.3) | precondition-chain.orchestrator 현 코드 미확인 |
| #164 | 설치 스크립트 JSON shape 검증·partial update | 설치 스크립트 현 상태 미확인 |
| #167 | 연출 폴리시 4건 | Swift 코드 미확인(#222 가 일부 해결 명시) |
| #168 | escape 미적용 포맷터(backend-plan/be-fix/po-shadow/context-summary) | po-shadow.formatter 는 escape 적용 확인, 나머지 미확인 |
| #187 | 콘솔 앱 기본 baseURL 3002 vs 운영 3099 | main.swift:7 기본 3002 유지, AGENTS.md 는 PORT=3002 라 기준 불명 |
| #192 | untracked scripts/tasks 파일 판단 | scripts/check-env-cron.ts 등 여전히 존재, 추적 여부 미확인 |
| #196 | 채택률 집계/억제 게이트/긍정 학습 | 집계 #212 완료, 억제 게이트·긍정 학습 미구현(데이터 대기) |
| #198 | 스윕 시각 분산 | cron 4개 정각 몰림 현재 설정 미확인 |
| #199 | EpisodicMemory record 실패 swallow 확인 | 원인 별도 확인 필요, 현재 상태 미조사 |
| #201 | 기존 OfficeRoomLayout·officeLayout 정리 | Swift 파일 현존 미확인 |
| #203 | 콘솔 UI 부서 매핑 백엔드 전환 | #208 에서도 자체 매핑 유지 언급, 현재 미확인 |
| #208 | 부서 정의 SoT 백엔드 값 전환 | Swift 미확인 |
| #209 | 자연어 블로그 발행 실패 근본 수정 | 에러 노출 후 별도, 현 상태 미확인 |
| #210 | isIntegrationBlocked/isQueuedWaiting 미구현 신호 | derive-agent-state.spec.ts 에서 false 고정 사용 확인(구현 여부 불명) |
| #218 | 자율 워커 발화 관측 수단 | ops-supervisor(#148) 일부 커버, 구분 가능 여부 미확인 |
| #224 | 자율 워커 발화 관측 수단 | #218 과 동일 |
| #229 | 오피스 글자 요소 배율 토큰화 | Swift 미확인 |
| #229 | 부서 문패가 맨 윗줄 이름표 덮음 | #230 이 재현 확인, #231 문패 작업 후 상태 미확인 |
| #234 | 서류 그림 두 종류 통합 | prop-papers 작업 머지 여부 미확인 |
| #241 | 배선 안 된 에셋(러그·자판기 등) | 후속 PR 배선 여부 미확인 |
| #243 | 역량 프로필 주간 자동 갱신 | study-brief-cron 존재하나 프로필 자동갱신 코드 미확인 |
| #255 | 사후 채점 조정 기준 통일(REQUIRED_BARS 확장) | stock-monitor.autopilot-task.ts:52 REQUIRED_BARS=5 그대로; 이후 채점 구조 변경 여부 미확인 |
| #260 | 조정가 기준 변동(REQUIRED_BARS) | #255 동일 항목, 구조 변경 여부 미확인 |
| #269 | 스케줄러 층 무기록 경로(미등록·wake 실패·task 미등록 throw) | ops-supervisor 미등록 cron 알람(#148)이 일부 커버, 전 경로 확인 못 함 |
| #277 | 윤문이 쿼터로 건너뛴 회차 구분 | 보고 화면 드러냄 여부 미확인 |
| #286 | 콘솔 '27종' 수치 검증 | README 현재 수치 재검증 안 함 |
| #297 | spec 없는 유스케이스 3개 | find-latest-pending-preview 등 현재 spec 유무 미확인 |
| #301 | 잡담/할 일 분기·ConversationalReply 연결·정렬 기준 | #362가 대화 창구 재구성, 개별 항목은 확인 못 함 |
| #302 | 허용 목록 밖 레포 Slack 안내 | 코드리뷰어 Slack 응답 표시 코드 미확인 |
| #304 | 동일 실패 N회 연속 알림 구분 | ai-cli-env 알람 코드 미확인 |
| #310 | 커밋 후 노션 갱신 실패 자동 복구 | publish-notion-draft 복구 경로 미확인 |
| #310 | verifier commitSha 소속 비교 | 미확인 |
| #317 | screen.asOf null 매매 의도 노출 | paper-recommend.autopilot-task.ts 미확인 |
| #329 | 기간 빈값·DB 오염 정리 | 일회성 마이그레이션 여부 미확인 |
| #332 | 성적 재조회 경로·규칙 버전별 집계 | 이후 #361 등에서 구간 집계 목표 12-4 진행, 완료 미확인 |
| #343 | 회차 조회 경로·대조군 조회 | #354가 비교는 주간 카드 때로 미룸, 완료 미확인 |
| #344 | OPS_SUPERVISOR 정지 원인 조사 | ops-supervisor 현재 상태 미조사 |
| #344 | HUMANIZER 정지 판정 사각지대 | agent-autonomy.ts 분류 미확인 |
| #348 | 코드 예시 대조/깊이 단계/글감 재설계/preference doNot 이름 어긋남/AI 티 범위 | 블로그 파이프라인 후속(#358,#363,#364) 있으나 항목별 미확인 |
| #351 | 기간 빈 프로젝트 4건(build-career-profile mergedAt) | #329 이후 상태 미확인 |
| #353 | benchmarkUnavailable 카운터 혼용 | replay-backtest.usecase.ts 카운터 분리 여부 미확인 |
| #361 | 전후 분리 채점(구간 집계 저장, 목표 12-4) | recommendation_score 구간 집계 구현 미확인 |
| #362 | 분류 스키마 reply 필드(LLM 1회 합치기) | intent-classification.schema.ts 확인 안 함 |
| #362 | 워커 산출물 전문 조회/입력 대기 취소 명령 | 콘솔 조회 경로 미확인 |
| #365 | 근거 문장이 분석했다로 끝나는 한계/PR 개수 주어 | 후속 처리 여부 미확인 |
| #375 | 실계좌 판정 기준(코스피 대비) | calculateBenchmarkPerformance 실계좌 적용 여부 미확인 |
| #382 | REVIEW_REPLY_JUDGE 수용→기각 오판 | judge-review-reply.usecase.ts 존재, 오판 수정 이력 미확인 |
| #386 | 발행 카드에 토큰 복원 표시 | humanize 에 토큰 복원 표시 코드 확인 못함 |
| #387 | findings 만 채운 응답이 카드에 안 보임 | 프롬프트 계약 의존, 코드 확인 안 함 |
| #389 | 표본-사규 자동 대조(sync-docs 인원 대조) | scripts/sync-docs.ts 에 인원 대조 코드 확인 못함 |
| #393 | README 숫자 주장 대조 게이트(check:invariants) | scripts 에 README 대조 검사 확인 못함 |
| #396 | screening_run 에 쓴 파라미터 기록 | rule_version 컬럼 있음(#455), 파라미터 값 기록 여부 미확인 |
| #401 | 추적 중 발행 결함 3건 | 항목 명세 없음, 개별 확인 불가 |
| #404 | 윤문·추천 되먹임에 채택률 비교 축 이식 | 구현 여부 미확인 |
| #407 | 말풍선↔부서 문패 겹침 | Swift 문패 계산 변경 이력 미확인 |
| #411 | contract_violations 읽는 곳 없음 | agent-run 저장 경로만 확인, 소비처 미확인 |
| #415 | 알림 기록 시점(발송 전 notifiedAt 선기록) | job-posting.prisma.repository.ts:192 존재, 호출 순서 미확인 |
| #417 | blocked 가 성공으로 기록 | publish-notion-draft.usecase.ts:1279 정상종료로 명시, 연속 차단 알림 여부 미확인 |
| #423 | 기피 기술 필터 정확 문자열 비교 | job-feed avoidSkillTags 사용 확인, 비교 방식 미확인 |
| #424 | 낮은 확신 게이트(confidence 원장 선행) | agent_run confidence 컬럼 확인 못함 |
| #429 | 프로필 저장 lost update 구조 | 낙관적 잠금 코드 grep 0건, 필요성 미판정 |
| #434 | 종목별 σ 전환·stock_alert ruleVersion 유니크 키 | StockAlert ruleVersion 있음(schema:656), 유니크 키 포함 여부 미확인 |
| #469 | be-fix·analyze-jd-gap·job-application·issue-labeler 외부 텍스트 경계 적용 | be-fix 폐지; 나머지 적용 여부 grep 불확정 |
| #472 | Notion append-worklog 에 risks 를 PROBLEM 에 얹기 | src/notion 에서 risks 참조 0건, 경로 상이 가능 |
| #491 | affinityOutOfRoom 6건 | clients grep 0건, 명단이 이름을 바꿨거나 해소됐을 수 있음 |
| #498 | 장마감 평가 카드·주간 성적표에 시각·기준가 미적용 | #639·#964 로 카드 개편, 시각 표기 여부 미확인 |
| #500 | 슬래시 블로그 카드 30분 만료 | 미조사 |
| #515 | 차단 회차(output.status=blocked)를 실패율 지표에 포함 | rg 'blocked' 지표 연결 미확인 |
| #521 | 익명화가 코드를 몇 개 바꿨는지 카드에 표시 | 구조 계측 개수만 표시, 이후 변경 미확인 |
| #525 | --out 옵션 위치 인자 검사·값 없으면 조용히 건너뜀 | 스크립트 미확인 |
| #526 | 누적 막힘 횟수가 조회 창 1년을 넘으면 줄어듦 | pageId별 영속화 여부 미확인(스키마 변경 필요) |
| #558 | 프리뷰 카드 msg_too_long 블록 총량 상한 없음 | slack-preview-card.updater.ts:55 진단 기록만 확인, 상한 여부 미확인 |
| #594 | 회고 경로 윤문 이중 적용 | evening-retro-publish.autopilot-task.ts 이후 변경(#1102 등) 미확인 |
| #595 | blog-revision-window 와 세 자리 공존 정리 | 현 상태 미확인 |
| #607 | 제안 내용 편중(코드 리뷰 돌릴까요 65/72) | #1023 등 이후 변화 미측정 |
| #610 | 제안 편중 | #607 항목과 동일 |
| #613 | 나머지 워커 신뢰 경계 점검 | evening-retro 는 wrap 확인, 나머지 워커 미확인 |
| #630 | --populated-demo 가 isSeated 남김(stand() 미호출) | clients grep 'populated-demo' 0건, 이름 변경 가능성 |
| #632 | entryCount 가 위성 항목 안 셈 | memory-vacuum 미확인, 표시 괴리 |
| #636 | 반영 중임을 보여주는 표시 | 콘솔 SwiftUI 미확인 |
| #646 | 파싱 실패를 원장 output 에 남기기 | output 필드 추가 미확인(subconscious) |
| #647 | subconscious 가 영구 실패 PR 을 계속 미리뷰로 침(SUCCEEDED만 리뷰 끝) | subconscious-proposal.service.ts:450 여전히 SUCCEEDED만; 405 이동, 활성 아님 |
| #657 | hybrid 모드 LLM 게이트 예외 시 전체 재판정·이중 호출 | subconscious hybrid 코드 변경 이력 있음(#876), 재확인 필요 |
| #659 | 웹 오피스 live.js 같은 문제 확인 | live.js 미확인 |
| #660 | 탕비실 커피머신·싱크대 이중 렌더 | Swift 시각 미확인 |
| #662 | capped 가구 폴백에서도 칸 막음 | Swift 미확인 |
| #662 | 2열 --populated-demo 공용 공간 5명 조건 실패 | 원인 조사 필요, 미확인 |
| #669 | 수용 답글을 프롬프트에 쓰기(목표 10) | 목표 10 별도 상태 미확인 |
| #672 | 후보 점수 개선(hook 계열이 핵심 지점 밀어냄) | study-brief 후보 선정 로직 후속 커밋 미확인 |
| #676 | OfficeChatter/상대 기존 실패 | ConsoleCoreTests 현재 상태 미확인(swift 테스트 실행 필요) |
| #678 | OfficeChatter/상대 기존 실패 | 위와 동일 |
| #687 | 3D 기본값 전환·2D 제거 | 4단계 진행 여부 미확인 |
| #687 | office-web package.json 배포 목록 canvas-size.js 누락 | clients/office-web/package.json 현재 없음(find), 구조 변경 가능 |
| #692 | 2D 제거·기본 전환 | 미확인 |
| #694 | canvas-size.js 설치본 누락 | office-web package.json 부재 |
| #690 | 이력서 같은 진단 반복·무관 PR 묶음·윤문 숫자 소실 | 별건, 후속 PR 미확인 |
| #691 | 17:40 평가·밴드 청산·체결 cron 이 휴장일에도 돎 | #716 체결·장마감 cron 휴장 스킵 일부 해결, 17:40 평가 미확인 |
| #693 | 요청 PR 과 다른 PR 이 리뷰어로 넘어간 라우팅 원인(run 1970) | 라우팅 원인 별건 후속 확인 못 함 |
| #695 | 상태별 제안 채택률 집계 | 후속 미확인 |
| #697 | 로그 파일 쓰기 실패 후 자동 재개 | 파일 로거 미확인 |
| #705 | layout-*.json 낡음(VIDEO_WATCH·ROUTER) | 저장소 밖 파일, 윈도우 평면도 재생성 수동 |
| #707 | 추천 프롬프트 'SWING 은 거래량 변화 우선' 문장 | paper-recommend-system.prompt.ts 문구 변경 여부 미확인(v7 성적 판단 후) |
| #715 | /retry-run 계보 시작 시점 기록 | replay-failed-run.usecase.ts 미확인 |
| #716 | 다른 모의투자 cron 휴장 확인 | 추천 성적 cron 외 미확인 |
| #721 | 판정을 SignalSource 'run_verdict' 로 연결 | preference-profile 미확인 |
| #722 | 역할 나열 'PM · BE ·…' 도표 정정 | README 확인 필요 |
| #724 | 2D 맥 앱 회의에도 같은 자세·말풍선 숨김 | Swift 미확인 |
| #735 | 최근 실행 행→run 상세 화면 | 콘솔 Swift 미확인 |
| #736 | 출력 '유지' 칸 추가 | 추천 스키마 미확인 |
| #738 | selection-consistency.ts 가 새 컬럼을 읽게 | scripts/selection-consistency.ts 미확인 |
| #747 | 슬래시 /review-pr 게시 결과 줄 | agent-command.handler.ts 미확인 |
| #760 | PM 실행 조회 20건 한계(triggerType 조건) | 조회 코드 미확인, ponytail 주석 |
| #761 | 모델 캐시 env.cacheDir 이동 | embedder 설정 미확인 |
| #762 | 원장이 레지스트리 밖 agentType stalled false 로 내보내기 | console/domain/ledger.ts 일부만 확인, #768 클라이언트 방식 유지 가능 |
| #762 | CONTRADICTION_JUDGE·DOCS_AUDIT_* agent_run 기록 | #768에서도 별도 판단으로 남음 |
| #764 | errorCode 원장 보존해 문자열 매칭 출처 주석 제거 | block-reason 코드 미확인 |
| #773 | 달성 기준 없을 때 다음 턴에서 기준만 받기 | po-shadow goal 로직 미확인 |
| #775 | 3-1 구현·slack_delivery 두 카드·runVerdict 계측·조각별 길이 | slack_delivery 후속 미확인(#810 일부) |
| #779 | 포트폴리오 워밍업 장애 사건 원장 경유 | incident ledger 연결 미확인 |
| #800 | 사람인 Open API 두 번째 소스 | art-job-feed 사람인 연동 미확인(#804/#808 언급) |
| #802 | 채점기 v2 가 테스트 공백 카드를 재현 처리 | review-replay 채점기 후속 미확인 |
| #803 | 영문 게임명 한글 별칭 매칭 | art-job-feed 별칭 로직 미확인 |
| #804 | 사람인 소스 출처 표기 줄 | 사람인 브랜치 후속 미확인 |
| #805 | 영문 게임명 한글 별칭 | #803과 동일 |
| #808 | 사람인 도입 시 버튼 식별자 변경 | parseArtJobItemBlockId 현재 형태 미확인 |
| #812 | 답 게시 시 질문 ts 함께 기록 | router/reaction 기록 코드 미확인 |
| #816 | 모의투자 카드 '규칙 v2·밴드', 저녁 발행 파일 경로 | 현재 문구 미확인 |
| #818 | OfficeIdleTests.swift:586 기존 실패 | Swift 테스트 미실행 |
| #820 | 점검 작업 자체 결번 감시 | cuj-check 결번 감시 미확인 |
| #824 | 실행 기록에 스레드 키 저장 | agent_run 스레드 키 컬럼 미확인 |
| #824 | 재시작이 진행 작업 끊는 문제 | #636 resume-interrupted 는 승인 apply만, 블로그는 미확인 |
| #825 | buildPreviewBlocks chat.update 카드 갱신 | 검사 범위 후속 미확인 |
| #825 | 운영 감독관 '🔴 PM: 실패율' 담당 이름 | ops-supervisor formatter 미확인 |
| #825 | 포맷터 직접 쓴 '직전 PM 실행' 등 문구 | context-summary/quota-stats/ceo-meta formatter 미확인 |
| #825 | 비서실 스위퍼 사유 렌더 경로 테스트 | 미확인 |
| #832 | 일부 종목만 당일 시세인 날 asOf 검사 통과 | 수집 완료 기준 정의 필요(설계 선행) — 코드 미확인 |
| #835 | 답변에 내부 표현('프로세스 종료로 중단') 노출 | 판단 보류 항목, 코드 미확인 |
| #842 | 게임명 짧은 공고에서 불필요한 카카오 검색 호출 | art-job-feed 코드 미확인 |
| #846 | AppRootView 5초·30초 루프 취소 핸들 미보유 | Swift 코드 미확인(기존 코드) |
| #848 | 📌 적재 결과를 Slack 으로 알림 | 슬랙 핸들러 미확인 |
| #863 | CronFailureJobData.ownerSlackUserId 미사용 정리 | 범위 밖, 미확인 |
| #871 | task 이름표를 도메인으로 이동 | 다른 화면에서 필요 시, 코드 미확인 |
| #874 | 429 의 모델 막힘/순간 제한 구분 안내 | model-router 코드 미확인(#944 일부 관련) |
| #877 | 판정기가 '맞지만 미반영' 답글을 REJECTED 로 읽음 | 판정기 프롬프트 변경은 재생 측정 필요, 코드 미확인 |
| #879 | 같은 초안 동시 실행 잠금 | 실행 잠금 코드 미확인 |
| #889 | 이벤트·집계 상태 차이 근본 해소 | AgentRunService 발행 구조 미확인 |
| #892 | pr-review-bot-protocol.md harvest-signal 줄번호 정정 | 문서 줄번호 대조 미수행 |
| #895 | 공용 파일을 겹침 판정에서 제외해 판정 다듬기 | code-reviewer 위험 지도 코드 미확인 |
| #895 | protocol 문서 줄 번호 어긋남 | 문서 미대조 |
| #897 | 422 시 강등 대신 다음 스윕 재시도 | #899 가 남긴다고 명시, 코드 미확인 |
| #899 | 봇 미적용 레포 422 재시도 / 인라인 실게시 확인 | 공유 항목, 코드 미확인 |
| #920 | post_mode 강등 빈도 집계 | pr-review-finding 에 postMode 컬럼 있음, 집계 리포트는 미확인 |
| #921 | ON_DEMAND 워커 중앙값 과장 표본 기준 | console 코드 미확인 |
| #923 | ## 제목·목록 등 Markdown 변환 | slack-format 코드 미확인 |
| #925 | repo-snapshot.spec tmp 디렉터리 경합 | repo-snapshot.spec.ts 가 tmpdir readdir 사용(경합 가능) — 미재현 |
| #930 | repo-snapshot.spec 부하 시 실패 원인 | 위와 동일 파일 — 미재현 |
| #931 | 복구 건수를 Slack 스윕 요약에 표시 | 코드 미확인 |
| #931 | 영구 실패 PR 재시도 상한 | 카드 시도 횟수 컬럼 필요 — 코드 미확인 |
| #932 | 대화형 답 경로·승인·취소 답장 게시 실패 처리 | 코드 미확인 |
| #933 | Redis channel 키 되짚기 보정 코드 삭제 | conversation-memory 코드 미확인 |
| #938 | h-alert-error-0927 eval 문항 실패 | eval 문항 미확인 |
| #960 | /po-eval 승인 카드와 Notion careerLog 불일치 | 코드 미확인 |
| #963 | /worklog 가 타임라인 읽게 연결 | 코드 미확인 |
| #966 | 원문 수집 사설 IP 차단 | SSRF 계열 — 코드 미확인 |
| #968 | PR2/PR3 (큰 저장소 분할, 초안 자동 공개) | career-mate 코드 미확인 |
| #982 | getKstDayStart/getKstTodayAsUtcDate 두 벌 | 현재 grep 에서 해당 심볼 미발견(리네임 가능), 확인 필요 |
| #986 | CHARACTER.md rig3 포즈 설명 | 문서 미확인 |
| #1024 | 대화 참조 경로 한 건 추출 | schedule 코드 미확인 |
| #1029 | CI self-check traceback stderr 출력 | CI 스크립트 미확인 |
| #1043 | measureCycleDays 원화 공고 주기 오측정 | console 코드 미확인 |
| #1089 | 평일 반복 예약 문구 '반복 09:00 반복' 중복 | 캘린더 훅 포맷터 코드 미확인 |
| #1089 | PID 모르는 세션 행 정리 안 됨 | 코드 미확인 |
| todo 979 | 가중치 재검토(크기 층화) risk-map.ts | 977·978 선행 결과에 달림; 코드 변경 보류 조건 |
| todo 298 | 후속: PM run 0건이면 worklog/weekly 회고 생성 안 함 | 발생 0회로 보류; 헤딩 #270 후속 C 작업(216)이 별도 수행됐는지 미확인 |
| code-comment src/slack/slack.module.ts:104 | 나머지 register fn 도 SLACK_HANDLER_PORT 패턴으로 이전(후속 Phase) | 일부만 이전됐는지 전수 확인 안 함 |
