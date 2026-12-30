/**
 * 실제 DB 가 필요한 spec 의 describe. 로컬은 주소가 없으면 건너뛰고, CI 는 실패시킨다 —
 * CI 에서 건너뛰면 한 번도 돌지 않은 테스트가 초록불로 보인다.
 * `CI` 가 아니라 `GITHUB_ACTIONS` 를 보는 이유: 로컬 도구도 `CI=true` 를 붙여 실행하는 일이 있다.
 */
export const pickDatabaseDescribe = (
  environment: NodeJS.ProcessEnv,
): jest.Describe => {
  if (environment.WORK_CONTEXT_TEST_DATABASE_URL) {
    return describe;
  }
  if (environment.GITHUB_ACTIONS) {
    throw new Error(
      'CI 에 WORK_CONTEXT_TEST_DATABASE_URL 이 없어 DB 테스트를 돌릴 수 없습니다.',
    );
  }
  return describe.skip;
};

export const describeDatabase = pickDatabaseDescribe(process.env);
