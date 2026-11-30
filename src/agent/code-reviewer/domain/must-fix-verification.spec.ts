import {
  MustFixVerdict,
  PullRequestReview,
  ReviewFinding,
} from './code-reviewer.type';
import {
  applyMustFixVerdicts,
  parseMustFixVerdicts,
} from './must-fix-verification';

const mustFix = (body: string, line: number): ReviewFinding => ({
  category: 'CORRECTNESS',
  severity: 'MUST_FIX',
  file: 'src/a.ts',
  line,
  body,
});

const nice: ReviewFinding = {
  category: 'READABILITY',
  severity: 'NICE_TO_HAVE',
  file: 'src/a.ts',
  line: 3,
  body: '이름',
};

const review = (findings: ReviewFinding[]): PullRequestReview => ({
  summary: '요약',
  riskLevel: 'high',
  mustFix: ['A 원문', 'B 원문'],
  niceToHave: ['이름'],
  missingTests: [],
  reviewCommentDrafts: [
    { file: 'src/a.ts', line: 10, body: 'A 초안' },
    { file: 'src/a.ts', line: 20, body: 'B 초안' },
  ],
  approvalRecommendation: 'request_changes',
  findings,
});

describe('parseMustFixVerdicts', () => {
  it('형태가 틀린 항목은 버리고 나머지를 읽는다', () => {
    expect(
      parseMustFixVerdicts(
        JSON.stringify({
          verdicts: [
            { index: 1, verdict: MustFixVerdict.REFUTED, evidence: ' a.ts:1 ' },
            { index: 2, verdict: 'MAYBE', evidence: 'x' },
            { index: 1.5, verdict: MustFixVerdict.CONFIRMED, evidence: 'x' },
            'bad',
          ],
        }),
      ),
    ).toEqual([
      { index: 1, verdict: MustFixVerdict.REFUTED, evidence: 'a.ts:1' },
    ]);
  });

  it('JSON 이 깨졌거나 verdicts 가 없으면 던진다', () => {
    expect(() => parseMustFixVerdicts('not json')).toThrow();
    expect(() => parseMustFixVerdicts('{}')).toThrow('verdicts');
  });
});

describe('applyMustFixVerdicts', () => {
  const findings = [mustFix('A', 10), nice, mustFix('B', 20)];

  it('반증된 지적만 빼고 mustFix·초안을 남은 지적에 맞춘다', () => {
    const result = applyMustFixVerdicts({
      review: review(findings),
      verdicts: [
        {
          index: 1,
          verdict: MustFixVerdict.REFUTED,
          evidence: 'a.ts:336 에서 걸러진다',
        },
        { index: 2, verdict: MustFixVerdict.CONFIRMED, evidence: '도달한다' },
      ],
    });

    expect(result.findings).toEqual([nice, mustFix('B', 20)]);
    expect(result.mustFix).toEqual(['B']);
    expect(result.reviewCommentDrafts).toEqual([
      { file: 'src/a.ts', line: 20, body: 'B 초안' },
    ]);
    // 남은 머지 필수 지적이 있으면 판정은 그대로다.
    expect(result.approvalRecommendation).toBe('request_changes');
    expect(result.riskLevel).toBe('high');
    expect(result.summary).toContain('1건은 재검증에서');
    expect(result.mustFixVerification).toEqual({
      status: 'APPLIED',
      checked: 2,
      refuted: [
        { finding: mustFix('A', 10), evidence: 'a.ts:336 에서 걸러진다' },
      ],
    });
  });

  it('머지 필수 지적이 전부 빠지면 comment·medium 으로 내린다', () => {
    const result = applyMustFixVerdicts({
      review: review(findings),
      verdicts: [
        { index: 1, verdict: MustFixVerdict.REFUTED, evidence: '근거 1' },
        { index: 2, verdict: MustFixVerdict.REFUTED, evidence: '근거 2' },
      ],
    });

    expect(result.findings).toEqual([nice]);
    expect(result.mustFix).toEqual([]);
    expect(result.approvalRecommendation).toBe('comment');
    expect(result.riskLevel).toBe('medium');
  });

  it('지적이 하나도 안 남으면 뺀 지적을 주장하는 원래 요약을 버린다', () => {
    const result = applyMustFixVerdicts({
      review: { ...review([mustFix('A', 10)]), mustFix: ['A 원문'] },
      verdicts: [
        { index: 1, verdict: MustFixVerdict.REFUTED, evidence: '근거' },
      ],
    });

    expect(result.findings).toEqual([]);
    expect(result.summary).not.toContain('요약');
    expect(result.summary).toContain('1건은 재검증에서');
  });

  it('mustFix 문장과 지적 개수가 어긋나면 문장 원문을 지키고 판정도 내리지 않는다', () => {
    const result = applyMustFixVerdicts({
      review: { ...review(findings), mustFix: ['A 원문', 'B 원문', 'C 원문'] },
      verdicts: [
        { index: 1, verdict: MustFixVerdict.REFUTED, evidence: '근거 1' },
        { index: 2, verdict: MustFixVerdict.REFUTED, evidence: '근거 2' },
      ],
    });

    expect(result.findings).toEqual([nice]);
    expect(result.mustFix).toEqual(['A 원문', 'B 원문', 'C 원문']);
    expect(result.approvalRecommendation).toBe('request_changes');
    expect(result.riskLevel).toBe('high');
  });

  it('같은 줄을 가리키는 남은 지적이 있으면 그 초안은 지우지 않는다', () => {
    const sameLine: ReviewFinding = { ...nice, line: 10, body: '같은 줄 이름' };
    const result = applyMustFixVerdicts({
      review: review([mustFix('A', 10), sameLine, mustFix('B', 20)]),
      verdicts: [
        { index: 1, verdict: MustFixVerdict.REFUTED, evidence: '근거' },
        { index: 2, verdict: MustFixVerdict.CONFIRMED, evidence: '도달' },
      ],
    });

    expect(result.reviewCommentDrafts).toHaveLength(2);
  });

  it('근거가 비었거나 판정이 엇갈리거나 판정이 없으면 남긴다', () => {
    const original = review(findings);
    const result = applyMustFixVerdicts({
      review: original,
      verdicts: [
        { index: 1, verdict: MustFixVerdict.REFUTED, evidence: '' },
        { index: 2, verdict: MustFixVerdict.REFUTED, evidence: '근거' },
        { index: 2, verdict: MustFixVerdict.UNCERTAIN, evidence: '모름' },
      ],
    });

    expect(result).toEqual({
      ...original,
      mustFixVerification: { status: 'APPLIED', checked: 2, refuted: [] },
    });
  });

  it('범위 밖 번호는 무시한다', () => {
    const result = applyMustFixVerdicts({
      review: review(findings),
      verdicts: [
        { index: 3, verdict: MustFixVerdict.REFUTED, evidence: '근거' },
      ],
    });

    expect(result.findings).toEqual(findings);
  });
});
