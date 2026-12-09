import { App } from '@slack/bolt';

import { stubOf } from '../../common/testing/stub.helper';
import { HumanizeService } from '../../humanize/application/humanize.service';
import { ReplayFailedRunUsecase } from '../../run-replay/application/replay-failed-run.usecase';
import { ReplayInFlightLock } from '../../run-replay/application/replay-in-flight.lock';
import { ReplayReplyRunner } from '../format/replay-reply.runner';
import { RetryRunHandler } from './retry-run.handler';

type RetryCallback = (input: {
  ack: jest.Mock;
  command: { text: string; user_id: string };
  respond: jest.Mock;
}) => Promise<void>;

describe('RetryRunHandler BLOG_PUBLISH', () => {
  it('재실행 preview도 승인 버튼 카드와 발행 전문을 모두 응답한다', async () => {
    const retryRunUsecase = {
      execute: jest.fn().mockResolvedValue({
        id: 42,
        agentType: 'BLOG_PUBLISH',
        inputSnapshot: {
          slackUserId: 'U1',
          titleQuery: '회고',
          pageId: 'notion-page-1',
          publishedAt: '2026-09-07T00:00:00.000Z',
        },
      }),
    };
    const publishNotionDraftUsecase = {
      execute: jest.fn().mockResolvedValue({
        agentRunId: 43,
        modelUsed: 'codex-cli',
        result: {
          status: 'preview',
          previewId: 'preview-retry-1',
          previewText: '재실행 승인 카드',
          title: '회고',
          notionUrl: 'https://notion.so/page',
          path: 'src/content/posts/retry.md',
          content: '재실행 마크다운 전문',
        },
      }),
    };
    const agentRunService = { setParentId: jest.fn() };
    const dependencies: object[] = Array.from({ length: 15 }, () => ({}));
    dependencies[0] = retryRunUsecase;
    dependencies[9] = publishNotionDraftUsecase;
    dependencies[11] = agentRunService;
    dependencies[13] = new ReplayInFlightLock();
    // 같은 초안의 발행 카드가 승인된 적이 없어야 재실행이 열린다.
    dependencies[14] = { execute: jest.fn().mockResolvedValue(0) };
    // 판정·디스패치는 replay 유스케이스로 옮겼다 — 그 생성자에 같은 목을 넣어 Slack 경로 전체를 그대로 검증한다.
    const replayFailedRunUsecase = Reflect.construct(
      ReplayFailedRunUsecase,
      dependencies,
    ) as ReplayFailedRunUsecase;
    const handler = new RetryRunHandler(
      replayFailedRunUsecase,
      new ReplayReplyRunner({} as HumanizeService),
    );
    const callbacks = new Map<string, RetryCallback>();
    const app = stubOf<App>({
      command: jest.fn((name: string, callback: RetryCallback) => {
        callbacks.set(name, callback);
      }),
    });
    handler.register(app);
    const ack = jest.fn();
    const respond = jest.fn();

    await callbacks.get('/retry-run')?.({
      ack,
      command: { text: '42', user_id: 'U1' },
      respond,
    });

    // 지목한 발행 날짜를 재실행이 물려받아야 한다 — 빠지면 같은 초안이 오늘 날짜로 나가고
    // 메우려던 칸은 그대로 빈다.
    expect(publishNotionDraftUsecase.execute).toHaveBeenCalledWith({
      titleQuery: '회고',
      pageId: 'notion-page-1',
      publishedAt: '2026-09-07T00:00:00.000Z',
      slackUserId: 'U1',
      triggerType: 'FAILURE_REPLAY',
    });
    expect(respond).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        replace_original: true,
        blocks: expect.arrayContaining([
          expect.objectContaining({ type: 'actions' }),
        ]),
      }),
    );
    expect(respond).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        replace_original: false,
        text: expect.stringContaining('재실행 마크다운 전문'),
      }),
    );
    expect(agentRunService.setParentId).toHaveBeenCalledWith({
      id: 43,
      parentId: 42,
    });
  });
});
