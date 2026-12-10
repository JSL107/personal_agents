import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  AgentRunOutcome,
  AgentRunService,
} from '../../../agent-run/application/agent-run.service';
import { TriggerType } from '../../../agent-run/domain/agent-run.type';
import {
  HOLIDAY_CALENDAR_PORT,
  HolidayCalendarPort,
} from '../../../holiday/domain/port/holiday-calendar.port';
import { AgentType } from '../../../model-router/domain/model-router.type';
import { computeBalance } from '../domain/balance-calculator';
import { countBusinessDays } from '../domain/business-day-counter';
import { PlainDate, plainDateToIso } from '../domain/plain-date';
import {
  LEAVE_USAGE_REPOSITORY_PORT,
  LeaveUsageRepositoryPort,
} from '../domain/port/leave-usage.repository.port';
import { RegisterLeaveResult } from '../domain/vacation.type';
import { resolveAccrualPolicy } from './resolve-accrual-policy';
import { resolveHireDate } from './resolve-hire-date';

interface RegisterLeaveCommand {
  slackUserId: string;
  startDate: PlainDate;
  endDate: PlainDate;
  memo?: string;
  asOf: PlainDate;
  fraction?: number;
}

@Injectable()
export class RegisterLeaveUsecase {
  constructor(
    private readonly config: ConfigService,
    @Inject(LEAVE_USAGE_REPOSITORY_PORT)
    private readonly repository: LeaveUsageRepositoryPort,
    private readonly agentRunService: AgentRunService,
    @Inject(HOLIDAY_CALENDAR_PORT)
    private readonly holidayCalendar: HolidayCalendarPort,
  ) {}

  async execute({
    slackUserId,
    startDate,
    endDate,
    memo,
    asOf,
    fraction,
  }: RegisterLeaveCommand): Promise<AgentRunOutcome<RegisterLeaveResult>> {
    const hireDate = resolveHireDate(this.config);
    const policy = resolveAccrualPolicy(this.config);
    // 휴가는 법정 공휴일만 뺀다 — KRX 연말 휴장일(12/31)은 출근하는 날이라 센다.
    const calendar = await this.holidayCalendar.load();
    // 범위 역전 시 여기서 throw (저장 전).
    const businessDays =
      countBusinessDays(startDate, endDate, {
        isHoliday: (date) => calendar.holidayDates.has(plainDateToIso(date)),
      }) * (fraction ?? 1);

    return this.agentRunService.execute({
      agentType: AgentType.VACATION,
      triggerType: TriggerType.SLACK_COMMAND_VACATION,
      inputSnapshot: {
        slackUserId,
        action: 'REGISTER',
        startDate: plainDateToIso(startDate),
        endDate: plainDateToIso(endDate),
        businessDays,
      },
      evidence: [],
      run: async () => {
        const registered = await this.repository.save({
          slackUserId,
          startDate,
          endDate,
          businessDays,
          memo,
        });
        const usages = await this.repository.findActiveByUser(slackUserId);
        const balance = computeBalance({ hireDate, asOf, policy, usages });
        const result: RegisterLeaveResult = { registered, balance };
        return { result, modelUsed: 'deterministic', output: result };
      },
    });
  }
}
