import { ScheduleSource } from './schedule.type';

const GITHUB_REPO = /github\.com\/[^/]+\/([^/]+)\//i;
// 같은 변경을 base 브랜치마다 PR 로 낼 때 짧은 제목 끝에 붙는 환경 표기. 떼고 비교한다.
const BRANCH_SUFFIX =
  /\s*\((?:개발|운영|스테이징|dev|main|master|prod|staging)\)\s*$/i;

interface WorkLabel {
  project: string;
  title: string;
}

interface ProjectSource {
  sourceKey?: string | null;
  sourceUrl?: string | null;
  source?: ScheduleSource;
}

interface Candidate<T> {
  current: T;
  kept: T;
}

interface KeepOnePerWorkInput<T> {
  entries: T[];
  labelOf: (entry: T) => WorkLabel;
  // 같은 일 중 나중 것이 먼저 남긴 것보다 나으면 true. 기본은 먼저 온 것을 남긴다.
  prefers?: (candidate: Candidate<T>) => boolean;
}

// 묶음 이름 — GitHub 항목은 저장소, 그 밖은 출처.
export const projectOf = (item: ProjectSource): string =>
  GITHUB_REPO.exec(item.sourceKey ?? item.sourceUrl ?? '')?.[1] ??
  (item.source === ScheduleSource.NOTION_TASK ? '노션' : '그 밖의 일');

const workKey = ({ project, title }: WorkLabel): string =>
  `${project}\u0000${title.replace(BRANCH_SUFFIX, '').trim()}`;

// 같은 변경을 dev·master 등으로 따로 낸 PR 은 일정 항목도 둘이라 같은 일이 두 줄로 찍혔다
// (2026-12-08: sbe-api-v5 #1562·#1563, #1604 「…(개발)」·#1603). 사람에게는 한 가지 일이라 저장소와
// 브랜치 표기를 뗀 제목이 같으면 하나만 남긴다. 순서는 처음 나온 자리를 따른다.
export const keepOnePerWork = <T>({
  entries,
  labelOf,
  prefers = (): boolean => false,
}: KeepOnePerWorkInput<T>): T[] => {
  const kept = new Map<string, T>();
  for (const entry of entries) {
    const key = workKey(labelOf(entry));
    const found = kept.get(key);
    if (found === undefined || prefers({ current: entry, kept: found })) {
      kept.set(key, entry);
    }
  }
  return [...kept.values()];
};
