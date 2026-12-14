import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConfigService } from '@nestjs/config';

import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import { stubOf } from '../../../common/testing/stub.helper';
import { ModelRouterUsecase } from '../../../model-router/application/model-router.usecase';
import {
  CollectionStatus,
  HumanizeResearchSource,
  ProposalSkipReason,
  ProposalTarget,
} from '../domain/humanize-research.type';
import { CanonCheckRunner } from '../infrastructure/canon-check.runner';
import { ArxivAbstractCollector } from '../infrastructure/collectors/arxiv-abstract.collector';
import { BlogRevisionCollector } from '../infrastructure/collectors/blog-revision.collector';
import { CanonLogCollector } from '../infrastructure/collectors/canon-log.collector';
import { HumanizerSignalsCollector } from '../infrastructure/collectors/humanizer-signals.collector';
import { ReviewCandidateCollector } from '../infrastructure/collectors/review-candidate.collector';
import { UpstreamRuleDiffCollector } from '../infrastructure/collectors/upstream-rule-diff.collector';
import { RunHumanizeResearchUsecase } from './run-humanize-research.usecase';
import { TaxonomyDraftService } from './taxonomy-draft.service';

// 실제 정본(~/.claude/skills/humanize-korean)에 기대지 않는다 — CI 에는 정본이 없다.
const createRulesRepository = (): string => {
  const repository = mkdtempSync(join(tmpdir(), 'humanize-rules-'));
  mkdirSync(join(repository, 'references'));
  writeFileSync(
    join(repository, 'references/quick-rules.md'),
    '| A-9 | "~에 의해" 피동 | S2 | 행위자를 주어로("AI에 의해 생성" → "AI가 만든") |\n## 등급 기준 (자가 채점)',
  );
  writeFileSync(
    join(repository, 'references/ai-tell-taxonomy.md'),
    '# AI 한글 티 분류 체계 v2.6\n\n## A. 번역투\n\n### A-9. 에 의해 [S2]\n- 패턴: a9\n\n## 버전 관리\n\n- **v2.6** (2026-12-14): 이전\n',
  );
  return repository;
};

const empty = (source: HumanizeResearchSource) => ({
  source,
  status: CollectionStatus.EMPTY,
  items: [],
});

