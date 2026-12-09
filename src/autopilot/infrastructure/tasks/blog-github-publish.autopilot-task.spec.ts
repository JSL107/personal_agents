import { ConfigService } from '@nestjs/config';

import {
  BLOG_PREVIEW_CONFIRM_LINE,
  PublishNotionDraftUsecase,
} from '../../../agent/blog/application/publish-notion-draft.usecase';
import {
  BlogPublishCandidate,
  BlogStageStructure,
} from '../../../agent/blog/domain/blog.type';
import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import { TriggerType } from '../../../agent-run/domain/agent-run.type';
import { stubOf } from '../../../common/testing/stub.helper';
import { PREVIEW_KIND } from '../../../preview-gate/domain/preview-action.type';
import {
  BlogGithubPublishAutopilotTask,
  EVENING_BLOG_CONFIRM_LINE,
} from './blog-github-publish.autopilot-task';

const CONTEXT = {
  ownerSlackUserId: 'U1',
  firedAtKst: '2026-08-18',
};

const READY_CANDIDATE: BlogPublishCandidate = {
  status: 'ready',
  payload: {
    pageId: 'page-1',
    path: 'src/content/posts/2026-08-18-safe-post.md',
    content: '---\ntitle: "안전한 글"\n---\n\n본문\n',
    title: '안전한 글',
    notionUrl: 'https://notion.so/page-1',
    tags: ['회고'],
    summary: '안전한 요약',
    slackUserId: 'U1',
  },
  previewText: 'GitHub 블로그 발행 미리보기',
  title: '안전한 글',
  notionUrl: 'https://notion.so/page-1',
  path: 'src/content/posts/2026-08-18-safe-post.md',
  content: '---\ntitle: "안전한 글"\n---\n\n본문\n',
};

const buildTask = (options: {
  enabled?: string;
  candidate?: BlogPublishCandidate;
  configured?: boolean;
  stages?: BlogStageStructure[];
}) => {
  const publishNotionDraft = stubOf<jest.Mocked<PublishNotionDraftUsecase>>({
    isPublishConfigured: jest.fn().mockReturnValue(options.configured ?? true),
    buildPublishCandidate: jest.fn().mockResolvedValue({
      candidate: options.candidate ?? READY_CANDIDATE,
      modelUsed: 'codex-cli',
      // 실제 usecase 는 항상 배열을 돌려준다. 목이 이 키를 빼면 형태가 갈려, 배선이 깨져도
      // 초록이 나온다.
      stages: options.stages ?? [],
    }),
  });
  // 실제 AgentRunService 처럼 run() 을 실행해 결과를 그대로 돌려준다.
  const runOutputs: unknown[] = [];
  const updateInputSnapshot = jest.fn();
  const agentRunService = stubOf<jest.Mocked<AgentRunService>>({
    execute: jest.fn().mockImplementation(async (input) => {
      const execution = await input.run({
        agentRunId: 91,
        updateInputSnapshot,
      });
      runOutputs.push(execution.output);
      return {
        result: execution.result,
        modelUsed: execution.modelUsed,
        agentRunId: 91,
      };
    }),
  });
  const config = stubOf<jest.Mocked<ConfigService>>({
    get: jest
      .fn()
      .mockImplementation((key: string) =>
        key === 'BLOG_GITHUB_PUBLISH_ENABLED' ? options.enabled : undefined,
      ),
  });

  return {
    task: new BlogGithubPublishAutopilotTask(
      publishNotionDraft,
      agentRunService,
      config,
    ),
    publishNotionDraft,
    agentRunService,
    runOutputs,
    updateInputSnapshot,
  };
};

