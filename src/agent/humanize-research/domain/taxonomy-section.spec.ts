import {
  alignDraftVersion,
  buildTaxonomyEdits,
  extractTaxonomySection,
  nextTaxonomyVersion,
  stampTaxonomyVersion,
} from './taxonomy-section';

const A10 = '### A-10. 할 수 있다 [S2] · 근거:observed\n- 패턴: a10';
const A11 = '### A-11. 위해 [S2] · 근거:observed\n- 패턴: a11';
const B1 = '### B-1. 영어 [S2] · 근거:observed\n- 패턴: b1';

const TAXONOMY = [
  '# AI 한글 티 분류 체계 v2.6 (Korean AI-Tell Taxonomy)',
  '',
  '소개',
  '',
  '## A. 번역투 — S1~S2',
  '',
  A10,
  '',
  A11,
  '',
  '---',
  '',
  '## B. 영어 — S2',
  '',
  B1,
  '',
  '---',
  '',
  '## 버전 관리',
  '',
  '- **v2.6** (2026-12-14): 이전 기록',
  '',
].join('\n');

const applyEdits = (
  text: string,
  edits: { oldString: string; newString: string }[],
): string =>
  edits.reduce(
    (current, edit) => current.replace(edit.oldString, () => edit.newString),
    text,
  );

describe('extractTaxonomySection', () => {
  it('extracts section until next heading', () => {
    expect(extractTaxonomySection({ taxonomy: TAXONOMY, id: 'A-10' })).toBe(
      A10,
    );
    expect(extractTaxonomySection({ taxonomy: TAXONOMY, id: 'A-1' })).toBe(
      null,
    );
  });

  it('excludes trailing separator of last section in category', () => {
    expect(extractTaxonomySection({ taxonomy: TAXONOMY, id: 'A-11' })).toBe(
      A11,
    );
  });
});

describe('buildTaxonomyEdits', () => {
  it('replaces existing section', () => {
    const text = '### A-10. 할 수 있다 [S2] · 근거:observed\n- 패턴: 4회+';
    const edits = buildTaxonomyEdits({
      taxonomy: TAXONOMY,
      sections: [{ id: 'A-10', text }],
    });
    expect(edits).toEqual([{ oldString: A10, newString: text }]);
  });

  it('appends new section after last section of its category', () => {
    const text = '### A-99. 새 패턴 [S2] · 근거:observed\n- 패턴: new';
    const edits = buildTaxonomyEdits({
      taxonomy: TAXONOMY,
      sections: [{ id: 'A-99', text }],
    });
    expect(edits).toEqual([{ oldString: A11, newString: `${A11}\n\n${text}` }]);
    expect(
      buildTaxonomyEdits({
        taxonomy: TAXONOMY,
        sections: [{ id: 'K-1', text: '### K-1. x [S2]' }],
      }),
    ).toBe(null);
  });

  it('keeps category separator', () => {
    const replaced = `${A11}\n- 추가`;
    const added = '### A-99. 새 패턴 [S2]\n- 패턴: new';
    const edits = buildTaxonomyEdits({
      taxonomy: TAXONOMY,
      sections: [
        { id: 'A-11', text: replaced },
        { id: 'A-99', text: added },
      ],
    });
    const updated = applyEdits(TAXONOMY, edits ?? []);
    expect(updated).toContain(`${replaced}\n\n${added}\n\n---\n\n## B.`);
  });

  it('merges edits sharing the same anchor', () => {
    const replaced = `${A11}\n- 수정`;
    const a98 = '### A-98. 하나 [S2]';
    const a99 = '### A-99. 둘 [S2]';
    const edits = buildTaxonomyEdits({
      taxonomy: TAXONOMY,
      sections: [
        { id: 'A-98', text: a98 },
        { id: 'A-11', text: replaced },
        { id: 'A-99', text: a99 },
      ],
    });
    expect(edits).toEqual([
      { oldString: A11, newString: `${replaced}\n\n${a98}\n\n${a99}` },
    ]);
  });
});

describe('alignDraftVersion', () => {
  const edits = [
    { oldString: A10, newString: `${A10}\n- 5회 이상 (v2.7, 동사 무관)` },
  ];

  it('rewrites draft version when canon version moved', () => {
    const moved = TAXONOMY.replace('v2.6 (Korean', 'v2.7 (Korean');
    expect(
      alignDraftVersion({ edits, draftVersion: 'v2.7', taxonomy: moved }),
    ).toEqual([
      { oldString: A10, newString: `${A10}\n- 5회 이상 (v2.8, 동사 무관)` },
    ]);
  });

  it('keeps edits when versions match or draft version is unknown', () => {
    expect(
      alignDraftVersion({ edits, draftVersion: 'v2.7', taxonomy: TAXONOMY }),
    ).toEqual(edits);
    expect(
      alignDraftVersion({ edits, draftVersion: null, taxonomy: TAXONOMY }),
    ).toEqual(edits);
  });
});

describe('nextTaxonomyVersion', () => {
  it('returns next minor version or null', () => {
    expect(nextTaxonomyVersion(TAXONOMY)).toBe('v2.7');
    expect(nextTaxonomyVersion('# 제목 없음')).toBe(null);
  });
});

describe('stampTaxonomyVersion', () => {
  it('stamps next minor version', () => {
    const stamped = stampTaxonomyVersion({
      taxonomy: TAXONOMY,
      targetMetric: '가능형\n반복  줄이기',
      ruleIds: ['A-10', 'A-11'],
      date: '2026-12-14',
    });
    expect(stamped.split('\n')[0]).toBe(
      '# AI 한글 티 분류 체계 v2.7 (Korean AI-Tell Taxonomy)',
    );
    expect(stamped).toContain(
      '## 버전 관리\n\n- **v2.7** (2026-12-14): 가능형 반복 줄이기 — A-10·A-11. 이대리 규칙 제안.\n- **v2.6**',
    );
  });

  it('throws when version section missing', () => {
    const broken = TAXONOMY.replace('## 버전 관리', '## 기록');
    expect(() =>
      stampTaxonomyVersion({
        taxonomy: broken,
        targetMetric: 'x',
        ruleIds: ['A-10'],
        date: '2026-12-14',
      }),
    ).toThrow();
  });
});
