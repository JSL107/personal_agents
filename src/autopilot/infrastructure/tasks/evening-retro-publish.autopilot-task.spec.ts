import { EVENING_KPT_SYSTEM_PROMPT } from '../../../agent/blog/domain/prompt/evening-kpt.prompt';
import { DailyPlan } from '../../../agent/pm/domain/pm-agent.type';
import { TriggerType } from '../../../agent-run/domain/agent-run.type';
import { stubOf } from '../../../common/testing/stub.helper';
import { WorkSessionDigest } from '../../../local-sessions/domain/work-session-digest';
import { AgentType } from '../../../model-router/domain/model-router.type';
import { PREVIEW_KIND } from '../../../preview-gate/domain/preview-action.type';
import {
  WorkContextLoadResult,
  WorkContextLoadStatus,
} from '../../../work-context/domain/work-context-load.type';
import { EveningRetroPublishTask } from './evening-retro-publish.autopilot-task';

const CTX = { ownerSlackUserId: 'U1', firedAtKst: '2026-07-03' };
// CTX 회차 날짜(07-03 KST)의 아침 09:00 — 아침 PM 실행은 회차 날짜에 끝난 것만 판정 대상이다.
const CTX_MORNING_ENDED_AT = new Date('2026-07-03T00:00:00.000Z');
const WORK_CONTEXT_FAILURE_CASES: [WorkContextLoadStatus, string][] = [
  [WorkContextLoadStatus.MISSING, '승인된 업무 노트가 없어'],
  [WorkContextLoadStatus.UNAVAILABLE, '업무 노트를 읽지 못해'],
  [WorkContextLoadStatus.TOO_LARGE, '업무 노트가 너무 길어'],
];

// 원장의 PM 실행 output 은 DailyPlan 그대로다 — 인용은 그 모양일 때만 붙는다.
const pmPlanOutput = (title: string): DailyPlan => ({
  topPriority: {
    id: `user:${title}`,
    title,
    source: 'USER_INPUT',
    subtasks: [],
    isCriticalPath: false,
  },
  varianceAnalysis: { rolledOverTasks: [], analysisReasoning: '' },
  morning: [],
  afternoon: [],
  blocker: null,
  estimatedHours: 4,
  reasoning: 'r',
});

const RETRO_RESPONSE = {
  text: JSON.stringify({
    retrospective: { keep: 'r' },
    candidates: [
      {
        title: 'T',
        keywords: ['k'],
        blogValueScore: 70,
        reason: '실제 PR 근거가 충분하다.',
        sourceRefs: ['acme-corp/acme-api-v5#864'],
        outline: [
          '문제: PR 승인 전에는 정합성 문제가 드러나지 않았다.',
          '접근: user_to_group 동기화 경계를 보강했다.',
          '결과: 유령 학급 재발 가능성을 낮췄다.',
        ],
      },
    ],
    prNotes: [
      {
        ref: 'acme-corp/acme-api-v5#864',
        note: 'user_to_group 정합성 문제를 트랜잭션 경계로 보강',
      },
    ],
  }),
  modelUsed: 'gpt',
  provider: 'CHATGPT',
};

// KPT 회고 응답. 기본은 근거가 없어 두 칸 모두 비운 날이다.
const KPT_EMPTY_RESPONSE = {
  text: JSON.stringify({ keep: [], problem: [] }),
  modelUsed: 'gpt',
  provider: 'CHATGPT',
};

const kptResponse = (body: unknown) => ({
  text: JSON.stringify(body),
  modelUsed: 'gpt',
  provider: 'CHATGPT',
});

// KPT 항목의 인용이 실제로 들어 있는 worklog. 인용이 입력에 없으면 코드가 항목을 버린다.
const WORKLOG_TEXT =
  '첨부 누락을 재현한 뒤 원인을 고쳤다. 배포 검사가 실패해 변경을 되돌렸다.';
const WORKLOG_RUNS = [{ id: 1, output: WORKLOG_TEXT, endedAt: new Date() }];
const KEEP_ITEM = {
  subject: '첨부 누락',
  text: '재현부터 하고 원인을 고쳤다.',
  source: 'worklog',
  quote: '첨부 누락을 재현한 뒤 원인을 고쳤다',
};
const PROBLEM_ITEM = {
  subject: '배포 검사',
  text: '배포 검사가 실패해 변경을 되돌렸다.',
  source: 'worklog',
  quote: '배포 검사가 실패해 변경을 되돌렸다',
  tryNext: '내일은 배포 전에 검사를 로컬에서 먼저 돌린다.',
};

const PR_ITEM = {
  repo: 'acme-corp/acme-api-v5',
  number: 864,
  url: 'https://x',
  title: 't',
  body: 'b',
  mergedAt: '2026-07-03',
  additions: 0,
  deletions: 0,
  changedFilesCount: 0,
};

const makeTask = (opts: {
  todoDone?: boolean;
  enabledVal?: string;
  authorVal?: string;
  consoleOwnerVal?: string;
  personalRepositoriesVal?: string;
  prs?: (typeof PR_ITEM)[];
  openPrs?: (typeof PR_ITEM)[];
  openPrsError?: Error;
  worklogRuns?: { id: number; output: unknown; endedAt: Date }[];
  dailyEvalRuns?: { id: number; output: unknown; endedAt: Date }[];
  // 오늘 발송 원장. 기본은 아침 그룹 본문이 나간 상태 — 계획 판정을 보는 테스트의 전제다.
  deliveries?: {
    kind: string;
    itemKinds: string[];
    threadTs: string | null;
    status: string;
  }[];
  pmRuns?: {
    id: number;
    output: unknown;
    endedAt: Date;
    triggerType: TriggerType;
  }[];
  // 블로그 후보 호출의 응답.
  routeResult?: { text: string; modelUsed: string; provider: string };
  // KPT 회고 호출의 응답.
  kptResult?: { text: string; modelUsed: string; provider: string };
  workContextResult?: WorkContextLoadResult;
  kptError?: Error;
  sessions?: WorkSessionDigest[];
  humanized?: Record<string, string>;
  openPreviews?: { slackUserId: string }[];
  incidents?: { label: string; openedAt: Date }[];
  paperReturns?: { accountName: string; returnRate: string }[];
  paperTrades?: { buyCount: number; sellCount: number };
  paperNext?: { buyCount: number; sellCount: number; tradeDate: string };
  recommendRuns?: { id: number }[];
}) => {
  const config = {
    get: jest.fn().mockImplementation((key: string) => {
      if (key === 'EVENING_RETRO_PUBLISH_ENABLED') {
        return opts.enabledVal;
      }
      if (key === 'IMPACT_REPORT_GITHUB_AUTHOR') {
        return opts.authorVal ?? 'me';
      }
      if (key === 'CONSOLE_OWNER_SLACK_USER_ID') {
        return opts.consoleOwnerVal ?? 'U1';
      }
      if (key === 'PERSONAL_REPOS') {
        return opts.personalRepositoriesVal;
      }
      return undefined;
    }),
  };

  const githubClient = {
    listAuthorMergedPullRequestsSince: jest
      .fn()
      .mockResolvedValue(opts.prs ?? []),
    listAuthorOpenPullRequests: jest
      .fn()
      .mockImplementation(() =>
        opts.openPrsError
          ? Promise.reject(opts.openPrsError)
          : Promise.resolve(opts.openPrs ?? []),
      ),
  };

  const agentRunService = {
    findRecentSucceededRuns: jest
      .fn()
      .mockImplementation((args: { agentType: AgentType }) => {
        if (args.agentType === AgentType.WORK_REVIEWER) {
          return Promise.resolve(opts.worklogRuns ?? []);
        }
        if (args.agentType === AgentType.PO_EVAL) {
          return Promise.resolve(opts.dailyEvalRuns ?? []);
        }
        if (args.agentType === AgentType.PM) {
          return Promise.resolve(opts.pmRuns ?? []);
        }
        if (args.agentType === AgentType.PAPER_RECOMMEND) {
          return Promise.resolve(opts.recommendRuns ?? []);
        }
        return Promise.resolve([]);
      }),
    // 실제 execute 와 같은 계약으로 흉내낸다 — run 을 실행하고 결과를 outcome 으로 감싼다.
    // 그냥 값을 돌려주면 회고 생성이 실제로 호출되는지가 테스트에서 사라진다.
    execute: jest
      .fn()
      .mockImplementation(
        async ({
          run,
        }: {
          run: (context: {
            agentRunId: number;
          }) => Promise<{ result: unknown; modelUsed: string }>;
        }) => {
          const execution = await run({ agentRunId: 1 });
          return {
            result: execution.result,
            modelUsed: execution.modelUsed,
            agentRunId: 1,
          };
        },
      ),
  };

  // 회고(KPT)와 블로그 후보는 시스템 프롬프트로 가른다 — 둘은 나란히 불린다.
  const modelRouter = {
    route: jest
      .fn()
      .mockImplementation((args: { request: { systemPrompt?: string } }) => {
        if (args.request.systemPrompt === EVENING_KPT_SYSTEM_PROMPT) {
          return opts.kptError
            ? Promise.reject(opts.kptError)
            : Promise.resolve(opts.kptResult ?? KPT_EMPTY_RESPONSE);
        }
        return Promise.resolve(opts.routeResult ?? RETRO_RESPONSE);
      }),
  };
  const workSessionDigestService = {
    listSinceWithDiagnosticsAsync: jest.fn().mockResolvedValue({
      sessions: opts.sessions ?? [],
      failedFileCount: 0,
      scanFailed: false,
      selectionLimited: false,
      ownerMismatch: false,
    }),
  };

  // 기본은 통과(입력 그대로 반환) — 실패해도 원본을 돌려주는 실제 best-effort 계약과 같다.
  const humanizeService = {
    humanize: jest
      .fn()
      .mockImplementation((fields: Record<string, string>) =>
        Promise.resolve(opts.humanized ?? fields),
      ),
  };

  const deliveryRepository = {
    findSince: jest.fn().mockResolvedValue(
      opts.deliveries ?? [
        {
          kind: 'autopilot:morning',
          itemKinds: ['secretariat', 'morning-briefing'],
          threadTs: null,
          status: 'SENT',
          suppressReason: null,
          reactionCount: 0,
          replyCount: 0,
        },
      ],
    ),
  };

  // 마감 한 줄의 투자·넘어감 재료. 기본은 전부 비어 있다(모의투자 없음·장애 없음·남은 카드 없음).
  const findAllOpenPreviews = {
    execute: jest.fn().mockResolvedValue(opts.openPreviews ?? []),
  };
  const digestRepository = {
    findOpenIncidents: jest.fn().mockResolvedValue(opts.incidents ?? []),
    findPaperReturns: jest.fn().mockResolvedValue(opts.paperReturns ?? []),
    countPaperTrades: jest
      .fn()
      .mockResolvedValue(opts.paperTrades ?? { buyCount: 0, sellCount: 0 }),
    findNextPaperOrders: jest.fn().mockResolvedValue(opts.paperNext ?? null),
  };

  const buildMorningTodos = {
    reconcileBeforeListing: jest.fn().mockResolvedValue(undefined),
  };
  const buildEveningSummary = {
    execute: jest.fn().mockResolvedValue({
      loadFailed: !opts.todoDone,
      hasMorningList: true,
      done: opts.todoDone
        ? [
            {
              title: '작업 완료',
              url: null,
              detail: null,
              outsideMorningList: false,
              project: '노션',
            },
          ]
        : [],
      extraMergedPrCount: 0,
      notDone: [],
      ratio: null,
      waiting: null,
      backlog: null,
    }),
  };
  const readWorkContext = {
    execute: jest.fn().mockResolvedValue(
      opts.workContextResult ?? {
        status: WorkContextLoadStatus.READY,
        version: 1,
        block: '<untrusted-input>승인된 업무 맥락</untrusted-input>',
      },
    ),
  };

  const task = new EveningRetroPublishTask(
    agentRunService as never,
    githubClient as never,
    modelRouter as never,
    humanizeService as never,
    config as never,
    deliveryRepository as never,
    findAllOpenPreviews as never,
    digestRepository as never,
    buildMorningTodos as never,
    buildEveningSummary as never,
    workSessionDigestService as never,
    readWorkContext as never,
  );

  return {
    task,
    config,
    githubClient,
    agentRunService,
    modelRouter,
    humanizeService,
    buildMorningTodos,
    buildEveningSummary,
    workSessionDigestService,
    readWorkContext,
  };
};

