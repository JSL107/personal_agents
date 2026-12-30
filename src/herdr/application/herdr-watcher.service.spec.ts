import { ConfigService } from '@nestjs/config';

import { stubOf } from '../../common/testing/stub.helper';
import { SlackNotifierPort } from '../../slack/domain/port/slack-notifier.port';
import {
  HerdrState,
  HerdrStatusEvent,
  HerdrTerminal,
} from '../domain/herdr-terminal.type';
import {
  HerdrFollowInput,
  HerdrTerminalPort,
} from '../domain/port/herdr-terminal.port';
import {
  ALERT_DELAY_MS,
  ALERT_MAX_ATTEMPTS,
  HerdrWatcherService,
  RECONNECT_DELAY_MS,
} from './herdr-watcher.service';

const blocked: HerdrStatusEvent = {
  address: 't1',
  app: 'claude-code',
  state: HerdrState.BLOCKED,
  stateChangedMs: 10,
};

const terminal: HerdrTerminal = {
  address: 't1',
  createdMs: 1,
  isLive: true,
  title: '작업',
  cwd: '/tmp/api',
  app: 'claude-code',
  state: HerdrState.BLOCKED,
  message: '',
  stateChangedMs: 10,
};

const setup = ({ enabled = true }: { enabled?: boolean } = {}) => {
  const follows: HerdrFollowInput[] = [];
  const stop = jest.fn();
  const get = jest.fn().mockResolvedValue(terminal);
  const postMessage = jest.fn().mockResolvedValue({ ts: '1' });
  const service = new HerdrWatcherService(
    stubOf<HerdrTerminalPort>({
      isEnabled: () => enabled,
      get,
      follow: (input: HerdrFollowInput) => {
        follows.push(input);
        return stop;
      },
    }),
    stubOf<SlackNotifierPort>({ postMessage }),
    stubOf<ConfigService>({ get: jest.fn().mockReturnValue('U_OWNER') }),
  );
  service.onApplicationBootstrap();
  return { service, follows, stop, get, postMessage };
};

describe('HerdrWatcherService', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('1분 뒤에도 멈춰 있으면 owner 에게 한 번만 알린다', async () => {
    const { follows, postMessage } = setup();
    follows[0].onStatus(blocked);
    await jest.advanceTimersByTimeAsync(ALERT_DELAY_MS / 2);
    follows[0].onStatus(blocked);
    expect(postMessage).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(ALERT_DELAY_MS);
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'herdr-alert', target: 'U_OWNER' }),
    );
  });

  it('1분 안에 풀리면 알리지 않는다', async () => {
    const { follows, postMessage } = setup();
    follows[0].onStatus(blocked);
    follows[0].onStatus({
      ...blocked,
      state: HerdrState.WORKING,
      stateChangedMs: 20,
    });
    await jest.advanceTimersByTimeAsync(ALERT_DELAY_MS);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('이벤트를 놓쳤어도 다시 조회한 상태가 다르면 알리지 않는다', async () => {
    const { follows, get, postMessage } = setup();
    get.mockResolvedValue({ ...terminal, stateChangedMs: 99 });
    follows[0].onStatus(blocked);
    await jest.advanceTimersByTimeAsync(ALERT_DELAY_MS);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it.each(['조회', '발송'])(
    '%s이 한 번 실패해도 다시 시도해 한 번 알린다',
    async (step) => {
      const { follows, get, postMessage } = setup();
      const failing = step === '조회' ? get : postMessage;
      failing.mockRejectedValueOnce(new Error('일시 장애'));
      follows[0].onStatus(blocked);
      await jest.advanceTimersByTimeAsync(ALERT_DELAY_MS * 5);
      const delivered = postMessage.mock.results.length;
      expect(delivered).toBe(step === '조회' ? 1 : 2);
    },
  );

  it('계속 실패하면 정한 횟수에서 멈춘다', async () => {
    const { follows, postMessage } = setup();
    postMessage.mockRejectedValue(new Error('Slack 장애'));
    follows[0].onStatus(blocked);
    await jest.advanceTimersByTimeAsync(ALERT_DELAY_MS * 10);
    expect(postMessage).toHaveBeenCalledTimes(ALERT_MAX_ATTEMPTS);
  });

  it('실패 뒤 상태가 풀리면 재시도하지 않는다', async () => {
    const { follows, postMessage } = setup();
    postMessage.mockRejectedValue(new Error('Slack 장애'));
    follows[0].onStatus(blocked);
    await jest.advanceTimersByTimeAsync(ALERT_DELAY_MS);
    follows[0].onStatus({
      ...blocked,
      state: HerdrState.WORKING,
      stateChangedMs: 20,
    });
    await jest.advanceTimersByTimeAsync(ALERT_DELAY_MS * 5);
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it('이대리 자신의 승인 대기는 알리지 않는다', async () => {
    const { follows, postMessage } = setup();
    follows[0].onStatus({ ...blocked, app: 'idaeri' });
    await jest.advanceTimersByTimeAsync(ALERT_DELAY_MS);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('구독이 끊기면 다시 잇고, 종료하면 구독과 대기 중 알림을 버린다', async () => {
    const { service, follows, stop, postMessage } = setup();
    follows[0].onClose('종료 코드 1');
    await jest.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);
    expect(follows).toHaveLength(2);
    follows[1].onStatus(blocked);
    service.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(ALERT_DELAY_MS);
    expect(stop).toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('설정이 없으면 구독하지 않는다', () => {
    expect(setup({ enabled: false }).follows).toHaveLength(0);
  });
});
