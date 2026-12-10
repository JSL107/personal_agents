import { ConfigService } from '@nestjs/config';

import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import { stubOf } from '../../../common/testing/stub.helper';
import { holidayCalendarOf } from '../../../holiday/domain/business-calendar';
import { VacationException } from '../domain/vacation.exception';
import { LeaveUsagePrismaRepository } from '../infrastructure/leave-usage.prisma.repository';
import { RegisterLeaveUsecase } from './register-leave.usecase';

// 키별 설정값 — 키를 가리지 않고 같은 값을 돌려주면 선지급 일수 자리에 입사일 문자열이 들어간다.
const configFor =
  (values: Record<string, unknown> = {}) =>
  (key: string): unknown =>
    ({ VACATION_HIRE_DATE: '2024-01-15', ...values })[key];

describe('RegisterLeaveUsecase', () => {
  let configGet: jest.Mock;
  let save: jest.Mock;
  let findActiveByUser: jest.Mock;
  let execute: jest.Mock;
  let usecase: RegisterLeaveUsecase;

  beforeEach(() => {
    configGet = jest.fn(configFor());
    save = jest.fn(async (input) => ({
      id: 10,
      slackUserId: input.slackUserId,
      startDate: input.startDate,
      endDate: input.endDate,
      businessDays: input.businessDays,
      memo: input.memo ?? null,
      createdAt: new Date('2026-06-10T00:00:00.000Z'),
    }));
    findActiveByUser = jest.fn().mockResolvedValue([]);
    execute = jest.fn(async (input) => {
      const r = await input.run({ agentRunId: 8 });
      return { result: r.result, modelUsed: r.modelUsed, agentRunId: 8 };
    });
    usecase = new RegisterLeaveUsecase(
      stubOf<ConfigService>({ get: configGet }),
      stubOf<LeaveUsagePrismaRepository>({ save, findActiveByUser }),
      stubOf<AgentRunService>({ execute }),
      {
        load: async () =>
          holidayCalendarOf(['2026-09-24', '2026-09-25', '2026-09-26']),
      },
    );
  });

  it('1년차 선지급 설정 시 등록 후 잔여도 선지급 일수 기준 (부여 8 · 사용 1 → 잔여 7)', async () => {
    configGet.mockImplementation(
      configFor({
        VACATION_HIRE_DATE: '2026-04-06',
        VACATION_FIRST_YEAR_ADVANCE_DAYS: 8,
      }),
    );
    findActiveByUser.mockResolvedValue([
      {
        id: 10,
        slackUserId: 'U1',
        startDate: { year: 2026, month: 10, day: 19 },
        endDate: { year: 2026, month: 10, day: 19 },
        businessDays: 1,
        memo: null,
        createdAt: new Date('2026-10-07T00:00:00.000Z'),
      },
    ]);
    const outcome = await usecase.execute({
      slackUserId: 'U1',
      startDate: { year: 2026, month: 10, day: 19 },
      endDate: { year: 2026, month: 10, day: 19 },
      asOf: { year: 2026, month: 10, day: 7 },
    });
    expect(outcome.result.balance.grantedDays).toBe(8);
    expect(outcome.result.balance.remainingDays).toBe(7);
  });

  it('공휴일은 휴가 일수에서 뺀다 (추석 주 9/23~9/29 = 23·28·29 3영업일)', async () => {
    await usecase.execute({
      slackUserId: 'U1',
      startDate: { year: 2026, month: 9, day: 23 },
      endDate: { year: 2026, month: 9, day: 29 },
      asOf: { year: 2026, month: 9, day: 1 },
    });
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ businessDays: 3 }),
    );
  });

  it('영업일을 계산해 저장하고 갱신된 잔여 반환 (7/1~7/3 = 3영업일)', async () => {
    const result = await usecase.execute({
      slackUserId: 'U1',
      startDate: { year: 2026, month: 7, day: 1 },
      endDate: { year: 2026, month: 7, day: 3 },
      asOf: { year: 2026, month: 6, day: 10 },
    });
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ businessDays: 3, slackUserId: 'U1' }),
    );
    expect(result.result.registered.businessDays).toBe(3);
    expect(findActiveByUser).toHaveBeenCalled();
  });

  it('반차(fraction 0.5) 는 영업일을 0.5 로 저장 (평일 단일일)', async () => {
    const result = await usecase.execute({
      slackUserId: 'U1',
      startDate: { year: 2026, month: 6, day: 9 },
      endDate: { year: 2026, month: 6, day: 9 },
      asOf: { year: 2026, month: 6, day: 10 },
      fraction: 0.5,
    });
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ businessDays: 0.5 }),
    );
    expect(result.result.registered.businessDays).toBe(0.5);
  });

  it('범위 역전(start>end)은 VacationException, 저장 안 함', async () => {
    await expect(
      usecase.execute({
        slackUserId: 'U1',
        startDate: { year: 2026, month: 7, day: 3 },
        endDate: { year: 2026, month: 7, day: 1 },
        asOf: { year: 2026, month: 6, day: 10 },
      }),
    ).rejects.toBeInstanceOf(VacationException);
    expect(save).not.toHaveBeenCalled();
  });
});
