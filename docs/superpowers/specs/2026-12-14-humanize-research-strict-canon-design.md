# humanize-research 정본 제안의 fast·strict 정합 설계

- 날짜: 2026-12-14
- 대상: `src/agent/humanize-research/` (제안기), 외부 레포 `JSL107/humanize-korean` 은 읽기만
- 상태: 승인됨(2026-12-14), 구현 완료

### grilling 확정 (2026-12-14)

1. taxonomy 는 2단계 생성(§4.1). 회차당 모델 호출 최대 4회를 감수한다.
2. 패턴 행이 아닌 quick-rules 편집은 ID 일치 게이트에서 탈락한다.
3. 회귀 사례 초안이 형식에 걸리면 사례만 버리고 제안은 살린다.
4. 옛 형식 대기 카드는 "재실행 필요"로 거절한다.
5. 기본값: 버전 minor 증가, 2단계도 `AgentType.HUMANIZE_RESEARCH`, taxonomy 단독 패턴은 범위 밖.

## 1. 문제

humanize-korean 은 두 경로가 서로 다른 정본을 읽는다. fast 는 `references/quick-rules.md`, 기본값 strict 는 `references/ai-tell-taxonomy.md` 다 (`SKILL.md:29`, `:357`, origin/main `01f94a8`).
제안기는 정본 제안을 quick-rules 에만 쓴다 (`proposal-gate.ts:28` `CANON_RULES_FILE`, `run-humanize-research.usecase.ts:403`, `humanize-research.prompt.ts:14`, `humanize-rule-pr.applier.ts:64,110`).
#19·#20·#21 이 그렇게 quick-rules 만 바꿨고, #22(`0ff17d9`)가 사람 손으로 taxonomy·playbook·에이전트 정의·회귀 사례 7개·버전 기록(v2.6)을 맞췄다.

기존 `check_severity_sync.py` 는 정본 검사에서 이미 돈다 (`canon-check.runner.ts:101-112`). 그런데도 #19~#21 이 통과한 이유가 있다. 심각도가 아니라 **판정 조건**("4회+", "한 문단 3회+")만 바뀌었고, 이건 기계로 대조할 수 없다.

## 2. 결정 (사용자 답변, 2026-12-14)

| 질문 | 결정 |
|---|---|
| (a) 고칠 파일 | quick-rules 와 taxonomy **둘 다 필수**, 한 제안·한 PR |
| (b) 정합 검사 | **패턴 ID 일치 게이트** + 기존 severity sync. 의미 일치는 프롬프트·PR 본문 |
| (c) 회귀 사례 | `tests/detection/<사례>/{input.txt,expect.json}` **초안**을 PR 에 포함, 검증은 사람 |
| (d) 버전 기록 | taxonomy 「버전 관리」 줄을 제안기가 쓴다 |

## 3. 제약: taxonomy 는 입력에 통째로 실을 수 없다

taxonomy 는 105,062 바이트(UTF-8), 약 59,000 자(794줄)다. 제안 입력 상한은 `HUMANIZE_RESEARCH_INPUT_LIMIT = 60_000` 자(JS `.length`)이고, system prompt·quick-rules·블로그 표면을 먼저 뺀 나머지에 수집물을 채운다 (`humanize-research.constant.ts:12`, `humanize-research-input.ts:38`). taxonomy 전문을 더하면 수집물 자리가 사라진다. 지금 방식은 "정본 전문을 보여 주고 모델이 oldString 을 그대로 복사"하는 것이다. 이 방식으로는 taxonomy 를 고칠 수 없다.

## 4. 설계

### 4.1 두 단계 생성

