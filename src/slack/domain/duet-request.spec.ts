import { isDuetRequest } from './duet-request';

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
