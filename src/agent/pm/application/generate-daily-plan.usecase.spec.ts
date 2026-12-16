import { ConfigService } from '@nestjs/config';

import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import { AgentRunVerdictRepositoryPort } from '../../../agent-run/domain/port/agent-run-verdict.repository.port';
import { DailyPlanService } from '../../../daily-plan/application/daily-plan.service';
import { ClassifyPullRequestEngagementUsecase } from '../../../github/application/classify-pr-engagement.usecase';
import { ListAssignedTasksUsecase } from '../../../github/application/list-assigned-tasks.usecase';
import { WorkSessionDigestService } from '../../../local-sessions/application/work-session-digest.service';
import { ModelRouterUsecase } from '../../../model-router/application/model-router.usecase';
import {
  AgentType,
  CompletionResponse,
  ModelProviderName,
} from '../../../model-router/domain/model-router.type';
import { AppendDailyPlanUsecase } from '../../../notion/application/append-daily-plan.usecase';
import { ListActiveTasksUsecase } from '../../../notion/application/list-active-tasks.usecase';
import { ListMyMentionsUsecase } from '../../../slack-collector/application/list-my-mentions.usecase';
import { PmAgentException } from '../domain/pm-agent.exception';
import { DailyPlan, TaskItem } from '../domain/pm-agent.type';
import { PmAgentErrorCode } from '../domain/pm-agent-error-code.enum';
import { MAX_SLACK_MENTIONS } from '../domain/prompt/slack-mention-formatter';

const task = (title: string, overrides: Partial<TaskItem> = {}): TaskItem => {
  const item: TaskItem = {
    id: overrides.id ?? `user:${title}`,
    title,
    source: overrides.source ?? 'USER_INPUT',
    subtasks: overrides.subtasks ?? [],
    isCriticalPath: overrides.isCriticalPath ?? false,
  };
  if (overrides.url !== undefined) {
    item.url = overrides.url;
  }
  return item;
};
import { stubOf } from '../../../common/testing/stub.helper';
import {
  DailyPlanContextCollector,
  EVENING_RETRO_LOOKBACK_DAYS,
} from './daily-plan-context.collector';
import { DailyPlanEvidenceBuilder } from './daily-plan-evidence.builder';
import { DailyPlanPromptBuilder } from './daily-plan-prompt.builder';
import { GenerateDailyPlanUsecase } from './generate-daily-plan.usecase';

