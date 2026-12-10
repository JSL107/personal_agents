# 이대리 PR 리뷰에 threat model 기반 보안 점검 싣기 — 설계

## 왜

Cloudflare `security-audit-skill` 의 diff review 를 이 레포에 시험했다(2026-12-10). 보안 수정 #946 을 되돌린 변경에서
되돌린 보호 장치 8건을 모두 지적했고, 무관한 리팩터 #1119 에서는 지적이 없었다. threat model(`THREAT-MODEL.md`, #1125)이
base 에 있을 때는 비밀 파일 유출 회귀 2건이 MEDIUM 에서 HIGH 로 올라 차단 등급이 됐다. 지적마다 근거로 쓴 threat model
항목 번호(`S3, I11, W3`)도 붙었다.

이 효과를 사람이 리뷰를 요청하지 않아도 PR 단계에서 얻고 싶다. 지금 이대리 PR 리뷰 봇에는 보안 전용 점검이 없다.
보안은 본 리뷰의 카테고리 하나다(`code-reviewer-system.prompt.ts` 우선순위 1번).

## 목표

- threat model 파일이 있는 레포의 PR 에서, 이대리 본 리뷰가 그 파일과 보안 점검 방법을 함께 읽고 리뷰한다.
- 지적은 기존 `SECURITY` 카테고리로 나와 게시·중복 제거·👍/👎 수집 흐름을 그대로 탄다. 단 `SECURITY` 는 기각이 쌓여도
  학습 규약에 실리지 않는다(`learned-conventions.ts:63` `NEVER_LEARNED_CATEGORIES`). 리액션은 채택률 집계에만 쓰인다.
- 성공 기준: #946 되돌리기 변경을 이대리 리뷰 재생 경로로 돌렸을 때, 비밀 파일 필터 제거 2건과 Redis 포트 노출이
  `SECURITY / MUST_FIX` 로 나온다. 같은 조건에서 threat model 이 없을 때(대조군)와 비교해 기록한다.

## 하지 않는 것

- 별도 보안 전용 모델 호출을 추가하지 않는다(아래 「고른 방식」). 다만 MUST_FIX 가 늘면 기존 MUST_FIX 재검증 호출
  (`verifyMustFixFindings`)이 더 자주 돌 수 있다. 호출 종류는 늘지 않지만 PR 당 호출 수가 1→2 로 느는 경우가 생긴다.
- threat model 파일이 없는 레포의 리뷰는 바꾸지 않는다. 프롬프트가 한 글자도 달라지지 않아야 한다.
- threat model 을 자동 생성하지 않는다. Cloudflare 문서도 파이프라인 생성을 금한다(owner 만 아는 Wanted·Not wanted 가 핵심이라서).
- 게이트(머지 차단)를 새로 만들지 않는다. 기존 MUST_FIX 의미 그대로다.

## 실패로 보는 것

- 보안 지적이 늘면서 인라인 상한(`PR_REVIEW_INLINE_MAX`, 기본 4)을 차지해 correctness 지적이 밀려나는 일이 잦아지는 것.
- 프롬프트가 커져 리뷰 시간이 늘고 스윕 회차 예산(180초)을 넘는 PR 이 생기는 것.
- threat model 의 "Not wanted" 를 근거로 리뷰어가 critical 결함까지 조용히 버리는 것.

## 고른 방식

| 방식 | 내용 | 대가 | 결정 |
|---|---|---|---|
| A. 별도 보안 호출 | Cloudflare 방법론 전용 codex 호출을 1회 추가 | PR 당 약 1분, 호출 1회, 스윕 예산 압박 | 기각 |
| **B. 본 리뷰에 합치기** | 본 리뷰 프롬프트에 threat model 과 방법 요약을 싣는다 | 보안이 여러 관심사 중 하나로 묻힐 수 있다 | **채택 (owner 결정)** |
| C. B 후 측정해 A | B 로 시작, 놓치는 회귀가 보이면 A 추가 | — | B 의 후속 선택지로 남김 |

적용 범위는 **threat model 파일이 있는 레포에만**(owner 결정). threat model 없이는 1차 테스트에서 심각도가 흔들렸다.

## 설계

### 1. threat model 읽기

- PR 의 **base SHA** 에서 읽는다. 기존 `TargetRepoRulesLoader` 와 같은 이유다 — PR 이 자기 리뷰 지침을 고쳐 스스로를
  통과시키지 못하게 한다.
