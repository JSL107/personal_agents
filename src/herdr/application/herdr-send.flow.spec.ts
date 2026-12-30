import { ConfigService } from '@nestjs/config';

import { stubOf } from '../../common/testing/stub.helper';
import { CreatePreviewUsecase } from '../../preview-gate/application/create-preview.usecase';
import { PreviewAction } from '../../preview-gate/domain/preview-action.type';
import { SlackDeliveryRepositoryPort } from '../../slack/domain/port/slack-delivery.repository.port';
import { formatHerdrAlert } from '../domain/herdr-alert';
import { HerdrState, HerdrTerminal } from '../domain/herdr-terminal.type';
import { HerdrTerminalPort } from '../domain/port/herdr-terminal.port';
import { HerdrSendApplier } from '../infrastructure/herdr-send.applier';
import { PrepareHerdrReplyUsecase } from './prepare-herdr-reply.usecase';

const terminal: HerdrTerminal = {
  address: 't1',
  createdMs: 1,
  isLive: true,
  title: '작업',
  cwd: '/tmp/api',
  app: 'claude-code',
  state: HerdrState.ERROR,
  message: '',
  stateChangedMs: 10,
};

const setup = ({
  current = terminal,
  alertText = formatHerdrAlert(terminal),
}: {
  current?: HerdrTerminal | null;
  alertText?: string | null;
} = {}) => {
  const send = jest.fn().mockResolvedValue(undefined);
  const get = jest.fn().mockResolvedValue(current);
  const create = jest.fn().mockResolvedValue({ id: 'p1' });
  const terminals = stubOf<HerdrTerminalPort>({
    isEnabled: () => true,
    get,
    send,
  });
  const usecase = new PrepareHerdrReplyUsecase(
    terminals,
    stubOf<SlackDeliveryRepositoryPort>({
      findSentTextPreview: jest.fn().mockResolvedValue(alertText),
    }),
    stubOf<CreatePreviewUsecase>({ execute: create }),
    stubOf<ConfigService>({ get: jest.fn().mockReturnValue('U_OWNER') }),
  );
  const applier = new HerdrSendApplier(terminals);
  return { usecase, applier, send, create };
};

const reply = {
  slackUserId: 'U_OWNER',
  channelId: 'D1',
  rootTs: '1.1',
  text: '계속\n진행해줘',
};

const previewOf = (payload: unknown): PreviewAction =>
  stubOf<PreviewAction>({ id: 'p1', payload });

describe('Herdr 답장 → 승인 → 전송', () => {
  it('답장은 카드만 만들고, 승인해야 확인한 상태를 조건으로 보낸다', async () => {
    const { usecase, applier, send, create } = setup();
    await expect(usecase.execute(reply)).resolves.toMatchObject({
      previewId: 'p1',
    });
    expect(send).not.toHaveBeenCalled();
    await applier.apply(previewOf(create.mock.calls[0][0].payload));
    expect(send).toHaveBeenCalledWith({
      address: 't1',
      text: '슬랙답장: 계속 진행해줘',
      expectedState: HerdrState.ERROR,
    });
  });

  it.each([
    ['owner 가 아님', { ...reply, slackUserId: 'U_OTHER' }, {}],
    ['Herdr 알림 스레드가 아님', reply, { alertText: null }],
  ])('%s 이면 평소 경로로 넘긴다', async (_name, input, options) => {
    const { usecase, create } = setup(options);
    await expect(usecase.execute(input)).resolves.toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it('Slack 이 바꿔 적은 기호도 되돌려서 거른다', async () => {
    const { usecase, create } = setup();
    const text = '계속 &gt; file';
    const result = await usecase.execute({ ...reply, text });
    expect(result?.previewId).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });

  it('카드 내용이 셸에서 실행될 수 있는 글이면 승인해도 보내지 않는다', async () => {
    const { applier, send } = setup();
    const payload = { address: 't1', createdMs: 1, text: '슬랙답장: a; ls' };
    await expect(applier.apply(previewOf(payload))).rejects.toThrow('기호');
    expect(send).not.toHaveBeenCalled();
  });

  it('승인 대기 중이면 카드도 만들지 않는다', async () => {
    const { usecase, create } = setup({
      current: { ...terminal, state: HerdrState.BLOCKED },
    });
    const result = await usecase.execute(reply);
    expect(result?.previewId).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    ['승인 대기로 바뀜', { ...terminal, state: HerdrState.BLOCKED }],
    ['에이전트가 끝나 셸만 남음', { ...terminal, state: null }],
    ['다른 터미널이 됨', { ...terminal, createdMs: 2 }],
    ['닫힘', null],
  ])('카드를 만든 뒤 %s 이면 보내지 않는다', async (_name, current) => {
    const { applier, send } = setup({ current });
    const payload = { address: 't1', createdMs: 1, text: '슬랙답장: a' };
    await expect(applier.apply(previewOf(payload))).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
});
