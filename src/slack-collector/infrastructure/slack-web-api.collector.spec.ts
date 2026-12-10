import { Logger } from '@nestjs/common';
import { WebClient } from '@slack/web-api';

import { stubOf } from '../../common/testing/stub.helper';
import { SlackCollectorException } from '../domain/slack-collector.exception';
import { SlackCollectorErrorCode } from '../domain/slack-collector-error-code.enum';
import { SlackWebApiCollector } from './slack-web-api.collector';

describe('SlackWebApiCollector', () => {
  const buildClient = ({
    conversations,
    historyByChannel,
  }: {
    conversations: Array<Record<string, unknown>>;
    historyByChannel: Record<string, Array<Record<string, unknown>>>;
  }): WebClient =>
    stubOf<WebClient>({
      users: {
        conversations: jest.fn().mockResolvedValue({ channels: conversations }),
      },
      conversations: {
        history: jest
          .fn()
          .mockImplementation(({ channel }) =>
            Promise.resolve({ messages: historyByChannel[channel] ?? [] }),
          ),
      },
    });

  it('client 가 null 이면 TOKEN_NOT_CONFIGURED 예외', async () => {
    const collector = new SlackWebApiCollector(null);

    await expect(
      collector.listMyMentions({ slackUserId: 'U123' }),
    ).rejects.toMatchObject({
      slackCollectorErrorCode: SlackCollectorErrorCode.TOKEN_NOT_CONFIGURED,
    });
  });

  it('각 채널 history 에서 <@USER_ID> 포함 메시지만 모아 반환', async () => {
    const client = buildClient({
      conversations: [
        { id: 'C1', name: 'general', is_private: false },
        { id: 'D1', is_im: true },
      ],
      historyByChannel: {
        C1: [
          {
            text: '안녕 <@U123> 이거 처리 부탁',
            user: 'U999',
            ts: '1700000000.001',
          },
          { text: '관련없는 메시지', user: 'U888', ts: '1700000001.000' },
          {
            text: '<@U123> *장중 손절*',
            user: 'UBOT',
            bot_id: 'B1',
            ts: '1700000003.000',
          },
          // 예전 통합(bot_id 없이 subtype 만 있는 메시지)도 봇으로 본다.
          {
            text: '<@U123> 배포 완료',
            subtype: 'bot_message',
            ts: '1700000004.000',
          },
        ],
        D1: [{ text: '<@U123> DM 임', user: 'U222', ts: '1700000002.000' }],
      },
    });
    const collector = new SlackWebApiCollector(client);

    const mentions = await collector.listMyMentions({ slackUserId: 'U123' });

    expect(mentions).toHaveLength(4);
    expect(mentions[0]).toMatchObject({
      channelId: 'C1',
      channelName: 'general',
      channelType: 'public_channel',
      authorUserId: 'U999',
      text: expect.stringContaining('<@U123>'),
      fromBot: false,
    });
    // 봇이 보낸 메시지도 수집은 하되 표시한다 — 거를지는 소비자가 정한다.
    expect(mentions[1]).toMatchObject({ authorUserId: 'UBOT', fromBot: true });
    expect(mentions[2]).toMatchObject({
      authorUserId: undefined,
      fromBot: true,
    });
    expect(mentions[3]).toMatchObject({
      channelId: 'D1',
      channelType: 'im',
    });
  });

  // 삼키는 경로라 로그가 유일한 단서 — 힌트가 그 로그에 실리는지 확인한다.
  it('봇 미초대로 한 채널을 못 읽으면 경고 로그에 초대 방법이 실린다', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const client = stubOf<WebClient>({
      users: {
        conversations: jest
          .fn()
          .mockResolvedValue({ channels: [{ id: 'C1', is_private: true }] }),
      },
      conversations: {
        history: jest.fn().mockRejectedValue(
          Object.assign(new Error('An API error occurred: not_in_channel'), {
            code: 'slack_webapi_platform_error',
            data: { ok: false, error: 'not_in_channel' },
          }),
        ),
      },
    });

    await new SlackWebApiCollector(client).listMyMentions({ slackUserId: 'U' });

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('/invite @이대리'),
    );
    warn.mockRestore();
  });

  it('한 채널의 history 가 throw 해도 다른 채널은 계속 수집', async () => {
    const conversations = jest.fn().mockResolvedValue({
      channels: [
        { id: 'C1', is_private: false },
        { id: 'C2', is_private: true, name: 'secret' },
      ],
    });
    const history = jest.fn().mockImplementation(({ channel }) => {
      if (channel === 'C1') {
        return Promise.reject(
          Object.assign(new Error('An API error occurred: not_in_channel'), {
            code: 'slack_webapi_platform_error',
            data: { ok: false, error: 'not_in_channel' },
          }),
        );
      }
      return Promise.resolve({
        messages: [{ text: '<@U> here', user: 'U2', ts: '1.0' }],
      });
    });
    const client = stubOf<WebClient>({
      users: { conversations },
      conversations: { history },
    });
    const collector = new SlackWebApiCollector(client);

    const mentions = await collector.listMyMentions({ slackUserId: 'U' });

    expect(mentions).toHaveLength(1);
    expect(mentions[0]).toMatchObject({
      channelId: 'C2',
      channelType: 'private_channel',
    });
  });

  it('strict 채널 조회에서는 history 실패를 전파해 수집 커서를 유지할 수 있게 한다', async () => {
    const client = stubOf<WebClient>({
      users: {
        conversations: jest
          .fn()
          .mockResolvedValue({ channels: [{ id: 'C1' }] }),
      },
      conversations: {
        history: jest.fn().mockRejectedValue(new Error('rate limit')),
      },
    });
    const collector = new SlackWebApiCollector(client);
    await expect(
      collector.listMyMentions({ slackUserId: 'U', failOnChannelError: true }),
    ).rejects.toBeInstanceOf(SlackCollectorException);
  });

  it('users.conversations 호출 실패 시 REQUEST_FAILED 예외로 감싼다', async () => {
    const client = stubOf<WebClient>({
      users: {
        conversations: jest.fn().mockRejectedValue(new Error('rate limit')),
      },
      conversations: { history: jest.fn() },
    });
    const collector = new SlackWebApiCollector(client);

    await expect(
      collector.listMyMentions({ slackUserId: 'U' }),
    ).rejects.toBeInstanceOf(SlackCollectorException);
  });

  it('sinceHours 가 oldest 타임스탬프로 변환되어 history 호출에 전달', async () => {
    const conversations = jest
      .fn()
      .mockResolvedValue({ channels: [{ id: 'C1' }] });
    const history = jest.fn().mockResolvedValue({ messages: [] });
    const client = stubOf<WebClient>({
      users: { conversations },
      conversations: { history },
    });
    const collector = new SlackWebApiCollector(client);

    const before = Math.floor(Date.now() / 1000);
    await collector.listMyMentions({ slackUserId: 'U', sinceHours: 1 });
    const after = Math.floor(Date.now() / 1000);

    const oldestArg = Number(history.mock.calls[0][0].oldest);
    expect(oldestArg).toBeGreaterThanOrEqual(before - 3601);
    expect(oldestArg).toBeLessThanOrEqual(after - 3599);
  });

  it('후보 원문 permalink를 가져오고 실패하면 undefined를 돌린다', async () => {
    const getPermalink = jest
      .fn()
      .mockResolvedValue({ permalink: 'https://slack.com/archives/C1/p1' });
    const client = stubOf<WebClient>({ chat: { getPermalink } });
    const collector = new SlackWebApiCollector(client);
    expect(await collector.getPermalink('C1', '1.0')).toBe(
      'https://slack.com/archives/C1/p1',
    );
    expect(getPermalink).toHaveBeenCalledWith({
      channel: 'C1',
      message_ts: '1.0',
    });
    getPermalink.mockRejectedValue(new Error('unavailable'));
    expect(await collector.getPermalink('C1', '1.0')).toBeUndefined();
  });
});