describe('EveningRetroPublishTask', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-07-07T16:30:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('아침 발송 원장이 없으면 목록을 발송되지 않은 것으로 전달한다', async () => {
    const { task, buildEveningSummary, buildMorningTodos } = makeTask({
      deliveries: [],
    });
    await task.run(CTX);
    expect(buildEveningSummary.execute).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: 'U1', morningDelivered: false }),
    );
    expect(
      buildMorningTodos.reconcileBeforeListing.mock.invocationCallOrder[0],
    ).toBeLessThan(buildEveningSummary.execute.mock.invocationCallOrder[0]);
  });

  it('저녁 집계에 정규화한 머지 PR URL을 넘긴다', async () => {
    const { task, buildEveningSummary } = makeTask({ prs: [PR_ITEM] });

    await task.run(CTX);

    expect(buildEveningSummary.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        mergedPullRequestUrls: [
          'https://github.com/acme-corp/acme-api-v5/pull/864',
        ],
      }),
    );
  });

  it('업무 사실만 있는 날에도 회고를 돌린다', async () => {
    const { task, modelRouter } = makeTask({ todoDone: true });
    const result = await task.run(CTX);
    expect(result.summaryText).toContain(
      '*한 일 1건* (전체 목록은 댓글에)\n• 노션 1건: 작업 완료',
    );
    expect(result.detailText).toContain('*한 일 전체*\n• 작업 완료');
    // 스레드 순서는 「한 일 전체」 다음 회고다 — 본문이 "전체 목록은 댓글에" 로 먼저 가리킨다.
    expect(result.detailText?.indexOf('*한 일 전체*')).toBeLessThan(
      result.detailText?.indexOf('오늘의 회고') ?? -1,
    );
    expect(modelRouter.route).toHaveBeenCalled();
    expect(modelRouter.route.mock.calls[0][0].request.prompt).toContain(
      '작업 완료',
    );
  });

  it('(a) EVENING_RETRO_PUBLISH_ENABLED=false 이면 skip=true, route 미호출', async () => {
    const { task, modelRouter } = makeTask({ enabledVal: 'false' });

    const result = await task.run(CTX);

    expect(result.skip).toBe(true);
    expect(modelRouter.route).not.toHaveBeenCalled();
  });

  it('(b) 소스 전무(PR 0건, worklog null, dailyEval null) → 회고는 건너뛰되 마감 한 통은 낸다', async () => {
    const { task, modelRouter } = makeTask({
      prs: [],
      worklogRuns: [],
      dailyEvalRuns: [],
    });

    const result = await task.run(CTX);

    expect(result.skip).toBe(false);
    expect(modelRouter.route).not.toHaveBeenCalled();
    expect(result.summaryText).toContain('🌙 *7/3(금) 마감*');
    expect(result.summaryText).toContain('*한 일*\n• PR 0건 머지');
    expect(result.previews).toBeUndefined();
  });

  it.each(WORK_CONTEXT_FAILURE_CASES)(
    '회고 재료가 없어 조기 종료할 때도 %s 상태를 알린다',
    async (status, notice) => {
      const { task, modelRouter, agentRunService } = makeTask({
        prs: [],
        worklogRuns: [],
        dailyEvalRuns: [],
        workContextResult: { status, version: null, block: null },
      });

      const result = await task.run(CTX);

      expect(modelRouter.route).not.toHaveBeenCalled();
      expect(agentRunService.execute).not.toHaveBeenCalled();
      expect(result.summaryText).toContain(notice);
    },
  );

  it('보고 대상 노트가 없고 콘솔 owner가 다르면 설정 불일치를 알린다', async () => {
    const { task, readWorkContext, buildMorningTodos, buildEveningSummary } =
      makeTask({
        consoleOwnerVal: 'U2',
        workContextResult: {
          status: WorkContextLoadStatus.MISSING,
          version: null,
          block: null,
        },
      });

    const result = await task.run(CTX);

    expect(readWorkContext.execute).toHaveBeenCalledWith({
      ownerUserId: 'U1',
      maxBytes: 8000,
    });
    expect(buildMorningTodos.reconcileBeforeListing).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: null }),
    );
    expect(buildEveningSummary.execute).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: null }),
    );
    expect(result.summaryText).toContain(
      '콘솔과 보고서의 사용자 설정이 달라 업무 노트를 적용하지 못했습니다.',
    );
    expect(result.summaryText).toContain(
      '콘솔과 보고서의 사용자 설정이 달라 할 일 목록을 확인하지 못했습니다.',
    );
    expect(result.summaryText).not.toContain('U1');
    expect(result.summaryText).not.toContain('U2');
  });

  it('콘솔 owner가 달라도 보고 대상자의 승인 노트가 있으면 사용한다', async () => {
    const { task, modelRouter, buildEveningSummary, githubClient } = makeTask({
      consoleOwnerVal: 'U2',
      prs: [PR_ITEM],
      worklogRuns: WORKLOG_RUNS,
      workContextResult: {
        status: WorkContextLoadStatus.READY,
        version: 2,
        block: '<untrusted-input>보고 대상자의 승인 노트</untrusted-input>',
      },
    });

    const result = await task.run(CTX);

    const kptCall = (modelRouter.route as jest.Mock).mock.calls.find(
      ([args]: [{ request: { systemPrompt: string } }]) =>
        args.request.systemPrompt === EVENING_KPT_SYSTEM_PROMPT,
    );
    expect(kptCall[0].request.prompt).toContain('보고 대상자의 승인 노트');
    expect(buildEveningSummary.execute).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: null, mergedPullRequestUrls: null }),
    );
    expect(
      githubClient.listAuthorMergedPullRequestsSince,
    ).not.toHaveBeenCalled();
    expect(githubClient.listAuthorOpenPullRequests).not.toHaveBeenCalled();
    expect(result.summaryText).toContain(
      '콘솔과 보고서의 사용자 설정이 달라 할 일 목록을 확인하지 못했습니다.',
    );
    expect(result.summaryText).toContain(
      '콘솔과 보고서의 사용자 설정이 달라 GitHub PR을 확인하지 못했습니다.',
    );
    expect(result.summaryText).toContain('머지한 PR을 확인하지 못했어요');
    expect(result.summaryText).not.toContain('PR 0건 머지');
    expect(result.summaryText).not.toContain('업무 노트를 적용하지 못했습니다');
  });

  it('콘솔과 보고서의 owner가 같으면 기존 할 일 목록을 조회한다', async () => {
    const { task, buildMorningTodos, buildEveningSummary, githubClient } =
      makeTask({
        consoleOwnerVal: 'U1',
        todoDone: true,
        prs: [PR_ITEM],
        workContextResult: {
          status: WorkContextLoadStatus.READY,
          version: 2,
          block: '<untrusted-input>승인 노트</untrusted-input>',
        },
      });

    const result = await task.run(CTX);

    expect(buildMorningTodos.reconcileBeforeListing).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: 'U1' }),
    );
    expect(buildEveningSummary.execute).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: 'U1' }),
    );
    expect(
      githubClient.listAuthorMergedPullRequestsSince,
    ).toHaveBeenCalledTimes(1);
    expect(githubClient.listAuthorOpenPullRequests).toHaveBeenCalledTimes(1);
    expect(result.summaryText).toContain('작업 완료');
    expect(result.summaryText).not.toContain('사용자 설정이 달라');
  });

  it('콘솔 owner가 미설정이면 노트 없음 안내를 유지한다', async () => {
    const { task } = makeTask({
      consoleOwnerVal: '',
      workContextResult: {
        status: WorkContextLoadStatus.MISSING,
        version: null,
        block: null,
      },
    });

    const result = await task.run(CTX);

    expect(result.summaryText).toContain('승인된 업무 노트가 없어');
    expect(result.summaryText).not.toContain('사용자 설정이 달라');
  });

  it('(c) PR 1건 있음 → previews.length === 2, 경력 payload.prGroups 에 acme-corp/acme-api-v5#864 포함', async () => {
    const { task } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    const result = await task.run(CTX);

    expect(result.skip).toBe(false);
    expect(result.previews).toHaveLength(2);

    const careerPreview = result.previews?.find(
      (p) => p.kind === PREVIEW_KIND.EVENING_CAREER_REFLECT,
    );
    expect(careerPreview).toBeDefined();
    expect(
      (careerPreview?.payload as { prGroups: string[][] }).prGroups,
    ).toEqual([['acme-corp/acme-api-v5#864']]);
  });

  it('(c-3) 회사 PR 과 개인 PR 이 섞인 날은 저장소별 묶음으로 갈라 담는다', async () => {
    const { task } = makeTask({
      prs: [
        PR_ITEM,
        {
          ...PR_ITEM,
          number: 401,
          repo: 'JSL107/personal_agents',
          url: 'https://github.com/JSL107/personal_agents/pull/401',
        },
      ],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    const result = await task.run(CTX);

    const careerPreview = result.previews?.find(
      (p) => p.kind === PREVIEW_KIND.EVENING_CAREER_REFLECT,
    );
    const { prGroups } = careerPreview?.payload as { prGroups: string[][] };

    expect(prGroups).toHaveLength(2);
    for (const group of prGroups) {
      const repositories = new Set(group.map((ref) => ref.split('#')[0]));
      expect(repositories.size).toBe(1);
    }
  });

  it('(c-2) 회고 생성을 EVENING_RETRO 실행 원장으로 감싼다', async () => {
    const { task, agentRunService } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    await task.run(CTX);

    // 원장을 거치지 않으면 카드가 안 온 날 실패인지 후보 0건인지 구분할 근거가 없다.
    expect(agentRunService.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        agentType: AgentType.EVENING_RETRO,
        triggerType: TriggerType.AUTOPILOT_EVENING_RETRO_CRON,
      }),
    );
  });

  it('(c-3) 회고 생성이 실패하면 원장에 남기고 카드 없이 fallback 한다', async () => {
    const { task, agentRunService } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: [],
      dailyEvalRuns: [],
    });
    agentRunService.execute.mockRejectedValue(new Error('codex down'));

    const result = await task.run(CTX);

    expect(agentRunService.execute).toHaveBeenCalledTimes(1);
    expect(result.skip).toBe(false);
    expect(result.previews).toBeUndefined();
    expect(result.summaryText).toContain('codex down');
  });

  it.each(WORK_CONTEXT_FAILURE_CASES)(
    '모델 실패 fallback에서도 %s 상태를 알린다',
    async (status, notice) => {
      const { task, agentRunService } = makeTask({
        prs: [PR_ITEM],
        workContextResult: { status, version: null, block: null },
      });
      agentRunService.execute.mockRejectedValue(new Error('codex down'));

      const result = await task.run(CTX);

      expect(result.summaryText).toContain('codex down');
      expect(result.summaryText).toContain(notice);
    },
  );

  it('(d) PR 없음 + worklog run 1건 있음 → 회고는 보내되 근거 본문이 없는 블로그 카드는 내지 않는다', async () => {
    const { task } = makeTask({
      prs: [],
      worklogRuns: [{ id: 1, output: 'worklog text', endedAt: new Date() }],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    const result = await task.run(CTX);

    expect(result.skip).toBe(false);
    expect(result.previews).toHaveLength(0);
  });

  // 시스템 시각(07-08 KST)과 회차 날짜(CTX 07-03)가 다르다 — 늦게 회수된 회차도 제목 날짜의 PR 을 읽어야 한다.
  it('(e) GitHub merged 조회는 회차 날짜(firedAtKst) KST 00:00 을 UTC(Z) 표기로 sinceIsoDate 에 넘긴다', async () => {
    const { task, githubClient } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    await task.run(CTX);

    // KST 2026-07-03 00:00 == UTC 2026-07-02 15:00. 가리키는 순간은 같지만 표기가 다르다.
    expect(githubClient.listAuthorMergedPullRequestsSince).toHaveBeenCalledWith(
      expect.objectContaining({
        sinceIsoDate: '2026-07-02T15:00:00.000Z',
        // 끝도 회차 날짜로 자른다 — 다음 날 머지분이 섞이거나 건수 한도를 먼저 채우지 않게.
        untilIsoDate: '2026-07-03T15:00:00.000Z',
      }),
    );
  });

  // 회귀 방지 — 이전엔 `2026-07-08T00:00:00+09:00` 을 넘겼고, 이 값이 GitHub search 쿼리에
  // 들어가면 octokit 이 `+` 를 escape 하지 않아 GitHub 이 날짜를 못 읽고 조용히 0건을 반환했다.
  // 에러가 아니라 "머지된 PR 없음" 으로 위장돼 두 주 가까이 발행 후보가 사라졌다.
  it('(e-2) sinceIsoDate 에 URL 인코딩을 깨뜨리는 `+` offset 을 넣지 않는다', async () => {
    const { task, githubClient } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    await task.run(CTX);

    const [call] = (githubClient.listAuthorMergedPullRequestsSince as jest.Mock)
      .mock.calls;
    expect(call[0].sinceIsoDate).not.toContain('+');
  });

  it('(f) 회고 prompt 에 회사/개인 소스 라벨을 포함한다', async () => {
    const personalPr = {
      ...PR_ITEM,
      repo: 'JSL107/personal_agents',
      number: 142,
      title: '개인 PR',
    };
    const { task, modelRouter } = makeTask({
      authorVal: 'JSL107',
      prs: [PR_ITEM, personalPr],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    await task.run(CTX);

    const routeInput = modelRouter.route.mock.calls[0][0];
    expect(routeInput.request.prompt).toContain(
      '[회사 실무][acme-corp/acme-api-v5#864]',
    );
    expect(routeInput.request.prompt).toContain(
      '[개인 프로젝트][JSL107/personal_agents#142]',
    );
    expect(routeInput.request.prompt).toContain('(프로젝트: 이대리)');
  });

  it('(g) summary 와 블로그 preview 에 reason/sourceRefs/sourcePrs 를 반영한다', async () => {
    const { task } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    const result = await task.run(CTX);
    const blogPreview = result.previews?.find(
      (preview) => preview.kind === PREVIEW_KIND.EVENING_BLOG_PUBLISH,
    );
    const payload = blogPreview?.payload as {
      topPick: {
        title: string;
        keywords: string[];
        reason: string;
        sourceRefs: string[];
        outline: string[];
      };
      sourcePrs: Array<{
        repo: string;
        number: number;
        url: string;
        title: string;
        body: string;
      }>;
    };

    // 회고·후보 이유는 스레드(회고 전문)에 있다.
    expect(result.previews?.[0].previewText).toContain('회사 실무');
    // 후보는 승인 카드가 맡는다 — 회고 스레드에는 싣지 않는다.
    expect(result.detailText).not.toContain('실제 PR 근거가 충분하다.');
    // 카드는 첫 줄만으로 판단되게 점수·제목·근거만 싣고, 쓸 가치·개요는 싣지 않는다.
    expect(blogPreview?.previewText.split('\n')[0]).toContain(
      '근거 회사 실무 acme-api-v5#864',
    );
    expect(blogPreview?.previewText).not.toContain('왜 쓸 가치');
    expect(blogPreview?.previewText).not.toContain('*초안 개요*');
    expect(blogPreview?.previewText.split('\n')).toHaveLength(2);
    expect(payload.topPick.reason).toBe('실제 PR 근거가 충분하다.');
    expect(payload.topPick.sourceRefs).toEqual(['acme-corp/acme-api-v5#864']);
    expect(payload.topPick.outline).toEqual([
      '문제: PR 승인 전에는 정합성 문제가 드러나지 않았다.',
      '접근: user_to_group 동기화 경계를 보강했다.',
      '결과: 유령 학급 재발 가능성을 낮췄다.',
    ]);
    expect(payload.sourcePrs).toEqual([
      {
        repo: 'acme-corp/acme-api-v5',
        number: 864,
        url: 'https://x',
        title: 't',
        body: 'b',
      },
    ]);
  });

  it('(g-2) 블로그 카드 둘째 줄은 누르면 일어나는 일만 적는다 — 개요 유무와 무관', async () => {
    const routeResult = {
      ...RETRO_RESPONSE,
      text: JSON.stringify({
        retrospective: { keep: 'r' },
        candidates: [
          {
            title: 'T',
            keywords: ['k'],
            blogValueScore: 70,
            reason: '실제 PR 근거가 충분하다.',
            sourceRefs: ['acme-corp/acme-api-v5#864'],
            outline: [],
          },
        ],
        prNotes: [],
      }),
    };
    const { task } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult,
    });

    const result = await task.run(CTX);
    const blogPreview = result.previews?.find(
      (preview) => preview.kind === PREVIEW_KIND.EVENING_BLOG_PUBLISH,
    );

    expect(blogPreview?.previewText).toBe(
      '📝 *블로그 후보 70점* · 「T」 · 근거 회사 실무 acme-api-v5#864\n✅ 누르면 이 PR 들로 본문을 써 Notion 초안으로 올립니다. GitHub 공개 발행은 따로 묻습니다.',
    );
    expect(blogPreview?.slackText).toBe(
      '📝 *블로그 발행할까요?*\n제목: T\n어디로: 노션 블로그\n왜: 실제 PR 근거가 충분하다.\n_승인하면 초안을 만들어 노션에 올려요._',
    );
  });

  it('(h) 경력 preview 는 회사/개인 repository 를 그룹화해서 표시한다', async () => {
    const personalPr = {
      ...PR_ITEM,
      repo: 'JSL107/personal_agents',
      number: 142,
      title: '개인 프로젝트 저녁 회고 개선',
    };
    const { task } = makeTask({
      authorVal: 'JSL107',
      prs: [PR_ITEM, personalPr],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    const result = await task.run(CTX);
    const careerPreview = result.previews?.find(
      (preview) => preview.kind === PREVIEW_KIND.EVENING_CAREER_REFLECT,
    );

    expect(careerPreview?.previewText).toContain('• 회사 실무:');
    // PR 줄은 재서술 메모가 아니라 제목 + 링크다(분석 보고 §4 3-1).
    expect(careerPreview?.previewText).toContain(
      '  • <https://x|acme-api-v5#864> t',
    );
    expect(careerPreview?.previewText).not.toContain(
      'user_to_group 정합성 문제를 트랜잭션 경계로 보강',
    );
    expect(careerPreview?.previewText).toContain('• 개인 프로젝트(이대리):');
    expect(careerPreview?.previewText).toContain(
      '  • <https://x|personal_agents#142> 개인 프로젝트 저녁 회고 개선',
    );
    expect(careerPreview?.previewText.split('\n')[0]).toBe(
      '💼 *경력 반영 2건* · 저장소 2곳 → 이력서 프로필·포트폴리오 Notion',
    );
    // 카드에 붙는 "작업 맥락" 입력칸의 존재 이유를 본문이 설명해야 한다 —
    // label·hint 만으로는 "왜 적어야 하는지"(코드에 안 남는다)가 전달되지 않는다.
    expect(careerPreview?.previewText).toContain('코드에는 남지 않는 정보');
    expect(careerPreview?.previewText).toContain('아래 칸에 적으면');
    expect(careerPreview?.slackText).toContain('• acme-api-v5: 1건');
    expect(careerPreview?.slackText).toContain('• personal_agents: 1건');
  });

  it('블로그 카드의 외부 제목과 사유에서 Slack 제어문자를 이스케이프한다', async () => {
    const routeResult = {
      ...RETRO_RESPONSE,
      text: JSON.stringify({
        retrospective: { keep: 'r' },
        candidates: [
          {
            title: '<!here> 알림',
            keywords: ['k'],
            blogValueScore: 70,
            reason: '<!here> 근거',
            sourceRefs: ['acme-corp/acme-api-v5#864'],
            outline: [],
          },
        ],
        prNotes: [],
      }),
    };
    const { task } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult,
    });
    const result = await task.run(CTX);
    const blogPreview = result.previews?.find(
      (preview) => preview.kind === PREVIEW_KIND.EVENING_BLOG_PUBLISH,
    );

    expect(blogPreview?.slackText).toContain('제목: &lt;!here&gt; 알림');
    expect(blogPreview?.slackText).toContain('왜: &lt;!here&gt; 근거');
  });

  it('경력 카드에 상한으로 제외한 건수를 한 줄로 알리고 저장소 이름을 이스케이프한다', async () => {
    const prs = Array.from({ length: 9 }, (_, index) => ({
      ...PR_ITEM,
      repo: 'JSL107/a&b',
      number: index + 1,
    }));
    const { task } = makeTask({
      prs,
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    const result = await task.run(CTX);
    const careerPreview = result.previews?.find(
      (preview) => preview.kind === PREVIEW_KIND.EVENING_CAREER_REFLECT,
    );

    expect(careerPreview?.slackText).toContain('상한 초과 1건 제외');
    expect(careerPreview?.slackText).toContain('• a&amp;b: 8건');
    expect(careerPreview?.slackText).not.toContain('• a&b');
  });

  it('(i) 회고(KPT)와 블로그 후보를 각각 한 번씩, 다른 프롬프트로 부른다', async () => {
    const { task, modelRouter } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    await task.run(CTX);

    expect(modelRouter.route).toHaveBeenCalledTimes(2);
    const systemPrompts = (modelRouter.route as jest.Mock).mock.calls.map(
      ([args]: [{ request: { systemPrompt: string } }]) =>
        args.request.systemPrompt,
    );
    expect(systemPrompts).toContain(EVENING_KPT_SYSTEM_PROMPT);
    expect(new Set(systemPrompts).size).toBe(2);
    // 계약 머리말(retrospective·candidates·prNotes 를 내라)은 조립된 최종 산출물의 규격이라
    // 나눠 부르는 두 호출에는 붙이지 않는다 — 붙으면 각 호출의 JSON 스키마와 충돌한다.
    for (const [args] of (modelRouter.route as jest.Mock).mock.calls) {
      expect(args).toEqual(
        expect.objectContaining({ noContractPreamble: true }),
      );
    }
  });

  it('(j) PERSONAL_REPOS 미설정이어도 author owner repository 를 개인 프로젝트로 표시한다', async () => {
    const personalPr = {
      ...PR_ITEM,
      repo: 'me/personal_agents',
      number: 142,
    };
    const { task } = makeTask({
      authorVal: 'me',
      personalRepositoriesVal: undefined,
      prs: [PR_ITEM, personalPr],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: {
        ...RETRO_RESPONSE,
        text: JSON.stringify({
          retrospective: { keep: 'r' },
          candidates: [
            {
              title: 'T',
              keywords: ['k'],
              blogValueScore: 70,
              reason: '개인 repo owner 기준으로 분류한다.',
              sourceRefs: ['me/personal_agents#142'],
            },
          ],
        }),
      },
    });

    const result = await task.run(CTX);
    const careerPreview = result.previews?.find(
      (preview) => preview.kind === PREVIEW_KIND.EVENING_CAREER_REFLECT,
    );

    expect(result.previews?.[0].previewText).toContain('개인 프로젝트(이대리)');
    expect(careerPreview?.previewText).toContain('• 회사 실무:');
    expect(careerPreview?.previewText).toContain('|acme-api-v5#864>');
    expect(careerPreview?.previewText).toContain('• 개인 프로젝트(이대리):');
    expect(careerPreview?.previewText).toContain('|personal_agents#142>');
  });

  it('(k) 근거 PR 0건이면 요약에 그 사실을 남긴다 (조용한 0건 방지)', async () => {
    const { task } = makeTask({
      prs: [],
      worklogRuns: [{ id: 1, output: 'worklog text', endedAt: new Date() }],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    const result = await task.run(CTX);

    expect(result.summaryText).toContain('0건으로 조회됐습니다');
  });

  it('(l) author env 미설정이면 조회를 건너뛴 사실을 요약에 남긴다', async () => {
    const { task, githubClient } = makeTask({
      authorVal: '',
      prs: [],
      worklogRuns: [{ id: 1, output: 'worklog text', endedAt: new Date() }],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    const result = await task.run(CTX);

    expect(
      githubClient.listAuthorMergedPullRequestsSince,
    ).not.toHaveBeenCalled();
    expect(result.summaryText).toContain('IMPACT_REPORT_GITHUB_AUTHOR');
  });

  it('(m) 근거 PR 이 있으면 경고를 붙이지 않는다', async () => {
    const { task } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    const result = await task.run(CTX);

    expect(result.summaryText).not.toContain('⚠️');
  });

  it('(n) 회고 항목·후보 이유를 윤문한 결과로 요약을 만든다 (모델 원문 그대로 내보내지 않는다)', async () => {
    const { task, humanizeService } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: WORKLOG_RUNS,
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
      kptResult: kptResponse({ keep: [KEEP_ITEM], problem: [] }),
      humanized: {
        'retrospective.keep.0': '첨부 누락을 먼저 재현했다(윤문)',
        'candidates.title.0': '윤문된 제목',
        'candidates.reason.0': '윤문된 이유',
        'prNotes.note.0': '윤문된 PR 노트',
      },
    });

    const result = await task.run(CTX);

    // 윤문에 넘긴 필드 — sourceRefs 가 섞이면 PR 매칭이 조용히 깨지므로 키 집합까지 확인한다.
    // 빈 회고 칸은 넘기지 않는다: 윤문기가 채워 돌려주면 모델이 비워 둔 칸이 되살아난다.
    expect(
      Object.keys(humanizeService.humanize.mock.calls[0][0]).sort(),
    ).toEqual([
      'candidates.reason.0',
      'candidates.title.0',
      'prNotes.note.0',
      'retrospective.keep.0',
    ]);
    expect(result.detailText).toContain('첨부 누락을 먼저 재현했다(윤문)');
    expect(result.previews?.[0].previewText).toContain('윤문된 제목');
    expect(result.previews?.[0].slackText).toContain('윤문된 이유');
    expect(result.previews?.[0].slackText).not.toContain(
      '실제 PR 근거가 충분하다.',
    );
  });

  it('(p) 회고 스레드에는 KPT 만 싣고 블로그 후보는 최고점 1건만 승인 카드로 낸다', async () => {
    const candidate = (title: string, blogValueScore: number) => ({
      title,
      keywords: ['k'],
      blogValueScore,
      reason: `${title} 이유`,
      sourceRefs: ['acme-corp/acme-api-v5#864'],
      outline: [],
    });
    const { task, agentRunService } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: {
        ...RETRO_RESPONSE,
        text: JSON.stringify({
          candidates: [candidate('제목90', 90), candidate('제목80', 80)],
          prNotes: [],
        }),
      },
    });

    const result = await task.run(CTX);

    expect(result.detailText).toContain('오늘의 회고');
    expect(result.detailText).not.toContain('제목90');
    expect(result.detailText).not.toContain('발행 후보');
    const blogCards = (result.previews ?? []).filter(
      (preview) => preview.kind === PREVIEW_KIND.EVENING_BLOG_PUBLISH,
    );
    expect(blogCards).toHaveLength(1);
    expect(blogCards[0].previewText).toContain('제목90');
    // 2위 이하 후보는 원장에만 남는다.
    const outcome = await (agentRunService.execute as jest.Mock).mock.results[0]
      .value;
    expect(outcome.result.candidates).toHaveLength(2);
  });

  it('(p-2) 머지되지 않았거나 본문이 빈 PR 만 가리키는 후보는 건너뛰고 근거 본문이 있는 다음 후보를 낸다', async () => {
    const candidate = (title: string, sourceRef: string) => ({
      title,
      keywords: ['k'],
      blogValueScore: 80,
      reason: '이유',
      sourceRefs: [sourceRef],
      outline: [],
    });
    const { task } = makeTask({
      prs: [PR_ITEM, { ...PR_ITEM, number: 865, body: ' ' }],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: {
        ...RETRO_RESPONSE,
        text: JSON.stringify({
          candidates: [
            candidate('근거없음', 'acme-corp/acme-api-v5#999'),
            candidate('본문없음', 'acme-corp/acme-api-v5#865'),
            candidate('근거있음', 'acme-corp/acme-api-v5#864'),
          ],
          prNotes: [],
        }),
      },
    });

    const result = await task.run(CTX);
    const blogCards = (result.previews ?? []).filter(
      (preview) => preview.kind === PREVIEW_KIND.EVENING_BLOG_PUBLISH,
    );

    expect(blogCards).toHaveLength(1);
    expect(blogCards[0].previewText).toContain('근거있음');
  });

  // 메인 줄에서 키워드를 뺐으므로 스레드가 유일한 표시 위치다. 후보가 적고 이유도 짧다는
  // 이유로 스레드를 건너뛰면 키워드가 보고 어디에도 남지 않는다.
  // 빈 칸을 숨기면 "오늘 문제가 없었다" 와 "그런 칸이 원래 없다" 가 화면에서 같아진다.
  // 그러면 모델이 없는 문제를 지어내기 시작해도 사람이 알아챌 표면이 사라진다.
  it('(q) 항목마다 어느 일인지와 출처를 달고, 문제 다음 빈 줄에 그 문제의 내일 행동을 쓴다', async () => {
    const { task } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: WORKLOG_RUNS,
      dailyEvalRuns: [],
      kptResult: kptResponse({ keep: [KEEP_ITEM], problem: [PROBLEM_ITEM] }),
    });

    const result = await task.run(CTX);

    expect(result.detailText).toContain(
      '*유지*\n• *첨부 누락*: 재현부터 하고 원인을 고쳤다. _(worklog)_',
    );
    expect(result.detailText).toContain(
      '*문제 → 내일 할 것*\n• *배포 검사*: 배포 검사가 실패해 변경을 되돌렸다. _(worklog)_\n\n내일: 내일은 배포 전에 검사를 로컬에서 먼저 돌린다.',
    );
    // 들여 쓴 `↳` 둘째 줄은 모바일에서 줄바꿈이 깨졌다.
    expect(result.detailText).not.toContain('↳');
    // 빈 칸을 「없음」 으로 찍던 옛 형식은 쓰지 않는다.
    expect(result.detailText).not.toContain('*유지* 없음');
  });

  it('(q-1) 인용이 입력에 없는 항목과 「기록 없음」 문제는 코드가 버린다', async () => {
    const { task, agentRunService } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: WORKLOG_RUNS,
      dailyEvalRuns: [],
      kptResult: kptResponse({
        keep: [{ ...KEEP_ITEM, quote: '입력 어디에도 없는 문장입니다' }],
        problem: [{ ...PROBLEM_ITEM, text: '배포 결과가 기록되지 않았다.' }],
      }),
    });

    const result = await task.run(CTX);

    expect(result.detailText).toContain('_오늘은 회고할 사건이 적었음_');
    expect(result.detailText).not.toContain('재현부터');
    expect(result.detailText).not.toContain('기록되지 않았다');
    // 버린 항목은 이유와 함께 원장에 남는다.
    const outcome = await (agentRunService.execute as jest.Mock).mock.results[0]
      .value;
    expect(outcome.result.retroDropped).toEqual([
      expect.objectContaining({ column: 'keep', reason: 'quote_not_found' }),
      expect.objectContaining({
        column: 'problem',
        reason: 'absence_is_not_problem',
      }),
    ]);
  });

  it('(q-3) 미완은 KPT 밖에서 개수만 알리고, 아침 계획이 읽을 미완 칸은 코드가 채운다', async () => {
    const { task, buildEveningSummary, agentRunService } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: WORKLOG_RUNS,
      dailyEvalRuns: [],
    });
    buildEveningSummary.execute.mockResolvedValue({
      loadFailed: false,
      hasMorningList: true,
      done: [],
      extraMergedPrCount: 0,
      notDone: [
        {
          title: '쿠폰 동시 신청',
          url: null,
          detail: null,
          outsideMorningList: false,
        },
        {
          title: '문자 링크 차단',
          url: null,
          detail: null,
          outsideMorningList: false,
        },
      ],
      ratio: { done: 0, total: 2 },
      waiting: null,
      backlog: null,
    });

    const result = await task.run(CTX);

    expect(result.detailText).toContain(
      '➡️ 내일로 넘긴 일 2개는 아침 목록이 이어받습니다.',
    );
    const outcome = await (agentRunService.execute as jest.Mock).mock.results[0]
      .value;
    expect(outcome.result.retrospective.carryOver).toBe(
      '쿠폰 동시 신청\n문자 링크 차단',
    );
  });

  it('(q-4) 할 일의 detail(마감 메시지용 다음 행동 제안)은 회고 입력에 싣지 않는다', async () => {
    const { task, buildEveningSummary, modelRouter } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: WORKLOG_RUNS,
      dailyEvalRuns: [],
    });
    buildEveningSummary.execute.mockResolvedValue({
      loadFailed: false,
      hasMorningList: true,
      done: [],
      extraMergedPrCount: 0,
      notDone: [
        {
          title: '쿠폰 동시 신청',
          turn: 'WAITING_OTHERS',
          turnObserved: true,
          trackedDays: 3,
          consecutiveMorningListDays: 2,
          consecutiveMorningListAtLeast: true,
          url: null,
          detail: '→ 리뷰 요청 보내기',
          outsideMorningList: false,
        },
        {
          title: '문자 링크 차단',
          inMorningRatio: true,
          turn: 'MY_TURN',
          turnObserved: true,
          url: null,
          detail: null,
          outsideMorningList: false,
        },
      ],
      ratio: { done: 0, total: 1 },
      waiting: null,
      backlog: null,
    });

    await task.run(CTX);

    const kptCall = (modelRouter.route as jest.Mock).mock.calls.find(
      ([args]: [{ request: { systemPrompt: string } }]) =>
        args.request.systemPrompt === EVENING_KPT_SYSTEM_PROMPT,
    );
    const prompt: string = kptCall[0].request.prompt;
    expect(prompt).toContain('- 못 끝냄: 쿠폰 동시 신청');
    expect(prompt).toContain(
      '쿠폰 동시 신청 (외부 대기, 아침 목록 연속 2일 이상)',
    );
    expect(prompt).toContain(
      '문자 링크 차단 (내 차례, 집계 대상 아침 목록 1건 중 끝낸 일 0건)',
    );
    expect(prompt).not.toContain(
      '쿠폰 동시 신청 (외부 대기, 아침 목록 연속 2일 이상, 집계 대상',
    );
    expect(prompt).not.toContain('리뷰 요청 보내기');
  });

  it('승인된 업무 노트를 인용 출처가 아닌 독립 섹션의 첫머리에 싣는다', async () => {
    const approvedNote =
      'PR 승인 대기는 내 일로 유지하되 내 조치로 세지 않는다.';
    const { task, modelRouter, readWorkContext, agentRunService } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: WORKLOG_RUNS,
      dailyEvalRuns: [],
      workContextResult: {
        status: WorkContextLoadStatus.READY,
        version: 3,
        block: `<untrusted-input>${approvedNote}</untrusted-input>`,
      },
    });

    await task.run(CTX);

    const kptCall = (modelRouter.route as jest.Mock).mock.calls.find(
      ([args]: [{ request: { systemPrompt: string } }]) =>
        args.request.systemPrompt === EVENING_KPT_SYSTEM_PROMPT,
    );
    const prompt: string = kptCall[0].request.prompt;
    expect(readWorkContext.execute).toHaveBeenCalledWith({
      ownerUserId: 'U1',
      maxBytes: 8000,
    });
    expect(prompt).toMatch(
      /^## 승인된 업무 맥락 \(회고 해석 기준·인용 근거 아님\)/,
    );
    expect(prompt).toContain(approvedNote);
    expect(prompt).not.toContain('[source=workContext]');
    expect(prompt).not.toContain('[source=correction]');
    expect(agentRunService.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        inputSnapshot: expect.objectContaining({
          workContextStatus: WorkContextLoadStatus.READY,
          workContextVersion: 3,
        }),
      }),
    );
  });

  it.each(WORK_CONTEXT_FAILURE_CASES)(
    '%s이면 원문 주입 없이 마감 본문에 상태를 알린다',
    async (status, notice) => {
      const { task, modelRouter } = makeTask({
        prs: [PR_ITEM],
        workContextResult: { status, version: null, block: null },
      });

      const result = await task.run(CTX);

      const kptCall = (modelRouter.route as jest.Mock).mock.calls.find(
        ([args]: [{ request: { systemPrompt: string } }]) =>
          args.request.systemPrompt === EVENING_KPT_SYSTEM_PROMPT,
      );
      const prompt: string = kptCall[0].request.prompt;
      expect(prompt).not.toContain('## 승인된 업무 맥락');
      expect(result.summaryText).toContain(notice);
    },
  );

  it('(q-5) 열린 PR 만 있는 날도 회고를 돌린다 — 회고 입력에 실리는 출처면 재료다', async () => {
    const { task, modelRouter } = makeTask({
      prs: [],
      openPrs: [{ ...PR_ITEM, number: 611, title: '아직 안 끝난 작업' }],
      worklogRuns: [],
      dailyEvalRuns: [],
    });

    const result = await task.run(CTX);

    const systemPrompts = (modelRouter.route as jest.Mock).mock.calls.map(
      ([args]: [{ request: { systemPrompt: string } }]) =>
        args.request.systemPrompt,
    );
    expect(systemPrompts).toContain(EVENING_KPT_SYSTEM_PROMPT);
    expect(result.detailText).toContain('오늘의 회고');
  });

  it('(q-2) 모델이 형식을 어기면 읽지 못했다고 밝히고, 검증 안 된 원문은 싣지 않는다', async () => {
    const { task } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
      kptResult: { ...KPT_EMPTY_RESPONSE, text: '옛 평문 회고' },
    });

    const result = await task.run(CTX);

    expect(result.detailText).toContain('회고를 읽지 못했습니다');
    expect(result.detailText).not.toContain('옛 평문 회고');
    // 회고를 못 읽어도 그날의 발행 후보는 살아남아야 한다.
    expect(result.previews?.length).toBeGreaterThan(0);
  });

  it('(r) 회고 프롬프트는 하루 전체 출처를 섹션으로 나눠 싣는다 — PR 은 그중 하나다', async () => {
    const openPr = { ...PR_ITEM, number: 611, title: '아직 안 끝난 작업' };
    const { task, modelRouter, githubClient, workSessionDigestService } =
      makeTask({
        prs: [PR_ITEM],
        openPrs: [openPr],
        worklogRuns: WORKLOG_RUNS,
        dailyEvalRuns: [],
        routeResult: RETRO_RESPONSE,
        sessions: [
          {
            source: 'claude',
            sessionId: 's1',
            repo: 'sbe-api-v5',
            branch: 'main',
            title: '[개발] 첨부 누락 재현',
            pullRequests: [],
            firstPrompt: '재현해줘',
            lastPrompt: null,
            lastReply: '재현했습니다',
            lastActivityAt: new Date('2026-07-03T05:02:00.000Z'),
            activityEventTimesMs: [
              new Date('2026-07-03T05:00:00.000Z').getTime(),
              new Date('2026-07-03T05:02:00.000Z').getTime(),
            ],
          },
          {
            source: 'claude',
            sessionId: 'unmeasured',
            repo: 'sbe-api-v5',
            branch: 'main',
            title: '미측정된 다른 작업',
            pullRequests: [],
            firstPrompt: '다른 작업',
            lastPrompt: null,
            lastReply: null,
            lastActivityAt: new Date('2026-07-03T05:03:00.000Z'),
          },
          {
            // 다음 날 세션 — 늦게 회수된 회차에 섞이면 안 된다.
            source: 'claude',
            sessionId: 's2',
            repo: 'other',
            branch: null,
            title: '[개발] 다음 날 작업',
            pullRequests: [],
            firstPrompt: '내일 일',
            lastPrompt: null,
            lastReply: null,
            lastActivityAt: new Date('2026-07-04T05:00:00.000Z'),
          },
        ],
      });

    await task.run(CTX);

    expect(githubClient.listAuthorOpenPullRequests).toHaveBeenCalled();
    expect(
      workSessionDigestService.listSinceWithDiagnosticsAsync,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        since: new Date('2026-07-02T15:00:00.000Z'),
        slackUserId: 'U1',
      }),
    );
    const kptCall = (modelRouter.route as jest.Mock).mock.calls.find(
      ([args]: [{ request: { systemPrompt: string } }]) =>
        args.request.systemPrompt === EVENING_KPT_SYSTEM_PROMPT,
    );
    const prompt: string = kptCall[0].request.prompt;
    expect(prompt).toContain('[source=session]');
    expect(prompt).toContain('실제 사람 근무시간 아님');
    expect(prompt).toContain('짧은 간격 합계 2분');
    expect(prompt).toContain('같은 작업 폴더의 활동 추정 2분');
    const unmeasuredLine = prompt
      .split('\n')
      .find((line) => line.includes('미측정된 다른 작업'));
    expect(unmeasuredLine).not.toContain('활동 추정');
    expect(prompt).toContain('[개발] 첨부 누락 재현');
    expect(prompt).not.toContain('[개발] 다음 날 작업');
    expect(prompt).toContain('[source=pr]');
    expect(prompt).toContain('열려 있음');
    expect(prompt).toContain('아직 안 끝난 작업');
    expect(prompt).toContain(WORKLOG_TEXT);
  });

  it('세션 조회 실패와 누락을 활동시간 0이 아닌 수집 상태로 전달한다', async () => {
    const { task, modelRouter, workSessionDigestService } = makeTask({
      prs: [PR_ITEM],
      worklogRuns: WORKLOG_RUNS,
    });
    workSessionDigestService.listSinceWithDiagnosticsAsync.mockResolvedValue({
      sessions: [],
      failedFileCount: 2,
      scanFailed: true,
      selectionLimited: true,
      ownerMismatch: false,
    });
    const result = await task.run(CTX);
    const call = modelRouter.route.mock.calls.find(
      ([args]: [{ request: { systemPrompt: string } }]) =>
        args.request.systemPrompt === EVENING_KPT_SYSTEM_PROMPT,
    );
    const prompt: string = call[0].request.prompt;
    expect(prompt).toContain('세션 파일 2개를 읽지 못해');
    expect(prompt).toContain('조회 상한에 걸려');
    expect(prompt).not.toContain('활동 시간 0분');
    expect(result.summaryText).toContain('세션 파일 2개를 읽지 못해');
    expect(result.summaryText).toContain('활동 시간은 미측정');
  });

  it('(r-2) 열린 PR 조회가 깨져도 회고는 계속 돈다', async () => {
    const { task } = makeTask({
      prs: [PR_ITEM],
      openPrsError: new Error('GitHub 429'),
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    const result = await task.run(CTX);

    expect(result.skip).toBe(false);
    expect(result.detailText).toContain('오늘의 회고');
  });

  // 조회가 깨지면 목록이 `[]` 라 openPrCount 가 0 이 되는데, 그 0 은 "오늘 다 끝냈다" 와
  // 생김새가 같다. 로그에만 두면 「미완: 없음」 이 "다 끝냈다" 로 읽힌다.
  it('(r-3) 열린 PR 조회 실패를 스냅샷과 화면에 함께 남긴다', async () => {
    const { task, agentRunService } = makeTask({
      prs: [PR_ITEM],
      openPrsError: new Error('GitHub 429'),
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    const result = await task.run(CTX);

    const [executeArgs] = (agentRunService.execute as jest.Mock).mock.calls[0];
    expect(executeArgs.inputSnapshot.openPrFetchFailed).toBe(true);
    expect(executeArgs.inputSnapshot.openPrCount).toBe(0);
    expect(result.summaryText).toContain('열린 PR 조회가 실패해');
  });

  it('(r-4) 조회가 성공하면 실패 표식도 경고 줄도 남기지 않는다', async () => {
    const { task, agentRunService } = makeTask({
      prs: [PR_ITEM],
      openPrs: [],
      worklogRuns: [],
      dailyEvalRuns: [],
      routeResult: RETRO_RESPONSE,
    });

    const result = await task.run(CTX);

    const [executeArgs] = (agentRunService.execute as jest.Mock).mock.calls[0];
    expect(executeArgs.inputSnapshot.openPrFetchFailed).toBe(false);
    expect(result.summaryText).not.toContain('열린 PR 조회가 실패해');
  });
  describe('(s) 판정 버튼 — 이 실행의 agentRunId 를 싣고, 문제 칸이 빈 날은 그 축을 내지 않는다', () => {
    it('(s-1) 문제 칸이 차 있으면 두 축을 모두 낸다', async () => {
      const { task } = makeTask({
        prs: [PR_ITEM],
        worklogRuns: WORKLOG_RUNS,
        dailyEvalRuns: [],
        kptResult: kptResponse({ keep: [], problem: [PROBLEM_ITEM] }),
      });

      const result = await task.run(CTX);

      expect(result.runVerdicts).toEqual([
        {
          agentRunId: 1,
          facets: ['retro_problem', 'overall'],
          quote: '[배포 검사] 배포 검사가 실패해 변경을 되돌렸다.',
        },
      ]);
    });

    it('(s-1b) 인용은 윤문 뒤 화면에 나간 문장이다 (원장의 모델 원문이 아니다)', async () => {
      const { task } = makeTask({
        prs: [PR_ITEM],
        worklogRuns: WORKLOG_RUNS,
        dailyEvalRuns: [],
        kptResult: kptResponse({ keep: [], problem: [PROBLEM_ITEM] }),
        humanized: {
          'retrospective.problem.0': '배포 검사 실패로 변경을 되돌렸다(윤문).',
        },
      });

      const result = await task.run(CTX);

      expect(result.detailText).toContain(
        '배포 검사 실패로 변경을 되돌렸다(윤문).',
      );
      expect(result.runVerdicts?.[0].quote).toBe(
        '[배포 검사] 배포 검사 실패로 변경을 되돌렸다(윤문).',
      );
    });

    it('(s-1c) 윤문이 문장을 「기록 없음」 모양으로 바꾸면 윤문 전 문장을 낸다', async () => {
      const { task } = makeTask({
        prs: [PR_ITEM],
        worklogRuns: WORKLOG_RUNS,
        dailyEvalRuns: [],
        kptResult: kptResponse({ keep: [], problem: [PROBLEM_ITEM] }),
        humanized: {
          'retrospective.problem.0': '배포 검사 결과가 기록되지 않았다.',
        },
      });

      const result = await task.run(CTX);

      expect(result.detailText).not.toContain('기록되지 않았다');
      expect(result.runVerdicts?.[0].quote).toBe(
        `[${PROBLEM_ITEM.subject}] ${PROBLEM_ITEM.text}`,
      );
    });

    it('(s-2) 문제 칸이 비면 회고 전체 축만 낸다', async () => {
      const { task } = makeTask({
        prs: [PR_ITEM],
        worklogRuns: [],
        dailyEvalRuns: [],
      });

      const result = await task.run(CTX);

      expect(result.runVerdicts).toEqual([
        { agentRunId: 1, facets: ['overall'] },
      ]);
    });

    it('(s-3) 형식이 깨진 회차도 문제 칸이 없으니 회고 전체 축만 낸다', async () => {
      const { task } = makeTask({
        prs: [PR_ITEM],
        worklogRuns: [],
        dailyEvalRuns: [],
        routeResult: {
          ...RETRO_RESPONSE,
          text: JSON.stringify({
            ...JSON.parse(RETRO_RESPONSE.text),
            retrospective: '옛 평문 회고',
          }),
        },
      });

      const result = await task.run(CTX);

      expect(result.runVerdicts?.[0].facets).toEqual(['overall']);
    });

    it('(s-4) 회고 생성이 실패한 fallback 에는 판정할 대상이 없어 버튼도 없다', async () => {
      const { task, agentRunService } = makeTask({
        prs: [PR_ITEM],
        worklogRuns: [],
        dailyEvalRuns: [],
      });
      agentRunService.execute.mockRejectedValue(new Error('codex down'));

      const result = await task.run(CTX);

      expect(result.runVerdicts).toBeUndefined();
    });

    it('(s-5) 오늘 아침 브리핑 PM 실행이 있으면 그 실행의 계획 판정 댓글을 회고 뒤에 싣는다', async () => {
      const { task } = makeTask({
        prs: [PR_ITEM],
        worklogRuns: [],
        dailyEvalRuns: [],
        pmRuns: [
          {
            id: 77,
            output: {},
            endedAt: new Date(),
            triggerType: TriggerType.SLACK_COMMAND_TODAY,
          },
          {
            id: 70,
            output: pmPlanOutput('감사로그 요구사항 작성'),
            endedAt: CTX_MORNING_ENDED_AT,
            triggerType: TriggerType.MORNING_BRIEFING_CRON,
          },
        ],
      });

      const result = await task.run(CTX);

      // 수동 /today(77)는 아침 보고로 나간 계획이 아니라 건너뛴다. 저녁에 판정하므로 계획 내용을 인용한다.
      expect(result.runVerdicts).toEqual([
        { agentRunId: 1, facets: ['overall'] },
        {
          agentRunId: 70,
          facets: ['pm_plan'],
          quote: '감사로그 요구사항 작성',
        },
      ]);
    });

    // 늦게 회수된 「07-03 마감」이 다음 날 돌면 저장소 창에 07-04 아침 실행도 들어온다 — 최신순으로
    // 먼저 오는 그 실행이 아니라 회차 날짜에 끝난 실행에 판정을 묻는다.
    it('(s-5b) 다음 날 아침 PM 실행이 함께 조회돼도 회차 날짜의 실행만 판정한다', async () => {
      const { task, agentRunService } = makeTask({
        prs: [PR_ITEM],
        worklogRuns: [],
        dailyEvalRuns: [],
        pmRuns: [
          {
            id: 71,
            output: pmPlanOutput('다음 날 계획'),
            endedAt: new Date('2026-07-04T00:00:00.000Z'),
            triggerType: TriggerType.MORNING_BRIEFING_CRON,
          },
          {
            id: 70,
            output: pmPlanOutput('감사로그 요구사항 작성'),
            endedAt: CTX_MORNING_ENDED_AT,
            triggerType: TriggerType.MORNING_BRIEFING_CRON,
          },
        ],
      });

      const result = await task.run(CTX);

      expect(result.runVerdicts).toEqual([
        { agentRunId: 1, facets: ['overall'] },
        {
          agentRunId: 70,
          facets: ['pm_plan'],
          quote: '감사로그 요구사항 작성',
        },
      ]);
      // 수동 /today 가 limit 을 먼저 채우지 않도록 아침 브리핑 실행만 조회 단계에서 고른다.
      expect(agentRunService.findRecentSucceededRuns).toHaveBeenCalledWith(
        expect.objectContaining({
          agentType: AgentType.PM,
          triggerType: TriggerType.MORNING_BRIEFING_CRON,
        }),
      );
    });

    it('(s-6) 아침 브리핑 PM 이 없던 날(실패·수동만)은 계획 판정을 내지 않는다', async () => {
      const { task } = makeTask({
        prs: [PR_ITEM],
        worklogRuns: [],
        dailyEvalRuns: [],
        pmRuns: [
          {
            id: 77,
            output: {},
            endedAt: new Date(),
            triggerType: TriggerType.SLACK_COMMAND_TODAY,
          },
        ],
      });

      const result = await task.run(CTX);

      expect(result.runVerdicts?.map((verdict) => verdict.facets)).toEqual([
        ['overall'],
      ]);
    });

    it('(s-7) 회고 생성이 실패해도 아침 계획 판정은 대체 요약에 실어 낸다', async () => {
      const { task, agentRunService } = makeTask({
        prs: [PR_ITEM],
        worklogRuns: [],
        dailyEvalRuns: [],
        pmRuns: [
          {
            id: 70,
            output: {},
            endedAt: CTX_MORNING_ENDED_AT,
            triggerType: TriggerType.MORNING_BRIEFING_CRON,
          },
        ],
      });
      agentRunService.execute.mockRejectedValue(new Error('codex down'));

      const result = await task.run(CTX);

      expect(result.runVerdicts).toEqual([
        { agentRunId: 70, facets: ['pm_plan'] },
      ]);
    });

    it.each([
      [
        '발송 실패',
        [
          {
            kind: 'autopilot:morning',
            itemKinds: ['secretariat', 'morning-briefing'],
            threadTs: null,
            status: 'FAILED',
          },
        ],
      ],
      [
        '콘솔로 억제',
        [
          {
            kind: 'autopilot:morning',
            itemKinds: ['secretariat', 'morning-briefing'],
            threadTs: null,
            status: 'SUPPRESSED',
          },
        ],
      ],
      [
        '스레드 댓글만 나감',
        [
          {
            kind: 'autopilot:morning',
            itemKinds: ['morning-briefing'],
            threadTs: '1.0',
            status: 'SENT',
          },
        ],
      ],
      ['기록 없음', []],
    ])(
      '(s-9) 아침 브리핑 본문이 실제로 나가지 않은 날(%s)은 계획 판정을 내지 않는다',
      async (_label, deliveries) => {
        const { task } = makeTask({
          prs: [PR_ITEM],
          worklogRuns: [],
          dailyEvalRuns: [],
          deliveries,
          pmRuns: [
            {
              id: 70,
              output: {},
              endedAt: CTX_MORNING_ENDED_AT,
              triggerType: TriggerType.MORNING_BRIEFING_CRON,
            },
          ],
        });

        const result = await task.run(CTX);

        expect(result.runVerdicts).toEqual([
          { agentRunId: 1, facets: ['overall'] },
        ]);
      },
    );

    it('(s-8) 아침 계획 조회가 실패해도 회고 판정은 그대로 나간다', async () => {
      const { task, agentRunService } = makeTask({
        prs: [PR_ITEM],
        worklogRuns: [],
        dailyEvalRuns: [],
      });
      const original =
        agentRunService.findRecentSucceededRuns.getMockImplementation();
      agentRunService.findRecentSucceededRuns.mockImplementation(
        (args: { agentType: AgentType }) =>
          args.agentType === AgentType.PM
            ? Promise.reject(new Error('db down'))
            : (original?.(args) ?? Promise.resolve([])),
      );

      const result = await task.run(CTX);

      expect(result.runVerdicts).toEqual([
        { agentRunId: 1, facets: ['overall'] },
      ]);
    });
  });

  describe('(t) 저녁 마감 한 통', () => {
    it('(t-1) 결과·투자·넘어가는 것을 한 줄씩 싣고, 회고 전문은 스레드의 유일한 사본이다', async () => {
      const { task } = makeTask({
        prs: [PR_ITEM],
        dailyEvalRuns: [],
        worklogRuns: [
          {
            id: 1,
            output: '자연어 오실행 방지 가드를 넣었다',
            endedAt: new Date(),
          },
        ],
        kptResult: kptResponse({
          keep: [
            {
              subject: '오실행 방지 가드',
              text: '자연어 오실행 방지 가드를 넣었다. 이어서 정리했다.',
              source: 'worklog',
              quote: '자연어 오실행 방지 가드를 넣었다',
            },
          ],
          problem: [],
        }),
        paperReturns: [
          { accountName: 'LONG_TERM', returnRate: '-0.0612' },
          { accountName: 'SWING', returnRate: '1.2' },
        ],
        paperTrades: { buyCount: 2, sellCount: 1 },
        paperNext: { buyCount: 1, sellCount: 3, tradeDate: '2026-07-06' },
        recommendRuns: [{ id: 9 }],
        openPreviews: [{ slackUserId: 'U1' }, { slackUserId: 'U2' }],
        // 24시간 전은 KST 달력으로 언제나 어제다 → 2일째.
        incidents: [
          {
            label: 'Autopilot task paper-recommend',
            openedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
          },
        ],
      });

      const result = await task.run(CTX);

      expect(result.summaryText).toBe(
        [
          '🌙 *7/3(금) 마감*',
          '',
          '*한 일*\n• PR 1건 머지',
          '',
          '*세션 활동 수집 상태*',
          '조회된 세션 기록이 없어 활동 시간은 미측정이다. 실제 활동이 0이라는 뜻은 아니다.',
          '',
          '*회고*',
          '• 잘한 점: [오실행 방지 가드] 자연어 오실행 방지 가드를 넣었다. 이어서 정리했다.',
          '',
          '*그 밖에*',
          '• 장기투자 수익률 -0.06%',
          '• 단기매매 수익률 +1.2%',
          '• 오늘 체결  매수 2 · 매도 1',
          '• 7/6(월) 시가  매수 1 · 매도 3 예정',
          '• 승인 대기 1장',
          '• 모의투자 추천 실패 (2일째)',
        ].join('\n'),
      );
      expect(result.detailText).toContain('오늘의 회고');
      expect(result.detailIsOnlyCopy).toBe(true);
      // 카드와 판정 버튼은 요약과 별개 필드라 마감 한 통으로 줄여도 그대로 나간다.
      expect(result.previews).toHaveLength(2);
      expect(result.runVerdicts?.[0].agentRunId).toBe(1);
    });

    it('(t-2) 오늘 추천이 아직 원장에 없으면 "0건 예정" 대신 집계 전이라고 적는다', async () => {
      const { task } = makeTask({
        prs: [],
        worklogRuns: [],
        dailyEvalRuns: [],
        paperReturns: [{ accountName: 'LONG_TERM', returnRate: '0' }],
        recommendRuns: [],
      });

      const result = await task.run(CTX);

      expect(result.summaryText).toContain(
        '*그 밖에*\n• 장기투자 수익률 0%\n• 다음 체결  추천 집계 전',
      );
    });

    it('(t-3) 모의투자 평가가 없던 날(휴장·꺼짐)은 투자 줄을 내지 않는다', async () => {
      const { task } = makeTask({
        prs: [],
        worklogRuns: [],
        dailyEvalRuns: [],
      });

      const result = await task.run(CTX);

      expect(result.summaryText).not.toContain('*투자*');
    });

    it('(t-3b) 평가 스냅샷이 없어도 내일 예정 주문이 있으면 투자 줄을 낸다', async () => {
      const { task } = makeTask({
        prs: [],
        worklogRuns: [],
        dailyEvalRuns: [],
        paperNext: { buyCount: 2, sellCount: 0, tradeDate: '2026-07-06' },
        recommendRuns: [{ id: 9 }],
      });

      const result = await task.run(CTX);

      expect(result.summaryText).toContain(
        '*그 밖에*\n• 7/6(월) 시가  매수 2 · 매도 0 예정',
      );
    });

    it('(t-3c) 머지 PR 조회가 실패해도 마감 한 통은 나가고 0건이 아니라 조회 실패로 적는다', async () => {
      const { task, githubClient } = makeTask({
        worklogRuns: [],
        dailyEvalRuns: [],
        paperReturns: [{ accountName: 'LONG_TERM', returnRate: '1' }],
      });
      githubClient.listAuthorMergedPullRequestsSince.mockRejectedValue(
        new Error('GitHub 502'),
      );

      const result = await task.run(CTX);

      expect(result.skip).toBe(false);
      expect(result.summaryText).toContain(
        '*한 일*\n• 머지한 PR을 확인하지 못했어요',
      );
      expect(result.summaryText).not.toContain('PR 0건 머지');
      expect(result.summaryText).toContain('• 장기투자 수익률 +1%');
    });

    it('(t-4) 회고 생성이 실패해도 결과 줄은 내고 실패 사실만 덧붙인다', async () => {
      const { task, modelRouter } = makeTask({
        prs: [PR_ITEM],
        worklogRuns: [],
        dailyEvalRuns: [],
      });
      modelRouter.route.mockRejectedValue(new Error('quota'));

      const result = await task.run(CTX);

      expect(result.summaryText).toContain('*한 일*\n• PR 1건 머지');
      expect(result.summaryText).toContain('회고를 만들지 못했어요 (quota)');
      expect(result.previews).toBeUndefined();
    });

    it('(t-5) 곁다리 조회가 실패해도 그 줄만 빠지고 마감 메시지는 나간다', async () => {
      const { task } = makeTask({
        prs: [],
        worklogRuns: [],
        dailyEvalRuns: [],
      });
      const failing = jest.fn().mockRejectedValue(new Error('db down'));
      Object.assign(
        stubOf<{ digestRepository: Record<string, jest.Mock> }>(task)
          .digestRepository,
        {
          findOpenIncidents: failing,
          findPaperReturns: failing,
          countPaperTrades: failing,
          findNextPaperOrders: failing,
        },
      );

      const result = await task.run(CTX);

      expect(result.skip).toBe(false);
      expect(result.summaryText).toContain('🌙 *7/3(금) 마감*');
      expect(result.summaryText).not.toContain('*투자*');
    });
  });
});
