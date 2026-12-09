import { App } from '@slack/bolt';

import { stubOf } from '../../common/testing/stub.helper';
import { ReactionSignalRepositoryPort } from '../../preference-profile/domain/port/reaction-signal.repository.port';
import {
  pickPromptText,
  PreferenceReactionHandler,
} from './preference-reaction.handler';

type ReactionAddedEvent = {
  reaction: string;
  user?: string;
  item: { type: string; channel: string; ts: string };
};

// context 는 Bolt 가 모든 이벤트에 실어 주는 값이다 — botUserId 로 봇이 스스로 단 반응을
// 걸러내므로 하네스도 실제 호출 형태를 그대로 흉내낸다.
type EventHandler = (args: {
  event: ReactionAddedEvent;
  client: { conversations: { replies: jest.Mock } };
  context: { botUserId: string; botId: string };
}) => Promise<void>;

const buildAppMock = (): {
  app: App;
  getHandler: () => EventHandler;
} => {
  const captured = new Map<string, EventHandler>();
  const app = stubOf<App>({
    event: jest.fn((type: string, handler: EventHandler) => {
      captured.set(type, handler);
    }),
  });
  return {
    app,
    getHandler: () => {
      const handler = captured.get('reaction_added');
      if (!handler) {
        throw new Error('reaction_added handler 미등록');
      }
      return handler;
    },
  };
};

const buildClient = (message: Record<string, unknown> | undefined) => ({
  conversations: {
    replies: jest
      .fn()
      .mockResolvedValue({ messages: message ? [message] : [] }),
  },
});

const botMessage = (text = '오늘 오전 브리핑 보냅니다', ts = '1.1') => ({
  bot_id: 'B_BOT',
  ts,
  text,
});

const humanMessage = (text = '사람이 쓴 메시지') => ({ ts: '1.1', text });

const buildRepository = (): jest.Mocked<ReactionSignalRepositoryPort> => ({
  record: jest.fn().mockResolvedValue(undefined),
  recentReactions: jest.fn(),
});

