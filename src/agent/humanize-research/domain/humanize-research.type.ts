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

export interface GatedProposal extends HumanizeResearchProposal {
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
