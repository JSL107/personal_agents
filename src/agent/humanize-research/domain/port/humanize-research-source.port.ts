import {
  CanonProposal,
  CollectionResult,
  Processed,
  ProposalSkipReason,
  RegressionCaseDraft,
} from '../humanize-research.type';

// 리서치 재료 수집기. 이미 처리한 항목(processed)을 받아 새 후보와 처리 표시를 돌려준다.
// 구현은 원천마다 하나씩 있고(블로그 수정 이력·arXiv·규칙 저장소 등), 토큰으로 갈라 주입한다.
export interface ResearchCollectorPort {
  collect(processed: Processed): Promise<CollectionResult>;
}

export const HUMANIZER_SIGNALS_COLLECTOR = Symbol(
  'HUMANIZER_SIGNALS_COLLECTOR',
);
export const BLOG_REVISION_COLLECTOR = Symbol('BLOG_REVISION_COLLECTOR');
export const UPSTREAM_RULE_DIFF_COLLECTOR = Symbol(
  'UPSTREAM_RULE_DIFF_COLLECTOR',
);
export const ARXIV_ABSTRACT_COLLECTOR = Symbol('ARXIV_ABSTRACT_COLLECTOR');
export const CANON_LOG_COLLECTOR = Symbol('CANON_LOG_COLLECTOR');
export const REVIEW_CANDIDATE_COLLECTOR = Symbol('REVIEW_CANDIDATE_COLLECTOR');

export interface CanonCheckResult {
  reason: ProposalSkipReason | null;
  baseSha: string;
  ruleIds: string[];
  // 검사 SHA 에 같은 사례 폴더가 이미 있으면 null — 사례만 버리고 제안은 통과시킨다.
  regression: RegressionCaseDraft | null;
}

export const CANON_CHECK_PORT = Symbol('CANON_CHECK_PORT');

// 규칙 제안을 규칙 저장소의 canon 검사에 돌려 통과 여부를 판정한다.
export interface CanonCheckPort {
  check(proposal: CanonProposal): Promise<CanonCheckResult>;
}
