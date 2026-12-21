import { configStub, stubOf } from '../../common/testing/stub.helper';
import { SlackService } from '../../slack/slack.service';
import { Participant } from '../domain/bot-lounge';
import { AgentReportPort } from '../domain/port/agent-report.port';
import { RecordAgentReportUsecase } from './record-agent-report.usecase';

const setup = () => {
  const record = jest.fn().mockResolvedValue(true);
  const postMessage = jest.fn().mockResolvedValue({ ts: '1.1' });
  const usecase = new RecordAgentReportUsecase(
    stubOf<AgentReportPort>({ record }),
    configStub({ PICKLE_BOT_USER_ID: 'U_PICKLE' }),
    stubOf<SlackService>({ postMessage }),
  );
  return { usecase, record, postMessage };
};

describe('RecordAgentReportUsecase', () => {
  it('피클 보고는 저장하고 채널 본문에 Pickle 페르소나로 옮겨 싣는다', async () => {
    const { usecase, record, postMessage } = setup();

    await usecase.execute({
      participant: Participant.PICKLE,
      text: '메일 정리 중 <!here>',
      channelId: 'C_LOUNGE',
      messageTs: '500.001',
    });

    expect(record).toHaveBeenCalledWith({
      report: expect.objectContaining({
        participant: Participant.PICKLE,
        text: '메일 정리 중 <!here>',
      }),
      messageTs: '500.001',
    });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        target: 'C_LOUNGE',
        text: '[피클 보고] 메일 정리 중',
        persona: {
          username: 'Pickle',
          iconEmoji: ':cucumber:',
          iconUserId: 'U_PICKLE',
        },
      }),
    );
    expect(postMessage.mock.calls[0][0]).not.toHaveProperty('threadTs');
  });

  it('dot 보고는 저장만 하고 다시 게시하지 않는다', async () => {
    const { usecase, record, postMessage } = setup();

    await usecase.execute({
      participant: Participant.DOT,
      text: 'Gmail 요약 완료',
      channelId: 'C_LOUNGE',
      messageTs: '500.001',
    });

    expect(record).toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('피클 보고의 긴 대시와 연속 빈 줄을 정리해 재게시한다', async () => {
    const { usecase, record, postMessage } = setup();

    await usecase.execute({
      participant: Participant.PICKLE,
      text: '결과—초안\n\n\n\n- 승인 -- 필요',
      channelId: 'C_LOUNGE',
      messageTs: '500.002',
    });

    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        report: expect.objectContaining({
          text: '결과—초안\n\n\n\n- 승인 -- 필요',
        }),
      }),
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        text: '[피클 보고] 결과, 초안\n\n- 승인, 필요',
      }),
    );
  });

  it('피클 보고 재게시가 실패해도 예외를 던지지 않는다', async () => {
    const { usecase, postMessage } = setup();
    postMessage.mockRejectedValue(new Error('slack down'));

    await expect(
      usecase.execute({
        participant: Participant.PICKLE,
        text: '보고',
        channelId: 'C_LOUNGE',
        messageTs: '500.001',
      }),
    ).resolves.toBeUndefined();
  });

  it('이미 기록한 메시지의 보고는 다시 게시하지 않는다', async () => {
    const { usecase, record, postMessage } = setup();
    record.mockResolvedValue(false);

    await usecase.execute({
      participant: Participant.PICKLE,
      text: '중복 보고',
      channelId: 'C_LOUNGE',
      messageTs: '500.001',
    });

    expect(postMessage).not.toHaveBeenCalled();
  });
});
