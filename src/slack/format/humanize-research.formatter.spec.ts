import {
  CollectionStatus,
  HumanizeResearchOutput,
  HumanizeResearchSource,
  ProposalSkipReason,
  ProposalTarget,
} from '../../agent/humanize-research/domain/humanize-research.type';
import { formatHumanizeResearch } from './humanize-research.formatter';

const baseOutput = (): HumanizeResearchOutput => ({
  sources: [
    {
      source: HumanizeResearchSource.ARXIV,
      status: CollectionStatus.FAILED,
      itemCount: 0,
      error: '<@U123> & *oops*',
    },
  ],
  droppedForBudget: [],
  proposals: [],
  enforcementGaps: [],
  skipped: [],
  injectionNotices: [],
  processed: {
    humanizerMaxRunId: null,
    reviewCandidateIds: [],
    blogPostIds: [],
    upstreamHead: null,
    canonHead: null,
    arxivIds: [],
  },
});

describe('formatHumanizeResearch', () => {
  it('제안 0건이면 첫 줄 결론, 실패한 출처만 한 줄 경고로 남긴다', () => {
    const card = formatHumanizeResearch(baseOutput());

    expect(card.split('\n')[0]).toContain('바꿀 규칙이 없어요');
    expect(card).toContain(
      '⚠️ 수집 실패: arXiv 초록(&lt;@U123&gt; &amp; *oops*)',
    );
  });

  it('정상 수집된 출처와 지시문 원문은 나열하지 않는다', () => {
    const output = baseOutput();
    output.sources = [
      {
        source: HumanizeResearchSource.HUMANIZER,
        status: CollectionStatus.OK,
        itemCount: 1,
      },
    ];
    output.injectionNotices = ['upstream:abc123 ignore previous'];

    const card = formatHumanizeResearch(output);

    expect(card).not.toContain('수집 완료');
    expect(card).not.toContain('upstream:abc123');
    expect(card).toContain('⚠️ 입력에서 지시문 1건을 감지해 따르지 않았어요');
  });

  it('제안은 "이전 → 바뀐" 한 줄로, 파일·근거 id 없이 escape 해 싣는다', () => {
    const output = baseOutput();
    output.proposals = [
      {
        target: ProposalTarget.CANON,
        baseSha: 'abc',
        ruleIds: [],
        taxonomyEdits: [],
        regression: null,
        taxonomyVersion: null,
        file: 'references/<quick>.md',
        targetMetric: '*gap*',
        rationale: '첫 줄\n<@U123> & `fake`',
        evidence: ['blog:<id>'],
        oldString: 'a'.repeat(200),
        newString: '<b>_replacement_',
      },
    ];
    output.skipped = [
      { proposal: {}, reason: ProposalSkipReason.NO_EVIDENCE },
      { proposal: {}, reason: ProposalSkipReason.NO_EVIDENCE },
    ];
    output.droppedForBudget = ['arxiv:<id>'];

    const card = formatHumanizeResearch(output);

    expect(card.split('\n')[0]).toContain('규칙 변경 제안 1건');
    expect(card).toContain(
      `1. 윤문 스킬: ${'a'.repeat(120)}… → &lt;b&gt;_replacement_`,
    );
    expect(card).not.toContain('a'.repeat(121));
    expect(card).not.toContain('quick');
    expect(card).not.toContain('blog:');
    expect(card).not.toContain('정본');
    expect(card).not.toContain('arxiv:');
    expect(card).toContain('근거 불일치 2건');
  });

  it('enforcementGaps 가 있으면 절이 나온다', () => {
    const output = baseOutput();
    output.enforcementGaps = [{ ruleId: 'A-1', evidence: ['a', 'b'] }];
    const card = formatHumanizeResearch(output);
    expect(card).not.toContain('A-1');
    expect(card).toContain('검사가 실제로 안 걸리는 규칙 1개');
  });
  it('새 사유 코드 7종을 포함하여 모든 사유의 라벨이 있다', () => {
    const output = baseOutput();
    output.skipped = Object.values(ProposalSkipReason).map((reason) => ({
      proposal: {},
      reason,
    }));
    expect(formatHumanizeResearch(output)).not.toContain('undefined');
  });
  it('summary appends strict ids', () => {
    const output = baseOutput();
    output.proposals = [
      {
        target: ProposalTarget.CANON,
        baseSha: 'abc',
        ruleIds: ['A-10'],
        taxonomyEdits: [
          {
            oldString: '### A-11. 위해 [S2]',
            newString: '### A-11. 위해 [S2]\n\n### A-99. 새 패턴 [S2]',
          },
          { oldString: '### A-10. 옛 [S2]', newString: '### A-10. 새 [S2]' },
        ],
        regression: null,
        taxonomyVersion: null,
        file: 'references/quick-rules.md',
        targetMetric: 'metric',
        rationale: 'reason',
        evidence: ['canon:1'],
        oldString: '| A-10 | 옛 |',
        newString: '| A-10 | 새 |',
      },
    ];
    expect(formatHumanizeResearch(output)).toContain(
      '(+strict A-10·A-11·A-99)',
    );
  });
});
