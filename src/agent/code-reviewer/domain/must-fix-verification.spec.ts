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
            {
              index: 1,
              verdict: MustFixVerdict.REFUTED,
              impactHolds: false,
              evidence: ' a.ts:1 ',
            },
            { index: 2, verdict: 'MAYBE', impactHolds: true, evidence: 'x' },
            {
              index: 1.5,
              verdict: MustFixVerdict.CONFIRMED,
              impactHolds: true,
              evidence: 'x',
            },
            // 영향 칸이 없으면 지울 근거가 없다 — 버려서 남기는 쪽으로 떨어뜨린다.
            { index: 2, verdict: MustFixVerdict.REFUTED, evidence: 'x' },
            'bad',
          ],
        }),
      ),
    ).toEqual([
      {
        index: 1,
        verdict: MustFixVerdict.REFUTED,
        impactHolds: false,
        evidence: 'a.ts:1',
      },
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
          impactHolds: false,
          evidence: 'a.ts:336 에서 걸러진다',
        },
        {
          index: 2,
          verdict: MustFixVerdict.CONFIRMED,
          impactHolds: true,
          evidence: '도달한다',
        },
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
      unjudged: 0,
    });
  });

  it('머지 필수 지적이 전부 빠지면 comment·medium 으로 내린다', () => {
    const result = applyMustFixVerdicts({
      review: review(findings),
      verdicts: [
        {
          index: 1,
          verdict: MustFixVerdict.REFUTED,
          impactHolds: false,
          evidence: '근거 1',
        },
        {
          index: 2,
          verdict: MustFixVerdict.REFUTED,
          impactHolds: false,
          evidence: '근거 2',
        },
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
        {
          index: 1,
          verdict: MustFixVerdict.REFUTED,
          impactHolds: false,
          evidence: '근거',
        },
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
        {
          index: 1,
          verdict: MustFixVerdict.REFUTED,
          impactHolds: false,
          evidence: '근거 1',
        },
        {
          index: 2,
          verdict: MustFixVerdict.REFUTED,
          impactHolds: false,
          evidence: '근거 2',
        },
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
        {
          index: 1,
          verdict: MustFixVerdict.REFUTED,
          impactHolds: false,
          evidence: '근거',
        },
        {
          index: 2,
          verdict: MustFixVerdict.CONFIRMED,
          impactHolds: true,
          evidence: '도달',
        },
      ],
    });

    expect(result.reviewCommentDrafts).toHaveLength(2);
  });

  it('근거가 비었거나 판정이 엇갈리거나 판정이 없으면 남긴다', () => {
    const original = review(findings);
    const result = applyMustFixVerdicts({
      review: original,
      verdicts: [
        {
          index: 1,
          verdict: MustFixVerdict.REFUTED,
          impactHolds: false,
          evidence: '',
        },
        {
          index: 2,
          verdict: MustFixVerdict.REFUTED,
          impactHolds: false,
          evidence: '근거',
        },
        {
          index: 2,
          verdict: MustFixVerdict.UNCERTAIN,
          impactHolds: true,
          evidence: '모름',
        },
      ],
    });

    expect(result).toEqual({
      ...original,
      mustFixVerification: {
        status: 'APPLIED',
        checked: 2,
        refuted: [],
        unjudged: 0,
      },
    });
  });

  // agent_run 16369 (sbe-spinoff-workspace#8008): 증상(반 홈 진입 실패)은 인정하고 원인 위치만 반박한 판정이
  // 지적을 지웠다. 작성자는 리뷰 직후 같은 문제를 고쳤다.
  it('증상은 인정하고 원인 위치만 반박하면 지적을 남기고 근거를 본문에 붙인다', () => {
    const finding: ReviewFinding = {
      category: 'CORRECTNESS',
      severity: 'MUST_FIX',
      file: 'src/app/class-picker.component.ts',
      line: 47,
      body: '상위 학년 자리로 하위 반에 입장하면 서버가 그 자리를 응답에서 빼(spinoff-org-members.controller.ts:112 inScope 필터) 앱이 담임 자리 없음으로 판단해 반 홈을 못 연다. 47행 새 분기는 실행되지 않는다.',
    };
    const evidence =
      '반 홈 진입 실패는 실제로 일어나지만 47행을 고쳐도 달라지지 않는다 — 원인은 spinoff-org-members.controller.ts:112 의 inScope 필터다.';
    const result = applyMustFixVerdicts({
      review: { ...review([finding]), mustFix: ['원문'] },
      verdicts: [
        {
          index: 1,
          verdict: MustFixVerdict.REFUTED,
          impactHolds: true,
          evidence,
        },
      ],
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].body).toContain(finding.body);
    expect(result.findings[0].body).toContain(`재검증: 증상은 실재하지만`);
    expect(result.findings[0].body).toContain(evidence);
    expect(result.mustFix).toEqual([result.findings[0].body]);
    expect(result.summary).toBe('요약');
    expect(result.approvalRecommendation).toBe('request_changes');
    expect(result.riskLevel).toBe('high');
    expect(result.mustFixVerification).toEqual({
      status: 'APPLIED',
      checked: 1,
      refuted: [],
      unjudged: 0,
    });
  });

  it('같은 번호에 영향 없음과 영향 있음 판정이 섞이면 지우지 않는다', () => {
    const result = applyMustFixVerdicts({
      review: review(findings),
      verdicts: [
        {
          index: 1,
          verdict: MustFixVerdict.REFUTED,
          impactHolds: false,
          evidence: '근거',
        },
        {
          index: 1,
          verdict: MustFixVerdict.REFUTED,
          impactHolds: true,
          evidence: '실제 원인 b.ts:3',
        },
      ],
    });

    expect(result.findings).toHaveLength(3);
    expect(result.findings[0].body).toContain('실제 원인 b.ts:3');
  });

  it('같은 번호에 원인 일치와 원인 불일치 판정이 섞이면 정정 문구를 붙이지 않는다', () => {
    const original = review(findings);
    const result = applyMustFixVerdicts({
      review: original,
      verdicts: [
        {
          index: 1,
          verdict: MustFixVerdict.CONFIRMED,
          impactHolds: true,
          evidence: '도달한다',
        },
        {
          index: 1,
          verdict: MustFixVerdict.REFUTED,
          impactHolds: true,
          evidence: '실제 원인 b.ts:3',
        },
      ],
    });

    expect(result).toEqual({
      ...original,
      mustFixVerification: {
        status: 'APPLIED',
        checked: 2,
        refuted: [],
        unjudged: 1, // 2번은 판정이 없다
      },
    });
  });

  it('형태가 틀려 버린 판정으로 번호가 빈 지적은 판정 누락으로 센다', () => {
    const verdicts = parseMustFixVerdicts(
      JSON.stringify({
        verdicts: [
          // impactHolds 를 빠뜨린 응답 — 파서가 버린다.
          { index: 1, verdict: MustFixVerdict.REFUTED, evidence: '근거' },
          {
            index: 2,
            verdict: MustFixVerdict.CONFIRMED,
            impactHolds: true,
            evidence: '도달',
          },
        ],
      }),
    );
    const result = applyMustFixVerdicts({ review: review(findings), verdicts });

    expect(result.findings).toEqual(findings);
    expect(result.mustFixVerification).toEqual({
      status: 'APPLIED',
      checked: 2,
      refuted: [],
      unjudged: 1,
    });
  });

  it('범위 밖 번호는 무시한다', () => {
    const result = applyMustFixVerdicts({
      review: review(findings),
      verdicts: [
        {
          index: 3,
          verdict: MustFixVerdict.REFUTED,
          impactHolds: false,
          evidence: '근거',
        },
      ],
    });

    expect(result.findings).toEqual(findings);
    expect(result.mustFixVerification).toMatchObject({ unjudged: 2 });
  });
});
