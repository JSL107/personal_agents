import { NotionWorkspace } from '../../notion/domain/notion.type';
import { ScheduleCategory, ScheduleSource } from './schedule.type';
import { resolveScheduleCategory } from './schedule-category';

describe('resolveScheduleCategory', () => {
  const base = {
    source: ScheduleSource.MANUAL,
    isHoliday: false,
    workGithubOwners: ['schoolbell-e'],
  };
  it.each([
    [{ isHoliday: true, category: ScheduleCategory.WORK }, null],
    [{ category: ScheduleCategory.WORK }, ScheduleCategory.WORK],
    [
      {
        source: ScheduleSource.NOTION_TASK,
        sourceWorkspace: NotionWorkspace.WORK,
        category: ScheduleCategory.PERSONAL,
      },
      ScheduleCategory.PERSONAL,
    ],
    [
      {
        source: ScheduleSource.GITHUB_PR,
        sourceUrl: 'https://github.com/schoolbell-e/repo/pull/1',
        category: ScheduleCategory.PERSONAL,
      },
      ScheduleCategory.PERSONAL,
    ],
    [
      {
        source: ScheduleSource.NOTION_TASK,
        sourceWorkspace: NotionWorkspace.WORK,
      },
      ScheduleCategory.WORK,
    ],
    [
      {
        source: ScheduleSource.NOTION_TASK,
        sourceWorkspace: NotionWorkspace.PERSONAL,
      },
      ScheduleCategory.PERSONAL,
    ],
    [
      {
        source: ScheduleSource.GITHUB_PR,
        sourceUrl: 'https://github.com/SchoolBell-E/repo/pull/1',
      },
      ScheduleCategory.WORK,
    ],
    [
      {
        source: ScheduleSource.GITHUB_ISSUE,
        sourceUrl: 'https://github.com/JSL107/repo/issues/1',
      },
      ScheduleCategory.PERSONAL,
    ],
    [{ source: ScheduleSource.GITHUB_PR }, ScheduleCategory.PERSONAL],
    [{}, ScheduleCategory.PERSONAL],
    [{ source: ScheduleSource.SLACK_MENTION }, ScheduleCategory.PERSONAL],
    [
      { source: ScheduleSource.SLACK_MENTION, category: ScheduleCategory.WORK },
      ScheduleCategory.WORK,
    ],
  ])('입력 %o 에 대해 분류 %s 를 반환한다', (overrides, expected) => {
    expect(resolveScheduleCategory({ ...base, ...overrides })).toBe(expected);
  });
});
