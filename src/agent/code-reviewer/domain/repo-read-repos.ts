// `PR_REVIEW_REPO_READ_REPOS`(콤마 구분 owner/repo) 해석. 스윕과 리뷰 usecase 가 같은 목록을 본다.
export const parseRepoReadRepos = (raw: string | undefined): string[] =>
  (raw ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

export interface IsRepoReadConfiguredInput {
  raw: string | undefined;
  repo: string;
}

// GitHub 레포 이름은 대소문자를 가리지 않는다 — 수동 입력(`/review-pr Owner/Repo#1`)은 표기 그대로 들어온다.
export const isRepoReadConfigured = ({
  raw,
  repo,
}: IsRepoReadConfiguredInput): boolean => {
  const target = repo.toLowerCase();
  const configured = parseRepoReadRepos(raw).map((item) => item.toLowerCase());
  return configured.includes(target);
};