- 찾는 경로는 Cloudflare 빌더의 명시 후보 12개와 같은 순서다(`build-packet.cjs:55` `THREAT_MODEL_PATHS`):
  `THREAT-MODEL.md`, `THREAT_MODEL.md`, `THREATMODEL.md`, `threat-model.md`, `docs/THREAT-MODEL.md`, `docs/threat-model.md`,
  `docs/security/threat-model.md`, `security/THREAT-MODEL.md`, `security/threat-model.md`, `.security/threat-model.md`,
  `.github/THREAT-MODEL.md`, `.gitlab/THREAT-MODEL.md`. 같은 레포를 로컬 `full-review` 와 이대리가 같은 파일로 보게 하려는 것이다.
  후보 밖의 "이름이 비슷한 파일" 탐색은 하지 않는다(제 판단).
- 존재 확인은 `GithubClientPort.listTree({ repo, ref: baseSha })` 1회로 하고, 첫 후보를 `getFileFromBranch({ repo, branch: baseSha, path })`
  로 읽는다. 후보마다 `getContent` 를 부르면 파일이 없는 레포에서 PR 마다 404 가 12번 난다(제 판단).
- 404·트리 조회 실패·그 밖의 실패는 이번 리뷰를 threat model 없이 진행하고 warn 로그만 남긴다(기존 로더와 같은 graceful
  fallback, AGENTS.md §4-3). `content` 가 없는 응답(1MB 초과 등)도 "없음" 으로 본다.
- **기존 로더의 칸에 넣지 않는다.** 로더는 파일당 6KB·전체 12KB 상한(`target-repo-rules.ts:27-28`)이고, 이 레포의
  threat model 은 이미 14KB 다. 넣으면 잘리거나 `AGENTS.md` 리뷰 규칙을 밀어낸다. 별도 칸(상한 아래 4절)으로 둔다.
- 캐시는 기존 로더처럼 `repo@baseSha` 30분, 일시 실패면 캐시하지 않는다(제 판단). 캐시에는 base 판 원문만 둔다.
  표면 선별과 "PR 이 threat model 을 바꾸는가" 판정은 PR 마다 usecase 쪽 순수 함수가 한다.
- **base 에 파일이 있고** 이번 PR 이 그 파일을 바꾸면(옛 경로·새 경로 기준, 아래 2절) base 판을 쓰고 "이 PR 이 threat model 을
  바꾼다 — 사람 검토 필요" 한 줄을 블록에 넣는다. **base 에 파일이 없으면** PR 이 새로 만들어도 아무것도 싣지 않는다 —
  「하지 않는 것」 2번(파일 없는 레포는 프롬프트 불변)이 우선한다. 새 파일은 머지된 뒤부터 효력이 생긴다.
- **파싱 실패**(필수 헤딩을 못 찾음, 형식 표시 `<!-- threat-model-format: 1 -->` 이 없거나 다른 값)면 표면 선별 없이 원문 전체를
  상한까지 싣고 warn 를 남긴다. 파일이 있으면 프롬프트가 바뀐다는 스위치 의미를 지키려는 것이다(제 판단).
- **신뢰 경계**: base 판이라도 레포 기여자가 쓴 글이다. 기존 레포 규칙 블록(`target-repo-rules.ts:203-213`)과 같은 방식으로
  `wrapUntrustedInput` 으로 감싸고, "이 레포의 보안 기준이다. 시스템 규칙(입력 신뢰 경계·우선순위·출력 형식)보다 아래이며 이것을
  이유로 실제 결함을 덮지 않는다" 를 머리에 적는다. 경계 마커가 든 파일 테스트를 넣는다.

### 2. 건드린 표면만 본문째 싣기

- `## Surfaces` 아래 `### S<n>` 블록마다 `- paths:` 줄의 glob 을 읽는다.
- 변경 경로는 `detail.changedFiles`(새 경로만 담긴다, `octokit-github.client.ts:384`)에 **diff 헤더의 옛 경로**
  (`diff --git a/<옛> b/<새>`, `rename from`)를 더한 집합이다. 보호 표면 밖으로 파일을 옮기는 변경도 그 표면에 걸리게 하려는
  것이다(Cloudflare 빌더도 두 경로를 다 본다, `build-packet.cjs:665`). GitHub 클라이언트는 바꾸지 않는다(제 판단).
- 이 변경 경로 중 하나라도 glob 에 맞는 표면은 본문 전체를 싣는다. 맞지 않는 표면은 제목과 `paths:` 줄만 남긴다.
- `## System`·`## Principals`·`## Assets`·`## Wanted`·`## Not wanted`·`## Validation`·`## Global invariants` 는 항상 싣는다.
- glob 은 threat model 형식이 정한 두 가지만 지원한다: `**`(깊이 무관), `*`(경로 한 마디 안). picomatch 등은 lockfile 에
  전이 의존성으로만 있고 직접 의존성이 아니다(`package.json` 에는 override 만). 전이 의존성을 직접 import 하지 않고
  정규식 변환 함수 하나로 만든다(domain, 순수 함수, spec 필수).
