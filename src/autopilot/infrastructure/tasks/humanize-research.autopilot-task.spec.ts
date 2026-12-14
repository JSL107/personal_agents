import { ConfigService } from '@nestjs/config';

import { RunHumanizeResearchUsecase } from '../../../agent/humanize-research/application/run-humanize-research.usecase';
import { stubOf } from '../../../common/testing/stub.helper';
import { HumanizeResearchAutopilotTask } from './humanize-research.autopilot-task';

describe('HumanizeResearchAutopilotTask', () => {
  it('ENABLED가 false면 수집·모델 경로를 호출하지 않는다', async () => {
    const config = { get: jest.fn().mockReturnValue('false') };
    const research = { execute: jest.fn() };
    const task = new HumanizeResearchAutopilotTask(
      stubOf<ConfigService>(config),
      stubOf<RunHumanizeResearchUsecase>(research),
    );
    expect(await task.run()).toEqual({ skip: true });
    expect(research.execute).not.toHaveBeenCalled();
  });
});

it('PR 스위치가 켜지면 제안의 전문과 근거를 담은 카드를 만든다', async () => {
  const oldString =
    '  - 단일 피동 남발("검토된다", "예상된다", "~될 것으로 기대된다") → 능동으로. 행위자가 원문에 있으면 주어로 세우고, 없으면 주어를 생략한 능동으로 바꿔라("검토된다" → "검토한다"). 없는 행위자를 지어내지는 마라.';
  const config = { get: jest.fn().mockReturnValue('true') };
  const research = {
    execute: jest.fn().mockResolvedValue({
      output: {
        proposals: [
          {
            target: 'blog',
            taxonomyEdits: [],
            regression: null,
            file: 'src/humanize/domain/humanize-system.prompt.ts',
            oldString,
            newString: '새 문구',
            targetMetric: 'metric',
            rationale: 'reason',
            evidence: ['blog:1'],
            baseSha: null,
            ruleIds: [],
          },
        ],
        sources: [],
        skipped: [],
        enforcementGaps: [],
        injectionNotices: [],
        droppedForBudget: [],
        processed: {
          humanizerMaxRunId: null,
          blogPostIds: [],
          upstreamHead: null,
          canonHead: null,
          arxivIds: [],
        },
      },
      included: [{ id: 'blog:1', source: 'BLOG', text: '실제 근거' }],
    }),
  };
  const task = new HumanizeResearchAutopilotTask(
    stubOf<ConfigService>(config),
    stubOf<RunHumanizeResearchUsecase>(research),
  );
  const result = await task.run();
  expect(oldString.length).toBeGreaterThan(120);
  expect(result.previews).toHaveLength(1);
  expect(result.previews?.[0].previewText).toContain(oldString);
  expect(result.previews?.[0].previewText).toContain('실제 근거');
  expect(result.previews?.[0].previewText).toContain(
    '⚠️ 공개 저장소(JSL107/personal_agents) PR 입니다. 지표·근거 문구와 근거 id 가 공개됩니다(근거 발췌는 싣지 않음).',
  );
});

it('PR 스위치가 꺼지면 제안이 있어도 previews 를 만들지 않는다', async () => {
  const config = {
    get: jest.fn((key: string) =>
      key === 'HUMANIZE_RESEARCH_ENABLED' ? 'true' : 'false',
    ),
  };
  const research = {
    execute: jest.fn().mockResolvedValue({
      output: {
        proposals: [
          {
            target: 'canon',
            taxonomyEdits: [],
            regression: null,
            file: 'references/quick-rules.md',
            oldString:
              '| A-9 | "~에 의해" 피동 | S2 | 행위자를 주어로("AI에 의해 생성" → "AI가 만든") |',
            newString: '새 규칙',
            targetMetric: 'metric',
            rationale: 'reason',
            evidence: ['canon:1'],
            baseSha: 'abc',
            ruleIds: ['A-9'],
          },
        ],
        sources: [],
        skipped: [],
        enforcementGaps: [],
        injectionNotices: [],
        droppedForBudget: [],
        processed: {
          humanizerMaxRunId: null,
          blogPostIds: [],
          upstreamHead: null,
          canonHead: null,
          arxivIds: [],
        },
      },
      included: [],
    }),
  };
  const task = new HumanizeResearchAutopilotTask(
    stubOf<ConfigService>(config),
    stubOf<RunHumanizeResearchUsecase>(research),
  );
  const result = await task.run();
  expect(result.previews).toBeUndefined();
});