describe('BlogGithubPublishAutopilotTask', () => {
  it('BLOG_GITHUB_PUBLISH_ENABLED=false이면 후보를 만들지 않고 skip한다', async () => {
    const { task, publishNotionDraft } = buildTask({ enabled: 'false' });

    await expect(task.run(CONTEXT)).resolves.toEqual({ skip: true });
    expect(publishNotionDraft.buildPublishCandidate).not.toHaveBeenCalled();
  });

  // .env.example 기본값처럼 블로그 설정이 비어 있는 환경에서 매일 FAILED AgentRun 이
  // 쌓이면 안 된다. 기능을 안 쓰는 환경에서는 없는 것처럼 조용해야 한다.
  it('블로그 발행 설정이 비어 있으면 후보를 만들지 않고 skip한다', async () => {
    const { task, publishNotionDraft, agentRunService } = buildTask({
      configured: false,
    });

    await expect(task.run(CONTEXT)).resolves.toEqual({ skip: true });
    expect(publishNotionDraft.buildPublishCandidate).not.toHaveBeenCalled();
    expect(agentRunService.execute).not.toHaveBeenCalled();
  });

  // 보류는 알린다 — 조용히 넘기면 초안이 왜 안 나가는지 사용자가 알 방법이 없다.
  it('편집이 보류로 판정한 회차는 이유를 알린다', async () => {
    const { task } = buildTask({
      candidate: {
        status: 'skipped',
        cause: 'hold',
        message:
          "'강의 정리' 은 발행하지 않고 보류로 옮겼습니다: 필기 수준이다.",
      },
    });

    await expect(task.run(CONTEXT)).resolves.toEqual({
      skip: false,
      summaryText:
        "'강의 정리' 은 발행하지 않고 보류로 옮겼습니다: 필기 수준이다.",
    });
  });

  // 카드 대기는 알리지 않는다 — 카드 자체가 이미 신호라 매일 같은 알림이 소음이 된다.
  it('발행 카드가 열려 있는 회차는 조용히 skip한다', async () => {
    const { task } = buildTask({
      candidate: {
        status: 'skipped',
        cause: 'card-open',
        message: '카드가 아직 열려 있습니다.',
      },
    });

    await expect(task.run(CONTEXT)).resolves.toEqual({ skip: true });
  });

  it('초안이 없으면 빈 알림 없이 skip한다', async () => {
    const { task, publishNotionDraft } = buildTask({
      candidate: { status: 'empty', message: '발행할 초안이 없습니다.' },
    });

    await expect(task.run(CONTEXT)).resolves.toEqual({ skip: true });
    expect(publishNotionDraft.buildPublishCandidate).toHaveBeenCalledWith(
      { slackUserId: 'U1' },
      // 두 번째 인자는 고른 초안을 원장에 남기는 콜백이다.
      expect.any(Function),
    );
  });

  it('금지어가 남으면 원문 없는 안내만 반환하고 preview를 만들지 않는다', async () => {
    const safeMessage =
      '익명화 결과에 식별 패턴이 남아 발행을 차단했습니다. Notion에서 수정해주세요. (원문은 실행 기록에만 남깁니다.)';
    const { task } = buildTask({
      candidate: {
        status: 'blocked',
        message: safeMessage,
        hits: [
          {
            term: '비공개회사명',
            kind: 'term',
            excerpt: '유출되면 안 되는 원문',
          },
        ],
      },
    });

    const result = await task.run(CONTEXT);

    expect(result.skip).toBe(false);
    // 채널에 그대로 게시되는 문자열 — 탐지 원문·매치 문자열이 실려서는 안 된다.
    expect(result.summaryText).not.toContain('비공개회사명');
    expect(result.summaryText).not.toContain('유출되면 안 되는 원문');
    expect(result.preview).toBeUndefined();
  });

  // 실패율·소요시간·쿼터를 보는 도구는 agent_run 하나뿐이라, 기록이 없으면
  // "안 돌았는지 / 돌다 깨졌는지" 가 똑같이 '기록 없음' 으로 보인다.
  it('후보 준비를 AgentRun 으로 기록한다 (원장에 실행·모델·사용자가 남는다)', async () => {
    const { task, agentRunService } = buildTask({});

    await task.run(CONTEXT);

    expect(agentRunService.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        agentType: 'BLOG_PUBLISH',
        triggerType: TriggerType.AUTOPILOT_BLOG_PUBLISH_CRON,
        inputSnapshot: expect.objectContaining({
          taskId: 'blog-github-publish',
          slackUserId: 'U1',
        }),
      }),
    );
  });

  // 공개 저장소에 커밋되는 내용이라, 카드 요약만 보고 ✅ 를 누르면 익명화 실패를 못 잡는다.
  // 전문을 댓글로 펼치면 한 화면을 넘겨 스레드를 덮는다 — 댓글엔 안내 한 줄, 전문은 파일로.
  // 저장소 경로는 판단에 쓰이지 않아 싣지 않는다(2026-12 카드 분량 피드백).
  it('실제 커밋될 전문을 스레드 파일(detailFile)로 보내고, 댓글에는 안내 한 줄만 싣는다', async () => {
    const { task } = buildTask({});

    const result = await task.run(CONTEXT);

    expect(result.detailText).not.toContain('src/content/posts');
    expect(result.detailText).toContain('첨부 파일');
    expect(result.detailText).not.toContain('title: "안전한 글"');
    // 카드 요약이 아니라 커밋될 파일 본문이 그대로 실려야 한다.
    expect(result.detailFile).toEqual({
      content: '---\ntitle: "안전한 글"\n---\n\n본문\n',
      filename: '2026-08-18-safe-post.md',
      title: '안전한 글',
    });
  });

  it('카드를 첫 줄만 읽어도 판단되게 접고, 안전 정보는 남기며, 확인 줄은 전문이 실제로 있는 곳으로 바꾼다', async () => {
    // publish-notion-draft.usecase.ts buildPreviewText 가 만드는 실제 줄 구성.
    const usecasePreviewText = [
      '*GitHub 블로그 발행 미리보기*',
      '제목: 안전한 글',
      '(초안 제목: ○○사 사례)',
      '경로: `src/content/posts/2026-08-18-safe-post.md`',
      '요약: 요약문',
      'Notion: https://notion.so/page',
      '⚠️ 윤문 단계 건너뜀',
      '',
      BLOG_PREVIEW_CONFIRM_LINE,
    ].join('\n');
    const { task } = buildTask({
      candidate: {
        ...READY_CANDIDATE,
        previewText: usecasePreviewText,
      } as BlogPublishCandidate,
    });

    const result = await task.run(CONTEXT);

    expect(result.preview?.previewText).toBe(
      [
        '🌐 *GitHub 공개 발행* · 「안전한 글」 · 공개 저장소 `src/content/posts/2026-08-18-safe-post.md` 에 그대로 올라갑니다',
        '(초안 제목: ○○사 사례)',
        '⚠️ 윤문 단계 건너뜀',
        EVENING_BLOG_CONFIRM_LINE,
      ].join('\n'),
    );
    // 화면 문구만 바뀐다 — 승인 시 커밋되는 내용(payload)은 후보 그대로다.
    expect(result.preview?.payload).toBe(
      READY_CANDIDATE.status === 'ready' ? READY_CANDIDATE.payload : undefined,
    );
    expect(result.preview?.requiresDetailDelivery).toBe(true);
    expect(result.preview?.slackText).toBe(
      '🌐 *승인하면 「안전한 글」 글이 공개 블로그에 그대로 올라가요*\n첫 문단: 본문\n전문은 저녁 메시지 스레드의 첨부 파일에서 확인해 주세요.',
    );
  });

  it('GitHub 승인 카드의 외부 제목과 첫 문단에서 Slack 제어문자를 이스케이프한다', async () => {
    const { task } = buildTask({
      candidate: {
        ...READY_CANDIDATE,
        title: '<!here> 글',
        content: '<!here> 본문',
      } as BlogPublishCandidate,
    });

    const result = await task.run(CONTEXT);

    expect(result.preview?.slackText).toContain('「&lt;!here&gt; 글」');
    expect(result.preview?.slackText).toContain('첫 문단: &lt;!here&gt; 본문');
  });

  it('기본 ON에서 준비된 후보를 orchestrator용 단수 preview로 반환한다', async () => {
    const { task } = buildTask({});

    const result = await task.run(CONTEXT);

    expect(result).toMatchObject({
      skip: false,
      summaryText:
        "Notion 블로그 초안 '안전한 글'의 GitHub 발행 승인을 기다립니다.",
      preview: {
        kind: PREVIEW_KIND.BLOG_GITHUB_PUBLISH,
        payload:
          READY_CANDIDATE.status === 'ready'
            ? READY_CANDIDATE.payload
            : undefined,
        previewText: [
          '🌐 *GitHub 공개 발행* · 「안전한 글」 · 공개 저장소 `src/content/posts/2026-08-18-safe-post.md` 에 그대로 올라갑니다',
          'GitHub 블로그 발행 미리보기',
          EVENING_BLOG_CONFIRM_LINE,
        ].join('\n'),
      },
    });
  });
});

