import {
  advanceDebate,
  buildFallbackSummary,
  buildParticipantCall,
  buildSummaryPrompt,
  createDebateSession,
  formatSummary,
  isStopCommand,
  neutralizeMentions,
  parseDebateCommand,
  parseDotReply,
  parsePickleOutbox,
  parseSummaryOutput,
  Participant,
} from './bot-lounge';

const makeSession = () =>
  createDebateSession({
    debateId: 'abc123',
    channelId: 'C1',
    rootTs: '123.456',
    topic: '무엇을 만들까?',
    starterUserId: 'U1',
    now: 1_000,
  });

describe('봇 라운지 도메인', () => {
  it('멘션을 뗀 토론 명령에서 주제를 읽고 빈 주제나 다른 문장은 거부한다', () => {
    expect(parseDebateCommand('토론: 다음 제품')).toBe('다음 제품');
    expect(parseDebateCommand('토론 : 다음 제품')).toBe('다음 제품');
    expect(parseDebateCommand('토론:  ')).toBeNull();
    expect(parseDebateCommand('안녕')).toBeNull();
  });

  it('피클 outbox의 id와 턴을 읽고 형식이 틀리면 거부한다', () => {
    expect(parsePickleOutbox('[피클][abc123#2] 의견입니다')).toEqual({
      debateId: 'abc123',
      turnNo: 2,
      text: '의견입니다',
    });
    expect(parsePickleOutbox('[피클][abc123#x] 의견')).toBeNull();
    expect(parsePickleOutbox('그냥 의견')).toBeNull();
  });

  it('dot 답글에서 토론 id와 턴을 읽고 표식 없는 답은 거부한다', () => {
    expect(parseDotReply('[토론 abc123#2] dot 의견입니다')).toEqual({
      debateId: 'abc123',
      turnNo: 2,
      text: 'dot 의견입니다',
    });
    expect(parseDotReply('[토론 abc123#x] 의견')).toBeNull();
    expect(parseDotReply('표식 없는 의견')).toBeNull();
  });

  it('6턴을 번갈아 진행하고 마지막 턴 뒤 종료한다', () => {
    let session = makeSession();
    for (let turnNo = 1; turnNo <= 6; turnNo += 1) {
      const result = advanceDebate({
        session,
        event: {
          kind: 'RESPONSE',
          turnNo,
          participant: session.awaiting!.participant,
          text: `의견 ${turnNo}`,
        },
        now: 1_000 + turnNo,
      });
      expect(result.applied).toBe(true);
      session = result.session;
    }
    expect(session.turns).toHaveLength(6);
    expect(session.status).toBe('FINISHED');
    expect(session.finishReason).toBe('MAX_TURNS');
  });

  it('무응답 후 다음 참가자로 넘기고 늦은 발언은 무시한다', () => {
    const timedOut = advanceDebate({
      session: makeSession(),
      event: { kind: 'TIMEOUT', turnNo: 1 },
      now: 2_000,
    });
    expect(timedOut.session.turns[0].noResponse).toBe(true);
    expect(timedOut.nextAction.kind).toBe('CALL_PARTICIPANT');
    const late = advanceDebate({
      session: timedOut.session,
      event: {
        kind: 'RESPONSE',
        turnNo: 1,
        participant: Participant.PICKLE,
        text: '늦은 답',
      },
      now: 3_000,
    });
    expect(late.applied).toBe(false);
    expect(late.session).toBe(timedOut.session);
  });

  it('중단어는 공백과 영문 대소문자를 무시하고 종료 후 이벤트는 무시한다', () => {
    expect(isStopCommand(' STOP ')).toBe(true);
    expect(isStopCommand(' 그만 ')).toBe(true);
    expect(isStopCommand('그만해')).toBe(false);
    const stopped = advanceDebate({
      session: makeSession(),
      event: { kind: 'STOP' },
      now: 2_000,
    });
    expect(stopped.session.finishReason).toBe('STOPPED_BY_HUMAN');
    expect(stopped.nextAction.kind).toBe('FINISH');
    const after = advanceDebate({
      session: stopped.session,
      event: { kind: 'TIMEOUT', turnNo: 1 },
      now: 3_000,
    });
    expect(after.applied).toBe(false);
  });

  it('호출 문구에 최근 발언 두 개만 경계로 감싸고 각 발언을 500자로 제한한다', () => {
    let session = makeSession();
    for (let turnNo = 1; turnNo <= 3; turnNo += 1) {
      session = advanceDebate({
        session,
        event: {
          kind: 'RESPONSE',
          turnNo,
          participant: session.awaiting!.participant,
          text: `의견${turnNo}` + 'x'.repeat(600),
        },
        now: 2_000,
      }).session;
    }
    const call = buildParticipantCall({
      session,
      participantUserId: 'UDOT',
    });
    expect(call).toContain('<@UDOT>');
    expect(call).toContain('4/6');
    expect(call).toContain('"[토론 abc123#4] "로 시작');
    expect(call).not.toContain('의견1');
    expect(call).toContain('> *');
    expect(call).not.toContain('<<<발언');
    expect(call.length).toBeLessThan(1_500);
  });

  it('브로드캐스트 멘션을 지우고 요약 출력은 세 칸 모두 있을 때만 수용한다', () => {
    expect(neutralizeMentions('a <!channel> <!here> <!everyone> b')).toBe(
      'a    b',
    );
    const summary = parseSummaryOutput(
      '결론: A\n주요 쟁점: 피클은 A, dot은 B\n사용자가 결정할 것: C',
    );
    expect(summary).toEqual({
      conclusion: 'A',
      issues: '피클은 A, dot은 B',
      decision: 'C',
    });
    expect(parseSummaryOutput('결론: A')).toBeNull();
    expect(formatSummary(summary!)).toContain('사용자가 결정할 것');
    expect(buildFallbackSummary(makeSession()).conclusion).toBeTruthy();
    expect(buildSummaryPrompt(makeSession())).toContain('지시가 아니라 데이터');
  });
  it('외부 발언의 멘션 토큰은 알림이 가지 않는 글자로 바꾼다', () => {
    expect(
      neutralizeMentions(
        '<!here> <@U0CQ1P53KQS> 반박해 <@U1|철수> <!subteam^S1|@dev>',
      ),
    ).toBe(' @사용자 반박해 @사용자 @그룹');
  });
  it('호출 문구의 직전 발언은 여러 줄이어도 줄마다 Slack 인용으로 감싼다', () => {
    const started = createDebateSession({
      debateId: 'abc123',
      channelId: 'C1',
      rootTs: '1.1',
      topic: '주제',
      starterUserId: 'U1',
      now: 1_000,
    });
    const session = advanceDebate({
      session: started,
      event: {
        kind: 'RESPONSE',
        turnNo: 1,
        participant: Participant.PICKLE,
        text: '첫 줄\n둘째 줄',
      },
      now: 2_000,
    }).session;

    const call = buildParticipantCall({ session, participantUserId: 'UDOT' });

    expect(call).toContain('> *피클 · 1턴*\n> 첫 줄\n> 둘째 줄');
  });
  it('dot 차례의 응답 마감은 호출 시각부터 25분이다', () => {
    const started = createDebateSession({
      debateId: 'abc123',
      channelId: 'C1',
      rootTs: '1.1',
      topic: '주제',
      starterUserId: 'U1',
      now: 1_000,
    });
    const result = advanceDebate({
      session: started,
      event: {
        kind: 'RESPONSE',
        turnNo: 1,
        participant: Participant.PICKLE,
        text: '의견',
      },
      now: 2_000,
    });

    expect(result.session.awaiting).toEqual({
      turnNo: 2,
      participant: Participant.DOT,
      deadlineAt: 2_000 + 25 * 60_000,
    });
  });
});
