import { ScheduleSource } from './schedule.type';

const GITHUB_REPO = /github\.com\/([^/]+)\/([^/]+)\//i;
// 같은 변경을 base 브랜치마다 PR 로 낼 때 짧은 제목 끝에 붙는 환경 표기. 떼고 비교한다.
// `(dev)` 와 `[dev]` 둘 다 쓴다(2026-12-10: sbe-api-v5 #1639 「…[dev]」·#1638 이 두 줄로 찍혔다).
const BRANCH_SUFFIX =
  /\s*[([](?:개발|운영|스테이징|dev|main|master|prod|staging)[)\]]\s*$/i;

export const normalizeWorkTitle = (title: string): string =>
  title.replace(BRANCH_SUFFIX, '').trim();

interface WorkSource {
  title: string;
  shortTitle?: string | null;
  shortTitleBasis?: string | null;
  sourceKey?: string | null;
  sourceUrl?: string | null;
  source?: ScheduleSource;
}

interface Slot<T> {
  entry: T;
}

interface Candidate<T> {
  current: T;
  kept: T;
}

interface KeepOnePerWorkInput<T> {
  entries: T[];
  itemOf: (entry: T) => WorkSource;
  // 같은 일 중 나중 것이 먼저 남긴 것보다 나으면 true. 기본은 먼저 온 것을 남긴다.
  prefers?: (candidate: Candidate<T>) => boolean;
}

const githubRepoOf = (item: WorkSource): RegExpExecArray | null =>
  GITHUB_REPO.exec(item.sourceKey ?? item.sourceUrl ?? '');

// 묶음 이름 — GitHub 항목은 저장소, 그 밖은 출처.
export const projectOf = (item: WorkSource): string => {
  const matched = githubRepoOf(item);
  if (matched) {
    return matched[2];
  }
  return item.source === ScheduleSource.NOTION_TASK ? '노션' : '그 밖의 일';
};

// 같은 일인지 가르는 키들. 브랜치별 PR 쌍만 묶으려는 것이라 GitHub 항목만 키를 갖는다 — 노션 카드·수동 일정은
// 제목이 같아도 별개 일이다. 원 제목과 검증된 shortTitle 을 각각 키로 삼아 하나라도 같으면 같은 일이다 —
// shortTitle 은 PR 마다 따로 생성돼 쌍끼리 달라지고(#1639「개발 환경 …」·#1638), 원 제목은 번호가 붙어
// 달라지기도 한다. 40자로 자른 화면용 제목은 앞부분이 같은 다른 일을 합치므로 쓰지 않는다.
const workKeysOf = (item: WorkSource): string[] => {
  const matched = githubRepoOf(item);
  if (!matched) {
    return [];
  }
  const repository = `${matched[1].toLowerCase()}/${matched[2].toLowerCase()}`;
  const titles = [
    item.title,
    ...(item.shortTitle && item.shortTitleBasis === item.title
      ? [item.shortTitle]
      : []),
  ];
  const keys = titles.map((title) => {
    const stripped = normalizeWorkTitle(title);
    return `${repository}\u0000${stripped}`;
  });
  const uniqueKeys = [...new Set(keys)];
  return uniqueKeys;
};

// 같은 변경을 dev·master 등으로 따로 낸 PR 은 일정 항목도 둘이라 같은 일이 두 줄로 찍혔다
// (2026-12-08: sbe-api-v5 #1562·#1563, #1604 「…(개발)」·#1603). 저장소(소유자 포함)와 브랜치 표기를 뗀
// 제목이 같으면 하나만 남긴다. 순서는 처음 나온 자리를 따른다.
export const keepOnePerWork = <T>({
  entries,
  itemOf,
  prefers = (): boolean => false,
}: KeepOnePerWorkInput<T>): T[] => {
  // 키 있는 항목은 처음 나온 자리를 지키고, 더 나은 것이 오면 그 자리의 내용만 바꾼다.
  const kept = new Map<string, Slot<T>>();
  const slots: Slot<T>[] = [];
  for (const entry of entries) {
    const keys = workKeysOf(itemOf(entry));
    if (keys.length === 0) {
      slots.push({ entry });
      continue;
    }
    const found = keys
      .map((key) => kept.get(key))
      .find((slot) => slot !== undefined);
    if (found === undefined) {
      const slot = { entry };
      slots.push(slot);
      keys.forEach((key) => kept.set(key, slot));
      continue;
    }
    // 합친 항목의 키도 같은 슬롯에 건다 — 안 걸면 이 항목과만 겹치는 셋째 PR 이 따로 남는다
    // (A 와 원 제목, B 와 shortTitle 로만 겹치는 C). 이미 다른 슬롯에 걸린 키는 건드리지 않는다.
    keys.filter((key) => !kept.has(key)).forEach((key) => kept.set(key, found));
    if (prefers({ current: entry, kept: found.entry })) {
      found.entry = entry;
    }
  }
  const result = slots.map((slot) => slot.entry);
  return result;
};
