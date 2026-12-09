import { configStub, stubOf } from './stub.helper';

describe('stubOf', () => {
  it('넘긴 객체를 그대로 돌려준다', () => {
    const partial = { route: jest.fn() };

    expect(stubOf<{ route: () => void }>(partial)).toBe(partial);
  });
});

describe('configStub', () => {
  it('표에 있는 키는 값을, 없는 키는 undefined 를 돌려준다', () => {
    const config = configStub({ GITHUB_OWNER: 'schoolbell-e' });

    expect(config.get('GITHUB_OWNER')).toBe('schoolbell-e');
    expect(config.get('MISSING')).toBeUndefined();
  });

  it('기본값 인자는 무시한다 — 기존 { get: (key) => values[key] } mock 과 같은 동작', () => {
    const config = configStub();

    expect(config.get('MISSING', 'fallback')).toBeUndefined();
  });
});
