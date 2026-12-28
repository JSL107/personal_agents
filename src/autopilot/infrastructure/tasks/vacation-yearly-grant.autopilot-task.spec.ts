import { ConfigService } from '@nestjs/config';

import { stubOf } from '../../../common/testing/stub.helper';
import { holidayCalendarOf } from '../../../holiday/domain/business-calendar';
import { VacationYearlyGrantAutopilotTask } from './vacation-yearly-grant.autopilot-task';

const buildTask = (yearlyGrantedDays?: string) =>
  new VacationYearlyGrantAutopilotTask(
    stubOf<ConfigService>({
      get: jest.fn().mockReturnValue(yearlyGrantedDays),
    }),
    { load: async () => holidayCalendarOf(['2028-01-01']) },
  );

describe('VacationYearlyGrantAutopilotTask', () => {
  // UTC 로는 12/26(일)이지만 KST 로는 12/27(월) 이다.
  beforeEach(() =>
    jest.useFakeTimers().setSystemTime(new Date('2027-12-26T20:00:00Z')),
  );
  afterEach(() => jest.useRealTimers());

  it('다음 해 값이 없으면 알림을 보낸다', async () => {
    await expect(buildTask('2027:20').run()).resolves.toEqual({
      skip: false,
      summaryText: expect.stringContaining('2028년 연차'),
    });
  });

  it('다음 해 값이 있거나 설정을 쓰지 않으면 건너뛴다', async () => {
    await expect(buildTask('2027:20,2028:18').run()).resolves.toEqual({
      skip: true,
    });
    await expect(buildTask().run()).resolves.toEqual({ skip: true });
  });
});
