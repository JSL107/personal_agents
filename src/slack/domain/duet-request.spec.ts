import { isDuetRequest, parseDuetReply } from './duet-request';

describe('isDuetRequest', () => {
  it('「듀엣」 멘션으로 시작하면 요청이다 (앞 공백 허용)', () => {
    expect(
      isDuetRequest({ text: '<@U0DUET> 오늘 일정', duetBotUserId: 'U0DUET' }),
    ).toBe(true);
    expect(
      isDuetRequest({ text: '  <@U0DUET>정리해줘', duetBotUserId: 'U0DUET' }),
    ).toBe(true);
  });

  it('다른 대상 멘션·중간 멘션·접두 문자열은 요청이 아니다', () => {
    expect(
      isDuetRequest({ text: '<@U0BOT> 모해', duetBotUserId: 'U0DUET' }),
    ).toBe(false);
    expect(
      isDuetRequest({ text: '모해 <@U0DUET>', duetBotUserId: 'U0DUET' }),
    ).toBe(false);
    expect(
      isDuetRequest({ text: '듀엣: 오늘 일정', duetBotUserId: 'U0DUET' }),
    ).toBe(false);
  });

  it('user ID 가 없으면 요청으로 보지 않는다', () => {
    expect(isDuetRequest({ text: '<@U0DUET> 모해' })).toBe(false);
    expect(isDuetRequest({ text: '<@U0DUET> 모해', duetBotUserId: '' })).toBe(
      false,
    );
  });
});

describe('parseDuetReply', () => {
  it('"[듀엣]" 으로 시작하면 표식을 뗀 본문을 돌려준다', () => {
    expect(parseDuetReply('[듀엣] 오늘은 12월 21일 월요일이에요.')).toBe(
      '오늘은 12월 21일 월요일이에요.',
    );
    expect(parseDuetReply('  [듀엣]여러 줄\n둘째 줄')).toBe('여러 줄\n둘째 줄');
  });

  it('표식이 없거나 중간에 있거나 본문이 비면 null 이다', () => {
    expect(parseDuetReply('오늘은 월요일 [듀엣]')).toBeNull();
    expect(parseDuetReply('[피클] 오늘은 월요일')).toBeNull();
    expect(parseDuetReply('[듀엣]   ')).toBeNull();
  });
});
