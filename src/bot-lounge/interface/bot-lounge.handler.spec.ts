import { App } from '@slack/bolt';

import { configStub, stubOf } from '../../common/testing/stub.helper';
import { DebateCoordinator } from '../application/debate-coordinator.service';
import { PlanCollabUsecase } from '../application/plan-collab.usecase';
import { RecordAgentReportUsecase } from '../application/record-agent-report.usecase';
import { DebateMode, Participant } from '../domain/bot-lounge';
import { BotLoungeHandler } from './bot-lounge.handler';

type TestEvent = {
  channel: string;
  text: string;
  user?: string;
  bot_id?: string;
  ts?: string;
  thread_ts?: string;
  subtype?: string;
};

type EventCallback = (input: { event: TestEvent }) => Promise<void>;

const buildFixture = (enabled = true) => {
  const callbacks = new Map<string, EventCallback>();
  const start = jest.fn().mockResolvedValue(undefined);
  const planSteps = [
    { participant: Participant.PICKLE, task: '관련 메일을 정리해줘' },
    { participant: Participant.DOT, task: '자료로 초안을 써줘' },
  ];
  const executePlan = jest.fn().mockResolvedValue(planSteps);
  const receive = jest.fn().mockResolvedValue(undefined);
  const stop = jest.fn().mockResolvedValue(undefined);
  const coordinator = stubOf<DebateCoordinator>({ start, receive, stop });
  const config = configStub({
    BOT_LOUNGE_CHANNEL_ID: enabled ? 'C_LOUNGE' : undefined,
    BOT_LOUNGE_PICKLE_ANSWER_THREAD_TS: '100.000',
    BOT_LOUNGE_PICKLE_APP_BOT_ID: 'B_PICKLE_APP',
    PICKLE_BOT_USER_ID: 'U_PICKLE',
    DOT_BOT_USER_ID: 'U_DOT',
    DUET_BOT_USER_ID: 'U_DUET',
  });
  const app = stubOf<App>({
    event: jest.fn((eventName: string, callback: EventCallback) => {
      callbacks.set(eventName, callback);
    }),
  });
  const planCollab = stubOf<PlanCollabUsecase>({ execute: executePlan });
  const recordReport = jest.fn().mockResolvedValue(undefined);
  new BotLoungeHandler(
    config,
    coordinator,
    planCollab,
    stubOf<RecordAgentReportUsecase>({ execute: recordReport }),
  ).register(app);
  const invoke = async (eventName: string, event: TestEvent): Promise<void> => {
    const callback = callbacks.get(eventName);
    if (!callback) {
      throw new Error(`${eventName} 핸들러가 등록되지 않았습니다.`);
    }
    await callback({ event });
  };
  return {
    invoke,
    start,
    executePlan,
    planSteps,
    receive,
    stop,
    recordReport,
  };
};

