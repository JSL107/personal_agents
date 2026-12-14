import { P } from 'ts-pattern';

import {
  DetectionSeverity,
  ProposalTarget,
  RegressionCaseDraft,
  TextEdit,
} from './humanize-research.type';

export const CANON_REPO = 'JSL107/humanize-korean';
export const BLOG_REPO = 'JSL107/personal_agents';
export const RULE_LINKS_FILE = 'src/humanize/domain/humanize-rule-links.ts';

export interface HumanizeRulePrPayload {
  target: ProposalTarget;
  repo: string;
  baseBranch: string;
  baseSha: string | null;
  file: string;
  oldString: string;
  newString: string;
  rationale: string;
  targetMetric: string;
  evidence: string[];
  evidenceExcerpts: string[];
  linkedBlogText: string | null;
  // strict 정본 짝. 이 필드 도입 전 카드에는 없다 — blog 는 없어도 되고, canon 은 applier 가 거절한다.
  taxonomyEdits?: TextEdit[];
  regression?: RegressionCaseDraft | null;
  taxonomyVersion?: string | null;
}

const SEVERITY_PATTERN = P.union(
  DetectionSeverity.S1,
  DetectionSeverity.S2,
  DetectionSeverity.S3,
);
const TEXT_EDIT_PATTERN = { oldString: P.string, newString: P.string };
const REGRESSION_PATTERN = {
  name: P.string,
  input: P.string,
  include: P.array({ id: P.string, severity: SEVERITY_PATTERN }),
  exclude: P.array(P.string),
};

export const HUMANIZE_RULE_PR_PAYLOAD_PATTERN = {
  target: P.union(ProposalTarget.CANON, ProposalTarget.BLOG),
  repo: P.string,
  baseBranch: P.string,
  baseSha: P.union(P.string, null),
  file: P.string,
  oldString: P.string,
  newString: P.string,
  rationale: P.string,
  targetMetric: P.string,
  evidence: P.array(P.string),
  evidenceExcerpts: P.array(P.string),
  linkedBlogText: P.union(P.string, null),
  taxonomyEdits: P.optional(P.array(TEXT_EDIT_PATTERN)),
  regression: P.optional(P.union(null, REGRESSION_PATTERN)),
  taxonomyVersion: P.optional(P.union(P.string, null)),
};