1. **1단계 (기존 호출, 그대로)**: quick-rules 행 편집 제안을 낸다. 프롬프트에 "canon 제안은 패턴 행(`| X-n |`)을 바꿔야 하며 strict 정본도 같은 기준으로 함께 고쳐진다"를 추가한다.
2. **2단계 (신규, canon 제안마다 1회)**: 1단계 게이트를 통과한 canon 제안 하나와, 그 제안이 건드린 패턴 ID 의 **taxonomy 절 원문**만 입력으로 준다. 출력은 아래와 같다.
   - `sections: [{ id, text }]` — 해당 `### {id}.` 절 전체(헤더 줄 포함)를 새로 쓴 텍스트. 기존 ID 면 그 절을 통째로 치환하고, taxonomy 에 없는 ID(새 패턴)면 해당 대분류(`## {대문자}.`) 절의 끝에 덧붙인다.
   - `regression: { name, input, include: [{ id, severity }], exclude: [id] }` 또는 비움 (`name === ''`).
   - 출력 스키마(strict)를 건다. 그러면 claude 폴백은 타지 않는다 (AGENTS.md §6). 실패하면 그 제안만 버린다 (`TAXONOMY_DRAFT_FAILED`).

절 경계는 코드가 정한다. `### {id}.` 줄부터 다음 `### ` 또는 `## ` 줄 직전까지다. 모델은 경계를 정하지 않는다.

### 4.2 결과를 기존 편집 형태로 환원

코드는 2단계 결과를 `taxonomyOldString`(현재 절 원문, 새 패턴이면 대분류 끝 앵커) → `taxonomyNewString` 으로 바꿔 제안에 붙인다. 이후 정본 검사·적용기는 quick-rules 와 **같은 `countMatches === 1` + `replace` 경로**를 taxonomy 에도 한 번 더 탄다. 검사 SHA 대비 stale 판정도 파일마다 한다.

### 4.3 게이트 (코드 강제)

| 게이트 | 내용 | 실패 사유 (신규 `ProposalSkipReason`) |
|---|---|---|
| ID 일치 | quick-rules 편집이 건드린 행 ID 집합(old 구간 + newString 안의 행) = 2단계 `sections` 의 ID 집합. 둘 다 비어 있지 않아야 한다 | `CANON_PAIR_MISMATCH` |
| 절 형태 | 각 `text` 첫 줄이 `### {id}. … [S…]` 꼴, 다른 `### `·`## ` 헤더를 포함하지 않음 | `CANON_PAIR_MISMATCH` |
| 보호 구역 | 「버전 관리」 절·제목 줄은 코드만 쓴다. 절 치환이 여기 닿지 않음(구조상 불가능하지만 검사) | `PROTECTED_ASSET` |
| 길이 | taxonomy 줄 수 증가 ≤ `TAXONOMY_LINE_HEADROOM`(40) | `RULEBOOK_TOO_LONG` |
| 절 크기 | `sections` text 합계 ≤ 6,000자 | `RULEBOOK_TOO_LONG` |
| 회귀 사례 | `name` 은 `^[a-z0-9][a-z0-9-]{2,60}$`, 검사 SHA 에 같은 폴더 없음, `input` 1~1,500자, include·exclude ID 는 이번 ID 집합의 부분집합, 심각도 `S1·S2·S3`, include·exclude 중 하나 이상 | 실패하면 **회귀 사례만 버리고** 제안은 살린다 (초안이라서) |
| 기존 검사 | selfcheck · severity sync · golden — 이제 taxonomy·버전 줄이 반영된 상태에서 돈다 | 기존 사유 |

### 4.4 버전 기록 (코드가 쓴다)

- 제목 `# AI 한글 티 분류 체계 v{M}.{N}` 에서 minor 를 올린다 (v2.6 → v2.7).
- `## 버전 관리` 바로 아래에 한 줄을 넣는다: `- **v{M}.{N+1}** ({KST 날짜}): {targetMetric} — {ID 목록}. 이대리 규칙 제안.`
- 정본 검사 worktree 와 적용 시점 양쪽에서 같은 순수 함수로 만든다. 적용 시점 main 이 이미 올라가 있으면 그 값에서 다시 올린다.
- 알려진 한계: 동시에 열린 제안 PR 끼리 같은 버전 번호를 쓰므로 두 번째 머지에서 충돌이 난다. 사용자 결정으로 감수한다.

