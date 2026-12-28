import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { readYearlyGrantedDays } from '../../../agent/vacation/application/resolve-accrual-policy';
import {
  plainDateToIso,
  todayInKst,
} from '../../../agent/vacation/domain/plain-date';
import { buildYearlyGrantNotice } from '../../../agent/vacation/domain/yearly-grant-notice';
import {
  HOLIDAY_CALENDAR_PORT,
  HolidayCalendarPort,
} from '../../../holiday/domain/port/holiday-calendar.port';
import {
  AutopilotTask,
  AutopilotTaskResult,
} from '../../domain/autopilot-task.port';

@Injectable()
export class VacationYearlyGrantAutopilotTask implements AutopilotTask {
  readonly id = 'vacation-yearly-grant';

  constructor(
    private readonly config: ConfigService,
    @Inject(HOLIDAY_CALENDAR_PORT)
    private readonly holidayCalendar: HolidayCalendarPort,
  ) {}

  async run(): Promise<AutopilotTaskResult> {
    const calendar = await this.holidayCalendar.load();
    const notice = buildYearlyGrantNotice({
      today: todayInKst(new Date()),
      grantedDaysByYear: readYearlyGrantedDays(this.config),
      holidays: {
        isHoliday: (date) => calendar.holidayDates.has(plainDateToIso(date)),
      },
    });
    if (notice === null) {
      return { skip: true };
    }
    return { skip: false, summaryText: notice };
  }
}
