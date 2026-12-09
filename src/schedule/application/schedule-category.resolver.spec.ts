import { ConfigService } from '@nestjs/config';

import { stubOf } from '../../common/testing/stub.helper';
import { ScheduleCategory, ScheduleSource } from '../domain/schedule.type';
import { buildScheduleItemRecord } from '../domain/schedule-item.fixture';
import { ScheduleCategoryResolver } from './schedule-category.resolver';

describe('ScheduleCategoryResolver', () => {
  it('설정의 owner 쉼표와 공백을 해석해 GitHub 일정의 업무 분류를 돌려준다', () => {
    const config = {
      get: jest.fn().mockReturnValue(' other, schoolbell-e , '),
    };
    const resolver = new ScheduleCategoryResolver(
      stubOf<ConfigService>(config),
    );
    const source = buildScheduleItemRecord({
      source: ScheduleSource.GITHUB_PR,
      sourceUrl: 'https://github.com/SchoolBell-E/repo/pull/1',
    });
    const resolved = resolver.withCategory(source);
    expect(resolved.category).toBe(ScheduleCategory.WORK);
    expect(source.category).toBeUndefined();
    expect(config.get).toHaveBeenCalledWith('SCHEDULE_WORK_GITHUB_OWNERS');
  });

  it('설정이 없으면 GitHub 일정은 개인으로 해석한다', () => {
    const config = { get: jest.fn().mockReturnValue(undefined) };
    const resolver = new ScheduleCategoryResolver(
      stubOf<ConfigService>(config),
    );
    const items = resolver.withCategories([
      buildScheduleItemRecord({
        source: ScheduleSource.GITHUB_PR,
        sourceUrl: 'https://github.com/schoolbell-e/repo/pull/1',
      }),
    ]);
    expect(items[0].category).toBe(ScheduleCategory.PERSONAL);
  });
});
