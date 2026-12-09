import { Logger } from '@nestjs/common';
import { WebClient } from '@slack/web-api';

import { stubOf } from '../../../common/testing/stub.helper';
import { SlackWebNotifier } from './slack-web.notifier';

// SlackWebNotifier 는 비동기 BLOG 완료 후 같은 스레드에 답장한다.
// 백그라운드 안정성 — 토큰 미설정(client=null)/전송 실패는 모두 swallow(throw 안 함).
describe('SlackWebNotifier', () => {
  it('chat.postMessage 를 channel/thread_ts/text 로 호출한다', async () => {
    const postMessage = jest.fn().mockResolvedValue({ ok: true });
    const notifier = new SlackWebNotifier(
      stubOf<WebClient>({
        chat: { postMessage },
      }),
    );

    await notifier.notify({ channel: 'C1', threadTs: 'T1', text: '완료' });

    expect(postMessage).toHaveBeenCalledWith({
      channel: 'C1',
      thread_ts: 'T1',
      text: '완료',
      metadata: {
        event_type: 'idaeri_reply',
        event_payload: { agentType: 'BLOG' },
      },
    });
  });

  it('threadTs 가 없으면 thread_ts 없이 호출한다(채널 최상위 메시지)', async () => {
    const postMessage = jest.fn().mockResolvedValue({ ok: true });
    const notifier = new SlackWebNotifier(
      stubOf<WebClient>({
        chat: { postMessage },
      }),
    );

    await notifier.notify({ channel: 'C1', text: '완료' });

    expect(postMessage).toHaveBeenCalledWith({
      channel: 'C1',
      text: '완료',
      metadata: {
        event_type: 'idaeri_reply',
        event_payload: { agentType: 'BLOG' },
      },
    });
  });

  it('게시하면 true 를 돌려준다', async () => {
    const notifier = new SlackWebNotifier(
      stubOf<WebClient>({
        chat: { postMessage: jest.fn().mockResolvedValue({ ok: true }) },
      }),
    );

    await expect(notifier.notify({ channel: 'C1', text: 'x' })).resolves.toBe(
      true,
    );
  });

  it('postMessage 실패는 swallow 하고 false 를 돌려준다', async () => {
    const postMessage = jest.fn().mockRejectedValue(new Error('boom'));
    const notifier = new SlackWebNotifier(
      stubOf<WebClient>({
        chat: { postMessage },
      }),
    );

    await expect(notifier.notify({ channel: 'C1', text: 'x' })).resolves.toBe(
      false,
    );
  });

  // 삼키는 경로라 로그가 유일한 단서 — 힌트가 그 로그에 실리는지 확인한다.
  it('봇 미초대로 답장이 막히면 경고 로그에 초대 방법이 실린다', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const postMessage = jest.fn().mockRejectedValue(
      Object.assign(new Error('An API error occurred: not_in_channel'), {
        code: 'slack_webapi_platform_error',
        data: { ok: false, error: 'not_in_channel' },
      }),
    );
    const notifier = new SlackWebNotifier(
      stubOf<WebClient>({
        chat: { postMessage },
      }),
    );

    await notifier.notify({ channel: 'C1', text: 'x' });

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('/invite @이대리'),
    );
    warn.mockRestore();
  });

  it('client 가 null 이면 noop 하고 false 를 돌려준다', async () => {
    const notifier = new SlackWebNotifier(null);

    await expect(notifier.notify({ channel: 'C1', text: 'x' })).resolves.toBe(
      false,
    );
  });
});
