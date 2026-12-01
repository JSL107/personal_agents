import { NotionWorkspace } from '../../notion/domain/notion.type';
import { ScheduleCategory, ScheduleSource } from './schedule.type';

const WORK_KEYWORDS = [
  '회사',
  '업무',
  '회의',
  '미팅',
  '출장',
  '보고',
  '스크럼',
  '배포',
];

export interface ScheduleCategoryInput {
  category?: ScheduleCategory | null;
  source?: ScheduleSource;
  sourceWorkspace?: NotionWorkspace | null;
  sourceUrl?: string | null;
  title: string;
  memo: string | null;
  isHoliday: boolean;
  workGithubOwners: readonly string[];
}

export const classifyScheduleText = (text: string): ScheduleCategory => {
  if (text.includes('개인')) {
    return ScheduleCategory.PERSONAL;
  }
  const hasWorkKeyword = WORK_KEYWORDS.some((keyword) =>
    text.includes(keyword),
  );
  if (hasWorkKeyword) {
    return ScheduleCategory.WORK;
  }
  return ScheduleCategory.PERSONAL;
};

export const resolveScheduleCategory = (
  input: ScheduleCategoryInput,
): ScheduleCategory | null => {
  if (input.isHoliday) {
    return null;
  }
  if (input.category) {
    return input.category;
  }
  if (input.source === ScheduleSource.NOTION_TASK) {
    return input.sourceWorkspace === NotionWorkspace.WORK
      ? ScheduleCategory.WORK
      : ScheduleCategory.PERSONAL;
  }
  if (
    input.source === ScheduleSource.GITHUB_ISSUE ||
    input.source === ScheduleSource.GITHUB_PR
  ) {
    const owner = /^https:\/\/github\.com\/([^/]+)\//i.exec(
      input.sourceUrl ?? '',
    )?.[1];
    const isWorkOwner =
      owner &&
      input.workGithubOwners.some(
        (value) => value.toLowerCase() === owner.toLowerCase(),
      );
    if (isWorkOwner) {
      return ScheduleCategory.WORK;
    }
    return ScheduleCategory.PERSONAL;
  }
  const category = classifyScheduleText(`${input.title} ${input.memo ?? ''}`);
  return category;
};