it('정본 카드에 연결된 블로그 문구와 600자로 제한한 근거를 담는다', async () => {
  const oldString =
    '| A-9 | "~에 의해" 피동 | S2 | 행위자를 주어로("AI에 의해 생성" → "AI가 만든") |';
  const config = { get: jest.fn().mockReturnValue('true') };
  const research = {
    execute: jest.fn().mockResolvedValue({
      output: {
        proposals: [
          {
            target: 'canon',
            taxonomyEdits: [],
            regression: null,
            file: 'references/quick-rules.md',
            oldString,
            newString: '',
            targetMetric: 'metric',
            rationale: 'reason',
            evidence: ['canon:1'],
            baseSha: 'abc',
            ruleIds: ['A-9'],
          },
        ],
        sources: [],
        skipped: [],
        enforcementGaps: [],
        injectionNotices: [],
        droppedForBudget: [],
        processed: {
          humanizerMaxRunId: null,
          blogPostIds: [],
          upstreamHead: null,
          canonHead: null,
          arxivIds: [],
        },
      },
      included: [
        { id: 'canon:1', source: 'CANON_LOG', text: '가'.repeat(700) },
      ],
    }),
  };
  const task = new HumanizeResearchAutopilotTask(
    stubOf<ConfigService>(config),
    stubOf<RunHumanizeResearchUsecase>(research),
  );
  const result = await task.run();
  const preview = result.previews?.[0];
  expect(preview?.previewText).toContain(
    '  - "~에 의해" 피동 → 행위자를 주어로("AI에 의해 생성된" → "AI가 만든")',
  );
  expect(preview?.previewText).toContain('(규칙 행 삭제)');
  expect(preview?.previewText).not.toContain('가'.repeat(601));
  const excerpt = `[canon:1] ${'가'.repeat(600)}`;
  expect(preview?.previewText).toContain(excerpt);
  expect(preview?.payload).toEqual(
    expect.objectContaining({ evidenceExcerpts: [excerpt] }),
  );
  // 카드에 보이는 쪽은 결론 + 이유 + 이전→바뀐 문장 + 해당 경고뿐이다. 근거 발췌·근거 id 는 싣지 않는다.
  const lines = preview?.slackText?.split('\n') ?? [];
  expect(lines[0]).toContain('승인하면 윤문 스킬 규칙을 바꾸는 PR');
  expect(lines).toContain('왜: reason');
  expect(lines[2]).toMatch(/^이전: \| A-9 \|/);
  expect(lines).toContain('바뀐: (규칙 행 삭제)');
  expect(lines).toContain(
    '⚠️ 블로그 쪽 같은 규칙은 이번 PR 에 들어가지 않아요.',
  );
  expect(lines.length).toBeLessThanOrEqual(5);
  expect(preview?.slackText).not.toContain('canon:1');
  expect(preview?.slackText).not.toContain('가가가');
});

// PR 에는 전문이 커밋된다. 카드에서 자르면 승인자가 못 본 뒷부분이 PR 로 나간다(이대리 리뷰 #1098).
it('승인 카드는 160자를 넘는 여러 줄 문구도 자르지 않고 전부 보인다', async () => {
  const longOld = `${'이'.repeat(170)}\n둘째 줄 끝`;
  const longNew = `${'바'.repeat(170)}\n숨으면 안 되는 끝부분`;
  const config = { get: jest.fn().mockReturnValue('true') };
  const research = {
    execute: jest.fn().mockResolvedValue({
      output: {
        proposals: [
          {
            target: 'blog',
            taxonomyEdits: [],
            regression: null,
            file: 'src/agent/blog/domain/prompt/blog.prompt.ts',
            oldString: longOld,
            newString: longNew,
            targetMetric: 'metric',
            rationale: '왜'.repeat(200),
            evidence: [],
            baseSha: null,
            ruleIds: [],
          },
        ],
        sources: [],
        skipped: [],
        enforcementGaps: [],
        injectionNotices: [],
        droppedForBudget: [],
        processed: {
          humanizerMaxRunId: null,
          blogPostIds: [],
          upstreamHead: null,
          canonHead: null,
          arxivIds: [],
        },
      },
      included: [],
    }),
  };
  const task = new HumanizeResearchAutopilotTask(
    stubOf<ConfigService>(config),
    stubOf<RunHumanizeResearchUsecase>(research),
  );
  const slackText = (await task.run()).previews?.[0].slackText ?? '';
  expect(slackText).toContain(`이전: ${longOld}`);
  expect(slackText).toContain(`바뀐: ${longNew}`);
  expect(slackText).toContain('숨으면 안 되는 끝부분');
  // 설명 줄(왜)만 자른다.
  expect(slackText).toContain(`왜: ${'왜'.repeat(160)}…`);
  expect(slackText).toContain('⚠️ 공개 저장소 PR');
});

