import { pickDatabaseDescribe } from './describe-database.helper';

describe('pickDatabaseDescribe', () => {
  it('주소가 있으면 실행한다', () => {
    expect(
      pickDatabaseDescribe({
        WORK_CONTEXT_TEST_DATABASE_URL: 'postgresql://test',
        GITHUB_ACTIONS: 'true',
      }),
    ).toBe(describe);
  });

  it('로컬에서 주소가 없으면 건너뛴다', () => {
    expect(pickDatabaseDescribe({ CI: 'true' })).toBe(describe.skip);
  });

  it.each([undefined, ''])('CI 에서 주소가 %p 이면 실패한다', (url) => {
    expect(() =>
      pickDatabaseDescribe({
        WORK_CONTEXT_TEST_DATABASE_URL: url,
        GITHUB_ACTIONS: 'true',
      }),
    ).toThrow('WORK_CONTEXT_TEST_DATABASE_URL');
  });
});