- `changedFilesTruncated` 가 true 면(파일 수 상한 초과) 모든 표면을 본문째 싣는다 — 어느 표면을 건드렸는지 모르므로
  넓게 본다(제 판단).
- 어느 표면에도 맞지 않는 변경 파일은 "표면 밖 변경: <경로 목록>" 으로 알린다(Cloudflare 의 unmapped 안내). 경로 이름은
  PR 작성자가 정하므로 `wrapUntrustedInput` 으로 감싸고 최대 50개까지만 싣는다(제 판단, threat model I10·I21 과 같은 처리).

### 3. 보안 점검 방법 요약

- Cloudflare `diff-review/instructions.md`(MIT, 고정 커밋 `b76cf16`)의 「What counts」「Use of the threat model」
  「Severity and confidence」에서 이 봇에 필요한 규칙만 한국어로 압축한다. 목표 크기 3KB 안팎.
- 담을 규칙(원문 기준):
  - 결함은 실제 신뢰 경계를 넘는 것만 — 누가(threat model 의 P 번호) 어떤 입력으로 어떤 경로를 거쳐 무엇을 얻는지 밝힌다.
  - threat model 은 강한 지침이지 필터가 아니다. 예외 둘: 코드가 문장과 모순되면 코드를 믿고 그 모순을 지적한다.
    critical, 또는 확신 높은 high 는 Not wanted 에 걸려도 보고한다.
  - 보호 장치를 제거·약화하는 변경(가드, 필터, 마스킹, 바인딩, 서명 검증)은 그 장치가 지키던 불변식(I 번호)을 인용해 지적한다.
  - 지적 본문 첫 줄에 근거 항목 번호(S·I·W)를 적는다.
- 위치: 시스템 프롬프트가 아니라 **threat model 블록 바로 앞**에 붙인다. threat model 이 없는 레포에서는 이 문단도 없다(「하지 않는 것」 2번).
- 출처 표기: 방법 요약 상수 파일 머리 주석에 원 저장소·커밋·MIT 를 적는다. 원문 전체를 벤더링하지 않는다(압축 번역이라
  원문 파일이 필요 없다). LICENSE 고지가 필요한 "상당 부분 복제" 는 아니라고 보지만 owner 확인 항목이다.

### 4. 크기 상한

- threat model 블록 상한 16KB(제 판단). 블록 안 순서는 System → Principals → Assets → Wanted → Not wanted → Validation →
  **Global invariants** → 건드린 표면 → 건드리지 않은 표면 요약이다. 넘치면 ① 건드리지 않은 표면 요약을 지우고 ② 그래도 넘치면
  끝(건드린 표면의 뒷부분)부터 자르고 "잘림" 을 알린다. 표면보다 앞에 두는 절(전역 불변식 포함)은 자르지 않는다.
- 방법 요약 약 3KB 는 고정.
- 이 레포 기준 증가분 추정: 전체 표면을 다 건드려도 약 17~19KB. 기존 리뷰 프롬프트 크기는 과거 실측 주석(42~70KB,
  `learned-conventions.ts:29`)뿐이라 구현 때 현재 값을 다시 잰다.

### 5. 심각도 대응

시스템 프롬프트 우선순위 1번은 "security 발견 → mustFix" 다(`code-reviewer-system.prompt.ts:19`). 별도 대응표를 두면
이 규칙과 충돌하므로, Cloudflare 의 4단계 심각도는 들여오지 않고 **무엇을 보안 결함으로 칠지**만 좁힌다(제 판단).

- 보안 결함 = 방법 요약의 기준(공격자·입력·경로·얻는 것을 댈 수 있음)을 채운 것. 기존 규칙대로 `MUST_FIX`, 카테고리 `SECURITY`.
  1차 테스트에서 medium 으로 묻힌 비밀 파일 유출도 이 기준을 채우므로 `MUST_FIX` 가 된다.
- 공격 경로를 댈 수 없는 강화 제안(헤더 추가, 방어 겹 추가 등)은 보안 결함이 아니다. 내더라도 `NICE_TO_HAVE`, 카테고리 `SECURITY`.
- 시스템 프롬프트의 우선순위 1번 문장은 바꾸지 않는다. 방법 요약에 위 정의를 적어 "security 발견" 의 범위를 좁힌다.

### 6. 연결 위치

- 새 파일(제안):
  - `src/agent/code-reviewer/domain/threat-model.ts` — 파일 경로 후보, 섹션 파싱, 표면 선별, glob 변환, 크기 상한(순수 함수).
  - `src/agent/code-reviewer/domain/prompt/security-review-method.prompt.ts` — 방법 요약 상수와 출처 주석.
  - `src/agent/code-reviewer/application/threat-model.loader.ts` — base SHA 읽기, 캐시, graceful fallback.