it('검사한 두 규칙 ID의 블로그 문구를 모두 경고한다', async () => {
  const oldString = '행위자를 주어로("AI에 의해 생성" → "AI가 만든")';
  const linkedBlogText =
    '  - "~에 의해" 피동 → 행위자를 주어로("AI에 의해 생성된" → "AI가 만든")';
  const config = { get: jest.fn().mockReturnValue('true') };
  const research = {
    execute: jest.fn().mockResolvedValue({
      output: {
        proposals: [
          {
            target: 'canon',
            taxonomyEdits: [],
            regression: null,
            file: 'references/quick-rules.md',
            oldString,
            newString: '새 문구',
            targetMetric: 'metric',
            rationale: 'reason',
            evidence: [],
            baseSha: 'abc',
            ruleIds: ['A-8', 'A-9'],
          },
        ],
        sources: [],
        skipped: [],
        enforcementGaps: [],
        injectionNotices: [],
        droppedForBudget: [],
        processed: {
          humanizerMaxRunId: null,
          blogPostIds: [],
          upstreamHead: null,
          canonHead: null,
          arxivIds: [],
        },
      },
      included: [],
    }),
  };
  const task = new HumanizeResearchAutopilotTask(
    stubOf<ConfigService>(config),
    stubOf<RunHumanizeResearchUsecase>(research),
  );
  const result = await task.run();
  const doublePassiveText =
    '  - 이중 피동 "~되어진다/~보여진다" → 단일 피동("판단된다") 또는 능동';
  expect(result.previews?.[0].previewText).toContain(doublePassiveText);
  expect(result.previews?.[0].previewText).toContain(
    `블로그 쪽 미반영: ${doublePassiveText}\n${linkedBlogText}`,
  );
  expect(result.previews?.[0].payload).toEqual(
    expect.objectContaining({
      linkedBlogText: `${doublePassiveText}\n${linkedBlogText}`,
    }),
  );
  expect(result.previews?.[0].payload).not.toHaveProperty('linkId');
});

it('외부 근거와 모델 문구를 카드에서 이스케이프하고 payload 원문은 보존한다', async () => {
  const excerpt = '<!channel> <https://evil|정본 PR>';
  const config = { get: jest.fn().mockReturnValue('true') };
  const research = {
    execute: jest.fn().mockResolvedValue({
      output: {
        proposals: [
          {
            target: 'blog',
            taxonomyEdits: [],
            regression: null,
            file: 'src/humanize/domain/humanize-system.prompt.ts',
            oldString:
              '  - "~에 의해" 피동 → 행위자를 주어로("AI에 의해 생성된" → "AI가 만든")',
            newString: '<새 문구>',
            targetMetric: '<metric>',
            rationale: '<reason>',
            evidence: ['blog:<1>'],
            baseSha: null,
            ruleIds: [],
          },
        ],
        sources: [],
        skipped: [],
        enforcementGaps: [],
        injectionNotices: [],
        droppedForBudget: [],
        processed: {
          humanizerMaxRunId: null,
          blogPostIds: [],
          upstreamHead: null,
          canonHead: null,
          arxivIds: [],
        },
      },
      included: [{ id: 'blog:<1>', source: 'BLOG', text: excerpt }],
    }),
  };
  const task = new HumanizeResearchAutopilotTask(
    stubOf<ConfigService>(config),
    stubOf<RunHumanizeResearchUsecase>(research),
  );
  const result = await task.run();
  const preview = result.previews?.[0];
  expect(preview?.previewText).toContain(
    '[blog:&lt;1&gt;] &lt;!channel&gt; &lt;https://evil|정본 PR&gt;',
  );
  expect(preview?.previewText).toContain('지표: &lt;metric&gt;');
  expect(preview?.previewText).toContain('근거: &lt;reason&gt;');
  expect(preview?.previewText).toContain('후 문구:\n&lt;새 문구&gt;');
  expect(preview?.previewText).not.toContain(excerpt);
  expect(preview?.payload).toEqual(
    expect.objectContaining({
      evidenceExcerpts: [`[blog:<1>] ${excerpt}`],
      newString: '<새 문구>',
    }),
  );
});

