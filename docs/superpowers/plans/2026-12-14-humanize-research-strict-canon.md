# humanize-research 정본 제안 fast·strict 정합 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 정본(canon) 제안이 quick-rules 행과 같은 패턴 ID 의 taxonomy 절을 한 PR 로 함께 고치고, 회귀 사례 초안과 버전 줄을 붙이게 한다.

**Architecture:** 1단계(기존 모델 호출)는 quick-rules 행 편집을 그대로 낸다. 게이트를 통과한 canon 제안마다 2단계 호출(`TaxonomyDraftService`)이 해당 taxonomy 절 원문을 보고 절 전체를 다시 쓰고 회귀 사례 초안을 낸다. 코드가 이를 `TextEdit[]`(oldString→newString)로 환원해 기존 `countMatches === 1` + `replace` 경로를 taxonomy 에도 태운다. 버전 줄은 순수 함수가 검사 worktree 와 PR 생성 시점에 같은 규칙으로 찍는다.

**Tech Stack:** NestJS 11, TypeScript, ts-pattern, jest, codex/claude CLI(ModelRouter), Octokit

**Spec:** `docs/superpowers/specs/2026-12-14-humanize-research-strict-canon-design.md`

## Global Constraints

- 작업 위치: `~/worktrees/humanize-strict-canon` (ASCII 경로, AGENTS.md §1·§8), 브랜치 `feat/humanize-research-strict-canon`, base `origin/main`.
- **commit 단계는 사용자가 요청했을 때만 실행한다** (AGENTS.md §7 #1). 계획의 commit 단계는 메시지 초안이다.
- 외부 레포 `JSL107/humanize-korean` 은 읽기만 한다.
- 새 `AgentType` 을 만들지 않는다 — 2단계도 `AgentType.HUMANIZE_RESEARCH`.
- 2단계 호출은 `outputSchema` 를 건다(→ claude 폴백 없음, AGENTS.md §6).
- 파일 상수: `TAXONOMY_RULES_FILE = 'references/ai-tell-taxonomy.md'`, `DETECTION_CASE_DIRECTORY = 'tests/detection'`.
- `TAXONOMY_LINE_HEADROOM = 40`, 회귀 사례 `name` 정규식 `^[a-z0-9][a-z0-9-]{2,60}$`, `input` 1~1,500자, 심각도 `S1|S2|S3`.
- 버전: 제목 `# AI 한글 티 분류 체계 v{M}.{N}` 의 minor +1. 줄 형식 `- **v{M}.{N+1}** ({YYYY-MM-DD KST}): {targetMetric} — {ID·ID}. 이대리 규칙 제안.` 을 `## 버전 관리` 다음 빈 줄 뒤 첫 줄로 넣는다.
- 커밋 접두(정본 PR): `docs(taxonomy): `.
- 코드 스타일: CODE_RULES.md — `catch (error)`, 단일 라인 if 금지, 인라인 반환 타입 금지, 신뢰 경계에서 `isRecord` 로 좁힘(§3-15).
- 완료 조건: `pnpm verify` exit 0.

## Review Focus

1. **로컬 클론이 origin/main 보다 뒤처짐** (작성 당시 뒤처졌다고 봤으나 오독이었다 — 구현 시점 로컬 `af1dc46` 은 origin/main 과 같았다. 클론이 뒤처지는 경우에 대비한 방어로 남긴다) — 2단계는 로컬 taxonomy 로 `taxonomyEdits.oldString` 을 만들고, 정본 검사가 SHA 파일에서 다시 `countMatches === 1` 을 판정해 `MATCH_NOT_UNIQUE` 로 떨어뜨려야 한다. → Task 4 테스트 `rejects taxonomy edit that does not match checked SHA`.
2. **quick-rules 편집이 두 행(A-10·A-11)을 동시에 건드림** — 2단계 `sections` 도 두 ID 여야 통과하고, 절이 둘이면 `TextEdit` 도 둘이다. → Task 2 `accepts two adjacent rows with two sections`.
3. **새 패턴 행 추가**(taxonomy 에 없는 ID) — 대분류 마지막 절 뒤에 붙고, 대분류가 없으면 `CANON_PAIR_MISMATCH`. → Task 1 `appends new section after last section of its category`.
4. **모델이 절 text 안에 다른 `### ` 헤더나 `## 버전 관리` 를 넣음** — 절 경계를 넘는 치환은 `CANON_PAIR_MISMATCH`. → Task 2 `rejects section text containing another heading`.
5. **옛 형식 대기 카드 승인** — canon 인데 `taxonomyEdits` 가 없거나 비면 "재실행 필요" 메시지로 거절. **옛 blog 카드는 그대로 적용된다**(새 필드는 blog 에 선택). → Task 5 `rejects legacy canon payload with rerun message`, `applies legacy blog payload without new fields`.
6. **같은 대분류에서 마지막 절 수정 + 새 패턴 추가, 또는 새 패턴 둘** — 앵커가 겹쳐 순차 치환이 깨지면 안 된다. → Task 1 `merges edits sharing the same anchor`.
7. **대분류 마지막 절 뒤 구분선 `---`** (예: A-19 뒤, taxonomy 사본 240행) — 절 치환·새 절 추가가 구분선을 지우거나 구분선 뒤에 붙으면 안 된다. → Task 1 `keeps category separator`.

알려진 한계(이번 범위 밖, 기존 동작): `pushBranchAndOpenPr` 는 push 시점의 main HEAD 를 부모로 삼는다(`octokit-github.client.ts:870-885`). 그래서 stale 판정과 push 사이 수 초 안에 main 이 바뀌면 검사하지 않은 기준 위에 커밋된다. quick-rules 단독 제안 때부터 같은 경로다.

---

### Task 0: worktree 준비

- [ ] `git -C <메인 트리> fetch origin && git worktree add ~/worktrees/humanize-strict-canon -b feat/humanize-research-strict-canon origin/main`
- [ ] 의존성: `worktree-cow-seed` 스킬의 `prepare` 로 `pnpm install` 을 감싼다. `.env` 를 메인 트리에서 복사한다(AGENTS.md §8).
- [ ] 기준선: `pnpm test -- src/agent/humanize-research` PASS 확인.

### Task 1: taxonomy 절 도메인 함수

**Files:**
- Create: `src/agent/humanize-research/domain/taxonomy-section.ts`
- Test: `src/agent/humanize-research/domain/taxonomy-section.spec.ts`
- Modify: `src/agent/humanize-research/domain/humanize-research.type.ts` (타입 추가)

**Interfaces:**
- Produces (type.ts):
  - `interface TextEdit { oldString: string; newString: string }`
  - `type DetectionSeverity = 'S1' | 'S2' | 'S3'`
  - `interface RegressionCaseDraft { name: string; input: string; include: { id: string; severity: DetectionSeverity }[]; exclude: string[] }`
  - `interface TaxonomySectionDraft { id: string; text: string }`
- Produces (taxonomy-section.ts):
  - `TAXONOMY_RULES_FILE`, `TAXONOMY_LINE_HEADROOM`
  - `extractTaxonomySection({ taxonomy, id }: { taxonomy: string; id: string }): string | null` — `### {id}.` 줄부터 다음 `### ` 또는 `## ` 줄 직전까지. 끝의 빈 줄과 대분류 구분선 `---` 줄은 절에서 뺀다(대분류 마지막 절 뒤에 `---` 가 있다).
  - `buildTaxonomyEdits({ taxonomy, sections }: { taxonomy: string; sections: TaxonomySectionDraft[] }): TextEdit[] | null` — 기존 ID 는 절 원문→text. 없는 ID 는 `## {id 첫 글자}.` 대분류의 마지막 `### ` 절이 앵커다. **같은 앵커를 쓰는 편집은 하나로 합친다**: oldString = 앵커 절 원문, newString = (그 절이 수정 대상이면 수정본, 아니면 원문) + `\n\n` + 새 절들(sections 순서). 대분류를 못 찾으면 `null`.
  - `stampTaxonomyVersion({ taxonomy, targetMetric, ruleIds, date }: { taxonomy: string; targetMetric: string; ruleIds: string[]; date: string }): string` — 제목 접두 `# AI 한글 티 분류 체계 v{M}.{N}` 의 minor +1(뒤 `(Korean AI-Tell Taxonomy)` 는 보존)과 버전 줄 삽입. `targetMetric` 은 공백류를 한 칸으로 접어 한 줄로 만든다. 제목이나 `## 버전 관리` 가 없으면 throw(정본 형식이 바뀐 것이라 조용히 넘기지 않는다).
  - `kstDate(now: Date): string` — `YYYY-MM-DD`.

- [ ] **Step 1: 실패 테스트** (픽스처는 `### A-10. … [S2] · 근거:observed` 두 절 + `## B.` 대분류 + `## 버전 관리` 를 담은 미니 taxonomy 문자열)
  - `extracts section until next heading` — `extractTaxonomySection({id:'A-10'})` 이 A-11 헤더를 포함하지 않고, 없는 ID 는 `null`.
  - `replaces existing section` — `buildTaxonomyEdits` 결과 `[{oldString: A-10 절, newString: 새 text}]`.
  - `appends new section after last section of its category` — `A-99` 는 A 대분류 마지막 절 뒤(구분선 `---` 앞)에, `K-1` 은 `null`.
  - `keeps category separator` — 픽스처의 A 마지막 절 뒤 `\n\n---\n\n## B.` 가 치환·추가 후에도 그대로.
  - `merges edits sharing the same anchor` — A 마지막 절(A-11) 수정 + `A-98`·`A-99` 추가 → `TextEdit` 1개, newString 이 `수정된 A-11\n\nA-98\n\nA-99`.
  - `stamps next minor version` — `# AI 한글 티 분류 체계 v2.6 (Korean AI-Tell Taxonomy)` → `v2.7 (Korean AI-Tell Taxonomy)`, `## 버전 관리\n\n- **v2.7** (2026-12-14): 지표 — A-10. 이대리 규칙 제안.\n- **v2.6**` 순서. `targetMetric` 에 개행이 있으면 한 줄로 접힌다.
  - `throws when version section missing`.
- [ ] **Step 2:** `pnpm test -- taxonomy-section` → FAIL (모듈 없음)
- [ ] **Step 3:** 구현
- [ ] **Step 4:** `pnpm test -- taxonomy-section` → PASS
- [ ] **Step 5 (요청 시):** `feat(humanize-research): taxonomy 절 추출·치환·버전 함수`

### Task 2: 2단계 프롬프트·파서·게이트

**Files:**
- Create: `src/agent/humanize-research/domain/prompt/humanize-taxonomy-draft.prompt.ts`
- Create: `src/agent/humanize-research/domain/taxonomy-draft.ts`
- Test: `src/agent/humanize-research/domain/taxonomy-draft.spec.ts`
- Modify: `src/agent/humanize-research/domain/humanize-research.type.ts:17-34` (`ProposalSkipReason` 에 `CANON_PAIR_MISMATCH`, `TAXONOMY_DRAFT_FAILED`)
- Modify: `src/slack/format/humanize-research.formatter.ts:27-44` (`SKIP_LABELS` 에 `'strict 정본 짝 불일치'`, `'strict 정본 초안 실패'` — `Record` 라 안 넣으면 빌드가 끊긴다)
- Modify: `src/agent/humanize-research/domain/proposal-gate.ts:151-179` (`findQuickRuleIds` 옆에 `touchedQuickRuleIds`)

**Interfaces:**
- Consumes: Task 1 타입·`extractTaxonomySection`·`buildTaxonomyEdits`·`TAXONOMY_LINE_HEADROOM`
- Produces:
  - `HUMANIZE_TAXONOMY_DRAFT_SYSTEM_PROMPT: string`, `HUMANIZE_TAXONOMY_DRAFT_OUTPUT_SCHEMA: OutputJsonSchema` — 출력 `{ sections: [{id, text}], regression: {name, input, include:[{id, severity}], exclude:[]} }`. 회귀 사례가 없으면 `name: ''`. strict 라 모든 속성 required.
  - `buildTaxonomyDraftPrompt({ proposal, currentSections }: { proposal: HumanizeResearchProposal; currentSections: TaxonomySectionDraft[] }): string` — 제안의 quick-rules 전/후 행, rationale, targetMetric, 현재 절 원문(새 ID 면 같은 대분류 마지막 절을 "형식 참고"로)을 경계로 감싸 `UNTRUSTED_INPUT_NOTICE` 와 함께.
  - `parseTaxonomyDraft(text: string): { sections: TaxonomySectionDraft[]; regression: RegressionCaseDraft | null } | null` — 형태가 틀리면 `null`. `regression.name === ''` 은 `null`.
  - `touchedQuickRuleIds({ quickRules, oldString, newString }): string[]` — `findQuickRuleIds` 결과 ∪ newString 안의 `^\| X-n \|` 행 ID, 중복 제거·정렬.
  - `gateTaxonomyDraft({ quickRuleIds, sections, taxonomy }): { edits: TextEdit[] } | { reason: ProposalSkipReason }` — ①`quickRuleIds` 비어 있음 ②ID 집합 불일치 ③`text` 첫 줄이 `^### {id}\. .*\[S` 가 아님 ④`text` 안에 둘째 `### ` 또는 `## ` 줄, 또는 `---` 줄 ⑤`buildTaxonomyEdits` 가 `null` ⑥줄 수 증가 > `TAXONOMY_LINE_HEADROOM` ⑦`sections` text 합계 > `TAXONOMY_SECTION_TEXT_LIMIT`(6,000자 — 줄 수 제한은 긴 한 줄을 못 막는다) → ①~⑤ `CANON_PAIR_MISMATCH`, ⑥⑦ `RULEBOOK_TOO_LONG`.
  - `checkRegressionCase({ regression, ruleIds }): RegressionCaseDraft | null` — 형식만 본다. 통과하면 그대로, 아니면 `null`(제안은 살림). **이름 중복은 여기서 보지 않는다** — 로컬 클론이 뒤처져 있을 수 있어 Task 4 가 검사 SHA 에서 본다.

- [ ] **Step 1: 실패 테스트**
  - `accepts matching ids` / `accepts two adjacent rows with two sections` / `rejects when quick-rules edit touches no pattern row` / `rejects id set mismatch` / `rejects section text containing another heading` / `rejects header without severity tag` → 기대 reason 단언
  - `touchedQuickRuleIds includes rows added in newString` (`| A-99 |` 추가 시 `['A-10','A-99']`)
  - `parseTaxonomyDraft returns null on malformed json` / `maps empty regression name to null`
  - `rejects oversized section text` → `RULEBOOK_TOO_LONG`
  - `checkRegressionCase` 표 테스트: 대문자 이름, 1,501자 input, 집합 밖 ID, `S4`, include·exclude 둘 다 빔 → 전부 `null`
- [ ] **Step 2:** `pnpm test -- taxonomy-draft proposal-gate` → FAIL
- [ ] **Step 3:** 구현 (+ enum·SKIP_LABELS)
- [ ] **Step 4:** PASS, `pnpm typecheck` green
- [ ] **Step 5 (요청 시):** `feat(humanize-research): strict 정본 2단계 초안 파서·게이트`

### Task 3: 2단계 서비스와 usecase 연결

**Files:**
- Create: `src/agent/humanize-research/application/taxonomy-draft.service.ts`
- Test: `src/agent/humanize-research/application/taxonomy-draft.service.spec.ts`
- Modify: `src/agent/humanize-research/application/run-humanize-research.usecase.ts:285-330` (canon 제안을 검사 전에 2단계로 보냄), `:398-406` (`readRulesFile(path)` 로 일반화해 taxonomy 도 읽음)
- Modify: `src/agent/humanize-research/domain/humanize-research.type.ts:95-98`
- Modify: `src/agent/humanize-research/domain/prompt/humanize-research.prompt.ts:14-17` (1단계 지시 추가)
- Modify: `src/agent/humanize-research/humanize-research.module.ts:26-36` (provider 등록)
- Test: `src/agent/humanize-research/application/run-humanize-research.usecase.spec.ts`

**Interfaces:**
- Consumes: Task 2 전부
- Produces:
  - type.ts: `interface CanonProposal extends HumanizeResearchProposal { taxonomyEdits: TextEdit[]; regression: RegressionCaseDraft | null }`, `GatedProposal extends CanonProposal { baseSha; ruleIds }` (blog 는 `taxonomyEdits: []`, `regression: null`)
  - `TaxonomyDraftService.draft({ proposal, quickRules, taxonomy }: {...}): Promise<CanonProposal | ProposalSkipReason>` — `modelRouter.route({ agentType: AgentType.HUMANIZE_RESEARCH, request: { systemPrompt, prompt, outputSchema } })`. 모델 예외·파싱 실패 → `TAXONOMY_DRAFT_FAILED`(예외는 warn 로그 후 삼키지 않고 reason 으로 환원).
  - usecase: 정본 검사 결과의 `regression` 으로 제안의 `regression` 을 덮어쓴다(Task 4 — 이름 중복은 검사 SHA 기준).
- 1단계 프롬프트에 추가할 문장(정확히): `'canon 제안은 quick-rules 표의 패턴 행(| X-n |)을 바꾸는 것이어야 한다. strict 정본(ai-tell-taxonomy.md)의 같은 패턴 절은 다음 단계에서 같은 기준으로 고쳐진다. 패턴 행이 아닌 문단·체크리스트 편집은 제안하지 마라.'`

- [ ] **Step 1: 실패 테스트**
  - service: `returns canon proposal with edits` (모델 mock 이 올바른 JSON), `returns TAXONOMY_DRAFT_FAILED when model throws`, `returns CANON_PAIR_MISMATCH from gate`, `drops invalid regression but keeps proposal`
  - usecase: `canon proposal skipped with draft reason never reaches canon check` (canonCheck mock 호출 0회), `blog proposal gets empty taxonomyEdits`
- [ ] **Step 2:** FAIL 확인
- [ ] **Step 3:** 구현
- [ ] **Step 4:** `pnpm test -- humanize-research` PASS, `pnpm build && node --env-file=.env scripts/check-di.cjs` green
- [ ] **Step 5 (요청 시):** `feat(humanize-research): canon 제안에 strict 정본 절을 함께 생성한다`

### Task 4: 정본 검사기가 taxonomy·버전·회귀 사례를 반영

**Files:**
- Modify: `src/agent/humanize-research/domain/port/humanize-research-source.port.ts:33-35` (`check(proposal: CanonProposal)`)
- Modify: `src/agent/humanize-research/infrastructure/canon-check.runner.ts:71-86`
- Test: `src/agent/humanize-research/infrastructure/canon-check.runner.spec.ts`

**Interfaces:**
- Consumes: `stampTaxonomyVersion`, `kstDate`, `TAXONOMY_RULES_FILE`, `countMatches`
- Produces: `CanonCheckResult` 에 `regression: RegressionCaseDraft | null` 추가 — 검사 SHA 의 `tests/detection/{name}` 이 이미 있으면 `null`(제안은 통과, 사례만 버림).
- 동작: quick-rules 기존 게이트 후, 각 `taxonomyEdits` 를 SHA 파일에서 `countMatches === 1` 확인(아니면 `MATCH_NOT_UNIQUE`) → 치환 → `stampTaxonomyVersion` → 쓰기. `regression` 이 있으면 `tests/detection/{name}/input.txt`·`expect.json`(`buildExpectJson` — Task 5 와 공유하므로 `taxonomy-section.ts` 에 `buildDetectionCaseFiles({ regression, targetMetric }): { path: string; content: string }[]` 로 둔다)을 쓴다. 이후 selfcheck·severity sync·golden 은 그대로.

- [ ] **Step 1: 실패 테스트** — `writes taxonomy edit and version before severity sync` (writeFile mock 인자로 taxonomy 에 새 절·v2.7 포함 단언), `rejects taxonomy edit that does not match checked SHA` → `MATCH_NOT_UNIQUE`, `writes detection case files when regression present`, `drops regression whose case directory exists at checked SHA` (결과 `reason === null`, `regression === null`)
- [ ] **Step 2–4:** FAIL → 구현 → PASS
- [ ] **Step 5 (요청 시):** `feat(humanize-research): 정본 검사에 taxonomy·버전·회귀 사례 반영`

### Task 5: PR 적용기와 payload

**Files:**
- Modify: `src/agent/humanize-research/domain/humanize-rule-pr.type.ts:9-37`
- Modify: `src/agent/humanize-research/infrastructure/humanize-rule-pr.applier.ts:49-117,146-211`
- Test: `src/agent/humanize-research/infrastructure/humanize-rule-pr.applier.spec.ts`

**Interfaces:**
- payload 추가: `taxonomyEdits?: TextEdit[]`, `regression?: RegressionCaseDraft | null` — 패턴에서 **선택**(`P.optional`)으로 둔다. 옛 blog 카드에는 이 필드가 없어서 필수로 두면 함께 거절된다. canon 의 필수 여부는 아래 동작에서 코드로 판정한다. 패턴: `P.optional(P.array({ oldString: P.string, newString: P.string }))`, `P.optional(P.union(null, { name: P.string, input: P.string, include: P.array({ id: P.string, severity: P.string }), exclude: P.array(P.string) })`.
- 동작:
  - 패턴 불일치는 기존 메시지 그대로. canon 인데 `taxonomyEdits` 가 없거나 비었으면 → `PreviewActionException` 메시지 `'옛 형식 정본 제안입니다. strict 정본이 빠져 있어 적용하지 않습니다 — 회차를 재실행하세요.'`
  - canon 파일 목록: quick-rules, taxonomy. 각각 main 내용이 검사 SHA 내용과 같아야 함(stale 판정 파일별) → 편집 적용 → taxonomy 에 `stampTaxonomyVersion(date: kstDate(new Date()))` → 승인 시 재검사 결과의 `regression`(검사 SHA 기준 이름 중복 제거됨)으로 `buildDetectionCaseFiles` 추가.
  - `readCheckedCanonContent` 는 `Record<path, content>` 를 돌려주도록 바꾼다.
  - 커밋 접두 `docs(taxonomy): `.
  - PR 본문(`buildPrBody`)에 추가: `strict 정본 함께 수정: {ID 목록}`, 각 taxonomy 편집 후 문구, 회귀 사례 `있음(tests/detection/{name}) — 초안, strict 탐지기로 check_detection.py 대조 후 머지` 또는 `없음`, 체크리스트 `- [ ] rewriting-playbook.md·agents/*.md·taxonomy 상단 장르 표의 같은 패턴 언급 확인`. `PR_BODY_CAP` 은 유지.

- [ ] **Step 1: 실패 테스트** — `pushes quick-rules, taxonomy and detection case files`, `rejects legacy canon payload with rerun message`, `applies legacy blog payload without new fields`, `throws STALE_PROPOSAL when taxonomy changed after check`, `commit subject uses docs(taxonomy)`, `pr body lists strict ids and regression draft note`
- [ ] **Step 2–4:** FAIL → 구현 → PASS
- [ ] **Step 5 (요청 시):** `feat(humanize-research): 정본 PR 에 taxonomy·회귀 사례를 함께 싣는다`

### Task 6: 승인 카드·요약

**Files:**
- Modify: `src/autopilot/infrastructure/tasks/humanize-research.autopilot-task.ts:93-140`
- Modify: `src/slack/format/humanize-research.formatter.ts:66-76`
- Test: `src/autopilot/infrastructure/tasks/humanize-research.autopilot-task.spec.ts`, `src/slack/format/humanize-research.formatter.spec.ts`

- 카드(`slackText`·`previewText`): canon 이면 taxonomy 편집마다 `strict 이전:`·`strict 바뀐:` 을 **자르지 않고** escape 해 붙인다(같은 파일 주석의 원칙 — PR 에 커밋되는 문구는 카드에서 자르지 않는다). 회귀 사례가 있으면 `회귀 사례 초안: {name} — {input}` 한 줄, 없으면 `회귀 사례 없음`.
- 요약: canon 제안 줄 끝에 ` (+strict {ID 목록})`.

- [ ] **Step 1: 실패 테스트** — `canon card shows full taxonomy before/after`, `canon card shows regression draft line`, `blog card has no strict lines`, `summary appends strict ids`
- [ ] **Step 2–4:** FAIL → 구현 → PASS
- [ ] **Step 5 (요청 시):** `feat(humanize-research): 승인 카드에 strict 정본 변경을 보인다`

### Task 7: 재생 검증과 완료 게이트

- [ ] **Step 1:** 원장에서 #19(A-10) 제안을 찾는다 — postgres MCP 로 `agent_run` 중 `agent_type='HUMANIZE_RESEARCH'` 이고 `output::text LIKE '%A-10%'` 인 최근 성공 회차의 `output->'proposals'` 원소.
- [ ] **Step 2:** scratchpad 스크립트(커밋하지 않음)로 `scripts/humanize-research.ts` 와 같은 모듈 구성의 application context 를 띄운다. 그 안에서 `TaxonomyDraftService.draft` → `CanonCheckRunner.check` 만 호출한다. **`RunHumanizeResearchUsecase.execute` 는 부르지 않는다** — 회차를 기록해 다음 cron 의 수집 커서(`processed`)를 전진시키기 때문이다. 로컬 클론 대신 origin/main 기준이 되게, 입력 quick-rules·taxonomy 는 `git -C ~/.claude/skills/humanize-korean show origin/main:<path>` 로 읽는다.
  - 주의: #19 는 이미 머지됐고 #22 가 정합을 마쳤다. 그래서 oldString 이 지금 main 에 없을 수 있다. 그러면 같은 A-10 행을 현재 main 문구로 다시 쓴 합성 제안(임계 4회+ → 5회+)으로 재생한다.
  - 기대: 반환 `CanonProposal.taxonomyEdits[0].oldString` 이 `### A-10.` 로 시작. `check` 결과 `reason === null` 이거나, 실패하면 그 사유를 그대로 보고한다.
- [ ] **Step 3:** `pnpm verify` → exit 0 (파이프 없이 실행).
- [ ] **Step 4:** 구현과 분리된 리뷰 패스(메인 루프 판정 + 필요 시 `codex review`) — Blocker/Should Fix 보고.
- [ ] **Step 5 (요청 시):** PR 생성 전 사용자 확인.
