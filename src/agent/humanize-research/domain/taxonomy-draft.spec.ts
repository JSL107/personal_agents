import {
  DetectionSeverity,
  HumanizeResearchProposal,
  ProposalSkipReason,
  ProposalTarget,
  RegressionCaseDraft,
} from './humanize-research.type';
import { touchedQuickRuleIds } from './proposal-gate';
import {
  buildTaxonomyDraftPrompt,
  checkRegressionCase,
  gateTaxonomyDraft,
  parseTaxonomyDraft,
} from './taxonomy-draft';

const A10 = '### A-10. 할 수 있다 [S2] · 근거:observed\n- 패턴: a10';
const A11 = '### A-11. 위해 [S2] · 근거:observed\n- 패턴: a11';
const TAXONOMY = [
  '# AI 한글 티 분류 체계 v2.6 (Korean AI-Tell Taxonomy)',
  '',
  '## A. 번역투 — S1~S2',
  '',
  A10,
  '',
  A11,
  '',
  '---',
  '',
  '## 버전 관리',
  '',
  '- **v2.6** (2026-12-14): 이전',
  '',
].join('\n');

const QUICK_RULES = [
  '| ID | 패턴 | 심각도 | 처방 |',
  '| A-10 | 할 수 있다 4회+ | S2 | 분산 |',
  '| A-11 | 위해 밀집 | S2 | 분산 |',
  '',
  '## 자체검증 체크리스트',
  '1. 확인한다',
].join('\n');

const proposal: HumanizeResearchProposal = {
  target: ProposalTarget.CANON,
  file: 'references/quick-rules.md',
  oldString: '| A-10 | 할 수 있다 4회+ | S2 | 분산 |',
  newString: '| A-10 | 할 수 있다 5회+ | S2 | 분산 |',
  targetMetric: '가능형 임계',
  rationale: '근거',
  evidence: ['upstream:abc'],
};

const regression: RegressionCaseDraft = {
  name: 'a10-five-positive',
  input: '줄일 수 있다. 높일 수 있다.',
  include: [{ id: 'A-10', severity: DetectionSeverity.S2 }],
  exclude: [],
};

describe('touchedQuickRuleIds', () => {
  it('includes rows added in newString', () => {
    const ids = touchedQuickRuleIds({
      quickRules: QUICK_RULES,
      oldString: proposal.oldString,
      newString: `${proposal.newString}\n| A-99 | 새 | S2 | 처방 |`,
    });
    expect(ids).toEqual(['A-10', 'A-99']);
  });

  it('is empty for checklist edit', () => {
    const ids = touchedQuickRuleIds({
      quickRules: QUICK_RULES,
      oldString: '1. 확인한다',
      newString: '1. 다시 확인한다',
    });
    expect(ids).toEqual([]);
  });
});

