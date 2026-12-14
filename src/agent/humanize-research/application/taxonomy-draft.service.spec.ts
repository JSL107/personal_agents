import { stubOf } from '../../../common/testing/stub.helper';
import { ModelRouterUsecase } from '../../../model-router/application/model-router.usecase';
import { AgentType } from '../../../model-router/domain/model-router.type';
import {
  HumanizeResearchProposal,
  ProposalSkipReason,
  ProposalTarget,
} from '../domain/humanize-research.type';
import { HUMANIZE_TAXONOMY_DRAFT_OUTPUT_SCHEMA } from '../domain/prompt/humanize-taxonomy-draft.prompt';
import { TaxonomyDraftService } from './taxonomy-draft.service';

const A10 = '### A-10. 할 수 있다 [S2] · 근거:observed\n- 패턴: 4회+';
const TAXONOMY = [
  '# AI 한글 티 분류 체계 v2.6 (Korean AI-Tell Taxonomy)',
  '',
  '## A. 번역투 — S1~S2',
  '',
  A10,
  '',
  '---',
  '',
  '## 버전 관리',
  '',
  '- **v2.6** (2026-12-14): 이전',
].join('\n');
const QUICK_RULES = '| A-10 | 할 수 있다 4회+ | S2 | 분산 |\n## 등급 기준';
const NEW_SECTION = '### A-10. 할 수 있다 [S2] · 근거:observed\n- 패턴: 5회+';

const proposal: HumanizeResearchProposal = {
  target: ProposalTarget.CANON,
  file: 'references/quick-rules.md',
  oldString: '| A-10 | 할 수 있다 4회+ | S2 | 분산 |',
  newString: '| A-10 | 할 수 있다 5회+ | S2 | 분산 |',
  targetMetric: '가능형 임계',
  rationale: '근거',
  evidence: ['upstream:abc'],
};

const completionOf = (regressionName: string): { text: string } => ({
  text: JSON.stringify({
    sections: [{ id: 'A-10', text: NEW_SECTION }],
    regression: {
      name: regressionName,
      input: '높일 수 있다. 줄일 수 있다.',
      include: [{ id: 'A-10', severity: 'S2' }],
      exclude: [],
    },
  }),
});

describe('TaxonomyDraftService', () => {
  const modelRouter = { route: jest.fn() };
  const service = new TaxonomyDraftService(
    stubOf<ModelRouterUsecase>(modelRouter),
  );
  const draft = () =>
    service.draft({ proposal, quickRules: QUICK_RULES, taxonomy: TAXONOMY });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns canon proposal with edits', async () => {
    modelRouter.route.mockResolvedValue(completionOf('a10-five-positive'));
    const result = await draft();
    expect(result).toMatchObject({
      ...proposal,
      taxonomyEdits: [{ oldString: A10, newString: NEW_SECTION }],
      regression: { name: 'a10-five-positive' },
    });
    expect(modelRouter.route).toHaveBeenCalledWith({
      agentType: AgentType.HUMANIZE_RESEARCH,
      request: expect.objectContaining({
        outputSchema: HUMANIZE_TAXONOMY_DRAFT_OUTPUT_SCHEMA,
      }),
    });
  });

  it('returns TAXONOMY_DRAFT_FAILED when model throws', async () => {
    modelRouter.route.mockRejectedValue(new Error('quota'));
    expect(await draft()).toBe(ProposalSkipReason.TAXONOMY_DRAFT_FAILED);
  });

  it('returns TAXONOMY_DRAFT_FAILED when output is malformed', async () => {
    modelRouter.route.mockResolvedValue({ text: 'not json' });
    expect(await draft()).toBe(ProposalSkipReason.TAXONOMY_DRAFT_FAILED);
  });

  it('returns CANON_PAIR_MISMATCH from gate', async () => {
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({
        sections: [{ id: 'A-11', text: '### A-11. 위해 [S2]' }],
        regression: { name: '', input: '', include: [], exclude: [] },
      }),
    });
    expect(await draft()).toBe(ProposalSkipReason.CANON_PAIR_MISMATCH);
  });

  it('skips model call when quick-rules edit touches no pattern row', async () => {
    const result = await service.draft({
      proposal: {
        ...proposal,
        oldString: '## 등급 기준',
        newString: '## 등급',
      },
      quickRules: QUICK_RULES,
      taxonomy: TAXONOMY,
    });
    expect(result).toBe(ProposalSkipReason.CANON_PAIR_MISMATCH);
    expect(modelRouter.route).not.toHaveBeenCalled();
  });

  it('drops invalid regression but keeps proposal', async () => {
    modelRouter.route.mockResolvedValue(completionOf('Bad Name'));
    const result = await draft();
    expect(result).toMatchObject({ regression: null });
    expect(typeof result).toBe('object');
  });
});