describe('BotLoungeHandler', () => {
  it('사람이 라운지에서 토론 명령으로 멘션하면 주제와 시작 메시지 위치를 전달한다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('app_mention', {
      channel: 'C_LOUNGE',
      text: '<@U_IDAERI> 토론: 새 기능',
      user: 'U_STARTER',
      ts: '123.456',
    });
    expect(fixture.start).toHaveBeenCalledWith({
      channelId: 'C_LOUNGE',
      rootTs: '123.456',
      topic: '새 기능',
      starterUserId: 'U_STARTER',
    });
    expect(fixture.executePlan).not.toHaveBeenCalled();
  });

  it('사람이 협업 명령으로 멘션하면 계획을 만든 뒤 같은 위치에서 협업을 시작한다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('app_mention', {
      channel: 'C_LOUNGE',
      text: '<@U_IDAERI> 협업: 다음 주 회의 자료 준비',
      user: 'U_STARTER',
      ts: '123.456',
    });
    expect(fixture.executePlan).toHaveBeenCalledWith('다음 주 회의 자료 준비');
    expect(fixture.start).toHaveBeenCalledWith({
      channelId: 'C_LOUNGE',
      rootTs: '123.456',
      topic: '다음 주 회의 자료 준비',
      starterUserId: 'U_STARTER',
      mode: 'COLLAB',
      plan: fixture.planSteps,
    });
    expect(fixture.executePlan.mock.invocationCallOrder[0]).toBeLessThan(
      fixture.start.mock.invocationCallOrder[0],
    );
  });

  it('봇 멘션이나 내용 없는 멘션이면 아무것도 시작하지 않는다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('app_mention', {
      channel: 'C_LOUNGE',
      text: '<@U_IDAERI> 토론: 봇 요청',
      user: 'U_PICKLE',
      bot_id: 'B_PICKLE',
      ts: '123.456',
    });
    await fixture.invoke('app_mention', {
      channel: 'C_LOUNGE',
      text: '<@U_IDAERI>  ',
      user: 'U_STARTER',
      ts: '123.457',
    });
    expect(fixture.start).not.toHaveBeenCalled();
    expect(fixture.executePlan).not.toHaveBeenCalled();
  });

  it('답안지 스레드의 피클 글만 피클 발언으로 전달하고 편집·사람 글은 무시한다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      thread_ts: '100.000',
      text: '[피클][abc123#2] 피클 의견',
      user: 'U_STARTER',
      bot_id: 'B_PICKLE_APP',
    });
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      thread_ts: '100.000',
      text: '[피클][abc123#2] 수정본',
      user: 'U_STARTER',
      bot_id: 'B_PICKLE_APP',
      subtype: 'message_changed',
    });
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      thread_ts: '100.000',
      text: '[피클][abc123#2] 사람이 흉내 낸 글',
      user: 'U_STARTER',
    });
    expect(fixture.receive).toHaveBeenCalledTimes(1);
    expect(fixture.receive).toHaveBeenCalledWith({
      debateId: 'abc123',
      turnNo: 2,
      text: '피클 의견',
      participant: Participant.PICKLE,
    });
  });

  it('답안지 스레드의 중단어는 토론 중단으로 보지 않는다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      thread_ts: '100.000',
      text: '그만',
      user: 'U_STARTER',
    });
    expect(fixture.stop).not.toHaveBeenCalled();
  });

  it('dot의 라운지 스레드 답글은 해당 스레드의 발언으로 전달한다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      text: '[토론 abc#2] dot 의견',
      user: 'U_DOT',
      ts: '123.458',
      thread_ts: '123.456',
    });
    expect(fixture.receive).toHaveBeenCalledWith({
      channelId: 'C_LOUNGE',
      rootTs: '123.456',
      messageTs: '123.458',
      debateId: 'abc',
      turnNo: 2,
      text: 'dot 의견',
      participant: Participant.DOT,
    });
  });

  it('dot의 협업 표식 답글은 지정한 단계의 발언으로 전달한다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      text: '[협업 abc#2] dot 초안',
      user: 'U_DOT',
      ts: '123.458',
      thread_ts: '123.456',
    });
    expect(fixture.receive).toHaveBeenCalledWith({
      channelId: 'C_LOUNGE',
      rootTs: '123.456',
      messageTs: '123.458',
      debateId: 'abc',
      turnNo: 2,
      text: 'dot 초안',
      participant: Participant.DOT,
    });
  });

  it('dot 답변에 턴 표식이 없으면 지금 기다리는 차례의 발언으로 전달한다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      text: '표식 없는 의견',
      user: 'U_DOT',
      thread_ts: '123.456',
    });
    expect(fixture.receive).toHaveBeenCalledWith({
      channelId: 'C_LOUNGE',
      rootTs: '123.456',
      debateId: undefined,
      turnNo: undefined,
      text: '표식 없는 의견',
      participant: Participant.DOT,
    });
  });

  it('사람의 중단어만 토론을 멈추고 봇이 쓴 중단어는 무시한다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      text: ' STOP ',
      user: 'U_STARTER',
      thread_ts: '123.456',
    });
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      text: '그만',
      user: 'U_PICKLE',
      bot_id: 'B_PICKLE',
      thread_ts: '123.456',
    });
    expect(fixture.stop).toHaveBeenCalledTimes(1);
    expect(fixture.stop).toHaveBeenCalledWith({
      channelId: 'C_LOUNGE',
      rootTs: '123.456',
    });
  });

  it('필수 설정이 빠지면 멘션과 메시지 모두 아무 동작도 하지 않는다', async () => {
    const fixture = buildFixture(false);
    await fixture.invoke('app_mention', {
      channel: 'C_LOUNGE',
      text: '<@U_IDAERI> 토론: 새 기능',
      user: 'U_STARTER',
      ts: '123.456',
    });
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      thread_ts: '100.000',
      text: '[피클][abc123#1] 의견',
      user: 'U_STARTER',
      bot_id: 'B_PICKLE_APP',
    });
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      text: '그만',
      user: 'U_STARTER',
      thread_ts: '123.456',
    });
    expect(fixture.start).not.toHaveBeenCalled();
    expect(fixture.receive).not.toHaveBeenCalled();
    expect(fixture.stop).not.toHaveBeenCalled();
  });
  it('기존 스레드 안에서 시작하면 그 스레드 뿌리를 토론 스레드로 쓴다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('app_mention', {
      channel: 'C_LOUNGE',
      text: '<@U_IDAERI> 토론: 스레드 주제',
      user: 'U_STARTER',
      ts: '200.002',
      thread_ts: '200.001',
    });
    expect(fixture.start).toHaveBeenCalledWith(
      expect.objectContaining({ rootTs: '200.001' }),
    );
  });

  it('dot 의 수정 이벤트는 발언으로 받지 않는다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      text: '수정된 의견',
      user: 'U_DOT',
      thread_ts: '123.456',
      subtype: 'message_changed',
    });
    expect(fixture.receive).not.toHaveBeenCalled();
  });
  it('답안지 스레드의 bot_message 형식 피클 글도 발언으로 받는다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      thread_ts: '100.000',
      text: '[피클][abc123#1] bot_message 형식 의견',
      bot_id: 'B_PICKLE_APP',
      subtype: 'bot_message',
    });
    expect(fixture.receive).toHaveBeenCalledWith({
      debateId: 'abc123',
      turnNo: 1,
      text: 'bot_message 형식 의견',
      participant: Participant.PICKLE,
    });
  });
  it('답안지 스레드에서 피클 앱이 아닌 bot_id 의 글은 받지 않는다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      thread_ts: '100.000',
      text: '[피클][abc123#1] 다른 앱이 흉내 낸 글',
      user: 'U_OTHER_BOT',
      bot_id: 'B_OTHER_APP',
    });
    expect(fixture.receive).not.toHaveBeenCalled();
  });

  it('답안지 스레드 안에서 부른 토론 명령은 무시한다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('app_mention', {
      channel: 'C_LOUNGE',
      text: '<@U_IDAERI> 토론: 답안지 안 주제',
      user: 'U_STARTER',
      ts: '100.500',
      thread_ts: '100.000',
    });
    expect(fixture.start).not.toHaveBeenCalled();
  });

  it('턴 표식처럼 시작했지만 형식이 깨진 dot 글은 받지 않는다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      text: '[토론 abc#x] 깨진 표식',
      user: 'U_DOT',
      thread_ts: '123.456',
    });
    expect(fixture.receive).not.toHaveBeenCalled();
  });

  it('협업 턴 표식처럼 시작했지만 형식이 깨진 dot 글은 받지 않는다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      text: '[협업 abc#x] 깨진 표식',
      user: 'U_DOT',
      thread_ts: '123.456',
    });
    expect(fixture.receive).not.toHaveBeenCalled();
  });

  it('토론 명령이 아닌 라운지 멘션은 키워드 없이도 협업 요청으로 시작한다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('app_mention', {
      channel: 'C_LOUNGE',
      text: '<@U_IDAERI> 내일 10시 회의 준비해봐',
      user: 'U_STARTER',
      ts: '300.001',
    });
    expect(fixture.executePlan).toHaveBeenCalledWith('내일 10시 회의 준비해봐');
    expect(fixture.start).toHaveBeenCalledWith(
      expect.objectContaining({
        rootTs: '300.001',
        topic: '내일 10시 회의 준비해봐',
        mode: DebateMode.COLLAB,
        plan: fixture.planSteps,
      }),
    );
  });

  it('답안지 스레드의 피클 보고는 피클 발언이 아니라 보고로 기록한다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      thread_ts: '100.000',
      text: '[피클][보고] 메일 3건 정리, 일정 2건 확인 중',
      user: 'U_STARTER',
      bot_id: 'B_PICKLE_APP',
      ts: '100.500',
    });
    expect(fixture.recordReport).toHaveBeenCalledWith({
      participant: Participant.PICKLE,
      text: '메일 3건 정리, 일정 2건 확인 중',
      channelId: 'C_LOUNGE',
      messageTs: '100.500',
    });
    expect(fixture.receive).not.toHaveBeenCalled();
  });

  it('채널 본문의 dot 보고만 기록하고 다른 사람의 같은 형식 글은 무시한다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      text: '[dot 보고] Gmail 요약 3회 완료',
      user: 'U_DOT',
      ts: '400.001',
    });
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      text: '[dot 보고] 사람이 흉내 낸 글',
      user: 'U_STARTER',
      ts: '400.002',
    });
    expect(fixture.recordReport).toHaveBeenCalledTimes(1);
    expect(fixture.recordReport).toHaveBeenCalledWith({
      participant: Participant.DOT,
      text: 'Gmail 요약 3회 완료',
      channelId: 'C_LOUNGE',
      messageTs: '400.001',
    });
  });

  it('듀엣 앱 계정의 표식 있는 라운지 스레드 답글만 듀엣 발언으로 받는다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      text: '  [토론 abc#1] 듀엣의 첫 입장',
      user: 'U_DUET',
      ts: '123.458',
      thread_ts: '123.456',
      subtype: 'bot_message',
    });
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      text: '[협업 abc#2] 듀엣 초안',
      user: 'U_DUET',
      ts: '123.459',
      thread_ts: '123.456',
    });
    expect(fixture.receive).toHaveBeenNthCalledWith(1, {
      channelId: 'C_LOUNGE',
      rootTs: '123.456',
      messageTs: '123.458',
      debateId: 'abc',
      turnNo: 1,
      text: '듀엣의 첫 입장',
      participant: Participant.DUET,
    });
    expect(fixture.receive).toHaveBeenNthCalledWith(2, {
      channelId: 'C_LOUNGE',
      rootTs: '123.456',
      messageTs: '123.459',
      debateId: 'abc',
      turnNo: 2,
      text: '듀엣 초안',
      participant: Participant.DUET,
    });
  });

  it('듀엣의 표식 없는 답과 수정본 및 다른 계정의 흉내 낸 답은 받지 않는다', async () => {
    const fixture = buildFixture();
    for (const event of [
      { text: '표식 없는 답', user: 'U_DUET' },
      {
        text: '[토론 abc#1] 수정본',
        user: 'U_DUET',
        subtype: 'message_changed',
      },
      { text: '[토론 abc#1] 가짜 답', user: 'U_OTHER' },
    ]) {
      await fixture.invoke('message', {
        channel: 'C_LOUNGE',
        thread_ts: '123.456',
        ...event,
      });
    }
    expect(fixture.receive).not.toHaveBeenCalled();
  });

  it('듀엣 앱 계정의 답안지 스레드 보고만 기록한다', async () => {
    const fixture = buildFixture();
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      thread_ts: '100.000',
      text: ' [듀엣 보고] 조사 2건, 초안 작성',
      user: 'U_DUET',
      ts: '100.501',
      subtype: 'bot_message',
    });
    await fixture.invoke('message', {
      channel: 'C_LOUNGE',
      thread_ts: '100.000',
      text: '[듀엣 보고] 사람이 쓴 글',
      user: 'U_OTHER',
      ts: '100.502',
    });
    expect(fixture.recordReport).toHaveBeenCalledTimes(1);
    expect(fixture.recordReport).toHaveBeenCalledWith({
      participant: Participant.DUET,
      text: '조사 2건, 초안 작성',
      channelId: 'C_LOUNGE',
      messageTs: '100.501',
    });
    expect(fixture.receive).not.toHaveBeenCalled();
  });
});
