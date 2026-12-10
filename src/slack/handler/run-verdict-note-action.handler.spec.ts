import { App } from '@slack/bolt';

import { AgentRunVerdictRepositoryPort } from '../../agent-run/domain/port/agent-run-verdict.repository.port';
import { stubOf } from '../../common/testing/stub.helper';
import { RunVerdictNoteActionHandler } from './run-verdict-note-action.handler';

type ActionHandler = (args: {
  ack: jest.Mock;
  body: unknown;
  respond: jest.Mock;
}) => Promise<void>;

const setup = (recorded: number | Error = 1) => {
  let captured: ActionHandler | undefined;
  const app = stubOf<App>({
    action: jest.fn((_constraint: unknown, handler: ActionHandler) => {
      captured = handler;
    }),
  });
  const recordNote =
    recorded instanceof Error
      ? jest.fn().mockRejectedValue(recorded)
      : jest.fn().mockResolvedValue(recorded);
  const repository = stubOf<AgentRunVerdictRepositoryPort>({ recordNote });
  new RunVerdictNoteActionHandler(repository).register(app);
  const respond = jest.fn().mockResolvedValue(undefined);
  const invoke = (blockId: string, value: string | null, userId = 'U1') => {
    if (!captured) {
      throw new Error('action handler 미등록');
    }
    return captured({
      ack: jest.fn().mockResolvedValue(undefined),
      body: { user: { id: userId }, actions: [{ block_id: blockId, value }] },
      respond,
    });
  };
  return { recordNote, respond, invoke };
};

describe('RunVerdictNoteActionHandler', () => {
  it('입력한 이유를 다듬어 그 실행의 부정 판정에 붙이고 누른 사람에게만 알린다', async () => {
    const { recordNote, respond, invoke } = setup(2);

    await invoke('run-verdict-note:6300', '  이미 머지한 PR 을\n올렸다 ');

    expect(recordNote).toHaveBeenCalledWith({
      agentRunId: 6300,
      slackUserId: 'U1',
      note: '이미 머지한 PR 을 올렸다',
    });
    expect(respond.mock.calls[0][0]).toEqual(
      expect.objectContaining({ response_type: 'ephemeral' }),
    );
    expect(respond.mock.calls[0][0].text).toContain('저장했어요');
  });

  it('부정 판정이 없으면 버튼을 먼저 누르라고 알린다', async () => {
    const { respond, invoke } = setup(0);

    await invoke('run-verdict-note:6300', '틀렸다');

    expect(respond.mock.calls[0][0].text).toContain('버튼을 먼저 누른 뒤');
  });

  it('칸을 비우고 Enter 를 누르면 적어 둔 이유를 지운다', async () => {
    const { recordNote, respond, invoke } = setup(1);

    await invoke('run-verdict-note:6300', null);

    expect(recordNote.mock.calls[0][0].note).toBe('');
    expect(respond.mock.calls[0][0].text).toContain('지웠어요');
  });

  it('형식이 다른 block_id 는 저장하지 않는다', async () => {
    const { recordNote, respond, invoke } = setup();

    await invoke('career-context:p1:0', '맥락');
    await invoke('run-verdict-note:abc', '이유');
    await invoke('run-verdict-note:0', '이유');

    expect(recordNote).not.toHaveBeenCalled();
    expect(respond).not.toHaveBeenCalled();
  });

  it('저장이 실패하면 그 자리에서 알린다', async () => {
    const { respond, invoke } = setup(new Error('DB 끊김'));

    await invoke('run-verdict-note:6300', '이유');

    expect(respond.mock.calls[0][0].text).toContain('이유 저장 실패');
  });
});
