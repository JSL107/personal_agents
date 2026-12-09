import { ConfigService } from '@nestjs/config';

import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import { TriggerType } from '../../../agent-run/domain/agent-run.type';
import { stubOf } from '../../../common/testing/stub.helper';
import { GithubClientPort } from '../../../github/domain/port/github-client.port';
import { HumanizeService } from '../../../humanize/application/humanize.service';
import { ModelRouterUsecase } from '../../../model-router/application/model-router.usecase';
import { CareerProfileRepositoryPort } from '../domain/port/career-profile.repository.port';
import { ReflectPrUsecase } from './reflect-pr.usecase';
import { RenderPortfolioUsecase } from './render-portfolio.usecase';

const SYNTH = JSON.stringify({
  accomplishment: {
    title: 'T',
    bullet: 'B',
    star: { situation: 's', task: 't', action: 'a', result: 'r' },
    techTags: ['NestJS'],
    evidence: [
      {
        repo: 'o/r',
        pr: 1692,
        url: 'https://x/pull/1692',
        mergedAt: '2026-06-30',
      },
    ],
  },
  narrative: '회고 서술',
});

const MULTI_SYNTH = JSON.stringify({
  accomplishment: {
    title: 'T',
    bullet: 'B',
    star: { situation: 's', task: 't', action: 'a', result: 'r' },
    techTags: ['NestJS'],
    evidence: [
      { repo: 'o/r', pr: 1, url: 'https://x/pull/1', mergedAt: '2026-06-29' },
      { repo: 'o/r', pr: 2, url: 'https://x/pull/2', mergedAt: '2026-06-30' },
    ],
  },
  narrative: '이어진 두 PR 통합 회고',
});