const runWithProposal = async (extra: Record<string, unknown>) => {
  const config = { get: jest.fn().mockReturnValue('true') };
  const research = {
    execute: jest.fn().mockResolvedValue({
      output: {
        proposals: [
          {
            target: 'canon',
            taxonomyEdits: [],
            regression: null,
            file: 'references/quick-rules.md',
            oldString: '4. 격식 보존',
            newString: '4. 격식 양방향 보존',
            targetMetric: 'metric',
            rationale: 'reason',
            evidence: [],
            baseSha: 'abc',
            ruleIds: [],
            ...extra,
          },
        ],
        sources: [],
        skipped: [],
        enforcementGaps: [],
        injectionNotices: [],
        droppedForBudget: [],
        processed: {
          humanizerMaxRunId: null,
          blogPostIds: [],
          upstreamHead: null,
          canonHead: null,
          arxivIds: [],
        },
      },
      included: [],
    }),
  };
  const task = new HumanizeResearchAutopilotTask(
    stubOf<ConfigService>(config),
    stubOf<RunHumanizeResearchUsecase>(research),
  );
  return (await task.run()).previews?.[0];
};

it('예문이 있으면 바뀐 줄 아래에 이스케이프한 예문 한 줄을 보인다', async () => {
  const preview = await runWithProposal({
    exampleBefore: '<보고서를> 작성하였다',
    exampleAfter: '보고서를 썼다',
  });
  const lines = preview?.slackText?.split('\n') ?? [];
  const index = lines.findIndex((line) => line.startsWith('바뀐: '));
  expect(lines[index + 1]).toBe(
    '예: 「&lt;보고서를&gt; 작성하였다」 → 「보고서를 썼다」',
  );
});

it('예문이 없는 카드(도입 전 카드 포함)는 예문 줄을 생략한다', async () => {
  const preview = await runWithProposal({});
  expect(preview?.slackText).not.toContain('예: ');
});

const A10_OLD = '### A-10. 할 수 있다 [S2] · 근거:observed\n- 패턴: 4회+';
const A10_NEW = '### A-10. 할 수 있다 [S2] · 근거:observed\n- 패턴: <5회+>';

it('canon card shows full taxonomy before/after', async () => {
  const preview = await runWithProposal({
    taxonomyEdits: [{ oldString: A10_OLD, newString: A10_NEW }],
  });
  expect(preview?.slackText).toContain(`strict 이전: ${A10_OLD}`);
  expect(preview?.slackText).toContain(
    'strict 바뀐: ### A-10. 할 수 있다 [S2] · 근거:observed\n- 패턴: &lt;5회+&gt;',
  );
  expect(preview?.previewText).toContain(`strict 정본 전 문구:\n${A10_OLD}`);
  expect(preview?.slackText).toContain('회귀 사례 없음');
});

it('canon card shows regression draft line', async () => {
  const preview = await runWithProposal({
    taxonomyEdits: [{ oldString: A10_OLD, newString: A10_NEW }],
    regression: {
      name: 'a10-five-positive',
      input: '높일 수 있다. <줄일> 수 있다.',
      include: [{ id: 'A-10', severity: 'S2' }],
      exclude: [],
    },
  });
  expect(preview?.slackText).toContain(
    '회귀 사례 초안(a10-five-positive): 높일 수 있다. &lt;줄일&gt; 수 있다.',
  );
  expect(preview?.previewText).toContain('회귀 사례 초안(a10-five-positive)');
  expect(preview?.slackText).toContain(
    '회귀 기대: 나와야 함 A-10(S2) · 없어야 함 없음',
  );
  expect(preview?.previewText).toContain(
    '회귀 기대: 나와야 함 A-10(S2) · 없어야 함 없음',
  );
});

it('blog card has no strict lines', async () => {
  const preview = await runWithProposal({
    target: 'blog',
    file: 'src/humanize/domain/humanize-system.prompt.ts',
  });
  expect(preview?.slackText).not.toContain('strict');
  expect(preview?.slackText).not.toContain('회귀 사례');
});
