import {
  findSendBlocker,
  formatHerdrAlert,
  readAlertAddress,
} from './herdr-alert';
import {
  parseSendPayload,
  parseStatusEvent,
  parseTerminal,
} from './herdr-message.parser';
import { HerdrState, HerdrTerminal } from './herdr-terminal.type';
import { toIdaeriHerdrStatus, toStatusSequence } from './idaeri-herdr-status';

const terminal: HerdrTerminal = {
  address: 't13',
  createdMs: 100,
  isLive: true,
  title: '로그인 <수정>',
  cwd: '/Users/me/api',
  app: 'claude-code',
  state: HerdrState.BLOCKED,
  message: 'rm 실행\n허용?',
  stateChangedMs: 200,
};

describe('Herdr 메시지 해석', () => {
  // hc 0.1.23 의 `events --json` 에서 그대로 옮긴 줄.
  const statusLine =
    '{"jsonrpc":"2.0","method":"event","params":{"data":{"records":{},"reported":true,"status":{"app":"idaeri","kind":"permission","msg":"승인 카드 1건 대기","state":"blocked"},"status_ms":1798609600969},"seq":272,"terminal":"t15","type":"status"}}';

  it('상태 변화 줄을 읽는다', () => {
    expect(parseStatusEvent(statusLine)).toEqual({
      address: 't15',
      app: 'idaeri',
      state: HerdrState.BLOCKED,
      stateChangedMs: 1798609600969,
    });
  });

  it.each([
    '깨진 줄',
    '{"channel":null,"seq":269,"terminals":[]}',
    statusLine.replace('"type":"status"', '"type":"turn"'),
    statusLine.replace('"state":"blocked"', '"state":"새상태"'),
  ])('상태 변화가 아니면 null: %s', (line) => {
    expect(parseStatusEvent(line)).toBeNull();
  });

  it('상태를 보고하지 않는 셸은 state 가 null 이다', () => {
    const shell = parseTerminal({
      address: 't2',
      created_ms: 1,
      state: 'live',
      status: null,
      cwd: '/tmp',
    });
    expect(shell).toMatchObject({ state: null, app: null, isLive: true });
  });

  it('모양이 다른 카드 내용은 받지 않는다', () => {
    expect(parseSendPayload({ address: 't1', text: 'a' })).toBeNull();
  });
});

describe('Herdr 알림', () => {
  it('본문에서 주소를 되읽고 Slack 제어문자를 막는다', () => {
    const text = formatHerdrAlert(terminal);
    expect(readAlertAddress(text)).toBe('t13');
    expect(text).toContain('로그인 &lt;수정&gt;');
    expect(text).toContain('rm 실행 허용?');
  });

  it('다른 알림에서는 주소를 읽지 않는다', () => {
    expect(readAlertAddress('오늘 계획 🖥 Herdr `t13`')).toBeNull();
  });

  it.each([
    ['닫힌 터미널', { isLive: false }, '닫혔어요'],
    ['일반 셸', { state: null }, '셸 명령'],
    ['승인 대기', {}, '직접 답해'],
    ['이대리 자신', { app: 'idaeri', state: HerdrState.IDLE }, '상태 표시'],
  ])('%s 에는 보내지 않는다', (_name, override, reason) => {
    expect(findSendBlocker({ ...terminal, ...override })).toContain(reason);
  });

  it.each([
    HerdrState.IDLE,
    HerdrState.WORKING,
    HerdrState.DONE,
    HerdrState.ERROR,
  ])('%s 에는 보낼 수 있다', (state) => {
    expect(findSendBlocker({ ...terminal, state })).toBeNull();
  });
});

describe('이대리 상태 표시', () => {
  it('승인 카드가 실행 중보다 먼저다', () => {
    const data = {
      approvals: [{ title: '블로그 발행\n본문' }],
      runs: [{ agentType: 'PM' }],
    };
    expect(toIdaeriHerdrStatus({ data })).toEqual({
      state: HerdrState.BLOCKED,
      message: '승인 대기 1건: 블로그 발행',
    });
  });

  it('실행 중, 대기, 읽기 실패를 구분한다', () => {
    const runs = [{ agentType: 'PM' }, { agentType: 'PM' }];
    expect(toIdaeriHerdrStatus({ data: { approvals: [], runs } })).toEqual({
      state: HerdrState.WORKING,
      message: 'PM 실행 중',
    });
    expect(toIdaeriHerdrStatus({ data: {} }).state).toBe(HerdrState.IDLE);
    expect(toIdaeriHerdrStatus({ code: 'X' }).state).toBe(HerdrState.ERROR);
  });

  it('메시지를 base64 로 실은 OSC 7501 을 만든다', () => {
    expect(toStatusSequence({ state: HerdrState.IDLE, message: '대기' })).toBe(
      '\u001b]7501;state=idle:app=idaeri:msg=64yA6riw\u0007',
    );
  });
});