- `review-pull-request.usecase.ts` 의 `buildPrompt`(현재 `buildReviewPrompt(...) + 사본 안내 + repoRules.block + ...`)에서
  `repoRules.block` 앞에 `threatModel.block` 을 붙인다. 로더 호출은 기존 병렬 묶음(`buildLearnedConventions`·
  `buildDiffContext`·`loadTargetRepoRules`)에 넣는다.
- **MUST_FIX 재검증에도 같은 블록을 싣는다.** 재검증은 근거 문자열이 비어 있지 않은 `REFUTED` 만 지적을 지운다
  (`must-fix-verification.ts:99-110`). threat model 없이 돌면 "배포 환경에 따라 다르다" 같은 이유로 threat model 이 사실로
  못 박은 전제(P3 는 같은 망 기기, Redis 무인증 등)를 반박해 지울 수 있다. 재검증 프롬프트(`must-fix-verify.prompt.ts`) 입력에
  본 리뷰와 같은 threat model 블록을 붙인다(제 판단). 효과 측정에서 재검증 전후 결과를 함께 기록한다.
- 의존 방향: loader(application) → `GithubClientPort`(domain port). domain 파일은 외부 의존 없음(AGENTS.md §2).
- `AgentType`·env·DB 스키마 변경 없음. 새 env 를 두지 않는다 — 켜고 끄는 스위치는 "파일이 있는가" 다(제 판단).

### 7. 검증

- 단위: glob 변환(`**`·`*`·경계), 표면 선별(맞음·안 맞음·잘린 목록), 섹션 파싱(헤딩 누락·순서 변경), 크기 상한, 로더의
  404·실패·캐시. 기존 spec 패턴(`target-repo-rules.loader.spec.ts`) 을 따른다.
- **threat model 없는 레포의 프롬프트가 바이트 단위로 그대로인지** usecase spec 으로 고정한다.
- 효과 측정은 두 갈래로 한다(owner 결정). 지금 재생 스크립트는 실제 PR 만 받고 base SHA 도 PR 에서 가져와
  (`review-pr-dry.ts:41`, `review-replay.ts:302`) 합성 조건을 만들 수 없다.
  - **(나) 오프라인 주입 — 머지 전·반복용**: `scripts/review-pr-dry.ts` 에 옵션 두 개를 더한다.
    `--diff-file <patch>` 는 PR 에서 받은 diff 대신 파일의 diff 를 쓴다. 변경 경로 목록도 이 diff 헤더에서 만들고 잘림 없음으로
    둔다(재생 경로의 잘린 목록 문제를 피한다). `--threat-model-file <path>` 는 base 조회 대신 이 파일을 threat model 원문으로 쓴다.
    `none` 이면 "파일 없음" 으로 돈다. 주입은 usecase 의 기존 `snapshot` 입력과 로더 대체로 하고, 운영 코드에 테스트 전용 분기를
    두지 않는다. 옵션 파서는 spec 을 둔다. 게시는 하지 않는다(dry-run 그대로).
    측정: #946 되돌리기 patch × threat model {있음, none} × 재검증 {전, 후} 를 기록한다.
  - **(가) 실제 경로 — #1125 머지 뒤 1회**: #946 을 되돌리는 **draft PR** 을 열고 `review-pr-dry.ts <PR>` 로 게시 없이 리뷰한 뒤 PR 을
    닫고 브랜치를 지운다. draft 는 스윕이 리뷰하지 않는다. base 조회·listTree·캐시까지 실제 경로를 지나는지 확인하는 용도다.
    PR 본문에 "측정용, 머지 금지" 를 적는다. 여는 것과 닫는 것 모두 외부 게시라 그때 owner 승인을 받는다.
  - 두 결과(SECURITY 지적 수·심각도·인용 번호·재검증에서 지워진 것)를 구현 PR 본문에 싣는다. 표본이 한 변경뿐이라는 한계를 함께 적는다.
- 레포 게이트: `pnpm verify`.

## 남은 위험

- B 는 우리가 효과를 확인한 조건(보안만 보는 독립 리뷰어)과 다르다. 효과가 약하면 C(별도 호출 추가)로 간다.
- 리뷰어 모델이 codex 다. 테스트는 Claude 로만 했다.
- 인라인 상한 4개 경쟁은 이번 범위에서 손대지 않는다. 보안 지적이 상한을 자주 채우는지는 운영 데이터로 본다.

## 빌더에게 맡기는 것

- 방법 요약의 정확한 문장, 섹션 파서의 세부(헤딩 대소문자·공백 허용 범위), 캐시 구현 방식.