describe('RunHumanizeResearchUsecase', () => {
  const runCallback = jest.fn();
  const recordModelResponse = jest.fn();
  const agentRun = {
    findRecentSucceededRuns: jest.fn().mockResolvedValue([]),
    execute: jest.fn(async ({ run }) => {
      const execution = await run({ recordModelResponse });
      runCallback(execution);
      return { result: execution.result };
    }),
  };
  const modelRouter = { route: jest.fn() };
  const rulesRepository = createRulesRepository();
  const config = { get: jest.fn().mockReturnValue(rulesRepository) };
  const humanizer = { collect: jest.fn() };
  const blog = { collect: jest.fn() };
  const upstream = { collect: jest.fn() };
  const arxiv = { collect: jest.fn() };
  const canon = { collect: jest.fn() };
  const reviewCandidate = { collect: jest.fn() };
  const canonCheck = {
    check: jest.fn().mockResolvedValue({
      reason: null,
      baseSha: 'abc',
      ruleIds: ['A-8'],
      regression: null,
    }),
  };
  const taxonomyEdit = { oldString: '### A-9.', newString: '### A-9. 새' };
  const taxonomyDraft = { draft: jest.fn() };
  const usecase = new RunHumanizeResearchUsecase(
    stubOf<AgentRunService>(agentRun),
    stubOf<ModelRouterUsecase>(modelRouter),
    stubOf<ConfigService>(config),
    stubOf<HumanizerSignalsCollector>(humanizer),
    stubOf<BlogRevisionCollector>(blog),
    stubOf<UpstreamRuleDiffCollector>(upstream),
    stubOf<ArxivAbstractCollector>(arxiv),
    stubOf<CanonLogCollector>(canon),
    stubOf<ReviewCandidateCollector>(reviewCandidate),
    stubOf<CanonCheckRunner>(canonCheck),
    stubOf<TaxonomyDraftService>(taxonomyDraft),
  );

  beforeEach(() => {
    jest.clearAllMocks();
    agentRun.findRecentSucceededRuns.mockResolvedValue([]);
    humanizer.collect.mockResolvedValue(
      empty(HumanizeResearchSource.HUMANIZER),
    );
    blog.collect.mockResolvedValue(empty(HumanizeResearchSource.BLOG));
    upstream.collect.mockResolvedValue(empty(HumanizeResearchSource.UPSTREAM));
    arxiv.collect.mockResolvedValue(empty(HumanizeResearchSource.ARXIV));
    canon.collect.mockResolvedValue(empty(HumanizeResearchSource.CANON_LOG));
    reviewCandidate.collect.mockResolvedValue(
      empty(HumanizeResearchSource.REVIEW_CANDIDATE),
    );
    config.get.mockReturnValue(rulesRepository);
    taxonomyDraft.draft.mockImplementation(async ({ proposal }) => ({
      ...proposal,
      taxonomyEdits: [taxonomyEdit],
      regression: null,
    }));
    canonCheck.check.mockResolvedValue({
      reason: null,
      baseSha: 'abc',
      ruleIds: ['A-8'],
      regression: null,
    });
    modelRouter.route.mockResolvedValue({
      text: '{"proposals":[],"injectionNotices":[]}',
      modelUsed: 'codex',
    });
  });

  it('옛 원장 processed(canonHead 없음)는 리셋되지 않는다', async () => {
    agentRun.findRecentSucceededRuns.mockResolvedValue([
      {
        output: {
          processed: {
            humanizerMaxRunId: '1',
            blogPostIds: ['blog:a'],
            upstreamHead: null,
            arxivIds: [],
          },
        },
      },
    ]);
    const result = await usecase.execute();
    expect(result.output.processed).toMatchObject({
      blogPostIds: ['blog:a'],
      canonHead: null,
      reviewCandidateIds: [],
    });
  });

  it('모든 출처가 비면 모델을 호출하지 않고 출처 상태를 기록한다', async () => {
    const result = await usecase.execute();
    expect(result.skippedForNoSources).toBe(true);
    expect(result.output.sources).toHaveLength(6);
    expect(modelRouter.route).not.toHaveBeenCalled();
  });

  it('한 출처가 실패해도 나머지 자료로 제안하고 실패 사유를 남긴다', async () => {
    blog.collect.mockRejectedValue(new Error('blog unavailable'));
    canon.collect.mockResolvedValue({
      source: HumanizeResearchSource.CANON_LOG,
      status: CollectionStatus.OK,
      items: [
        {
          id: 'canon:abc',
          source: HumanizeResearchSource.CANON_LOG,
          text: 'commit',
        },
      ],
    });
    const result = await usecase.execute();
    expect(result.output.sources[1]).toMatchObject({
      status: CollectionStatus.FAILED,
      error: 'blog unavailable',
    });
    expect(modelRouter.route).toHaveBeenCalledTimes(1);
    expect(result.output.proposals).toEqual([]);
  });
  it('게이트 실패 제안은 skipped 에 사유와 함께 남기고 상한은 통과분으로 센다', async () => {
    canon.collect.mockResolvedValue({
      source: HumanizeResearchSource.CANON_LOG,
      status: CollectionStatus.OK,
      items: [
        {
          id: 'canon:abc',
          source: HumanizeResearchSource.CANON_LOG,
          text: 'commit',
        },
      ],
    });
    const proposal = {
      target: ProposalTarget.CANON,
      file: 'references/quick-rules.md',
      oldString: '행위자를 주어로("AI에 의해 생성" → "AI가 만든")',
      newString: 'changed',
      targetMetric: 'metric',
      rationale: 'reason',
      evidence: ['canon:abc'],
    };
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({
        proposals: [
          { ...proposal, file: 'bad' },
          proposal,
          proposal,
          proposal,
          proposal,
        ],
        enforcementGaps: [
          {
            ruleId: 'prompt.habit.comma-after-ending',
            evidence: ['canon:abc'],
          },
          { ruleId: 'B', evidence: [] },
          { ruleId: 'C', evidence: ['unknown'] },
        ],
      }),
      modelUsed: 'codex',
    });
    const result = await usecase.execute();
    expect(result.output.enforcementGaps).toEqual([
      { ruleId: 'prompt.habit.comma-after-ending', evidence: ['canon:abc'] },
    ]);
    expect(result.output.proposals).toHaveLength(3);
    expect(result.output.proposals[0].ruleIds).toEqual(['A-8']);
    expect(result.output.skipped.map((entry) => entry.reason)).toEqual([
      'FILE_NOT_ALLOWED',
      'OVER_LIMIT',
    ]);
  });
  it('정본 검사 실패와 예외는 skipped 에 기록하고 블로그는 검사하지 않는다', async () => {
    canon.collect.mockResolvedValue({
      source: HumanizeResearchSource.CANON_LOG,
      status: CollectionStatus.OK,
      items: [
        {
          id: 'canon:abc',
          source: HumanizeResearchSource.CANON_LOG,
          text: 'commit',
        },
      ],
    });
    const proposal = {
      target: ProposalTarget.CANON,
      file: 'references/quick-rules.md',
      oldString:
        '| A-9 | "~에 의해" 피동 | S2 | 행위자를 주어로("AI에 의해 생성" → "AI가 만든") |',
      newString: 'changed',
      targetMetric: 'metric',
      rationale: 'reason',
      evidence: ['canon:abc'],
    };
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({
        proposals: [proposal, proposal],
        enforcementGaps: [],
        injectionNotices: [],
      }),
      modelUsed: 'codex',
    });
    canonCheck.check
      .mockResolvedValueOnce({
        reason: 'SELFCHECK_FAILED',
        baseSha: 'abc',
        ruleIds: [],
      })
      .mockRejectedValueOnce(new Error('failed'));
    const result = await usecase.execute();
    expect(result.output.proposals).toEqual([]);
    expect(result.output.skipped.map((entry) => entry.reason)).toEqual([
      'SELFCHECK_FAILED',
      'CANON_CHECK_ERROR',
    ]);
  });
  it('블로그 제안은 정본 검사를 건너뛰고 baseSha 를 null 로 둔다', async () => {
    blog.collect.mockResolvedValue({
      source: HumanizeResearchSource.BLOG,
      status: CollectionStatus.OK,
      items: [
        { id: 'blog:1', source: HumanizeResearchSource.BLOG, text: '근거' },
      ],
    });
    const proposal = {
      target: ProposalTarget.BLOG,
      file: 'src/humanize/domain/humanize-system.prompt.ts',
      oldString:
        '  - "~에 의해" 피동 → 행위자를 주어로("AI에 의해 생성된" → "AI가 만든")',
      newString: '새 문구',
      targetMetric: 'metric',
      rationale: 'reason',
      evidence: ['blog:1'],
    };
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({
        proposals: [proposal],
        enforcementGaps: [],
        injectionNotices: [],
      }),
      modelUsed: 'codex',
    });
    const result = await usecase.execute();
    expect(canonCheck.check).not.toHaveBeenCalled();
    expect(taxonomyDraft.draft).not.toHaveBeenCalled();
    expect(result.output.proposals[0]).toMatchObject({
      baseSha: null,
      ruleIds: [],
      taxonomyEdits: [],
      regression: null,
    });
    expect(result.included[0].id).toBe('blog:1');
  });
  it('strict 초안이 실패한 canon 제안은 정본 검사로 가지 않는다', async () => {
    canon.collect.mockResolvedValue({
      source: HumanizeResearchSource.CANON_LOG,
      status: CollectionStatus.OK,
      items: [
        {
          id: 'canon:abc',
          source: HumanizeResearchSource.CANON_LOG,
          text: 'commit',
        },
      ],
    });
    const proposal = {
      target: ProposalTarget.CANON,
      file: 'references/quick-rules.md',
      oldString:
        '| A-9 | "~에 의해" 피동 | S2 | 행위자를 주어로("AI에 의해 생성" → "AI가 만든") |',
      newString: '| A-9 | 바뀐 행 | S2 | 처방 |',
      targetMetric: 'metric',
      rationale: 'reason',
      evidence: ['canon:abc'],
    };
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({
        proposals: [proposal, proposal],
        enforcementGaps: [],
        injectionNotices: [],
      }),
      modelUsed: 'codex',
    });
    taxonomyDraft.draft.mockResolvedValueOnce(
      ProposalSkipReason.CANON_PAIR_MISMATCH,
    );
    const result = await usecase.execute();
    expect(canonCheck.check).toHaveBeenCalledTimes(1);
    expect(canonCheck.check).toHaveBeenCalledWith(
      expect.objectContaining({ taxonomyEdits: [taxonomyEdit] }),
    );
    expect(taxonomyDraft.draft).toHaveBeenCalledWith(
      expect.objectContaining({
        taxonomy: expect.stringContaining('### A-9.'),
      }),
    );
    expect(result.output.skipped.map((entry) => entry.reason)).toEqual([
      ProposalSkipReason.CANON_PAIR_MISMATCH,
    ]);
    expect(result.output.proposals[0]).toMatchObject({
      taxonomyEdits: [taxonomyEdit],
      baseSha: 'abc',
      regression: null,
    });
  });
  it('taxonomy 를 못 읽으면 canon 제안만 건너뛰고 블로그 제안은 남긴다', async () => {
    const withoutTaxonomy = mkdtempSync(join(tmpdir(), 'humanize-rules-'));
    mkdirSync(join(withoutTaxonomy, 'references'));
    writeFileSync(
      join(withoutTaxonomy, 'references/quick-rules.md'),
      '| A-9 | "~에 의해" 피동 | S2 | 행위자를 주어로("AI에 의해 생성" → "AI가 만든") |\n## 등급 기준 (자가 채점)',
    );
    config.get.mockReturnValue(withoutTaxonomy);
    canon.collect.mockResolvedValue({
      source: HumanizeResearchSource.CANON_LOG,
      status: CollectionStatus.OK,
      items: [
        {
          id: 'canon:abc',
          source: HumanizeResearchSource.CANON_LOG,
          text: 'commit',
        },
      ],
    });
    blog.collect.mockResolvedValue({
      source: HumanizeResearchSource.BLOG,
      status: CollectionStatus.OK,
      items: [
        { id: 'blog:1', source: HumanizeResearchSource.BLOG, text: '근거' },
      ],
    });
    const canonProposal = {
      target: ProposalTarget.CANON,
      file: 'references/quick-rules.md',
      oldString:
        '| A-9 | "~에 의해" 피동 | S2 | 행위자를 주어로("AI에 의해 생성" → "AI가 만든") |',
      newString: '| A-9 | 바뀐 행 | S2 | 처방 |',
      targetMetric: 'metric',
      rationale: 'reason',
      evidence: ['canon:abc'],
    };
    const blogProposal = {
      target: ProposalTarget.BLOG,
      file: 'src/humanize/domain/humanize-system.prompt.ts',
      oldString:
        '  - "~에 의해" 피동 → 행위자를 주어로("AI에 의해 생성된" → "AI가 만든")',
      newString: '새 문구',
      targetMetric: 'metric',
      rationale: 'reason',
      evidence: ['blog:1'],
    };
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({
        proposals: [canonProposal, blogProposal],
        enforcementGaps: [],
        injectionNotices: [],
      }),
      modelUsed: 'codex',
    });
    const result = await usecase.execute();
    expect(taxonomyDraft.draft).not.toHaveBeenCalled();
    expect(result.output.skipped.map((entry) => entry.reason)).toEqual([
      ProposalSkipReason.TAXONOMY_DRAFT_FAILED,
    ]);
    expect(result.output.proposals.map((proposal) => proposal.target)).toEqual([
      ProposalTarget.BLOG,
    ]);
  });
});
