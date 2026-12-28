import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  AgentRunOutcome,
  AgentRunService,
} from '../../../agent-run/application/agent-run.service';
import { TriggerType } from '../../../agent-run/domain/agent-run.type';
import { DomainStatus } from '../../../common/exception/domain-status.enum';
import {
  HOLIDAY_CALENDAR_PORT,
  HolidayCalendarPort,
} from '../../../holiday/domain/port/holiday-calendar.port';
import { AgentType } from '../../../model-router/domain/model-router.type';
import { computeBalance } from '../domain/balance-calculator';
import { countBusinessDays } from '../domain/business-day-counter';
import {
  addDays,
  comparePlainDate,
  PlainDate,
  plainDateToIso,
} from '../domain/plain-date';
import {
  LEAVE_USAGE_REPOSITORY_PORT,
  LeaveUsageRepositoryPort,
} from '../domain/port/leave-usage.repository.port';
import { VacationException } from '../domain/vacation.exception';
import { RegisterLeaveResult } from '../domain/vacation.type';
import { VacationErrorCode } from '../domain/vacation-error-code.enum';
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

    // 사용분은 시작일이 속한 회기에서 전부 빠진다. 회기를 걸치면 다음 회기 몫까지 이번 회기에서 빠지므로 나눠 받는다.
    const startPeriod = policy.accrualFor(hireDate, startDate);
    if (comparePlainDate(endDate, startPeriod.periodEnd) > 0) {
      const periodEnd = plainDateToIso(startPeriod.periodEnd);
      const nextStart = plainDateToIso(addDays(startPeriod.periodEnd, 1));
      throw new VacationException({
        code: VacationErrorCode.INVALID_DATE_RANGE,
        message: `연차 기준이 바뀌는 날(${nextStart})을 걸친 휴가는 한 번에 등록할 수 없습니다. ${plainDateToIso(startDate)}~${periodEnd}, ${nextStart}~${plainDateToIso(endDate)} 두 건으로 나눠 등록해 주세요.`,
        status: DomainStatus.BAD_REQUEST,
      });
    }
    // 내년 휴가를 미리 등록하면 올해가 아니라 그 휴가가 빠지는 회기의 잔여를 보여준다.
    const currentPeriod = policy.accrualFor(hireDate, asOf);
    const isCurrentPeriod =
      comparePlainDate(startPeriod.periodStart, currentPeriod.periodStart) ===
      0;
    const balanceAsOf = isCurrentPeriod ? asOf : startDate;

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
        const balance = computeBalance({
          hireDate,
          asOf: balanceAsOf,
          policy,
          usages,
        });
        const result: RegisterLeaveResult = { registered, balance };
        return { result, modelUsed: 'deterministic', output: result };
      },
    });
  }
}
