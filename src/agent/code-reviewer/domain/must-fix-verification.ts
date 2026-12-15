import { isRecord } from '../../../common/util/type-guard.util';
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
          impactHolds: { type: 'boolean' },
          evidence: { type: 'string' },
        },
        required: ['index', 'verdict', 'impactHolds', 'evidence'],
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
  // 지적이 말한 증상·영향이 실재하는가. verdict 는 지적이 짚은 원인·위치가 맞는지만 따진다.
  impactHolds: boolean;
  evidence: string;
}

export interface ApplyMustFixVerdictsInput {
  review: PullRequestReview;
  verdicts: ParsedMustFixVerdict[];
}

export const mustFixFindingsOf = (review: PullRequestReview): ReviewFinding[] =>
  review.findings.filter(({ severity }) => severity === 'MUST_FIX');

// 줄 번호가 없는 지적·초안은 위치로 맞출 수 없다(undefined).
const locationOf = ({
  file,
  line,
}: ReviewFinding | ReviewCommentDraft): string | undefined =>
  line === undefined ? undefined : `${file ?? ''}:${line}`;

const verdictOf = (value: unknown): MustFixVerdict | undefined =>
  Object.values(MustFixVerdict).find((verdict) => verdict === value);

const toVerdict = (item: unknown): ParsedMustFixVerdict[] => {
  if (!isRecord(item)) {
    return [];
  }
  const { index, verdict, impactHolds, evidence } = item;
  const known = verdictOf(verdict);
  const isWellFormed =
    typeof index === 'number' &&
    Number.isInteger(index) &&
    typeof impactHolds === 'boolean' &&
    typeof evidence === 'string';
  if (!isWellFormed || known === undefined) {
    return [];
  }
  return [{ index, verdict: known, impactHolds, evidence: evidence.trim() }];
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

const isGrounded = ({ verdict, evidence }: ParsedMustFixVerdict): boolean => {
  if (verdict !== MustFixVerdict.REFUTED) {
    return false;
  }
  return evidence.length > 0;
};

// 원인·위치만 틀리고 증상은 실재하는 지적은 남기되, 검증자가 찾은 실제 원인을 본문에 붙인다.
const withRelocation = ({
  finding,
  evidence,
}: RefutedMustFix): ReviewFinding => ({
  ...finding,
  body: `${finding.body}\n\n재검증: 증상은 실재하지만 지적한 원인·위치는 다르다 — ${evidence}`,
});

/**
 * 반증된 머지 필수 지적을 리뷰에서 뺀다. 근거 없는 반증은 믿지 않는다 — 지우는 쪽이 틀리면 실제 버그가
 * 조용히 사라지므로, 같은 번호에 판정이 여럿이면 남기는 쪽이 이긴다.
 * 빼는 것은 영향 자체가 성립하지 않을 때뿐이다. 원인·위치만 반박되면 지적을 남기고 근거를 덧붙인다.
 * 하나라도 빠지면 mustFix 문장 목록은 지적 개수와 짝이 맞을 때만 남은 지적의 본문으로 다시 만든다.
 */
export const applyMustFixVerdicts = ({
  review,
  verdicts,
}: ApplyMustFixVerdictsInput): PullRequestReview => {
  const targets = mustFixFindingsOf(review);
  const refuted: RefutedMustFix[] = [];
  const refutedFindings = new Set<ReviewFinding>();
  const relocated = new Map<ReviewFinding, ReviewFinding>();
  targets.forEach((finding, position) => {
    const mine = verdicts.filter(({ index }) => index === position + 1);
    // 판정이 엇갈리면(CONFIRMED·UNCERTAIN·근거 없음이 하나라도) 지우지도, 원인 정정 문구를 붙이지도 않는다.
    const isAllGrounded = mine.length > 0 && mine.every(isGrounded);
    if (!isAllGrounded) {
      return;
    }
    const misplaced = mine.find(({ impactHolds }) => impactHolds);
    if (misplaced !== undefined) {
      relocated.set(
        finding,
        withRelocation({ finding, evidence: misplaced.evidence }),
      );
      return;
    }
    refutedFindings.add(finding);
    refuted.push({ finding, evidence: mine[0].evidence });
  });

  const unjudged = targets.filter(
    (_, position) => !verdicts.some(({ index }) => index === position + 1),
  ).length;
  const verification: MustFixVerification = {
    status: 'APPLIED',
    checked: targets.length,
    refuted,
    unjudged,
  };
  if (refuted.length === 0 && relocated.size === 0) {
    return { ...review, mustFixVerification: verification };
  }

  const findings = review.findings
    .filter((finding) => !refutedFindings.has(finding))
    .map((finding) => relocated.get(finding) ?? finding);
  const remainingMustFix = findings.filter(
    ({ severity }) => severity === 'MUST_FIX',
  );
  // 문장 목록과 지적 목록의 개수가 다르면 어느 문장이 빠진 지적인지 알 수 없다 — 원문을 보존한다.
  // 개수가 같을 때만 남은 지적으로 다시 만든다(파서는 둘의 짝을 강제하지 않는다).
  const isMustFixAligned = review.mustFix.length === targets.length;
  const remainingBodies = remainingMustFix.map(({ body }) => body);
  const mustFix = isMustFixAligned ? remainingBodies : review.mustFix;
  // 초안은 지적과 짝 정보가 없어 위치(파일:줄)로만 맞춘다. 반증된 지적의 위치에 있고, 남은 지적이 그
  // 위치를 가리키지 않는 초안만 지운다 — 같은 줄에 남은 지적이 있으면 어느 쪽 초안인지 알 수 없어 둔다.
  const refutedLocations = new Set(
    refuted.map(({ finding }) => locationOf(finding)),
  );
  const remainingLocations = new Set(findings.map(locationOf));
  const reviewCommentDrafts = review.reviewCommentDrafts.filter((draft) => {
    const location = locationOf(draft);
    const isRefutedOnly =
      location !== undefined &&
      refutedLocations.has(location) &&
      !remainingLocations.has(location);
    return !isRefutedOnly;
  });
  const cleared = remainingMustFix.length === 0 && mustFix.length === 0;
  const note = `머지 필수 지적 ${refuted.length}건은 재검증에서 지적한 실패가 일어날 수 없는 것으로 확인돼 뺐습니다.`;
  // 지적이 하나도 안 남으면 "지적 없음" 코멘트가 이 요약을 그대로 싣는다(sweep-pr-reviews.usecase.ts) —
  // 원래 요약은 뺀 지적을 주장하고 있으므로 버린다. 남은 지적이 있으면 원래 요약이 그 지적도 설명하므로 둔다.
  const noted = findings.length === 0 ? note : `${review.summary}\n${note}`;
  const summary = refuted.length === 0 ? review.summary : noted;
  const verified: PullRequestReview = {
    ...review,
    findings,
    mustFix,
    reviewCommentDrafts,
    summary,
    // mustFix 가 riskLevel high·request_changes 의 근거였다(시스템 프롬프트) — 전부 빠지면 한 단계 내린다.
    ...(cleared && review.approvalRecommendation === 'request_changes'
      ? { approvalRecommendation: 'comment' }
      : {}),
    ...(cleared && review.riskLevel === 'high' ? { riskLevel: 'medium' } : {}),
    mustFixVerification: verification,
  };
  return verified;
};
