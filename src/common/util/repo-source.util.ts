export type RepoSource = 'company' | 'personal';

export const REPO_SOURCE_LABEL: Record<RepoSource, string> = {
  company: '회사 실무',
  personal: '개인 프로젝트(이대리)',
};

// PERSONAL_REPOS(CSV) → 저장소 패턴 목록. 비어 있으면 빈 배열 — 소유자 = 작성자 규칙만 남는다.
export const parsePersonalRepositories = (configured?: string): string[] => {
  const repositories =
    configured
      ?.split(',')
      .map((repositoryName) => repositoryName.trim())
      .filter((repositoryName) => repositoryName.length > 0) ?? [];
  return repositories;
};

export const classifyRepoSource = (
  repositoryName: string,
  personalRepositories: string[],
  authorLogin?: string,
): RepoSource => {
  const [owner] = repositoryName.toLowerCase().split('/');
  const normalizedRepositoryName = repositoryName.toLowerCase();
  const normalizedAuthorLogin = authorLogin?.trim().toLowerCase();

  if (normalizedAuthorLogin && owner === normalizedAuthorLogin) {
    return 'personal';
  }

  const matched = personalRepositories.some((personalRepository) => {
    const normalizedPersonalRepository = personalRepository
      .trim()
      .toLowerCase();
    if (!normalizedPersonalRepository) {
      return false;
    }
    if (normalizedPersonalRepository === normalizedRepositoryName) {
      return true;
    }
    if (normalizedPersonalRepository.endsWith('/*')) {
      const patternOwner = normalizedPersonalRepository.slice(0, -2);
      return patternOwner === owner;
    }
    if (!normalizedPersonalRepository.includes('/')) {
      return normalizedPersonalRepository === owner;
    }
    return false;
  });

  return matched ? 'personal' : 'company';
};