// 저녁 발행은 이 task 로만 돈다 — usecase 의 `execute` 는 수동 `/blog-publish` 전용이다.
// 계측을 usecase 쪽에만 넣으면 매일 도는 회차가 통째로 빠진다.
describe('BlogGithubPublishAutopilotTask: 단계 경계 계측', () => {
  it('단계별 구조 수치를 원장 output 에 남긴다', async () => {
    const stages: BlogStageStructure[] = [
      {
        stage: '원문',
        chars: 11_742,
        headings: 18,
        quotes: 7,
        links: 9,
        codeBlocks: 4,
      },
      {
        stage: '익명화',
        chars: 11_623,
        headings: 18,
        quotes: 7,
        links: 9,
        codeBlocks: 4,
      },
      {
        stage: '편집',
        chars: 7_098,
        headings: 9,
        quotes: 0,
        links: 7,
        codeBlocks: 4,
      },
      {
        stage: '최종',
        chars: 7_050,
        headings: 9,
        quotes: 0,
        links: 7,
        codeBlocks: 4,
      },
    ];
    const { task, runOutputs } = buildTask({ stages });

    await task.run(CONTEXT);

    expect(runOutputs[0]).toEqual({ ...READY_CANDIDATE, stages });
  });

  // 빈 배열을 키로 남기면 '재지 않았다' 와 '0 이었다' 가 같은 값이 되어, 원장을 훑는 쪽이
  // 계측 누락을 손실로 읽는다.
  it('잰 단계가 없으면 stages 키를 만들지 않는다', async () => {
    const { task, runOutputs } = buildTask({
      candidate: { status: 'empty', message: '발행할 초안이 없습니다.' },
    });

    await task.run(CONTEXT);

    expect(runOutputs[0]).toEqual({
      status: 'empty',
      message: '발행할 초안이 없습니다.',
    });
  });
});

// 이 경로가 pageId 를 안 남기면, 실패·차단 회차가 어느 글 때문이었는지 원장에 없다 —
// 큐가 막혀도 무엇이 막고 있는지 조회할 수 없고, 후순위 로직도 판정 근거를 잃는다.
describe('BlogGithubPublishAutopilotTask: 선택한 초안 기록', () => {
  it('고른 초안의 pageId 를 원장 스냅샷에 남긴다', async () => {
    const { task, publishNotionDraft, updateInputSnapshot } = buildTask({});

    await task.run(CONTEXT);

    const [, onSelected] = (
      publishNotionDraft.buildPublishCandidate as jest.Mock
    ).mock.calls[0];
    await onSelected({ slackUserId: 'U1', pageId: 'page-1' });

    expect(updateInputSnapshot).toHaveBeenCalledWith({
      // cron 자신의 스냅샷이 살아 있어야 한다 — 콜백은 통째로 교체하므로 넘긴 값만 쓰면
      // taskId 와 firedAtKst 가 지워진다.
      taskId: 'blog-github-publish',
      slackUserId: 'U1',
      firedAtKst: CONTEXT.firedAtKst,
      pageId: 'page-1',
    });
  });
});
