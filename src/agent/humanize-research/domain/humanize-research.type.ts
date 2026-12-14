export enum HumanizeResearchSource {
  HUMANIZER = 'HUMANIZER',
  BLOG = 'BLOG',
  UPSTREAM = 'UPSTREAM',
  ARXIV = 'ARXIV',
  CANON_LOG = 'CANON_LOG',
  // 스킬 strict 실행의 naturalness-reviewer 가 낸 미분류 후보(장부 tasks/review-candidates.jsonl).
  REVIEW_CANDIDATE = 'REVIEW_CANDIDATE',
}

export enum CollectionStatus {
  OK = 'OK',
  EMPTY = 'EMPTY',
  FAILED = 'FAILED',
}

export enum ProposalSkipReason {
  INVALID_SHAPE = 'INVALID_SHAPE',
  NO_EVIDENCE = 'NO_EVIDENCE',
  OVER_LIMIT = 'OVER_LIMIT',
  EVIDENCE_SOURCE_MISMATCH = 'EVIDENCE_SOURCE_MISMATCH',
  FILE_NOT_ALLOWED = 'FILE_NOT_ALLOWED',
  UNSAFE_BLOG_LITERAL = 'UNSAFE_BLOG_LITERAL',
  MATCH_NOT_UNIQUE = 'MATCH_NOT_UNIQUE',
  OUTSIDE_EDITABLE_SURFACE = 'OUTSIDE_EDITABLE_SURFACE',
  DELETE_NOT_ALLOWED = 'DELETE_NOT_ALLOWED',
  PROTECTED_ASSET = 'PROTECTED_ASSET',
  RULEBOOK_TOO_LONG = 'RULEBOOK_TOO_LONG',
  SELFCHECK_FAILED = 'SELFCHECK_FAILED',
  SEVERITY_SYNC_FAILED = 'SEVERITY_SYNC_FAILED',
  GOLDEN_FAILED = 'GOLDEN_FAILED',
  CANON_CHECK_ERROR = 'CANON_CHECK_ERROR',
  WEAK_REVIEW_EVIDENCE = 'WEAK_REVIEW_EVIDENCE',
  // fast(quick-rules) 편집과 strict(taxonomy) 절의 패턴 ID 가 맞지 않거나 절 형태가 틀림.
  CANON_PAIR_MISMATCH = 'CANON_PAIR_MISMATCH',
  TAXONOMY_DRAFT_FAILED = 'TAXONOMY_DRAFT_FAILED',
}

export enum UpstreamRangeKind {
  ANCESTOR = 'ANCESTOR',
  RECENT = 'RECENT',
}

// 윤문 리뷰 후보의 반복 근거. 게이트가 "실행 2곳 이상 또는 한 문서 3회 이상"을 검사한다.
export interface ReviewCandidateMeta {
  run: string;
  frequency: number | null;
}

export interface CollectedItem {
  id: string;
  source: HumanizeResearchSource;
  text: string;
  review?: ReviewCandidateMeta;
}

export interface CollectionResult {
  source: HumanizeResearchSource;
  status: CollectionStatus;
  items: CollectedItem[];
  error?: string;
}

export interface Processed {
  humanizerMaxRunId: string | null;
  blogPostIds: string[];
  upstreamHead: string | null;
  canonHead: string | null;
  arxivIds: string[];
  reviewCandidateIds: string[];
}

// 값은 모델 출력 JSON 의 target 문자열과 같다.
export enum ProposalTarget {
  CANON = 'canon',
  BLOG = 'blog',
}

export interface EnforcementGap {
  ruleId: string;
  evidence: string[];
}

export interface HumanizeResearchProposal {
  target: ProposalTarget;
  file: string;
  oldString: string;
  newString: string;
  targetMetric: string;
  rationale: string;
  evidence: string[];
  // 바뀐 규칙을 적용하면 문장이 어떻게 달라지는지 보여 주는 예문 한 쌍. 승인 카드 표시 전용이라
  // PR 내용에는 쓰지 않는다. 파서가 형태가 맞을 때만 남기므로 없을 수 있다(이 필드 도입 전 카드 포함).
  exampleBefore?: string;
  exampleAfter?: string;
}

export interface TextEdit {
  oldString: string;
  newString: string;
}

// 값은 humanize-korean expect.json 의 심각도 문자열과 같다.
export enum DetectionSeverity {
  S1 = 'S1',
  S2 = 'S2',
  S3 = 'S3',
}

export interface RegressionCaseInclude {
  id: string;
  severity: DetectionSeverity;
}

// humanize-korean tests/detection/<name>/ 사례 초안. 탐지기 대조는 사람이 한다.
export interface RegressionCaseDraft {
  name: string;
  input: string;
  include: RegressionCaseInclude[];
  exclude: string[];
}

export interface TaxonomySectionDraft {
  id: string;
  text: string;
}

// strict 정본(taxonomy) 짝까지 갖춘 제안. blog 제안은 빈 배열과 null 이다.
export interface CanonProposal extends HumanizeResearchProposal {
  taxonomyEdits: TextEdit[];
  regression: RegressionCaseDraft | null;
  // 2단계가 절 안 버전 표기에 쓴 「다음 버전」. 적용 시점 정본 버전이 그 사이 올랐으면 이 값을 고쳐 쓴다.
  taxonomyVersion: string | null;
}

export interface GatedProposal extends CanonProposal {
  baseSha: string | null;
  ruleIds: string[];
}

export interface SkippedHumanizeResearchProposal {
  proposal: Record<string, unknown>;
  reason: ProposalSkipReason;
}

export interface ConstrainedProposals {
  proposals: HumanizeResearchProposal[];
  skipped: SkippedHumanizeResearchProposal[];
}

export interface ParsedResearchOutput {
  enforcementGaps: EnforcementGap[];
  proposals: unknown[];
  injectionNotices: string[];
}

export interface SourceStatus {
  source: HumanizeResearchSource;
  status: CollectionStatus;
  itemCount: number;
  error?: string;
}

export interface HumanizeResearchOutput {
  enforcementGaps: EnforcementGap[];
  sources: SourceStatus[];
  droppedForBudget: string[];
  proposals: GatedProposal[];
  skipped: SkippedHumanizeResearchProposal[];
  injectionNotices: string[];
  processed: Processed;
}

export interface HumanizeResearchRunResult {
  output: HumanizeResearchOutput;
  modelUsed: string;
  skippedForNoSources: boolean;
  included: CollectedItem[];
}

export interface ResearchInputSelection {
  quickRules: string;
  prompt: string;
  included: CollectedItem[];
  droppedForBudget: string[];
}

export interface UpstreamRange {
  kind: UpstreamRangeKind;
  args: string[];
}

export interface UpstreamCommit {
  hash: string;
  subject: string;
  patch: string;
}

export interface UpstreamSelection {
  text: string;
  lastHash: string;
  deferredCount: number;
}

export interface ArxivFields {
  id: string;
  title: string;
  summary: string;
  published: string;
}

export interface ArxivEntry {
  id: string;
  title: string;
  summary: string;
  published: Date;
}

export interface GitResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}
