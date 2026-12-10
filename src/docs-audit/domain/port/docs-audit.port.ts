// docs-sync-audit 포트 — 문서↔코드 동기화 점검 결과. autopilot task 가 소비.

import {
  RubricItemKey,
  RubricItemVerdict,
  RubricScore,
} from '../docs-audit-rubric.type';

// Layer 1: 결정론 게이트 (docs:check / check:env).
export interface DeterministicDriftReport {
  // drift 가 있으면 false. 깨끗하면 true.
  inSync: boolean;
  // 드리프트 명령별 사람이 읽는 사유 (예: "docs:check FAIL — docs/agent-catalog.md").
  details: string[];
}

// Layer 2 — 한 건의 문서 편집(정확·유일 매칭 search/replace).
export interface DocEdit {
  // 대상 문서에서 정확히 1회 매칭돼야 하는 원본 문자열(개행 포함 가능).
  oldString: string;
  // 치환 문자열.
  newString: string;
}

// Layer 2: optimizer 단일 산출.
export interface OptimizerOutput {
  // 수정 필요 없음이면 false (이 파일은 코드와 일치).
  needsRevision: boolean;
  filePath: string; // 대상 문서(targetDoc) 경로
  edits: DocEdit[];
  rationale: string;
}

// Layer 2: evaluator 채점. LLM 은 items 만 채우고, 나머지(RubricScore)는 scoreRubric 이 계산한다.
export interface EvaluatorVerdict extends RubricScore {
  items: RubricItemVerdict[];
}

// Layer 2: 루프가 확정한 검증된 제안.
export interface DocsRevisionProposal {
  filePath: string; // 대상 문서 경로
  edits: DocEdit[];
  rationale: string;
  score: number;
  // 통과하지 못한 필수 채점 항목 — 확정 제안이면 빈 배열. Slack 보고가 "왜 미확정인지" 로 쓴다.
  failedRequired: RubricItemKey[];
  // 필수 항목 통과로 확정(true) vs 반복캡/정체로 미확정 종료(false).
  confirmed: boolean;
}

// Layer 2 적용 산출 — DocsRevisionApplier 가 채우고 task→preview payload 로 흐른다.
// (순환 import 회피 위해 domain port 에 정의 — applier 가 여기서 import.)
export interface DocsRevision {
  files: { path: string; content: string }[];
  changedFiles: string[];
  previewText: string;
}

// DocsAuditResult 에 revision 추가(확정 제안의 적용 결과 — 없으면 null).
export interface DocsAuditResult {
  deterministic: DeterministicDriftReport;
  proposals: DocsRevisionProposal[];
  revision: DocsRevision | null;
  // Layer2 판정 대상이 된 SoT 파일 수(최근 7일 변경 + SOT_TO_DOC 매핑 보유). autopilot task 의
  // 발화 흔적(AutopilotTaskTrace)이 "판정 대상 0건이라 LLM 을 안 불렀다"를 구분하는 데 쓴다.
  candidateFileCount: number;
}

export interface DocsAuditPort {
  runAudit(): Promise<DocsAuditResult>;
}

export const DOCS_AUDIT_PORT = Symbol('DOCS_AUDIT_PORT');

// 아래 네 port 는 RunDocsAuditUseCase 가 쓰는 하위 기능이다. 모듈이 usecase 를 직접 생성하며
// 구현 인스턴스를 넘기므로 DI 토큰은 두지 않는다.

// Layer 1 결정론 게이트 실행기.
export interface DeterministicDocsCheckPort {
  check(): Promise<DeterministicDriftReport>;
}

// 최근 바뀐 SoT 문서 목록.
export interface ChangedSotFilesPort {
  recentlyChangedSotFiles(maxFiles: number): Promise<string[]>;
  // 같은 기간의 순 변경(unified diff). 기준 커밋이 없거나 git 이 실패하면 빈 문자열.
  recentSotDiff(sotFile: string): Promise<string>;
}

export interface OptimizeInput {
  filePath: string;
  codeContext: string;
  docExcerpt: string;
  evaluatorFeedback?: string;
}

export interface EvaluateInput {
  filePath: string;
  codeContext: string;
  docExcerpt: string;
  editsSummary: string;
}

// Layer 2 LLM 판정기 — optimizer 가 고칠 안을 내고 evaluator 가 채점한다.
export interface DocsJudgePort {
  optimize(input: OptimizeInput): Promise<OptimizerOutput>;
  evaluate(input: EvaluateInput): Promise<EvaluatorVerdict>;
}

// 확정된 수정 제안을 하나의 문서 수정본으로 묶는다. 묶을 것이 없으면 null.
export interface DocsRevisionPort {
  buildRevision(
    confirmed: DocsRevisionProposal[],
  ): Promise<DocsRevision | null>;
}
