import { App } from '@slack/bolt';
import { WebClient } from '@slack/web-api';

import { configStub, stubOf } from '../../common/testing/stub.helper';
import { DuetRelayHandler } from './duet-relay.handler';

type TestEvent = {
  channel: string;
  text?: string;
  user?: string;
  bot_id?: string;
  ts?: string;
  thread_ts?: string;
  subtype?: string;
  channel_type?: string;
};

type EventCallback = (input: { event: TestEvent }) => Promise<void>;

const OWNER = 'U_OWNER';

const buildFixture = ({
  withClient = true,
  withOwnerClient = true,
  owner = OWNER,
}: {
  withClient?: boolean;
  withOwnerClient?: boolean;
  owner?: string;
} = {}) => {
  let callback: EventCallback | undefined;
  const postMessage = jest.fn().mockResolvedValue({ ok: true });
  const client = withClient
    ? stubOf<WebClient>({ chat: { postMessage } } as unknown as WebClient)
    : null;
  const deleteMessage = jest.fn().mockResolvedValue({ ok: true });
  const ownerClient = withOwnerClient
    ? stubOf<WebClient>({
        chat: { delete: deleteMessage },
      } as unknown as WebClient)
    : null;
  const app = stubOf<App>({
    event: jest.fn((_name: string, registered: EventCallback) => {
      callback = registered;
    }),
  });
  new DuetRelayHandler(
    configStub({ AUTOPILOT_OWNER_SLACK_USER_ID: owner }),
    client,
    ownerClient,
  ).register(app);
  const invoke = async (overrides: Partial<TestEvent>): Promise<void> => {
    await callback?.({
      event: {
        channel: 'C_LOUNGE',
        text: '[듀엣] 오늘은 12월 21일 월요일이에요.',
        user: OWNER,
        bot_id: 'B_CLAUDE',
        ts: '200.000',
        thread_ts: '100.000',
        ...overrides,
      },
    });
  };
  return { invoke, postMessage, deleteMessage };
};

describe('DuetRelayHandler', () => {
  it('owner 계정의 "[듀엣]" 스레드 답을 Duet 계정으로 같은 스레드에 다시 올린다', async () => {
    const { invoke, postMessage } = buildFixture();
    await invoke({});
    expect(postMessage).toHaveBeenCalledWith({
      channel: 'C_LOUNGE',
      thread_ts: '100.000',
      text: '오늘은 12월 21일 월요일이에요.',
    });
  });

  it('재게시 본문의 멘션은 알림이 가지 않는 글자로 바꾼다', async () => {
    const { invoke, postMessage } = buildFixture();
    await invoke({ text: '[듀엣] <!channel> <@U0IDAERI> 확인했어요' });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: ' @사용자 확인했어요' }),
    );
  });

  it.each([
    ['다른 사람이 쓴 글', { user: 'U_OTHER' }],
    ['스레드 밖 글', { thread_ts: undefined }],
    ['표식 없는 글', { text: '오늘은 월요일이에요.' }],
    ['수정 이벤트', { subtype: 'message_changed' }],
    ['Duet 앱 자신의 재게시', { user: 'U_DUET', bot_id: 'B_DUET' }],
    ['DM 스레드 답글', { channel_type: 'im' }],
  ])('%s 은 다시 올리지 않는다', async (_label, overrides) => {
    const { invoke, postMessage, deleteMessage } = buildFixture();
    await invoke(overrides);
    expect(postMessage).not.toHaveBeenCalled();
    expect(deleteMessage).not.toHaveBeenCalled();
  });

  it('재게시가 성공하면 owner 계정의 원본 글을 지운다', async () => {
    const { invoke, deleteMessage } = buildFixture();
    await invoke({});
    expect(deleteMessage).toHaveBeenCalledWith({
      channel: 'C_LOUNGE',
      ts: '200.000',
    });
  });

  it('재게시가 실패하면 원본 글을 지우지 않는다', async () => {
    const { invoke, postMessage, deleteMessage } = buildFixture();
    postMessage.mockRejectedValueOnce(new Error('not_in_channel'));
    await invoke({});
    expect(deleteMessage).not.toHaveBeenCalled();
  });

  it('owner 토큰이 없으면 재게시만 하고 원본은 남긴다', async () => {
    const { invoke, postMessage, deleteMessage } = buildFixture({
      withOwnerClient: false,
    });
    await invoke({});
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(deleteMessage).not.toHaveBeenCalled();
  });

  it('원본 삭제가 실패해도 예외를 던지지 않는다', async () => {
    const { invoke, deleteMessage } = buildFixture();
    deleteMessage.mockRejectedValueOnce(new Error('cant_delete_message'));
    await expect(invoke({})).resolves.toBeUndefined();
  });

  it('같은 메시지 이벤트가 다시 오거나 동시에 두 번 와도 한 번만 올린다', async () => {
    const { invoke, postMessage } = buildFixture();
    await Promise.all([invoke({}), invoke({})]);
    await invoke({});
    expect(postMessage).toHaveBeenCalledTimes(1);
    await invoke({ ts: '201.000' });
    expect(postMessage).toHaveBeenCalledTimes(2);
  });

  it('Duet 토큰이나 owner 설정이 없으면 아무것도 하지 않는다', async () => {
    const noClient = buildFixture({ withClient: false });
    await noClient.invoke({});
    const noOwner = buildFixture({ owner: '' });
    await noOwner.invoke({});
    expect(noOwner.postMessage).not.toHaveBeenCalled();
  });

  it('재게시가 실패해도 예외를 던지지 않는다', async () => {
    const { invoke, postMessage } = buildFixture();
    postMessage.mockRejectedValueOnce(new Error('not_in_channel'));
    await expect(invoke({})).resolves.toBeUndefined();
    expect(postMessage).toHaveBeenCalledTimes(1);
  });
});
