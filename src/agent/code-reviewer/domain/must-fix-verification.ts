import { OutputJsonSchema } from '../../../model-router/domain/model-router.type';
import {
  MustFixVerdict,
  MustFixVerification,
  PullRequestReview,
  RefutedMustFix,
  ReviewCommentDraft,
  ReviewFinding,
} from './code-reviewer.type';

const VERDICTS: readonly string[] = Object.values(MustFixVerdict);

// 머지 필수 지적 반박 검증의 응답 형태. index 는 프롬프트에 붙인 1부터의 번호다.
export const MUST_FIX_VERIFY_OUTPUT_SCHEMA: OutputJsonSchema = {
  type: 'object',
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer', minimum: 1 },
          verdict: { type: 'string', enum: VERDICTS },
          evidence: { type: 'string' },
        },
        required: ['index', 'verdict', 'evidence'],
        additionalProperties: false,
      },
    },
  },
  required: ['verdicts'],
  additionalProperties: false,
};

export interface ParsedMustFixVerdict {
  index: number;
  verdict: MustFixVerdict;
  evidence: string;
}

export interface ApplyMustFixVerdictsInput {
  review: PullRequestReview;
  verdicts: ParsedMustFixVerdict[];
}

export const mustFixFindingsOf = (review: PullRequestReview): ReviewFinding[] =>
  review.findings.filter(({ severity }) => severity === 'MUST_FIX');

const verdictOf = (value: unknown): MustFixVerdict | undefined =>
  Object.values(MustFixVerdict).find((verdict) => verdict === value);

const toVerdict = (item: unknown): ParsedMustFixVerdict[] => {
  if (item === null || typeof item !== 'object') {
    return [];
  }
  const { index, verdict, evidence } = item as Record<string, unknown>;
  const known = verdictOf(verdict);
  const isWellFormed =
    typeof index === 'number' &&
    Number.isInteger(index) &&
    typeof evidence === 'string';
  if (!isWellFormed || known === undefined) {
    return [];
  }
  return [{ index, verdict: known, evidence: evidence.trim() }];
};

// 형태가 틀린 항목은 버린다 — 판정이 없는 지적은 남기는 쪽(UNCERTAIN)으로 떨어진다.
// JSON 자체가 깨졌으면 던진다. 호출자는 검증 실패로 보고 원래 리뷰를 그대로 쓴다.
export const parseMustFixVerdicts = (text: string): ParsedMustFixVerdict[] => {
  const parsed: unknown = JSON.parse(text);
  const verdicts =
    parsed !== null && typeof parsed === 'object' && 'verdicts' in parsed
      ? parsed.verdicts
      : undefined;
  if (!Array.isArray(verdicts)) {
    throw new Error('verdicts 배열이 없다');
  }
  const wellFormed = verdicts.flatMap(toVerdict);
  return wellFormed;
};

/**
 * 반증된 머지 필수 지적을 리뷰에서 뺀다. 근거 없는 반증은 믿지 않는다 — 지우는 쪽이 틀리면 실제 버그가
 * 조용히 사라지므로, 같은 번호에 판정이 여럿이면 남기는 쪽이 이긴다.
 * 하나라도 빠지면 mustFix 문장 목록은 남은 지적의 본문으로 다시 만든다(문장과 지적 사이에 짝 정보가 없다).
 */
export const applyMustFixVerdicts = ({
  review,
  verdicts,
}: ApplyMustFixVerdictsInput): PullRequestReview => {
  const targets = mustFixFindingsOf(review);
  const refuted: RefutedMustFix[] = [];
  const refutedFindings = new Set<ReviewFinding>();
  targets.forEach((finding, position) => {
    const mine = verdicts.filter(({ index }) => index === position + 1);
    const isRefuted =
      mine.length > 0 &&
      mine.every(
        ({ verdict, evidence }) =>
          verdict === MustFixVerdict.REFUTED && evidence.length > 0,
      );
    if (isRefuted) {
      refutedFindings.add(finding);
      refuted.push({ finding, evidence: mine[0].evidence });
    }
  });

  const verification: MustFixVerification = {
    status: 'APPLIED',
    checked: targets.length,
    refuted,
  };
  if (refuted.length === 0) {
    return { ...review, mustFixVerification: verification };
  }

  const findings = review.findings.filter(
    (finding) => !refutedFindings.has(finding),
  );
  const remainingMustFix = findings.filter(
    ({ severity }) => severity === 'MUST_FIX',
  );
  // 문장 목록과 지적 목록의 개수가 다르면 어느 문장이 빠진 지적인지 알 수 없다 — 원문을 보존한다.
  // 개수가 같을 때만 남은 지적으로 다시 만든다(파서는 둘의 짝을 강제하지 않는다).
  const isMustFixAligned = review.mustFix.length === targets.length;
  const remainingBodies = remainingMustFix.map(({ body }) => body);
  const mustFix = isMustFixAligned ? remainingBodies : review.mustFix;
  const pointsAt =
    (draft: ReviewCommentDraft) =>
    (finding: ReviewFinding): boolean =>
      finding.line !== undefined &&
      finding.file === draft.file &&
      finding.line === draft.line;
  // 같은 줄을 가리키는 남은 지적이 있으면 그 초안은 남은 지적의 것일 수 있어 지우지 않는다.
  const reviewCommentDrafts = review.reviewCommentDrafts.filter(
    (draft) =>
      !refuted.some(({ finding }) => pointsAt(draft)(finding)) ||
      findings.some(pointsAt(draft)),
  );
  const cleared = remainingMustFix.length === 0 && mustFix.length === 0;
  const verified: PullRequestReview = {
    ...review,
    findings,
    mustFix,
    reviewCommentDrafts,
    summary: `${review.summary}\n머지 필수 지적 ${refuted.length}건은 재검증에서 일어날 수 없거나 원인을 잘못 짚은 것으로 확인돼 뺐습니다.`,
    // mustFix 가 riskLevel high·request_changes 의 근거였다(시스템 프롬프트) — 전부 빠지면 한 단계 내린다.
    ...(cleared && review.approvalRecommendation === 'request_changes'
      ? { approvalRecommendation: 'comment' }
      : {}),
    ...(cleared && review.riskLevel === 'high' ? { riskLevel: 'medium' } : {}),
    mustFixVerification: verification,
  };
  return verified;
};