describe('PreferenceReactionHandler', () => {
  it('reaction_added 이벤트를 등록한다', () => {
    const { app } = buildAppMock();
    new PreferenceReactionHandler(buildRepository()).register(app);
    expect(app.event).toHaveBeenCalledWith(
      'reaction_added',
      expect.any(Function),
    );
  });

  it('대상 이모지(+1/-1/thumbsup/thumbsdown)가 아니면 저장하지 않는다', async () => {
    const { app, getHandler } = buildAppMock();
    const repository = buildRepository();
    new PreferenceReactionHandler(repository).register(app);
    const client = buildClient(botMessage());

    await getHandler()({
      event: {
        reaction: 'eyes',
        user: 'U1',
        item: { type: 'message', channel: 'C1', ts: '1.1' },
      },
      client,
      context: { botUserId: 'BOT', botId: 'B_BOT' },
    });

    expect(client.conversations.replies).not.toHaveBeenCalled();
    expect(repository.record).not.toHaveBeenCalled();
  });

  it('반응 대상이 메시지가 아니면 저장하지 않는다', async () => {
    const { app, getHandler } = buildAppMock();
    const repository = buildRepository();
    new PreferenceReactionHandler(repository).register(app);
    const client = buildClient(botMessage());

    await getHandler()({
      event: {
        reaction: '+1',
        user: 'U1',
        item: { type: 'file', channel: 'C1', ts: '1.1' },
      },
      client,
      context: { botUserId: 'BOT', botId: 'B_BOT' },
    });

    expect(repository.record).not.toHaveBeenCalled();
  });

  it('event.user 가 없으면 저장하지 않는다', async () => {
    const { app, getHandler } = buildAppMock();
    const repository = buildRepository();
    new PreferenceReactionHandler(repository).register(app);
    const client = buildClient(botMessage());

    await getHandler()({
      event: {
        reaction: '+1',
        item: { type: 'message', channel: 'C1', ts: '1.1' },
      },
      client,
      context: { botUserId: 'BOT', botId: 'B_BOT' },
    });

    expect(repository.record).not.toHaveBeenCalled();
  });

  it('사람이 쓴 메시지(bot_id 없음)에 달린 반응은 저장하지 않는다', async () => {
    const { app, getHandler } = buildAppMock();
    const repository = buildRepository();
    new PreferenceReactionHandler(repository).register(app);
    const client = buildClient(humanMessage());

    await getHandler()({
      event: {
        reaction: '+1',
        user: 'U1',
        item: { type: 'message', channel: 'C1', ts: '1.1' },
      },
      client,
      context: { botUserId: 'BOT', botId: 'B_BOT' },
    });

    expect(repository.record).not.toHaveBeenCalled();
  });

  it('메시지 본문이 비어 있으면 저장하지 않는다', async () => {
    const { app, getHandler } = buildAppMock();
    const repository = buildRepository();
    new PreferenceReactionHandler(repository).register(app);
    const client = buildClient({ bot_id: 'B_BOT', ts: '1.1', text: '' });

    await getHandler()({
      event: {
        reaction: '+1',
        user: 'U1',
        item: { type: 'message', channel: 'C1', ts: '1.1' },
      },
      client,
      context: { botUserId: 'BOT', botId: 'B_BOT' },
    });

    expect(repository.record).not.toHaveBeenCalled();
  });

  it('조건을 모두 만족하면 봇 메시지 본문과 함께 저장한다', async () => {
    const { app, getHandler } = buildAppMock();
    const repository = buildRepository();
    new PreferenceReactionHandler(repository).register(app);
    const client = buildClient(
      botMessage('오늘 오전 브리핑 보냅니다', '1700000000.0001'),
    );

    await getHandler()({
      event: {
        reaction: 'thumbsup',
        user: 'U1',
        item: { type: 'message', channel: 'C1', ts: '1700000000.0001' },
      },
      client,
      context: { botUserId: 'BOT', botId: 'B_BOT' },
    });

    expect(repository.record).toHaveBeenCalledWith({
      slackUserId: 'U1',
      channelId: 'C1',
      messageTs: '1700000000.0001',
      emoji: 'thumbsup',
      messageText: '오늘 오전 브리핑 보냅니다',
    });
  });

  describe('스레드 답글에 달린 반응 — 답한 질문을 함께 남긴다', () => {
    const reply = {
      bot_id: 'B_BOT',
      ts: '1700000100.0002',
      thread_ts: '1700000000.0001',
      text: '「관심 없음」 버튼을 누르면 돼요.',
    };
    const reactOn = async (
      client: ReturnType<typeof buildClient>,
      repository: jest.Mocked<ReactionSignalRepositoryPort>,
    ): Promise<void> => {
      const { app, getHandler } = buildAppMock();
      new PreferenceReactionHandler(repository).register(app);
      await getHandler()({
        event: {
          reaction: '-1',
          user: 'U1',
          item: { type: 'message', channel: 'D1', ts: reply.ts },
        },
        client,
        context: { botUserId: 'BOT', botId: 'B_BOT' },
      });
    };

    it('답글 직전의 사람 메시지를 질문으로 저장한다 — 그보다 앞선 발화·봇 메시지는 쓰지 않는다', async () => {
      const repository = buildRepository();
      const client = buildClient(reply);
      client.conversations.replies
        .mockResolvedValueOnce({ messages: [reply] })
        .mockResolvedValueOnce({
          messages: [
            { ts: '1700000000.0001', text: '<@BOT> 공고 피드 알려줘' },
            { bot_id: 'B_BOT', ts: '1700000050.0001', text: '공고 피드는…' },
            {
              ts: '1700000090.0001',
              text: '<@BOT> 필요 없는 공고는 어떻게 빼?',
            },
          ],
        });

      await reactOn(client, repository);

      expect(client.conversations.replies).toHaveBeenLastCalledWith({
        channel: 'D1',
        ts: '1700000000.0001',
        latest: reply.ts,
        inclusive: false,
        limit: 200,
      });
      expect(repository.record).toHaveBeenCalledWith(
        expect.objectContaining({
          messageText: reply.text,
          promptText: '<@BOT> 필요 없는 공고는 어떻게 빼?',
        }),
      );
    });

    it('질문 조회가 실패해도 반응은 질문 없이 저장한다', async () => {
      const repository = buildRepository();
      const client = buildClient(reply);
      client.conversations.replies
        .mockResolvedValueOnce({ messages: [reply] })
        .mockRejectedValueOnce(new Error('ratelimited'));

      await reactOn(client, repository);

      const saved = repository.record.mock.calls[0][0];
      expect(saved.messageText).toBe(reply.text);
      expect(saved).not.toHaveProperty('promptText');
    });
  });

  it('최상위 메시지(cron 발송 등)는 스레드를 다시 조회하지 않고 질문 없이 저장한다', async () => {
    const { app, getHandler } = buildAppMock();
    const repository = buildRepository();
    new PreferenceReactionHandler(repository).register(app);
    const client = buildClient({
      ...botMessage('오늘 오전 브리핑 보냅니다', '1.1'),
      thread_ts: '1.1',
    });

    await getHandler()({
      event: {
        reaction: '-1',
        user: 'U1',
        item: { type: 'message', channel: 'C1', ts: '1.1' },
      },
      client,
      context: { botUserId: 'BOT', botId: 'B_BOT' },
    });

    expect(client.conversations.replies).toHaveBeenCalledTimes(1);
    expect(repository.record.mock.calls[0][0]).not.toHaveProperty('promptText');
  });

  it('저장 실패는 graceful — 이벤트 처리를 끝낸다', async () => {
    const { app, getHandler } = buildAppMock();
    const repository = buildRepository();
    repository.record.mockRejectedValue(new Error('DB 오류'));
    new PreferenceReactionHandler(repository).register(app);
    const client = buildClient(botMessage());

    await expect(
      getHandler()({
        event: {
          reaction: '-1',
          user: 'U1',
          item: { type: 'message', channel: 'C1', ts: '1.1' },
        },
        client,
        context: { botUserId: 'BOT', botId: 'B_BOT' },
      }),
    ).resolves.toBeUndefined();
  });

  // bot_id 유무만 보면 워크스페이스의 다른 봇이 쓴 메시지에 남긴 반응까지 이대리 선호로
  // 저장돼 추론을 오염시킨다.
  it('다른 봇이 쓴 메시지에 달린 반응은 저장하지 않는다', async () => {
    const { app, getHandler } = buildAppMock();
    const repository = buildRepository();
    new PreferenceReactionHandler(repository).register(app);
    const client = buildClient({
      bot_id: 'B_OTHER',
      ts: '1.1',
      text: '다른 봇의 알림',
    });

    await getHandler()({
      event: {
        reaction: '+1',
        user: 'U1',
        item: { type: 'message', channel: 'C1', ts: '1.1' },
      },
      client,
      context: { botUserId: 'BOT', botId: 'B_BOT' },
    });

    expect(repository.record).not.toHaveBeenCalled();
  });

  // 스레드 조회는 반응 대상 외의 메시지도 함께 돌려줄 수 있다. ts 를 맞춰보지 않으면
  // 엉뚱한 본문이 신호로 저장된다.
  it('스레드 조회 결과에서 반응 대상 ts 의 메시지만 쓴다', async () => {
    const { app, getHandler } = buildAppMock();
    const repository = buildRepository();
    new PreferenceReactionHandler(repository).register(app);
    const client = {
      conversations: {
        replies: jest.fn().mockResolvedValue({
          messages: [
            { bot_id: 'B_BOT', ts: '1.0', text: '스레드 부모 — 대상 아님' },
            { bot_id: 'B_BOT', ts: '1.5', text: '반응이 달린 답글' },
          ],
        }),
      },
    };

    await getHandler()({
      event: {
        reaction: '+1',
        user: 'U1',
        item: { type: 'message', channel: 'C1', ts: '1.5' },
      },
      client,
      context: { botUserId: 'BOT', botId: 'B_BOT' },
    });

    expect(repository.record).toHaveBeenCalledWith({
      slackUserId: 'U1',
      channelId: 'C1',
      messageTs: '1.5',
      emoji: '+1',
      messageText: '반응이 달린 답글',
    });
  });

  // 카드에 👍/👎 를 미리 달아 클릭 한 번으로 받는 방식을 쓰면 그 씨앗이 매번 신호가 된다.
  it('봇이 스스로 단 반응은 저장하지 않는다', async () => {
    const { app, getHandler } = buildAppMock();
    const repository = buildRepository();
    new PreferenceReactionHandler(repository).register(app);
    const client = buildClient(botMessage());

    await getHandler()({
      event: {
        reaction: '+1',
        user: 'BOT',
        item: { type: 'message', channel: 'C1', ts: '1.1' },
      },
      client,
      context: { botUserId: 'BOT', botId: 'B_BOT' },
    });

    expect(client.conversations.replies).not.toHaveBeenCalled();
    expect(repository.record).not.toHaveBeenCalled();
  });
});

describe('pickPromptText — 답이 답한 질문 고르기', () => {
  const human = (text: string) => ({ text });
  const bot = (text: string) => ({ bot_id: 'B_BOT', text });

  it('답 바로 앞의 사람 메시지 하나를 고른다 — 그 앞의 주고받기는 보지 않는다', () => {
    expect(pickPromptText([human('Q1'), bot('A1'), human('Q2')])).toBe('Q2');
  });

  it('답 앞의 봇 메시지(접수 안내·미리보기)는 건너뛴다', () => {
    expect(pickPromptText([human('Q1'), bot('접수했어요')])).toBe('Q1');
  });

  it('사람 메시지가 연달아 둘 이상이면 어느 질문의 답인지 몰라 고르지 않는다', () => {
    expect(pickPromptText([human('Q1'), human('Q2')])).toBeUndefined();
    expect(
      pickPromptText([bot('A0'), human('Q1'), human('Q2'), bot('접수')]),
    ).toBeUndefined();
  });

  it('사람 메시지가 없으면 고르지 않는다', () => {
    expect(pickPromptText([bot('공지')])).toBeUndefined();
    expect(pickPromptText([])).toBeUndefined();
  });
});