### 4.5 PR

- 파일: `references/quick-rules.md`, `references/ai-tell-taxonomy.md`, (있으면) `tests/detection/<name>/input.txt`·`expect.json`.
- 커밋 접두 `docs(quick-rules):` → `docs(taxonomy):`.
- 본문에 추가: quick-rules 행과 taxonomy 절을 나란히 보인다. 사람 확인 체크리스트를 둔다.
  - 회귀 사례는 초안이다. strict 탐지기로 `check_detection.py` 대조 후 머지한다 (없으면 "회귀 사례 없음").
  - `rewriting-playbook.md`·`agents/*.md`·taxonomy 상단 장르 표의 같은 패턴 언급을 확인한다.
- `expect.json` 은 코드가 만든다: `{ note: targetMetric, include, exclude }`.

### 4.6 데이터 형태 변경

- `HumanizeResearchProposal`·`HumanizeRulePrPayload` 에 `taxonomyOldString`, `taxonomyNewString`, `regression | null` 을 추가한다. blog 제안은 빈 문자열과 null 이다.
- `HUMANIZE_RULE_PR_PAYLOAD_PATTERN` 이 새 필드를 요구한다. 이 변경 전에 만들어진 **대기 중 canon 카드**는 적용 시 형식 오류로 거절된다. 의도된 동작이다(그 카드가 바로 quick-rules 만 고치는 제안이다). 메시지는 "재실행 필요"로 바꾼다.
- 승인 카드(`humanize-research.autopilot-task.ts:94-137`)와 요약 포맷터(`humanize-research.formatter.ts:70-74`)에 "taxonomy: {ID} 절 함께 수정 · 회귀 사례 {있음/없음}" 한 줄을 붙인다.

## 5. 장애 가정 점검

| 칸 | 내용 |
|---|---|
| 유실 지점 | 2단계 결과는 AgentRun 출력(`output.proposals`)에 영속된 뒤에야 카드가 된다. 2단계 도중 프로세스가 죽으면 회차 전체가 FAILED 가 되고 기존 재실행 경로를 탄다 (변경 없음) |
| 전달 보장 | PR 생성은 기존 Preview Gate ✅ 1회 적용 — 변경 없음 |
| 재처리 | 2단계 실패 제안은 `skipped` 에 남아 요약에 보인다. **자동 재제안은 없다** — 회차는 제안별 성패와 무관하게 실린 수집물 전체로 `processed` 를 전진시킨다(`run-humanize-research.usecase.ts:327`). 정본 검사 실패와 같은 기존 동작이다 |
| 멱등성 | 같은 카드를 두 번 승인하면 브랜치 `humanize-rule/{previewId}` 가 같아 기존처럼 두 번째가 실패한다. 버전 번호는 적용 시점 main 기준으로 다시 계산되므로 재승인해도 이중 증가하지 않는다 |
| 트랜잭션 경계 | 없음 (DB 트랜잭션 안 외부 호출 없음) |
| 폭주 시 포화 | 2단계 호출이 canon 제안 수(상한 3)만큼 늘어난다. 회차당 모델 호출 최대 1 → 4 |

## 6. 범위 밖

- humanize-korean 레포 수정 (quick-rules 를 taxonomy 에서 생성하는 스크립트 등)
- playbook·에이전트 정의·장르 표의 자동 수정 (PR 체크리스트로만)
- 수집기·blog 표면 동작
- taxonomy 에만 있고 quick-rules 에 없는 패턴(S3 등)의 단독 제안

## 7. 검증

- 단위: 절 추출·치환, ID 집합 일치, 버전 줄 생성, 회귀 사례 검증, payload 패턴, 적용기 다파일 push.
- 재생: #19(A-10) 제안 입력(원장 `agent_run` 의 당시 출력)을 2단계에 넣어 taxonomy A-10 절 편집이 생성되고 정본 검사(selfcheck·severity sync·golden)를 통과하는지 본다. 실제 PR 은 만들지 않는다.
- 게이트: `pnpm verify` exit 0.
