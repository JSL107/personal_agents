import { isPickleRequest } from './pickle-request';

describe('isPickleRequest', () => {
  it('"피클:" 로 시작하면 요청이다 (앞 공백 허용)', () => {
    expect(isPickleRequest({ text: '피클: 오늘 날짜랑 요일 알려줘' })).toBe(
      true,
    );
    expect(isPickleRequest({ text: '  피클:날씨' })).toBe(true);
  });

  it('피클 답글과 일반 메시지는 요청이 아니다', () => {
    expect(isPickleRequest({ text: '[피클] 오늘은 12월 8일 화요일' })).toBe(
      false,
    );
    expect(isPickleRequest({ text: '오늘 피클: 뭐 시켰더라' })).toBe(false);
    expect(isPickleRequest({ text: '' })).toBe(false);
  });

  // 피클이 아닌 대상(이대리 등)을 멘션한 메시지는 이대리 라우터가 처리하므로 📥 대상이 아니다.
  it('다른 대상 멘션으로 시작하면 요청이 아니다', () => {
    expect(isPickleRequest({ text: '<@U0BOT> 피클: 오늘 날씨' })).toBe(false);
  });

  it('「피클」 봇 멘션으로 시작하면 요청이다', () => {
    expect(
      isPickleRequest({
        text: '<@U0PICKLE> 모해',
        pickleBotUserId: 'U0PICKLE',
      }),
    ).toBe(true);
    expect(
      isPickleRequest({ text: '<@U0BOT> 모해', pickleBotUserId: 'U0PICKLE' }),
    ).toBe(false);
    expect(
      isPickleRequest({
        text: '모해 <@U0PICKLE>',
        pickleBotUserId: 'U0PICKLE',
      }),
    ).toBe(false);
    expect(
      isPickleRequest({ text: '<@U0PICKLE> 모해', pickleBotUserId: '' }),
    ).toBe(false);
  });
});