describe('ReflectPrUsecase', () => {
  const makeUsecase = () => {
    const github = stubOf<GithubClientPort>({
      getPullRequest: jest.fn().mockResolvedValue({
        number: 1692,
        title: 'T',
        body: 'B',
        repo: 'o/r',
        url: 'u',
        baseRef: 'main',
        baseSha: 'base-sha-main',
        headRef: 'f',
        authorLogin: 'me',
        changedFiles: ['a.ts'],
        changedFilesTruncated: false,
        changedFilesTotalCount: 1,
        additions: 1,
        deletions: 0,
        mergedAt: '2026-06-30T12:00:00Z',
      }),
      getPullRequestDiff: jest
        .fn()
        .mockResolvedValue({ diff: 'd', truncated: false, bytes: 1 }),
    });

    const modelRouter = stubOf<ModelRouterUsecase>({
      route: jest.fn().mockResolvedValue({ text: SYNTH, modelUsed: 'claude' }),
    });

    const repository = stubOf<CareerProfileRepositoryPort>({
      findLatestBySlackUser: jest.fn().mockResolvedValue(null),
      save: jest.fn().mockResolvedValue({ id: 7 }),
    });

    // humanizer.humanize 는 입력 키를 그대로 반환(best-effort passthrough).
    const humanizer = stubOf<HumanizeService>({
      humanize: jest.fn(async (fields: Record<string, string>) => fields),
    });

    const renderPortfolio = stubOf<RenderPortfolioUsecase>({
      execute: jest.fn().mockResolvedValue({
        url: 'https://notion/p',
        pageId: 'p',
        agentRunId: 0,
      }),
    });

    const config = stubOf<ConfigService>({
      get: jest.fn().mockReturnValue('me'),
    });

    const agentRunService = stubOf<AgentRunService>({
      execute: jest.fn(async ({ run }) => {
        const out = await run({ agentRunId: 55 });
        return { agentRunId: 55, result: out.result, modelUsed: out.modelUsed };
      }),
    });

    const usecase = new ReflectPrUsecase(
      github,
      modelRouter,
      repository,
      agentRunService,
      config,
      humanizer,
      renderPortfolio,
    );
    return {
      usecase,
      github,
      repository,
      renderPortfolio,
      modelRouter,
      agentRunService,
    };
  };

  it('PR fetch→합성→편입 저장→포폴 append 를 수행한다', async () => {
    const { usecase, github, repository, renderPortfolio } = makeUsecase();
    const outcome = await usecase.execute({
      slackUserId: 'U1',
      prText: '이 PR 회고 https://github.com/o/r/pull/1692 이력서에',
    });

    expect(github.getPullRequest).toHaveBeenCalledWith({
      repo: 'o/r',
      number: 1692,
    });
    expect(repository.save).toHaveBeenCalled();
    // deferPortfolioSync 를 켜지 않은 호출(저녁 승인 경로)은 본문 반영을 기다린다.
    expect(renderPortfolio.execute).toHaveBeenCalledWith({
      slackUserId: 'U1',
      triggerType: TriggerType.SLACK_MENTION_CAREER_MATE,
    });
    expect(outcome.result.portfolioUrl).toBe('https://notion/p');
    expect(outcome.result.accomplishment.evidence[0].pr).toBe(1692);
    expect(outcome.result.accomplishment.evidence[0].mergedAt).toBe(
      '2026-06-30T12:00:00Z',
    );
    expect(outcome.result.narrative).toBe('회고 서술');
  });

  it("portfolioSync: 'defer' 를 RenderPortfolio 의 deferBlockSync 로 전달한다", async () => {
    const { usecase, renderPortfolio } = makeUsecase();
    await usecase.execute({
      slackUserId: 'U1',
      prText: '이 PR 회고 https://github.com/o/r/pull/1692',
      portfolioSync: 'defer',
    });

    expect(renderPortfolio.execute).toHaveBeenCalledWith({
      triggerType: TriggerType.SLACK_MENTION_CAREER_MATE,
      slackUserId: 'U1',
      deferBlockSync: true,
    });
  });

  it("portfolioSync: 'skip' 이면 포트폴리오를 아예 건드리지 않고 링크도 내지 않는다", async () => {
    const { usecase, repository, renderPortfolio } = makeUsecase();
    const outcome = await usecase.execute({
      slackUserId: 'U1',
      prText: '이 PR 회고 https://github.com/o/r/pull/1692',
      portfolioSync: 'skip',
    });

    // 성과 저장은 그대로 — 건너뛰는 것은 Notion 반영뿐이다.
    expect(repository.save).toHaveBeenCalled();
    expect(renderPortfolio.execute).not.toHaveBeenCalled();
    // 이 회차는 페이지를 건드리지 않았으므로 줄 링크가 없다. 호출부(저녁 승인)가 루프 뒤에
    // 한 번 반영하고 그 결과에서 링크를 얻는다.
    expect(outcome.result.portfolioUrl).toBeUndefined();
  });

  it('단일 링크는 maxBytes 없이 기존 diff 호출을 유지한다 (회귀 lock)', async () => {
    const { usecase, github } = makeUsecase();
    await usecase.execute({
      slackUserId: 'U1',
      prText: '이 PR 회고 https://github.com/o/r/pull/1692',
    });
    expect(github.getPullRequestDiff).toHaveBeenCalledWith({
      repo: 'o/r',
      number: 1692,
    });
  });

  it('여러 링크는 각 PR 을 fetch 하고 통합 성과 1건으로 저장한다', async () => {
    const { usecase, github, repository, renderPortfolio, modelRouter } =
      makeUsecase();
    (github.getPullRequest as jest.Mock).mockImplementation(
      async ({ number }: { number: number }) => ({
        number,
        title: `T${number}`,
        body: 'B',
        repo: 'o/r',
        url: `u${number}`,
        baseRef: 'main',
        baseSha: 'base-sha-main',
        headRef: 'f',
        authorLogin: 'me',
        changedFiles: ['a.ts'],
        changedFilesTruncated: false,
        changedFilesTotalCount: 1,
        additions: 1,
        deletions: 0,
      }),
    );
    (github.getPullRequestDiff as jest.Mock).mockResolvedValue({
      diff: 'd',
      truncated: false,
      bytes: 1,
    });
    (modelRouter.route as jest.Mock).mockResolvedValue({
      text: MULTI_SYNTH,
      modelUsed: 'codex',
    });

    const outcome = await usecase.execute({
      slackUserId: 'U1',
      prText:
        '이 PR들 묶어서 회고 https://github.com/o/r/pull/1 https://github.com/o/r/pull/2',
    });

    expect(github.getPullRequest).toHaveBeenCalledTimes(2);
    expect(github.getPullRequest).toHaveBeenCalledWith({
      repo: 'o/r',
      number: 1,
    });
    expect(github.getPullRequest).toHaveBeenCalledWith({
      repo: 'o/r',
      number: 2,
    });
    // N>1 이면 per-PR diff 예산 분할 (80000/2 = 40000).
    expect(github.getPullRequestDiff).toHaveBeenCalledWith({
      repo: 'o/r',
      number: 1,
      maxBytes: 40000,
    });
    expect(modelRouter.route).toHaveBeenCalledTimes(1);
    expect(repository.save).toHaveBeenCalled();
    // deferPortfolioSync 를 켜지 않은 호출(저녁 승인 경로)은 본문 반영을 기다린다.
    expect(renderPortfolio.execute).toHaveBeenCalledWith({
      slackUserId: 'U1',
      triggerType: TriggerType.SLACK_MENTION_CAREER_MATE,
    });
    expect(outcome.result.accomplishment.evidence).toHaveLength(2);
    expect(outcome.result.narrative).toBe('이어진 두 PR 통합 회고');
  });

  it('작업 맥락을 주면 프롬프트에 싣고 저장되는 성과에 원문 그대로 남긴다', async () => {
    const { usecase, repository, modelRouter } = makeUsecase();
    const impactContext = '결제 실패율 3%→0.5%, 월 2,000건 수동 재시도 제거';

    const outcome = await usecase.execute({
      slackUserId: 'U1',
      prText: 'https://github.com/o/r/pull/1692',
      impactContext,
    });

    const { prompt } = (modelRouter.route as jest.Mock).mock.calls[0][0]
      .request;
    expect(prompt).toContain('[작업 맥락 — 사용자가 직접 적은 영향]');
    expect(prompt).toContain(impactContext);
    // 모델이 되돌려준 값이 아니라 입력 원문이 그대로 남아야 한다.
    expect(outcome.result.accomplishment.impactContext).toBe(impactContext);
    const saved = (repository.save as jest.Mock).mock.calls[0][0];
    expect(saved.profileJson.accomplishments[0].impactContext).toBe(
      impactContext,
    );
  });

  it('맥락이 없으면 프롬프트에도 성과에도 맥락이 생기지 않는다 (기존 동작 동일)', async () => {
    const { usecase, repository, modelRouter } = makeUsecase();

    const outcome = await usecase.execute({
      slackUserId: 'U1',
      prText: 'https://github.com/o/r/pull/1692',
    });

    const { prompt } = (modelRouter.route as jest.Mock).mock.calls[0][0]
      .request;
    expect(prompt).not.toContain('[작업 맥락');
    expect(outcome.result.accomplishment).not.toHaveProperty('impactContext');
    const saved = (repository.save as jest.Mock).mock.calls[0][0];
    expect(saved.profileJson.accomplishments[0]).not.toHaveProperty(
      'impactContext',
    );
  });

  it('공백만 적힌 맥락은 없는 것과 같게 다룬다', async () => {
    const { usecase, modelRouter } = makeUsecase();

    const outcome = await usecase.execute({
      slackUserId: 'U1',
      prText: 'https://github.com/o/r/pull/1692',
      impactContext: '   ',
    });

    const { prompt } = (modelRouter.route as jest.Mock).mock.calls[0][0]
      .request;
    expect(prompt).not.toContain('[작업 맥락');
    expect(outcome.result.accomplishment).not.toHaveProperty('impactContext');
  });

  it('다건 회고에도 맥락이 실린다', async () => {
    const { usecase, github, modelRouter } = makeUsecase();
    (github.getPullRequest as jest.Mock).mockImplementation(
      async ({ number }: { number: number }) => ({
        number,
        title: `T${number}`,
        body: 'B',
        repo: 'o/r',
        url: `u${number}`,
        baseRef: 'main',
        baseSha: 'base-sha-main',
        headRef: 'f',
        authorLogin: 'me',
        changedFiles: ['a.ts'],
        changedFilesTruncated: false,
        changedFilesTotalCount: 1,
        additions: 1,
        deletions: 0,
      }),
    );
    (modelRouter.route as jest.Mock).mockResolvedValue({
      text: MULTI_SYNTH,
      modelUsed: 'codex',
    });

    await usecase.execute({
      slackUserId: 'U1',
      prText: 'https://github.com/o/r/pull/1 https://github.com/o/r/pull/2',
      impactContext: '주간 배치 실패 12건 → 0건',
    });

    const { prompt } = (modelRouter.route as jest.Mock).mock.calls[0][0]
      .request;
    expect(prompt).toContain('주간 배치 실패 12건 → 0건');
    expect(prompt.indexOf('[작업 맥락')).toBeLessThan(
      prompt.indexOf('[이어진 PR'),
    );
  });

  // 저녁 회고 카드 승인 경로 — 회고 원장과 뒤이은 포트폴리오 반영(프로필 생성 시)이 같은 출처를 써야 한다.
  it('넘겨받은 triggerType 을 원장과 포트폴리오 반영에 함께 넘긴다', async () => {
    const { usecase, renderPortfolio, agentRunService } = makeUsecase();
    await usecase.execute({
      slackUserId: 'U1',
      prText: 'https://github.com/o/r/pull/1692',
      triggerType: TriggerType.EVENING_CAREER_REFLECT_APPROVAL,
    });

    expect(agentRunService.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        triggerType: TriggerType.EVENING_CAREER_REFLECT_APPROVAL,
      }),
    );
    expect(renderPortfolio.execute).toHaveBeenCalledWith({
      slackUserId: 'U1',
      triggerType: TriggerType.EVENING_CAREER_REFLECT_APPROVAL,
    });
  });
});