describe('gateTaxonomyDraft', () => {
  const section = (id: string, body = '- 패턴: 새 기준'): string =>
    `### ${id}. 제목 [S2] · 근거:observed\n${body}`;

  it('accepts matching ids', () => {
    const result = gateTaxonomyDraft({
      ruleIds: ['A-10'],
      sections: [{ id: 'A-10', text: section('A-10') }],
      taxonomy: TAXONOMY,
    });
    expect(result).toEqual({
      edits: [{ oldString: A10, newString: section('A-10') }],
    });
  });

  it('accepts two adjacent rows with two sections', () => {
    const result = gateTaxonomyDraft({
      ruleIds: ['A-10', 'A-11'],
      sections: [
        { id: 'A-10', text: section('A-10') },
        { id: 'A-11', text: section('A-11') },
      ],
      taxonomy: TAXONOMY,
    });
    expect('edits' in result && result.edits).toHaveLength(2);
  });

  it.each([
    ['quick-rules edit touches no pattern row', [], [['A-10', 'ok']]],
    ['id set mismatch', ['A-10', 'A-11'], [['A-10', 'ok']]],
    [
      'section text containing another heading',
      ['A-10'],
      [['A-10', `ok\n### A-11. 끼어듦 [S2]`]],
    ],
    ['section text containing separator', ['A-10'], [['A-10', 'ok\n---']]],
  ])('rejects %s', (_label, ruleIds, drafts) => {
    const result = gateTaxonomyDraft({
      ruleIds,
      sections: drafts.map(([id, body]) => ({ id, text: section(id, body) })),
      taxonomy: TAXONOMY,
    });
    expect(result).toEqual({ reason: ProposalSkipReason.CANON_PAIR_MISMATCH });
  });

  it('rejects header without severity tag', () => {
    const result = gateTaxonomyDraft({
      ruleIds: ['A-10'],
      sections: [{ id: 'A-10', text: '### A-10. 제목 · 근거:observed' }],
      taxonomy: TAXONOMY,
    });
    expect(result).toEqual({ reason: ProposalSkipReason.CANON_PAIR_MISMATCH });
  });

  it('rejects oversized section text', () => {
    const result = gateTaxonomyDraft({
      ruleIds: ['A-10'],
      sections: [{ id: 'A-10', text: section('A-10', 'ㄱ'.repeat(6_001)) }],
      taxonomy: TAXONOMY,
    });
    expect(result).toEqual({ reason: ProposalSkipReason.RULEBOOK_TOO_LONG });
  });

  it('rejects too many added lines', () => {
    const body = Array.from({ length: 45 }, (_, index) => `- ${index}`).join(
      '\n',
    );
    const result = gateTaxonomyDraft({
      ruleIds: ['A-10'],
      sections: [{ id: 'A-10', text: section('A-10', body) }],
      taxonomy: TAXONOMY,
    });
    expect(result).toEqual({ reason: ProposalSkipReason.RULEBOOK_TOO_LONG });
  });
});

describe('parseTaxonomyDraft', () => {
  it('returns null on malformed json', () => {
    expect(parseTaxonomyDraft('not json')).toBe(null);
    expect(parseTaxonomyDraft('{"sections":"x"}')).toBe(null);
  });

  it('maps empty regression name to null', () => {
    const parsed = parseTaxonomyDraft(
      JSON.stringify({
        sections: [{ id: 'A-10', text: A10 }],
        regression: { name: '', input: '', include: [], exclude: [] },
      }),
    );
    expect(parsed).toEqual({
      sections: [{ id: 'A-10', text: A10 }],
      regression: null,
    });
  });

  it('keeps regression draft', () => {
    const parsed = parseTaxonomyDraft(
      JSON.stringify({ sections: [{ id: 'A-10', text: A10 }], regression }),
    );
    expect(parsed?.regression).toEqual(regression);
  });
});

describe('checkRegressionCase', () => {
  it('keeps valid case', () => {
    expect(checkRegressionCase({ regression, ruleIds: ['A-10'] })).toEqual(
      regression,
    );
  });

  it.each<[string, Partial<RegressionCaseDraft>]>([
    ['uppercase name', { name: 'A10-case' }],
    ['long input', { input: 'ㄱ'.repeat(1_501) }],
    ['empty input', { input: '  ' }],
    [
      'id outside set',
      { include: [{ id: 'B-1', severity: DetectionSeverity.S2 }] },
    ],
    ['exclude outside set', { include: [], exclude: ['B-1'] }],
    [
      'unknown severity',
      {
        include: [
          { id: 'A-10', severity: 'S4' as unknown as DetectionSeverity },
        ],
      },
    ],
    ['nothing to check', { include: [], exclude: [] }],
  ])('drops %s', (_label, override) => {
    expect(
      checkRegressionCase({
        regression: { ...regression, ...override },
        ruleIds: ['A-10'],
      }),
    ).toBe(null);
  });
});

describe('buildTaxonomyDraftPrompt', () => {
  it('includes current section and format reference for new id', () => {
    const prompt = buildTaxonomyDraftPrompt({
      proposal,
      ruleIds: ['A-10', 'A-99'],
      taxonomy: TAXONOMY,
    });
    expect(prompt).toContain(A10);
    expect(prompt).toContain('A-99');
    expect(prompt).toContain(A11);
    expect(prompt).toContain(proposal.newString);
    expect(prompt).toContain('다음 버전: v2.7');
  });
});
