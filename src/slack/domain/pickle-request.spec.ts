import { isPickleRequest } from './pickle-request';

describe('isPickleRequest', () => {
  it('"피클:" 로 시작하면 요청이다 (앞 공백 허용)', () => {
    expect(isPickleRequest('피클: 오늘 날짜랑 요일 알려줘')).toBe(true);
    expect(isPickleRequest('  피클:날씨')).toBe(true);
  });

  it('피클 답글과 일반 메시지는 요청이 아니다', () => {
    expect(isPickleRequest('[피클] 오늘은 12월 8일 화요일')).toBe(false);
    expect(isPickleRequest('오늘 피클: 뭐 시켰더라')).toBe(false);
    expect(isPickleRequest('')).toBe(false);
  });
});
