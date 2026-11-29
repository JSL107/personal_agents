// `PR_REVIEW_REPO_READ_REPOS`(콤마 구분 owner/repo) 해석. 스윕과 리뷰 usecase 가 같은 목록을 본다.
export const parseRepoReadRepos = (raw: string | undefined): string[] =>
  (raw ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
