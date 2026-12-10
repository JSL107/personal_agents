import { ConfigService } from '@nestjs/config';

import { stubOf } from '../../../common/testing/stub.helper';
import { GithubClientPort } from '../../../github/domain/port/github-client.port';
import { HumanizeService } from '../../../humanize/application/humanize.service';
import { ModelRouterUsecase } from '../../../model-router/application/model-router.usecase';
import {
  AgentType,
  ModelProviderName,
} from '../../../model-router/domain/model-router.type';
import { NotionClientPort } from '../../../notion/domain/port/notion-client.port';
import {
  PREVIEW_KIND,
  PreviewAction,
} from '../../../preview-gate/domain/preview-action.type';
import { EveningBlogPublishApplier } from './evening-blog-publish.applier';

describe('EveningBlogPublishApplier', () => {
  let applier: EveningBlogPublishApplier;
  let modelRouter: jest.Mocked<ModelRouterUsecase>;
  let notionClient: jest.Mocked<NotionClientPort>;
  let config: jest.Mocked<ConfigService>;
  let humanizer: jest.Mocked<HumanizeService>;
  let githubClient: jest.Mocked<GithubClientPort>;

  const makePreview = (payload: unknown): PreviewAction =>
    stubOf<PreviewAction>({
      kind: PREVIEW_KIND.EVENING_BLOG_PUBLISH,
      payload,
    });

  beforeEach(() => {
    modelRouter = stubOf<jest.Mocked<ModelRouterUsecase>>({
      route: jest.fn().mockResolvedValue({
        text: '# 제목\n본문',
        modelUsed: 'gpt',
        provider: 'CHATGPT',
      }),
    });

    notionClient = stubOf<jest.Mocked<NotionClientPort>>({
      findOrCreateDailyPage: jest
        .fn()
        .mockResolvedValue({ pageId: 'p1', url: 'u' }),
      appendBlocks: jest.fn().mockResolvedValue(undefined),
      updatePageProperties: jest.fn().mockResolvedValue(undefined),
    });

    config = stubOf<jest.Mocked<ConfigService>>({
      get: jest.fn().mockReturnValue('DB_ID'),
    });

    humanizer = stubOf<jest.Mocked<HumanizeService>>({
      humanize: jest.fn(async (fields: Record<string, string>) => fields),
    });

    githubClient = stubOf<jest.Mocked<GithubClientPort>>({
      isRepositoryPublic: jest.fn().mockResolvedValue(false),
    });

    applier = new EveningBlogPublishApplier(
      modelRouter,
      notionClient,
      config,
      humanizer,
      githubClient,
    );
  });

  it('(a) NOTION_DATABASE_ID 미설정 시 apply 가 throw 한다', async () => {
    config.get.mockReturnValue(undefined);
    const preview = makePreview({
      topPick: { title: '테스트', keywords: ['k1'] },
      retroContext: '회고',
      slackUserId: 'U1',
    });

    await expect(applier.apply(preview)).rejects.toThrow(
      'EVENING_RETRO_BLOG_NOTION_DATABASE_ID 가 설정되지 않았습니다',
    );
  });

  it('(b) 정상 흐름 — route → findOrCreateDailyPage → appendBlocks 순 호출 후 ApplyResult.message 반환', async () => {
    const preview = makePreview({
      topPick: {
        title: '제목',
        keywords: ['k1', 'k2'],
        reason: 'PR 근거가 구체적이다.',
        sourceRefs: ['acme-corp/acme-api-v5#864'],
        outline: [
          '문제: 정합성 불일치가 있었다.',
          '접근: 동기화 경계를 보강했다.',
          '결과: 재발 가능성을 낮췄다.',
        ],
      },
      sourcePrs: [
        {
          repo: 'acme-corp/acme-api-v5',
          number: 864,
          url: 'https://github.com/acme-corp/acme-api-v5/pull/864',
          title: '정합성 수정',
          body: '실제 변경 내용',
        },
      ],
      retroContext: '오늘의 회고',
      slackUserId: 'U1',
    });

    const result = await applier.apply(preview);

    expect(modelRouter.route).toHaveBeenCalledWith(
      expect.objectContaining({
        agentType: AgentType.EVENING_RETRO,
        request: expect.objectContaining({
          prompt: expect.stringContaining('실제 변경 내용'),
        }),
      }),
    );
    expect(modelRouter.route).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({
          prompt: expect.stringContaining('## 초안 개요'),
        }),
      }),
    );
    expect(modelRouter.route).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({
          prompt: expect.stringContaining('문제: 정합성 불일치가 있었다.'),
        }),
      }),
    );
    expect(notionClient.findOrCreateDailyPage).toHaveBeenCalledWith({
      databaseId: 'DB_ID',
      title: '제목',
    });
    expect(notionClient.appendBlocks).toHaveBeenCalledWith(
      expect.objectContaining({ pageId: 'p1' }),
    );
    expect(result.message).toContain('u');
    expect(result.artifacts).toEqual([]);
  });

  it('(b-2) DB 행 속성(태그/출처유형/카테고리/상태)을 본문 적재 후 채운다', async () => {
    const preview = makePreview({
      topPick: { title: '제목', keywords: ['nestjs', 'notion'] },
      retroContext: '오늘의 회고',
      slackUserId: 'U1',
    });

    await applier.apply(preview);

    expect(notionClient.updatePageProperties).toHaveBeenCalledWith({
      pageId: 'p1',
      properties: {
        출처유형: { select: { name: 'PR' } },
        카테고리: { select: { name: '개발 회고' } },
        상태: { select: { name: '초안' } },
        태그: { multi_select: [{ name: 'nestjs' }, { name: 'notion' }] },
      },
    });
    // 본문이 먼저 저장돼야 속성 실패 시에도 글이 남는다.
    const appendOrder = notionClient.appendBlocks.mock.invocationCallOrder[0];
    const propertyOrder =
      notionClient.updatePageProperties.mock.invocationCallOrder[0];
    expect(appendOrder).toBeLessThan(propertyOrder);
  });

  describe('(b-4) 출처유형 = 익명화 계약 — 재료 저장소 공개 여부로 고른다', () => {
    const makeSourcePr = (repo: string, number: number) => ({
      repo,
      number,
      url: `https://github.com/${repo}/pull/${number}`,
      title: 't',
      body: 'b',
    });
    const RETRO_CONTEXT = '사내 정산 테이블 수정 회고';
    const applyWith = async (sourcePrs: unknown[]): Promise<unknown> => {
      await applier.apply(
        makePreview({
          topPick: { title: '제목', keywords: [] },
          sourcePrs,
          retroContext: RETRO_CONTEXT,
          slackUserId: 'U1',
        }),
      );
      const call = notionClient.updatePageProperties.mock.calls[0][0];
      return (call.properties as Record<string, unknown>)['출처유형'];
    };

    it('재료가 전부 공개 저장소면 공개 PR — 같은 저장소는 한 번만 조회한다', async () => {
      githubClient.isRepositoryPublic.mockResolvedValue(true);

      const sourceType = await applyWith([
        makeSourcePr('JSL107/personal_agents', 1),
        makeSourcePr('JSL107/personal_agents', 2),
      ]);

      expect(sourceType).toEqual({ select: { name: '공개 PR' } });
      expect(githubClient.isRepositoryPublic).toHaveBeenCalledTimes(1);
    });

    it('공개 PR 초안은 본문 생성에 회고 맥락을 싣지 않는다 — 사내 이름이 코드 예시로 새는 경로', async () => {
      githubClient.isRepositoryPublic.mockResolvedValue(true);

      await applyWith([makeSourcePr('JSL107/personal_agents', 1)]);

      const prompt = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(prompt).not.toContain(RETRO_CONTEXT);
      expect(prompt).toContain('회고 맥락을 싣지 않는다');
    });

    it('PR 초안은 회고 맥락을 그대로 싣는다', async () => {
      await applyWith([makeSourcePr('acme-corp/acme-api-v5', 1)]);

      const prompt = modelRouter.route.mock.calls[0][0].request.prompt;
      expect(prompt).toContain(RETRO_CONTEXT);
    });

    it('비공개 저장소가 하나라도 섞이면 PR', async () => {
      githubClient.isRepositoryPublic.mockImplementation((repo: string) =>
        Promise.resolve(repo === 'JSL107/personal_agents'),
      );

      const sourceType = await applyWith([
        makeSourcePr('JSL107/personal_agents', 1),
        makeSourcePr('acme-corp/acme-api-v5', 2),
      ]);

      expect(sourceType).toEqual({ select: { name: 'PR' } });
    });

    it('재료가 없으면 조회하지 않고 PR', async () => {
      const sourceType = await applyWith([]);

      expect(sourceType).toEqual({ select: { name: 'PR' } });
      expect(githubClient.isRepositoryPublic).not.toHaveBeenCalled();
    });

    it('공개 여부 조회가 실패하면 throw 하지 않고 PR (모르면 엄격한 쪽)', async () => {
      githubClient.isRepositoryPublic.mockRejectedValue(new Error('404'));

      const sourceType = await applyWith([
        makeSourcePr('JSL107/personal_agents', 1),
      ]);

      expect(sourceType).toEqual({ select: { name: 'PR' } });
    });
  });

  it('(b-3) 속성 설정이 실패해도 throw 하지 않고 안내 문구를 message 에 덧붙인다', async () => {
    notionClient.updatePageProperties.mockRejectedValue(
      new Error('property not found'),
    );
    const preview = makePreview({
      topPick: { title: '제목', keywords: ['k1'] },
      retroContext: '오늘의 회고',
      slackUserId: 'U1',
    });

    const result = await applier.apply(preview);

    expect(result.message).toContain('본문은 저장됐지만');
    expect(result.message).toContain('property not found');
  });

  it('(c) appendBlocks 직전 paragraph 블록만 humanizer 를 거친다', async () => {
    modelRouter.route.mockResolvedValue({
      text: '# 제목\n첫 문단\n## 소제목\n둘째 문단',
      modelUsed: 'gpt',
      provider: ModelProviderName.CHATGPT,
    });
    humanizer.humanize.mockResolvedValue({
      '1': '다듬은 첫 문단',
      '3': '다듬은 둘째 문단',
    });
    const preview = makePreview({
      topPick: { title: '제목', keywords: ['k1'] },
      retroContext: '오늘의 회고',
      slackUserId: 'U1',
    });

    await applier.apply(preview);

    expect(humanizer.humanize).toHaveBeenCalledWith(
      {
        '1': '첫 문단',
        '3': '둘째 문단',
      },
      { longForm: true, voice: 'personal-blog' },
    );
    expect(notionClient.appendBlocks).toHaveBeenCalledWith({
      pageId: 'p1',
      blocks: [
        { type: 'heading', text: '제목' },
        { type: 'paragraph', text: '다듬은 첫 문단' },
        { type: 'subheading', text: '소제목' },
        { type: 'paragraph', text: '다듬은 둘째 문단' },
      ],
    });
  });

  it('(e) 코드 펜스는 들여쓰기·빈 줄을 지닌 code 블록 하나가 되고 humanizer 를 거치지 않는다', async () => {
    modelRouter.route.mockResolvedValue({
      text: [
        '첫 문단',
        '  ```ts',
        '  if (ready) {',
        '    run();',
        '',
        '    done();',
        '  }',
        '  ```',
        '둘째 문단',
      ].join('\n'),
      modelUsed: 'gpt',
      provider: ModelProviderName.CHATGPT,
    });
    humanizer.humanize.mockImplementation(async (fields) => fields);
    const preview = makePreview({
      topPick: { title: '제목', keywords: ['k1'] },
      retroContext: '오늘의 회고',
      slackUserId: 'U1',
    });

    await applier.apply(preview);

    expect(humanizer.humanize).toHaveBeenCalledWith(
      { '0': '첫 문단', '2': '둘째 문단' },
      { longForm: true, voice: 'personal-blog' },
    );
    const { blocks } = notionClient.appendBlocks.mock.calls[0][0];
    expect(blocks[1]).toMatchObject({
      type: 'code',
      language: 'typescript',
      text: 'if (ready) {\n  run();\n\n  done();\n}',
    });
  });

  it('(f) CRLF 줄바꿈이어도 코드 펜스를 code 블록 하나로 묶는다', async () => {
    modelRouter.route.mockResolvedValue({
      text: [
        '첫 문단',
        '```ts',
        'if (ready) {',
        '  run();',
        '}',
        '```',
        '둘째 문단',
      ].join('\r\n'),
      modelUsed: 'gpt',
      provider: ModelProviderName.CHATGPT,
    });
    humanizer.humanize.mockImplementation(async (fields) => fields);
    const preview = makePreview({
      topPick: { title: '제목', keywords: ['k1'] },
      retroContext: '오늘의 회고',
      slackUserId: 'U1',
    });

    await applier.apply(preview);

    const { blocks } = notionClient.appendBlocks.mock.calls[0][0];
    expect(blocks).toHaveLength(3);
    expect(blocks[1]).toMatchObject({
      type: 'code',
      text: 'if (ready) {\n  run();\n}',
    });
  });

  it('(d) payload.topPick 없음 → apply 가 throw 한다', async () => {
    const preview = makePreview({ retroContext: '회고', slackUserId: 'U1' });

    await expect(applier.apply(preview)).rejects.toThrow(
      'EVENING_BLOG_PUBLISH: payload.topPick 누락',
    );
  });
});