describe('GenerateDailyPlanUsecase', () => {
  const validPlan: DailyPlan = {
    topPriority: task('PM Agent /today 구현', { isCriticalPath: true }),
    varianceAnalysis: {
      rolledOverTasks: [],
      analysisReasoning: '(이월 없음)',
    },
    morning: [task('agent-run 모듈'), task('PM 유스케이스')],
    afternoon: [task('Slack 핸들러'), task('E2E 검증')],
    blocker: null,
    estimatedHours: 6,
    reasoning: '집중이 필요한 구현을 오전에 배치',
  };

  let modelRouter: { route: jest.Mock };
  let agentRunServiceExecute: jest.Mock;
  let agentRunServiceFindLatest: jest.Mock;
  let agentRunServiceFindRecent: jest.Mock;
  let dailyPlanRecord: jest.Mock;
  let appendDailyPlanExecute: jest.Mock;
  let listAssignedTasksExecute: jest.Mock;
  let listMyMentionsExecute: jest.Mock;
  let listActiveTasksExecute: jest.Mock;
  let usecase: GenerateDailyPlanUsecase;
  let findRecentNotes: jest.Mock;
  let peekPendingInbox: jest.Mock;
  let markConsumedInbox: jest.Mock;
  let promptBuilder: DailyPlanPromptBuilder;
  let configGet: jest.Mock;

  beforeEach(() => {
    modelRouter = { route: jest.fn() };
    agentRunServiceExecute = jest.fn(async (input) => {
      const execution = await input.run({ agentRunId: 42 });
      return {
        result: execution.result,
        modelUsed: execution.modelUsed,
        agentRunId: 42,
      };
    });
    agentRunServiceFindLatest = jest.fn().mockResolvedValue(null);
    agentRunServiceFindRecent = jest.fn().mockResolvedValue([]);
    dailyPlanRecord = jest.fn().mockResolvedValue({
      id: 1,
      planDate: new Date('2026-04-24'),
      plan: validPlan,
      agentRunId: 42,
      evidenceIds: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    appendDailyPlanExecute = jest.fn().mockResolvedValue({
      pageId: 'p_fake',
      url: 'https://notion.so/p_fake',
    });
    listAssignedTasksExecute = jest.fn();
    listMyMentionsExecute = jest.fn().mockResolvedValue([]);
    listActiveTasksExecute = jest.fn().mockResolvedValue([]);
    peekPendingInbox = jest.fn().mockResolvedValue([]);
    markConsumedInbox = jest.fn().mockResolvedValue(undefined);
    configGet = jest.fn().mockReturnValue(undefined);

    const agentRunService = stubOf<AgentRunService>({
      execute: agentRunServiceExecute,
      findLatestSucceededRun: agentRunServiceFindLatest,
      findRecentSucceededRuns: agentRunServiceFindRecent,
      findSimilarPlans: jest.fn().mockResolvedValue([]),
    });

    // builder 3종은 실제 인스턴스 — 내부 로직 (fetch/prompt/evidence) 을 그대로 통합 검증.
    const contextCollector = new DailyPlanContextCollector(
      agentRunService,
      stubOf<ListAssignedTasksUsecase>({
        execute: listAssignedTasksExecute,
      }),
      stubOf<ListMyMentionsUsecase>({ execute: listMyMentionsExecute }),
      stubOf<ListActiveTasksUsecase>({ execute: listActiveTasksExecute }),
      stubOf<
        import('../../../slack-inbox/application/slack-inbox.service').SlackInboxService
      >({
        peekPending: peekPendingInbox,
        markConsumed: markConsumedInbox,
      }),
      stubOf<ClassifyPullRequestEngagementUsecase>({
        execute: jest
          .fn()
          .mockResolvedValue({ activePullRequests: [], waitingItems: [] }),
      }),
      stubOf<WorkSessionDigestService>({
        listSince: jest.fn().mockReturnValue([]),
      }),
    );
    promptBuilder = new DailyPlanPromptBuilder();
    const evidenceBuilder = new DailyPlanEvidenceBuilder();
    findRecentNotes = jest.fn().mockResolvedValue([]);

    usecase = new GenerateDailyPlanUsecase(
      stubOf<ModelRouterUsecase>(modelRouter),
      agentRunService,
      stubOf<DailyPlanService>({
        recordDailyPlan: dailyPlanRecord,
      }),
      stubOf<AppendDailyPlanUsecase>({
        execute: appendDailyPlanExecute,
      }),
      contextCollector,
      promptBuilder,
      evidenceBuilder,
      stubOf<
        import('../../../slack-inbox/application/slack-inbox.service').SlackInboxService
      >({
        peekPending: peekPendingInbox,
        markConsumed: markConsumedInbox,
      }),
      stubOf<ConfigService>({ get: configGet }),
      undefined,
      stubOf<AgentRunVerdictRepositoryPort>({ findRecentNotes }),
    );

    modelRouter.route.mockResolvedValue({
      text: JSON.stringify(validPlan),
      modelUsed: 'codex-cli',
      provider: ModelProviderName.CHATGPT,
    } satisfies CompletionResponse);
  });

  it('Inbox 부탁이 모델 입력에 실리고 계획이 성공하면 처리 완료한다', async () => {
    peekPendingInbox.mockResolvedValue([
      {
        id: 7,
        slackUserId: 'U123',
        channelId: 'C1',
        messageTs: '1730000000.1',
        text: '리뷰 부탁드립니다',
        addedAt: new Date('2026-12-15T00:00:00Z'),
        consumed: false,
      },
    ]);

    await usecase.execute({ tasksText: '오늘 할 일', slackUserId: 'U123' });

    const prompt = modelRouter.route.mock.calls[0][0].request.prompt;
    expect(prompt).toContain('리뷰 부탁드립니다');
    expect(markConsumedInbox).toHaveBeenCalledWith([7]);
  });

  it('Inbox 부탁이 예산에서 빠지면 멘션 중복 제거 후에도 처리 완료하지 않는다', async () => {
    peekPendingInbox.mockResolvedValue([
      {
        id: 7,
        slackUserId: 'U123',
        channelId: 'C1',
        messageTs: '1730000000.1',
        text: '리뷰 부탁드립니다',
        addedAt: new Date('2026-12-15T00:00:00Z'),
        consumed: false,
      },
    ]);
    listMyMentionsExecute.mockResolvedValue([
      {
        channelId: 'C1',
        channelName: 'team',
        channelType: 'public_channel',
        authorUserId: 'U2',
        ts: '1730000000.1',
        text: '리뷰 부탁드립니다',
        permalink: undefined,
      },
    ]);

    const outcome = await usecase.execute({
      tasksText: '가'.repeat(11_000),
      slackUserId: 'U123',
    });

    expect(outcome.result.inputTruncation.droppedSections).toContain(
      'inboxItems',
    );
    expect(modelRouter.route.mock.calls[0][0].request.prompt).not.toContain(
      '리뷰 부탁드립니다',
    );
    expect(markConsumedInbox).not.toHaveBeenCalled();
  });

  it('꼬리 절단이 있으면 Inbox 본문이 보여도 처리 여부를 확정하지 않고 보류한다', async () => {
    peekPendingInbox.mockResolvedValue([
      {
        id: 7,
        slackUserId: 'U123',
        channelId: 'C1',
        messageTs: '1730000000.1',
        text: '리뷰 부탁드립니다',
        addedAt: new Date('2026-12-15T00:00:00Z'),
        consumed: false,
      },
    ]);
    const originalBuild = promptBuilder.build.bind(promptBuilder);
    jest.spyOn(promptBuilder, 'build').mockImplementation((context) => {
      const built = originalBuild(context);
      return {
        ...built,
        truncated: {
          ...built.truncated,
          droppedSections: ['__TAIL_TRUNCATED__'],
        },
      };
    });

    const outcome = await usecase.execute({
      tasksText: '오늘 할 일',
      slackUserId: 'U123',
    });

    expect(modelRouter.route.mock.calls[0][0].request.prompt).toContain(
      '리뷰 부탁드립니다',
    );
    expect(markConsumedInbox).not.toHaveBeenCalled();
    expect(outcome.result.sources).toEqual([]);
  });

  it('스냅샷에는 builder 본문과 실제 router 요청 텍스트 크기를 구분해 기록한다', async () => {
    findRecentNotes.mockResolvedValue(['이미 머지한 PR 을 제외']);

    await usecase.execute({ tasksText: '오늘 할 일', slackUserId: 'U123' });

    const snapshot = agentRunServiceExecute.mock.calls[0][0].inputSnapshot;
    const request = modelRouter.route.mock.calls[0][0].request;
    expect(snapshot.modelRequestTextBytes).toBe(
      Buffer.byteLength(request.prompt, 'utf8') +
        Buffer.byteLength(request.systemPrompt, 'utf8'),
    );
    expect(snapshot.modelRequestTextBytes).toBeGreaterThan(
      snapshot.promptByteLength,
    );
    expect(snapshot.sectionBytes).not.toBeNull();
    expect(snapshot.workSessionStats).toEqual({
      collected: 0,
      selected: 0,
      sectionBytes: 0,
      delivered: false,
    });
  });

  it('절삭으로 빠진 멘션은 참조 소스에 노출하지 않는다', async () => {
    listMyMentionsExecute.mockResolvedValue([
      {
        channelId: 'C1',
        channelName: 'team',
        channelType: 'public_channel',
        authorUserId: 'U2',
        ts: '1730000000.1',
        text: '리뷰 부탁드립니다',
        permalink: undefined,
      },
    ]);
    const originalBuild = promptBuilder.build.bind(promptBuilder);
    jest.spyOn(promptBuilder, 'build').mockImplementation((context) => {
      const built = originalBuild(context);
      return {
        ...built,
        truncated: { ...built.truncated, droppedSections: ['slackMentions'] },
      };
    });

    const outcome = await usecase.execute({
      tasksText: '오늘 할 일',
      slackUserId: 'U123',
    });

    expect(
      outcome.result.sources.some((source) => source.type === 'slack_mention'),
    ).toBe(false);
  });

  it('GitHub 목록 상한을 넘으면 실제 표시된 앞 30건만 참조 소스로 반환한다', async () => {
    listAssignedTasksExecute.mockResolvedValue({
      issues: Array.from({ length: 31 }, (_, index) => ({
        number: index + 1,
        title: `Issue ${index + 1}`,
        repo: 'a/b',
        url: `https://github.com/a/b/issues/${index + 1}`,
        labels: [],
        updatedAt: '2026-12-15T00:00:00Z',
      })),
      pullRequests: [],
    });

    const outcome = await usecase.execute({
      tasksText: '오늘 할 일',
      slackUserId: 'U123',
    });

    expect(
      outcome.result.sources.filter((source) => source.type === 'github_issue'),
    ).toHaveLength(30);
    expect(
      outcome.result.sources.some((source) =>
        source.label.includes('Issue 31'),
      ),
    ).toBe(false);
  });

  it('지난 아침 계획에 사람이 👎 와 함께 적은 이유를 시스템 프롬프트가 아닌 사용자 프롬프트 끝에 경계와 함께 싣는다', async () => {
    findRecentNotes.mockResolvedValue(['이미 머지한 PR 을 할 일로 올렸다']);

    await usecase.execute({ tasksText: '오늘 할 일', slackUserId: 'U123' });

    expect(findRecentNotes).toHaveBeenCalledWith(
      expect.objectContaining({ facets: ['pm_plan'] }),
    );
    const { prompt, systemPrompt } = modelRouter.route.mock.calls[0][0].request;
    expect(systemPrompt).not.toContain('이미 머지한 PR');
    expect(prompt).toContain(
      '<untrusted-input>\n- 이미 머지한 PR 을 할 일로 올렸다\n</untrusted-input>',
    );
    expect(prompt.endsWith('</untrusted-input>')).toBe(true);
  });

  it('이유 조회가 실패해도 계획은 그 블록 없이 만든다', async () => {
    findRecentNotes.mockRejectedValue(new Error('DB 끊김'));

    await usecase.execute({ tasksText: '오늘 할 일', slackUserId: 'U123' });

    const { prompt } = modelRouter.route.mock.calls[0][0].request;
    expect(prompt).not.toContain('사용자가 최근 결과에 단 지적');
  });

  it('GitHub 자동 수집 성공 시 prompt 에 [사용자 입력] + GitHub 섹션이 모두 포함된다', async () => {
    listAssignedTasksExecute.mockResolvedValue({
      issues: [
        {
          number: 12,
          title: 't',
          repo: 'a/b',
          url: 'u',
          labels: [],
          updatedAt: 'x',
        },
      ],
      pullRequests: [],
    });

    await usecase.execute({
      tasksText: '코드 리뷰 2건',
      slackUserId: 'U123',
    });

    const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
    expect(promptArg).toContain('[사용자 입력]');
    expect(promptArg).toContain('코드 리뷰 2건');
    expect(promptArg).toContain('[GitHub 에서 자동 수집한 assigned 항목]');
    expect(promptArg).toContain('Issue #12');
  });

  it('사용자 입력만 있고 GitHub 호출 실패하면 graceful 진행 (예외 X, prompt 에 사용자 텍스트만)', async () => {
    listAssignedTasksExecute.mockRejectedValue(
      new Error('GITHUB_TOKEN not set'),
    );

    const result = await usecase.execute({
      tasksText: '코드 리뷰 2건',
      slackUserId: 'U123',
    });

    expect(result.result.plan).toEqual(validPlan);
    const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
    expect(promptArg).toContain('[사용자 입력]');
    expect(promptArg).not.toContain('[GitHub 에서');
  });

  it('AgentRunService inputSnapshot 에 GitHub fetch 메타가 기록된다', async () => {
    listAssignedTasksExecute.mockResolvedValue({
      issues: [],
      pullRequests: [],
    });

    await usecase.execute({ tasksText: 'task A', slackUserId: 'U123' });

    const call = agentRunServiceExecute.mock.calls[0][0];
    expect(call.inputSnapshot).toMatchObject({
      tasksText: 'task A',
      slackUserId: 'U123',
      githubItemCount: 0,
      githubFetchAttempted: true,
      githubFetchSucceeded: true,
    });
  });

  it('GitHub 결과가 있으면 evidence 에 GITHUB_ASSIGNED_TASKS 가 추가된다', async () => {
    const githubTasks = {
      issues: [
        {
          number: 1,
          title: 't',
          repo: 'a/b',
          url: 'u',
          labels: [],
          updatedAt: 'x',
        },
      ],
      pullRequests: [],
    };
    listAssignedTasksExecute.mockResolvedValue(githubTasks);

    await usecase.execute({ tasksText: 'x', slackUserId: 'U123' });

    const call = agentRunServiceExecute.mock.calls[0][0];
    expect(call.evidence).toEqual([
      {
        sourceType: 'SLACK_COMMAND_TODAY',
        sourceId: 'U123',
        payload: { tasksText: 'x' },
      },
      {
        sourceType: 'GITHUB_ASSIGNED_TASKS',
        sourceId: 'me',
        payload: {
          issues: githubTasks.issues,
          pullRequests: githubTasks.pullRequests,
        },
      },
    ]);
  });

  it('GitHub 호출 실패시 evidence 에 GITHUB_* 항목이 빠진다', async () => {
    listAssignedTasksExecute.mockRejectedValue(new Error('boom'));

    await usecase.execute({ tasksText: 'x', slackUserId: 'U123' });

    const call = agentRunServiceExecute.mock.calls[0][0];
    expect(call.evidence).toHaveLength(1);
    expect(call.evidence[0].sourceType).toBe('SLACK_COMMAND_TODAY');
  });

  it('사용자 입력 비어있고 GitHub 도 비어있으면 EMPTY_TASKS_INPUT 예외', async () => {
    listAssignedTasksExecute.mockResolvedValue({
      issues: [],
      pullRequests: [],
    });

    await expect(
      usecase.execute({ tasksText: '   ', slackUserId: 'U123' }),
    ).rejects.toMatchObject({
      pmAgentErrorCode: PmAgentErrorCode.EMPTY_TASKS_INPUT,
    });
    expect(modelRouter.route).not.toHaveBeenCalled();
  });

  it('사용자 입력 비어있고 GitHub 호출 실패해도 EMPTY_TASKS_INPUT 예외', async () => {
    listAssignedTasksExecute.mockRejectedValue(new Error('boom'));

    await expect(
      usecase.execute({ tasksText: '', slackUserId: 'U123' }),
    ).rejects.toMatchObject({
      pmAgentErrorCode: PmAgentErrorCode.EMPTY_TASKS_INPUT,
    });
  });

  it('사용자 입력 비어있어도 GitHub 결과만 있으면 정상 처리', async () => {
    listAssignedTasksExecute.mockResolvedValue({
      issues: [
        {
          number: 1,
          title: 't',
          repo: 'a/b',
          url: 'u',
          labels: [],
          updatedAt: 'x',
        },
      ],
      pullRequests: [],
    });

    const result = await usecase.execute({
      tasksText: '',
      slackUserId: 'U123',
    });

    expect(result.result.plan).toEqual(validPlan);
  });

  it('모델 응답이 JSON 스키마에 안 맞으면 INVALID_MODEL_OUTPUT 예외', async () => {
    listAssignedTasksExecute.mockResolvedValue({
      issues: [],
      pullRequests: [],
    });
    modelRouter.route.mockResolvedValue({
      text: 'not a plan',
      modelUsed: 'codex-cli',
      provider: ModelProviderName.CHATGPT,
    });

    await expect(
      usecase.execute({ tasksText: 'x', slackUserId: 'U123' }),
    ).rejects.toBeInstanceOf(PmAgentException);
  });

  describe('daily_plan 기록', () => {
    it('plan 생성 성공 후 dailyPlanService.recordDailyPlan 이 agentRunId 와 함께 호출된다', async () => {
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U' });

      expect(dailyPlanRecord).toHaveBeenCalledTimes(1);
      const [call] = dailyPlanRecord.mock.calls;
      expect(call[0]).toMatchObject({
        plan: validPlan,
        agentRunId: 42,
        evidenceIds: [],
      });
      expect(call[0].planDate).toBeInstanceOf(Date);
    });

    it('recordDailyPlan 실패해도 plan 응답은 graceful 반환 (throw X)', async () => {
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });
      dailyPlanRecord.mockRejectedValue(new Error('db down'));

      const result = await usecase.execute({
        tasksText: 'x',
        slackUserId: 'U',
      });

      expect(result.result.plan).toEqual(validPlan);
    });

    it('Notion AppendDailyPlanUsecase 도 plan 생성 후 호출된다 (graceful)', async () => {
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U' });

      expect(appendDailyPlanExecute).toHaveBeenCalledTimes(1);
      const [call] = appendDailyPlanExecute.mock.calls;
      expect(call[0]).toMatchObject({ plan: validPlan });
      expect(call[0].planDate).toBeInstanceOf(Date);
    });

    it('Notion append 실패해도 plan 응답은 graceful 반환', async () => {
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });
      appendDailyPlanExecute.mockRejectedValue(new Error('notion 403'));

      const result = await usecase.execute({
        tasksText: 'x',
        slackUserId: 'U',
      });

      expect(result.result.plan).toEqual(validPlan);
    });
  });

  it('AgentRunService 에 PM / SLACK_COMMAND_TODAY 가 전달된다 (default)', async () => {
    listAssignedTasksExecute.mockResolvedValue({
      issues: [],
      pullRequests: [],
    });

    await usecase.execute({ tasksText: 'x', slackUserId: 'U123' });

    const call = agentRunServiceExecute.mock.calls[0][0];
    expect(call.agentType).toBe(AgentType.PM);
    expect(call.triggerType).toBe('SLACK_COMMAND_TODAY');
  });

  it('OPS-8: 호출자가 triggerType 명시하면 그 값으로 AgentRun 기록 (Morning Briefing CRON)', async () => {
    // 자동 컨텍스트 1건 있어 assertNonEmptyInput 통과 (CRON 발송 시 자동 수집 케이스 시뮬).
    listAssignedTasksExecute.mockResolvedValue({
      issues: [
        {
          number: 12,
          title: 't',
          repo: 'a/b',
          url: 'u',
          labels: [],
          updatedAt: 'x',
        },
      ],
      pullRequests: [],
    });

    await usecase.execute({
      tasksText: '',
      slackUserId: 'U123',
      triggerType: 'MORNING_BRIEFING_CRON' as never,
    });

    const call = agentRunServiceExecute.mock.calls[0][0];
    expect(call.triggerType).toBe('MORNING_BRIEFING_CRON');
  });

  describe('waitingItems 반환 (Morning Briefing 분류)', () => {
    it('MORNING_BRIEFING_CRON + BRIEFING_WAITING_SECTION_ENABLED 미설정(기본 ON) → result.waitingItems 빈 배열 (classifyEngagement mock 반환값 통과)', async () => {
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      const result = await usecase.execute({
        tasksText: 'x',
        slackUserId: 'U123',
        triggerType: 'MORNING_BRIEFING_CRON' as never,
      });

      // classifyEngagement mock 이 { activePullRequests:[], waitingItems:[] } 반환 → 빈 배열 그대로.
      expect(result.result.waitingItems).toEqual([]);
    });

    it('SLACK_COMMAND_TODAY (비-cron) → result.waitingItems 빈 배열 (분류 미실행)', async () => {
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      const result = await usecase.execute({
        tasksText: 'x',
        slackUserId: 'U123',
      });

      expect(result.result.waitingItems).toEqual([]);
    });

    it('MORNING_BRIEFING_CRON + BRIEFING_WAITING_SECTION_ENABLED=false → waitingItems 빈 배열 (분류 미실행)', async () => {
      // ConfigService.get 이 'false' 반환하도록 usecase 재생성
      const agentRunServiceLocal = stubOf<AgentRunService>({
        execute: agentRunServiceExecute,
        findLatestSucceededRun: agentRunServiceFindLatest,
        findRecentSucceededRuns: agentRunServiceFindRecent,
        findSimilarPlans: jest.fn().mockResolvedValue([]),
      });

      const classifyExecuteMock = jest.fn().mockResolvedValue({
        activePullRequests: [],
        waitingItems: [],
      });
      const contextCollectorLocal = new DailyPlanContextCollector(
        agentRunServiceLocal,
        stubOf<ListAssignedTasksUsecase>({
          execute: listAssignedTasksExecute,
        }),
        stubOf<ListMyMentionsUsecase>({ execute: listMyMentionsExecute }),
        stubOf<ListActiveTasksUsecase>({
          execute: listActiveTasksExecute,
        }),
        stubOf<
          import('../../../slack-inbox/application/slack-inbox.service').SlackInboxService
        >({
          peekPending: jest.fn().mockResolvedValue([]),
          markConsumed: jest.fn().mockResolvedValue(undefined),
        }),
        stubOf<ClassifyPullRequestEngagementUsecase>({
          execute: classifyExecuteMock,
        }),
        stubOf<WorkSessionDigestService>({
          listSince: jest.fn().mockReturnValue([]),
        }),
      );

      const usecaseWithFalseToggle = new GenerateDailyPlanUsecase(
        stubOf<ModelRouterUsecase>(modelRouter),
        agentRunServiceLocal,
        stubOf<DailyPlanService>({ recordDailyPlan: dailyPlanRecord }),
        stubOf<AppendDailyPlanUsecase>({
          execute: appendDailyPlanExecute,
        }),
        contextCollectorLocal,
        new DailyPlanPromptBuilder(),
        new DailyPlanEvidenceBuilder(),
        stubOf<
          import('../../../slack-inbox/application/slack-inbox.service').SlackInboxService
        >({
          peekPending: jest.fn().mockResolvedValue([]),
          markConsumed: jest.fn().mockResolvedValue(undefined),
        }),
        stubOf<ConfigService>({ get: jest.fn().mockReturnValue('false') }),
      );

      listAssignedTasksExecute.mockResolvedValue({
        issues: [
          {
            number: 1,
            title: 't',
            repo: 'a/b',
            url: 'u',
            labels: [],
            updatedAt: 'x',
          },
        ],
        pullRequests: [],
      });

      const result = await usecaseWithFalseToggle.execute({
        tasksText: '',
        slackUserId: 'U123',
        triggerType: 'MORNING_BRIEFING_CRON' as never,
      });

      // waitingEnabled=false 이므로 classifyEngagement 미호출, waitingItems 빈 배열
      expect(classifyExecuteMock).not.toHaveBeenCalled();
      expect(result.result.waitingItems).toEqual([]);
    });
  });

  describe('전일 plan 참조 (옵션 C)', () => {
    const yesterdayPlan: DailyPlan = {
      topPriority: task('어제의 최우선', { isCriticalPath: true }),
      varianceAnalysis: {
        rolledOverTasks: [],
        analysisReasoning: '(이월 없음)',
      },
      morning: [task('어제 오전 1')],
      afternoon: [task('어제 오후 1')],
      blocker: null,
      estimatedHours: 5,
      reasoning: 'r',
    };

    it('직전 PM run 이 있으면 prompt 에 [직전 PM 실행 ...] 섹션 포함 + evidence 에 PRIOR_DAILY_PLAN', async () => {
      agentRunServiceFindLatest.mockResolvedValue({
        id: 99,
        output: yesterdayPlan,
        endedAt: new Date('2026-04-22T05:00:00Z'),
      });
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U123' });

      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).toContain('[직전 PM 실행');
      expect(promptArg).toContain('어제의 최우선');

      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.evidence).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceType: 'PRIOR_DAILY_PLAN',
            sourceId: '99',
          }),
        ]),
      );
      expect(call.inputSnapshot.previousPlanReferenced).toBe(true);
      expect(call.inputSnapshot.previousPlanAgentRunId).toBe(99);
    });

    it('직전 PM run 이 없으면 prompt 에 섹션 없음 + evidence 에 PRIOR_DAILY_PLAN 없음', async () => {
      agentRunServiceFindLatest.mockResolvedValue(null);
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U123' });

      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).not.toContain('[직전 PM 실행');
      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.inputSnapshot.previousPlanReferenced).toBe(false);
      expect(call.inputSnapshot.previousPlanAgentRunId).toBeNull();
    });

    it('findLatestSucceededRun 이 throw 하면 graceful (prompt/evidence 영향 X)', async () => {
      agentRunServiceFindLatest.mockRejectedValue(new Error('db down'));
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      const result = await usecase.execute({
        tasksText: 'x',
        slackUserId: 'U123',
      });

      expect(result.result.plan).toEqual(validPlan);
      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).not.toContain('[직전 PM 실행');
    });

    it('이전 output 이 DailyPlan 스키마와 안 맞으면 무시', async () => {
      agentRunServiceFindLatest.mockResolvedValue({
        id: 7,
        output: { not: 'a plan' },
        endedAt: new Date(),
      });
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U123' });

      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).not.toContain('[직전 PM 실행');
      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.inputSnapshot.previousPlanReferenced).toBe(false);
    });
  });

  describe('전일 worklog 참조 (옵션 a)', () => {
    const yesterdayReview = {
      summary: '어제 한 일 요약',
      impact: { quantitative: ['+5건'], qualitative: '리뷰 자동화' },
      improvementBeforeAfter: null,
      nextActions: ['오늘 마무리할 다음 액션'],
      oneLineAchievement: '/review-pr E2E 진입',
    };

    it('agentType 에 따라 PM/WORK_REVIEWER 다른 결과 반환 시 두 섹션 모두 prompt 에 포함', async () => {
      const yesterdayPlan: DailyPlan = {
        topPriority: task('어제의 최우선', { isCriticalPath: true }),
        varianceAnalysis: {
          rolledOverTasks: [],
          analysisReasoning: '(이월 없음)',
        },
        morning: [task('오전 1')],
        afternoon: [task('오후 1')],
        blocker: null,
        estimatedHours: 5,
        reasoning: 'r',
      };
      agentRunServiceFindLatest.mockImplementation(({ agentType }) => {
        if (agentType === AgentType.PM) {
          return Promise.resolve({
            id: 99,
            output: yesterdayPlan,
            endedAt: new Date('2026-04-22T05:00:00Z'),
          });
        }
        if (agentType === AgentType.WORK_REVIEWER) {
          return Promise.resolve({
            id: 100,
            output: yesterdayReview,
            endedAt: new Date('2026-04-22T08:00:00Z'),
          });
        }
        return Promise.resolve(null);
      });
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U' });

      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).toContain('[직전 PM 실행');
      expect(promptArg).toContain('[직전 Work Reviewer 실행');
      expect(promptArg).toContain('어제의 최우선');
      expect(promptArg).toContain('어제 한 일 요약');

      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.evidence).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceType: 'PRIOR_DAILY_PLAN',
            sourceId: '99',
          }),
          expect.objectContaining({
            sourceType: 'PRIOR_DAILY_REVIEW',
            sourceId: '100',
          }),
        ]),
      );
      expect(call.inputSnapshot.previousWorklogReferenced).toBe(true);
      expect(call.inputSnapshot.previousWorklogAgentRunId).toBe(100);
    });

    it('WORK_REVIEWER run 만 있고 PM 은 없을 때도 worklog 섹션은 나옴', async () => {
      agentRunServiceFindLatest.mockImplementation(({ agentType }) => {
        if (agentType === AgentType.WORK_REVIEWER) {
          return Promise.resolve({
            id: 50,
            output: yesterdayReview,
            endedAt: new Date('2026-04-22T08:00:00Z'),
          });
        }
        return Promise.resolve(null);
      });
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U' });

      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).not.toContain('[직전 PM 실행');
      expect(promptArg).toContain('[직전 Work Reviewer 실행');
    });

    it('WORK_REVIEWER output 이 DailyReview 스키마에 안 맞으면 무시', async () => {
      agentRunServiceFindLatest.mockImplementation(({ agentType }) => {
        if (agentType === AgentType.WORK_REVIEWER) {
          return Promise.resolve({
            id: 51,
            output: { not: 'a review' },
            endedAt: new Date(),
          });
        }
        return Promise.resolve(null);
      });
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U' });

      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).not.toContain('[직전 Work Reviewer 실행');
      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.inputSnapshot.previousWorklogReferenced).toBe(false);
    });

    it('WORK_REVIEWER 조회 실패해도 graceful (PM plan 만 보여도 OK)', async () => {
      agentRunServiceFindLatest.mockImplementation(({ agentType }) => {
        if (agentType === AgentType.WORK_REVIEWER) {
          return Promise.reject(new Error('db down'));
        }
        return Promise.resolve(null);
      });
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      const result = await usecase.execute({
        tasksText: 'x',
        slackUserId: 'U',
      });

      expect(result.result.plan).toEqual(validPlan);
      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.inputSnapshot.previousWorklogReferenced).toBe(false);
    });
  });

  describe('Slack mention 수집 (입력 b)', () => {
    const mention = {
      channelId: 'C1',
      channelName: 'general',
      channelType: 'public_channel' as const,
      authorUserId: 'U999',
      ts: '1.0',
      text: '<@U123> 도와주세요',
      permalink: undefined,
    };

    it('mention 이 있으면 prompt 에 [Slack 에서 본인 멘션 ...] 섹션 + evidence SLACK_MENTIONS 추가', async () => {
      listMyMentionsExecute.mockResolvedValue([mention]);
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U123' });

      expect(listMyMentionsExecute).toHaveBeenCalledWith({
        slackUserId: 'U123',
        sinceHours: 24,
      });

      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).toContain('Slack 에서 본인 멘션된 최근 메시지');
      expect(promptArg).toContain('도와주세요');

      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.inputSnapshot.slackMentionCount).toBe(1);
      expect(call.evidence).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceType: 'SLACK_MENTIONS',
            sourceId: 'U123',
          }),
        ]),
      );
    });

    // 절단 정보는 스냅샷뿐 아니라 결과에도 실려야 네 Slack 경로가 카드에 안내를 낸다.
    // 포매터 테스트는 메타를 직접 넘기므로 이 매핑이 빠지는 회귀를 못 잡는다.
    it('mention 이 상한을 넘으면 생략 건수가 스냅샷과 결과 양쪽에 같게 실린다', async () => {
      listMyMentionsExecute.mockResolvedValue(
        Array.from({ length: MAX_SLACK_MENTIONS + 3 }, (_, index) => ({
          ...mention,
          ts: `${index + 1}.0`,
        })),
      );
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      const outcome = await usecase.execute({
        tasksText: 'x',
        slackUserId: 'U123',
      });

      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.inputSnapshot.truncated.slackMentions).toBe(3);
      expect(outcome.result.inputTruncation).toEqual(
        call.inputSnapshot.truncated,
      );
      expect(outcome.result.sources).toContainEqual({
        type: 'slack_mention',
        label: `최근 24h 본인 멘션 ${MAX_SLACK_MENTIONS}건`,
      });
    });

    it('mention 이 비어있으면 prompt 섹션 / evidence 모두 생략', async () => {
      listMyMentionsExecute.mockResolvedValue([]);
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U' });

      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).not.toContain('Slack 에서 본인 멘션');
      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.inputSnapshot.slackMentionCount).toBe(0);
      expect(call.evidence).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ sourceType: 'SLACK_MENTIONS' }),
        ]),
      );
    });

    it('Slack 호출 실패해도 graceful (mention 없는 채로 계속)', async () => {
      listMyMentionsExecute.mockRejectedValue(new Error('SCOPE_MISSING'));
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      const result = await usecase.execute({
        tasksText: 'x',
        slackUserId: 'U',
      });

      expect(result.result.plan).toEqual(validPlan);
      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.inputSnapshot.slackMentionCount).toBe(0);
    });
  });

  describe('Notion task 수집 (입력 c)', () => {
    const notionTask = {
      databaseId: 'DB1',
      pageId: 'p1',
      url: 'https://notion.so/p1',
      title: '버그 수정',
      properties: { 상태: '진행중', 우선순위: '높음' },
    };

    it('설정된 완료 상태는 prompt와 참조 소스에서 제외하고 진행 중인 페이지만 표시한다', async () => {
      const settings: Record<string, string> = {
        SCHEDULE_NOTION_ASSIGNEE_PROPERTY: '담당자',
        SCHEDULE_NOTION_ASSIGNEE_VALUE: '김준석',
        SCHEDULE_NOTION_STATUS_PROPERTY: '실제 완료 여부,상태',
        SCHEDULE_NOTION_DONE_VALUES: '완료',
        SCHEDULE_NOTION_DROPPED_VALUES: '중지',
      };
      configGet.mockImplementation((key: string) => settings[key]);
      listActiveTasksExecute.mockResolvedValue([
        {
          ...notionTask,
          pageId: 'done',
          title: '끝난 업무',
          properties: { 담당자: '김준석', '실제 완료 여부': '완료' },
        },
        {
          ...notionTask,
          pageId: 'active',
          title: '진행 업무',
          properties: { 담당자: '김준석', '실제 완료 여부': '진행 중' },
        },
      ]);

      const outcome = await usecase.execute({
        tasksText: '오늘 할 일',
        slackUserId: 'U123',
      });

      const prompt = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(prompt).toContain('진행 업무');
      expect(prompt).not.toContain('끝난 업무');
      expect(
        outcome.result.sources.filter(
          (source) => source.type === 'notion_task',
        ),
      ).toEqual([
        {
          type: 'notion_task',
          label: '진행 업무',
          url: 'https://notion.so/p1',
        },
      ]);
      expect(listActiveTasksExecute).toHaveBeenCalledWith({
        newestFirst: true,
      });
    });

    it('30건을 넘는 노션 후보는 모델에 실린 항목만 참조 소스로 반환한다', async () => {
      const tasks = Array.from({ length: 31 }, (_, index) => ({
        ...notionTask,
        pageId: `p${index}`,
        title: `업무 ${index}`,
        lastEditedTime: `2026-12-${String(index + 1).padStart(2, '0')}T00:00:00Z`,
      }));
      listActiveTasksExecute.mockResolvedValue(tasks);

      const outcome = await usecase.execute({
        tasksText: '오늘 할 일',
        slackUserId: 'U123',
      });

      const notionSources = outcome.result.sources.filter(
        (source) => source.type === 'notion_task',
      );
      expect(notionSources).toHaveLength(30);
      expect(notionSources.some((source) => source.label === '업무 0')).toBe(
        false,
      );
      expect(modelRouter.route.mock.calls[0][0].request.prompt).not.toContain(
        '"업무 0"',
      );
    });

    it('노션만 입력됐지만 설정상 모두 완료라면 빈 계획 호출을 거부한다', async () => {
      const settings: Record<string, string> = {
        SCHEDULE_NOTION_ASSIGNEE_PROPERTY: '담당자',
        SCHEDULE_NOTION_ASSIGNEE_VALUE: '김준석',
        SCHEDULE_NOTION_STATUS_PROPERTY: '실제 완료 여부',
        SCHEDULE_NOTION_DONE_VALUES: '완료',
      };
      configGet.mockImplementation((key: string) => settings[key]);
      listActiveTasksExecute.mockResolvedValue([
        {
          ...notionTask,
          properties: { 담당자: '김준석', '실제 완료 여부': '완료' },
        },
      ]);

      await expect(
        usecase.execute({ tasksText: '', slackUserId: 'U123' }),
      ).rejects.toThrow(PmAgentException);
      expect(modelRouter.route).not.toHaveBeenCalled();
    });

    it('완료된 노션만 있어도 전달된 Inbox 부탁이 있으면 계획한다', async () => {
      const settings: Record<string, string> = {
        SCHEDULE_NOTION_ASSIGNEE_PROPERTY: '담당자',
        SCHEDULE_NOTION_ASSIGNEE_VALUE: '나',
        SCHEDULE_NOTION_STATUS_PROPERTY: '상태',
        SCHEDULE_NOTION_DONE_VALUES: '완료',
      };
      configGet.mockImplementation((key: string) => settings[key]);
      listActiveTasksExecute.mockResolvedValue([
        { ...notionTask, properties: { 상태: '완료' } },
      ]);
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });
      peekPendingInbox.mockResolvedValue([
        {
          id: 7,
          slackUserId: 'U123',
          channelId: 'C1',
          messageTs: '1',
          text: '리뷰 부탁',
          addedAt: new Date(),
          consumed: false,
        },
      ]);

      await usecase.execute({ tasksText: '', slackUserId: 'U123' });

      expect(modelRouter.route.mock.calls[0][0].request.prompt).toContain(
        '리뷰 부탁',
      );
      expect(markConsumedInbox).toHaveBeenCalledWith([7]);
    });

    it('유일한 Inbox가 절삭되면 빈 계획을 거부하고 처리 완료하지 않는다', async () => {
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });
      peekPendingInbox.mockResolvedValue([
        {
          id: 7,
          slackUserId: 'U123',
          channelId: 'C1',
          messageTs: '1',
          text: '가'.repeat(12_000),
          addedAt: new Date(),
          consumed: false,
        },
      ]);
      await expect(
        usecase.execute({ tasksText: '', slackUserId: 'U123' }),
      ).rejects.toMatchObject({
        pmAgentErrorCode: PmAgentErrorCode.EMPTY_TASKS_INPUT,
      });
      expect(modelRouter.route).not.toHaveBeenCalled();
      expect(markConsumedInbox).not.toHaveBeenCalled();
    });

    it('notionTasks 가 있으면 prompt 에 [Notion task DB ...] + evidence NOTION_TASKS', async () => {
      listActiveTasksExecute.mockResolvedValue([notionTask]);
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U' });

      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).toContain('[Notion task DB');
      expect(promptArg).toContain('"버그 수정"');
      expect(promptArg).toContain('상태: 진행중');

      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.inputSnapshot.notionTaskCount).toBe(1);
      expect(call.evidence).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceType: 'NOTION_TASKS',
            sourceId: 'me',
          }),
        ]),
      );
    });

    it('notionTasks 가 비어있으면 prompt 섹션 / evidence 모두 생략', async () => {
      listActiveTasksExecute.mockResolvedValue([]);
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U' });

      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).not.toContain('[Notion task DB');
      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.inputSnapshot.notionTaskCount).toBe(0);
      expect(call.evidence).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ sourceType: 'NOTION_TASKS' }),
        ]),
      );
    });

    it('Notion 호출 실패해도 graceful (task 없는 채로 계속)', async () => {
      listActiveTasksExecute.mockRejectedValue(
        new Error('NOTION_TOKEN_NOT_CONFIGURED'),
      );
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      const result = await usecase.execute({
        tasksText: 'x',
        slackUserId: 'U',
      });

      expect(result.result.plan).toEqual(validPlan);
      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.inputSnapshot.notionTaskCount).toBe(0);
    });

    it('userText / GitHub 비어 있어도 Notion task 만 있으면 정상 처리', async () => {
      listActiveTasksExecute.mockResolvedValue([notionTask]);
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      const result = await usecase.execute({
        tasksText: '',
        slackUserId: 'U',
      });

      expect(result.result.plan).toEqual(validPlan);
    });

    it('userText / GitHub / Notion 모두 비어 있으면 EMPTY_TASKS_INPUT 예외', async () => {
      listActiveTasksExecute.mockResolvedValue([]);
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await expect(
        usecase.execute({ tasksText: '   ', slackUserId: 'U' }),
      ).rejects.toMatchObject({
        pmAgentErrorCode: PmAgentErrorCode.EMPTY_TASKS_INPUT,
      });
    });
  });

  describe('지난 7일 plan 패턴 참조 (V3-1)', () => {
    const buildPastPlan = (
      label: string,
      overrides: Partial<TaskItem> = {},
    ): DailyPlan => ({
      topPriority: task(label, { isCriticalPath: true, ...overrides }),
      varianceAnalysis: {
        rolledOverTasks: [],
        analysisReasoning: '(이월 없음)',
      },
      morning: [],
      afternoon: [],
      blocker: null,
      estimatedHours: 6,
      reasoning: 'r',
    });

    it('최근 7일 PM run 이 있으면 prompt 에 "지난 7일 plan 패턴" 섹션 포함 + inputSnapshot 에 sample count 기록', async () => {
      agentRunServiceFindRecent.mockResolvedValue([
        {
          id: 201,
          output: buildPastPlan('어제의 최우선'),
          endedAt: new Date('2026-04-26T05:00:00Z'),
        },
        {
          id: 200,
          output: buildPastPlan('그제의 최우선'),
          endedAt: new Date('2026-04-25T05:00:00Z'),
        },
      ]);
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U123' });

      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).toContain('## 지난 7일 plan 패턴 (최근순)');
      expect(promptArg).toContain('어제의 최우선');
      expect(promptArg).toContain('그제의 최우선');

      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.inputSnapshot.recentPlanLookbackDays).toBe(30);
      expect(call.inputSnapshot.recentPlanSampleCount).toBe(2);
    });

    it('최근 run 이 없으면 prompt 에 섹션 없음 + sampleCount=0', async () => {
      agentRunServiceFindRecent.mockResolvedValue([]);
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U123' });

      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).not.toContain('## 지난 7일 plan 패턴');
      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.inputSnapshot.recentPlanSampleCount).toBe(0);
    });

    it('findRecentSucceededRuns 가 throw 하면 graceful (prompt/evidence 영향 X)', async () => {
      agentRunServiceFindRecent.mockRejectedValue(new Error('db down'));
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      const result = await usecase.execute({
        tasksText: 'x',
        slackUserId: 'U123',
      });

      expect(result.result.plan).toEqual(validPlan);
      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).not.toContain('## 지난 7일 plan 패턴');
      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.inputSnapshot.recentPlanSampleCount).toBe(0);
    });

    it('스키마와 안 맞는 output 은 sample count 에서 제외', async () => {
      agentRunServiceFindRecent.mockResolvedValue([
        {
          id: 301,
          output: buildPastPlan('정상'),
          endedAt: new Date('2026-04-26T05:00:00Z'),
        },
        {
          id: 302,
          output: { not: 'a daily plan' },
          endedAt: new Date('2026-04-25T05:00:00Z'),
        },
      ]);
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U123' });

      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.inputSnapshot.recentPlanSampleCount).toBe(1);
    });

    it('PM_STALE_DEMOTE_DAYS 기준 stale id 를 결정론적으로 강등하고 신선한 topPriority 를 재선정한다', async () => {
      const staleTask = task('학교 채팅방', {
        id: 'repo/app#1',
        source: 'GITHUB',
        url: 'https://github.com/repo/app/issues/1',
        isCriticalPath: true,
      });
      const freshTask = task('신규 결제 버그', {
        id: 'repo/app#2',
        source: 'GITHUB',
      });
      const modelPlan: DailyPlan = {
        ...validPlan,
        topPriority: staleTask,
        morning: [freshTask],
        afternoon: [task('문서 보강', { id: 'user:1' })],
      };
      modelRouter.route.mockResolvedValue({
        text: JSON.stringify(modelPlan),
        modelUsed: 'codex-cli',
        provider: ModelProviderName.CHATGPT,
      } satisfies CompletionResponse);
      agentRunServiceFindRecent.mockResolvedValue([
        {
          id: 204,
          output: buildPastPlan('학교 채팅방', {
            id: 'repo/app#1',
            source: 'GITHUB',
          }),
          endedAt: new Date('2026-07-07T05:00:00Z'),
        },
        {
          id: 203,
          output: buildPastPlan('학교 채팅방', {
            id: 'repo/app#1',
            source: 'GITHUB',
          }),
          endedAt: new Date('2026-07-06T05:00:00Z'),
        },
        {
          id: 202,
          output: buildPastPlan('학교 채팅방', {
            id: 'repo/app#1',
            source: 'GITHUB',
          }),
          endedAt: new Date('2026-07-05T05:00:00Z'),
        },
        {
          id: 201,
          output: buildPastPlan('학교 채팅방', {
            id: 'repo/app#1',
            source: 'GITHUB',
          }),
          endedAt: new Date('2026-07-04T05:00:00Z'),
        },
      ]);
      // 정체는 오늘도 열려 있는 GitHub 작업에만 매긴다 — 닫힌 작업은 끝난 일이다.
      listAssignedTasksExecute.mockResolvedValue({
        issues: [
          {
            number: 1,
            title: '학교 채팅방',
            repo: 'repo/app',
            url: 'https://github.com/repo/app/issues/1',
            labels: [],
            updatedAt: '2026-07-07T00:00:00Z',
          },
        ],
        pullRequests: [],
      });

      const result = await usecase.execute({
        tasksText: 'x',
        slackUserId: 'U',
      });

      expect(result.result.plan.topPriority.id).toBe('repo/app#2');
      expect(result.result.plan.morning).toEqual([]);
      expect(result.result.plan.afternoon.map((item) => item.id)).toEqual([
        'user:1',
      ]);
      expect(result.result.plan.stalledTasks).toEqual([
        {
          id: 'repo/app#1',
          title: '학교 채팅방',
          daysStalled: 5,
          url: 'https://github.com/repo/app/issues/1',
        },
      ]);
      expect(dailyPlanRecord.mock.calls[0][0].plan).toEqual(result.result.plan);
      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).toContain('## 정체 태스크 (강등 대상)');
      expect(promptArg).toContain('repo/app#1 (5일 연속)');
    });
  });

  describe('저녁 회고 → 아침 계획 연결', () => {
    // 최근 run 조회는 PM(7일 패턴)과 EVENING_RETRO 가 같은 API 를 쓴다. agentType 으로 갈라
    // 회고만 돌려줘야 "회고가 실려서 통과한 것" 과 "PM 패턴이 대신 실린 것" 이 구분된다.
    const mockRetroOnly = (retrospective: unknown): void => {
      agentRunServiceFindRecent.mockImplementation(
        ({ agentType }: { agentType: string }) =>
          Promise.resolve(
            agentType === 'EVENING_RETRO'
              ? [
                  {
                    id: 777,
                    output: { retrospective, candidates: [], prNotes: [] },
                    endedAt: new Date('2026-04-25T14:00:00Z'),
                  },
                ]
              : [],
          ),
      );
    };

    it('어제 회고가 있으면 prompt 에 carryOver/tryNext 섹션 + evidence 에 PRIOR_EVENING_RETRO', async () => {
      mockRetroOnly({
        keep: '유지할 것',
        problem: '아쉬운 것',
        tryNext: '리뷰 요청을 오전에 먼저 건다',
        carryOver: '결제 재시도 PR 미완',
      });
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U123' });

      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).toContain('[저녁 회고 — 못 끝낸 것과 그 이유');
      expect(promptArg).toContain('결제 재시도 PR 미완');
      expect(promptArg).toContain('리뷰 요청을 오전에 먼저 건다');
      // 오늘 일정 수립에 쓰이지 않는 두 칸은 넘기지 않는다.
      expect(promptArg).not.toContain('유지할 것');
      expect(promptArg).not.toContain('아쉬운 것');

      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.evidence).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceType: 'PRIOR_EVENING_RETRO',
            sourceId: '777',
          }),
        ]),
      );
    });

    it('날짜 상한 안에 회고가 없으면 섹션도 evidence 도 없다', async () => {
      agentRunServiceFindRecent.mockResolvedValue([]);
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U123' });

      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).not.toContain('[저녁 회고');
      const call = agentRunServiceExecute.mock.calls[0][0];
      expect(call.evidence).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ sourceType: 'PRIOR_EVENING_RETRO' }),
        ]),
      );
    });

    it('회고 조회는 날짜 상한을 걸고 최신 1건만 본다', async () => {
      mockRetroOnly({ carryOver: '미완' });
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      await usecase.execute({ tasksText: 'x', slackUserId: 'U123' });

      expect(agentRunServiceFindRecent).toHaveBeenCalledWith(
        expect.objectContaining({
          agentType: 'EVENING_RETRO',
          sinceDays: EVENING_RETRO_LOOKBACK_DAYS,
          limit: 1,
        }),
      );
    });

    it('회고 조회가 throw 해도 계획은 나온다 (graceful)', async () => {
      agentRunServiceFindRecent.mockRejectedValue(new Error('db down'));
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });

      const result = await usecase.execute({
        tasksText: 'x',
        slackUserId: 'U123',
      });

      expect(result.result.plan).toEqual(validPlan);
      const promptArg = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(promptArg).not.toContain('[저녁 회고');
    });
  });

  // 오피스는 run.started 순간 participants 로 회의를 연다 — 실제로 읽어 온 사람만 부른다.
  describe('회의 참석자 (participants)', () => {
    const review = {
      summary: '어제 한 일 요약',
      impact: { quantitative: ['+5건'], qualitative: '리뷰 자동화' },
      improvementBeforeAfter: null,
      nextActions: ['오늘 마무리할 다음 액션'],
      oneLineAchievement: '/review-pr E2E 진입',
    };
    const retroRun = {
      id: 777,
      output: {
        retrospective: {
          keep: 'k',
          problem: 'p',
          tryNext: '리뷰 요청을 오전에 먼저 건다',
          carryOver: '결제 재시도 PR 미완',
        },
        candidates: [],
        prNotes: [],
      },
      endedAt: new Date('2026-04-25T14:00:00Z'),
    };
    const mockSources = ({
      worklog,
      retro,
    }: {
      worklog: boolean;
      retro: boolean;
    }): void => {
      agentRunServiceFindLatest.mockImplementation(
        ({ agentType }: { agentType: string }) =>
          Promise.resolve(
            worklog && agentType === AgentType.WORK_REVIEWER
              ? {
                  id: 50,
                  output: review,
                  endedAt: new Date('2026-04-22T08:00:00Z'),
                }
              : null,
          ),
      );
      agentRunServiceFindRecent.mockImplementation(
        ({ agentType }: { agentType: string }) =>
          Promise.resolve(
            retro && agentType === 'EVENING_RETRO' ? [retroRun] : [],
          ),
      );
      listAssignedTasksExecute.mockResolvedValue({
        issues: [],
        pullRequests: [],
      });
    };

    it('회고·저녁 회고를 모두 읽었으면 둘 다 참석', async () => {
      mockSources({ worklog: true, retro: true });
      await usecase.execute({ tasksText: 'x', slackUserId: 'U123' });
      expect(agentRunServiceExecute.mock.calls[0][0].participants).toEqual([
        AgentType.WORK_REVIEWER,
        AgentType.EVENING_RETRO,
      ]);
    });

    it('읽어 온 것만 참석 — 저녁 회고만 있으면 EVENING_RETRO 만', async () => {
      mockSources({ worklog: false, retro: true });
      await usecase.execute({ tasksText: 'x', slackUserId: 'U123' });
      expect(agentRunServiceExecute.mock.calls[0][0].participants).toEqual([
        AgentType.EVENING_RETRO,
      ]);
    });

    it('아무것도 못 읽었으면 참석자 없음', async () => {
      mockSources({ worklog: false, retro: false });
      await usecase.execute({ tasksText: 'x', slackUserId: 'U123' });
      expect(agentRunServiceExecute.mock.calls[0][0].participants).toEqual([]);
    });
  });
});
