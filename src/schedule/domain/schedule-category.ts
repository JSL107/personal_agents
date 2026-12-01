import { NotionWorkspace } from '../../notion/domain/notion.type';
import { ScheduleCategory, ScheduleSource } from './schedule.type';

export interface ScheduleCategoryInput {
  category?: ScheduleCategory | null;
  source?: ScheduleSource;
  sourceWorkspace?: NotionWorkspace | null;
  sourceUrl?: string | null;
  isHoliday: boolean;
  workGithubOwners: readonly string[];
}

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
    input.source === ScheduleSource.GITHUB_PR ||
    input.source === ScheduleSource.CLAUDE_SESSION ||
    input.source === ScheduleSource.CLAUDE_CLOUD
  ) {
    const remote = input.sourceUrl ?? '';
    const owner =
      /^https:\/\/github\.com\/([^/]+)\//i.exec(remote)?.[1] ??
      /^git@github\.com:([^/]+)\//i.exec(remote)?.[1] ??
      /^ssh:\/\/git@github\.com\/([^/]+)\//i.exec(remote)?.[1];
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
  // 직접 입력·Slack 일정은 개인이 기본이다. 제목 키워드로 업무를 추정해 봤더니 실데이터에서
  // 업무로 분류한 2건이 모두 개인 일정이었다("각회사에서", "그로잇 회의") — 회사 일은 Notion·GitHub 로 들어온다.
  return ScheduleCategory.PERSONAL;
};
