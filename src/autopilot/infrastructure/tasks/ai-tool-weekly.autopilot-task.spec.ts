/* eslint-disable @typescript-eslint/no-require-imports */
import {
  AiWeeklyError,
  AiWeeklyErrorCode,
} from '../../../ai-tool-weekly/domain/ai-weekly-error';

jest.mock('../../../ai-tool-weekly/domain/ai-weekly-metrics.parser');
jest.mock('../../../slack/format/ai-tool-weekly.formatter');

jest.resetModules();
const { AiToolWeeklyAutopilotTask } =
  require('./ai-tool-weekly.autopilot-task') as typeof import('./ai-tool-weekly.autopilot-task');
const { parseAiWeeklyMetrics } =
  require('../../../ai-tool-weekly/domain/ai-weekly-metrics.parser') as typeof import('../../../ai-tool-weekly/domain/ai-weekly-metrics.parser');
const { formatAiToolWeekly } =
  require('../../../slack/format/ai-tool-weekly.formatter') as typeof import('../../../slack/format/ai-tool-weekly.formatter');
const parse = jest.mocked(parseAiWeeklyMetrics);
const format = jest.mocked(formatAiToolWeekly);
const context = { ownerSlackUserId: 'U1', firedAtKst: '2026-11-10' };

describe('AiToolWeeklyAutopilotTask', () => {
  const runner = { run: jest.fn() };
  const github = { listAuthorMergedPullRequestsSince: jest.fn() };
  const agentRunService = { countSucceededSince: jest.fn() };
  let values: Record<string, string>;
  let task: InstanceType<typeof AiToolWeeklyAutopilotTask>;

  beforeEach(() => {
    jest.resetAllMocks();
    values = {
      AUTOPILOT_HARNESS_TARGET: 'C0HARNESS',
      IMPACT_REPORT_GITHUB_AUTHOR: 'user',
      COMPANY_GITHUB_ORG: 'acme-corp',
      COMPANY_PATH_KEYWORDS: 'acme-, example',
    };
    task = new AiToolWeeklyAutopilotTask(
      { get: (key: string) => values[key] } as never,
      runner as never,
      github as never,
      agentRunService as never,
    );
    agentRunService.countSucceededSince.mockResolvedValue([]);
    runner.run.mockResolvedValue({});
    github.listAuthorMergedPullRequestsSince.mockResolvedValue([]);
    parse.mockReturnValue({ metrics: {} as never, droppedNameCount: 0 });
    format.mockReturnValue({ summary: '헤더 (휴리스틱)', detail: '상세' });
  });

  it('HUMANIZER 성공 수를 보고 기간 한 번의 집계로 센다', async () => {
    agentRunService.countSucceededSince.mockResolvedValue([
      { agentType: 'HUMANIZER', succeeded: 66 },
      { agentType: 'PM', succeeded: 9 },
    ]);
    await task.run(context);
    expect(agentRunService.countSucceededSince).toHaveBeenCalledTimes(1);
    expect(agentRunService.countSucceededSince).toHaveBeenCalledWith({
      since: new Date('2026-11-01T15:00:00.000Z'),
      until: new Date('2026-11-08T15:00:00.000Z'),
    });
    expect(format).toHaveBeenCalledWith(
      expect.objectContaining({ humanizerRuns: { status: 'ok', count: 66 } }),
    );
  });

  it('HUMANIZER 성공 수 조회가 실패해도 보고서는 null 로 이어간다', async () => {
    agentRunService.countSucceededSince.mockRejectedValue(new Error('db'));
    await expect(task.run(context)).resolves.toMatchObject({ skip: false });
    expect(format).toHaveBeenCalledWith(
      expect.objectContaining({ humanizerRuns: { status: 'error' } }),
    );
  });

  it('채널 설정이 비면 보충 작업도 수집하지 않는다', async () => {
    values.AUTOPILOT_HARNESS_TARGET = '   ';
    await expect(task.run(context)).resolves.toEqual({ skip: true });
    expect(runner.run).not.toHaveBeenCalled();
    expect(github.listAuthorMergedPullRequestsSince).not.toHaveBeenCalled();
  });

  it('기간과 상세 실패 옵션으로 PR을 조회하고 보고서를 반환한다', async () => {
    github.listAuthorMergedPullRequestsSince.mockResolvedValue([
      { repo: 'Acme-Corp/a', mergedAt: '2026-11-03T00:00:00Z' },
    ]);
    await expect(task.run(context)).resolves.toMatchObject({
      skip: false,
      summaryText: '헤더 (휴리스틱)',
    });
    expect(github.listAuthorMergedPullRequestsSince).toHaveBeenCalledWith({
      repo: null,
      author: 'user',
      // Octokit 은 검색어의 '+' 를 인코딩하지 않아 '+09:00' 이 공백으로 읽히고 0건이 된다. UTC Z 로 넘긴다.
      sinceIsoDate: '2026-11-01T15:00:00Z',
      untilIsoDate: '2026-11-08T14:59:59Z',
      limit: 100,
      throwOnDetailFailure: true,
    });
    expect(format).toHaveBeenCalledWith(
      expect.objectContaining({
        pullRequests: {
          status: 'ok',
          company: 1,
          personal: 0,
          truncated: false,
        },
      }),
    );
  });

  it('회사 기준을 집계 스크립트에도 넘긴다', async () => {
    await task.run(context);
    expect(runner.run).toHaveBeenCalledWith(
      expect.objectContaining({
        company: { org: 'acme-corp', pathKeywords: ['acme-', 'example'] },
      }),
    );
  });

  it('조직명이 없으면 회사로 가르지 않고 경고를 남긴다', async () => {
    delete values.COMPANY_GITHUB_ORG;
    github.listAuthorMergedPullRequestsSince.mockResolvedValue([
      { repo: 'acme-corp/a', mergedAt: '2026-11-03T00:00:00Z' },
    ]);
    const warn = jest.spyOn(
      (task as never as { logger: { warn: (message: string) => void } }).logger,
      'warn',
    );
    await task.run(context);
    expect(warn).toHaveBeenCalledWith(
      'COMPANY_GITHUB_ORG 미설정 — 회사 작업을 가르지 않음',
    );
    expect(runner.run).toHaveBeenCalledWith(
      expect.objectContaining({
        company: expect.objectContaining({ org: null }),
      }),
    );
    expect(format).toHaveBeenCalledWith(
      expect.objectContaining({
        pullRequests: expect.objectContaining({ company: 0, personal: 1 }),
      }),
    );
  });

  it('PR 조회 실패 시 실패 상태로 나머지 보고서를 만든다', async () => {
    github.listAuthorMergedPullRequestsSince.mockRejectedValue(
      new Error('private'),
    );
    await task.run(context);
    expect(format).toHaveBeenCalledWith(
      expect.objectContaining({ pullRequests: { status: 'error' } }),
    );
  });

  it('100건 조회는 잘린 결과로 표시하고 회사 수를 구분한다', async () => {
    github.listAuthorMergedPullRequestsSince.mockResolvedValue(
      Array.from({ length: 100 }, () => ({
        repo: 'personal/a',
        mergedAt: '2026-11-03T00:00:00Z',
      })),
    );
    await task.run(context);
    expect(format).toHaveBeenCalledWith(
      expect.objectContaining({
        pullRequests: {
          status: 'ok',
          company: 0,
          personal: 100,
          truncated: true,
        },
      }),
    );
  });

  it('runner와 parser 오류는 그대로 전달한다', async () => {
    const error = new AiWeeklyError({
      code: AiWeeklyErrorCode.SHAPE,
      exitCode: null,
    });
    runner.run.mockRejectedValueOnce(error);
    await expect(task.run(context)).rejects.toThrow('exit=none code=SHAPE');
    parse.mockImplementationOnce(() => {
      throw error;
    });
    await expect(task.run(context)).rejects.toThrow('exit=none code=SHAPE');
  });

  it('제거한 이름의 개수만 경고한다', async () => {
    parse.mockReturnValue({ metrics: {} as never, droppedNameCount: 2 });
    const warn = jest.spyOn(
      (task as never as { logger: { warn: (message: string) => void } }).logger,
      'warn',
    );
    await task.run(context);
    expect(warn).toHaveBeenCalledWith('이름 검증 탈락 2건');
  });
});
