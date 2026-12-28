import { ConfigService } from '@nestjs/config';

import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import { stubOf } from '../../../common/testing/stub.helper';
import { holidayCalendarOf } from '../../../holiday/domain/business-calendar';
import { LeaveUsageRepositoryPort } from '../domain/port/leave-usage.repository.port';
import { VacationException } from '../domain/vacation.exception';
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
      stubOf<LeaveUsageRepositoryPort>({ save, findActiveByUser }),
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

  describe('연도별 통보값 설정 (2027:20)', () => {
    const asOf = { year: 2026, month: 12, day: 28 };

    beforeEach(() => {
      configGet.mockImplementation(
        configFor({
          VACATION_HIRE_DATE: '2026-04-06',
          VACATION_FIRST_YEAR_ADVANCE_DAYS: 8,
          VACATION_YEARLY_GRANTED_DAYS: '2027:20',
        }),
      );
    });

    it('해를 걸친 휴가는 저장하지 않고 나눠 등록하라고 안내한다', async () => {
      await expect(
        usecase.execute({
          slackUserId: 'U1',
          startDate: { year: 2026, month: 12, day: 30 },
          endDate: { year: 2027, month: 1, day: 5 },
          asOf,
        }),
      ).rejects.toThrow('2026-12-30~2026-12-31, 2027-01-01~2027-01-05');
      expect(save).not.toHaveBeenCalled();
    });

    it.each([
      [{ year: 2026, month: 12, day: 30 }, 8],
      [{ year: 2027, month: 1, day: 15 }, 20],
    ])(
      '%j 등록 응답은 그 휴가가 빠지는 해의 부여 %d일을 보여준다',
      async (date, granted) => {
        const { result } = await usecase.execute({
          slackUserId: 'U1',
          startDate: date,
          endDate: date,
          asOf,
        });
        expect(result.balance.grantedDays).toBe(granted);
      },
    );

    it('통보값이 없는 해의 휴가도 저장된다', async () => {
      const date = { year: 2028, month: 1, day: 5 };
      const { result } = await usecase.execute({
        slackUserId: 'U1',
        startDate: date,
        endDate: date,
        asOf,
      });
      expect(save).toHaveBeenCalledTimes(1);
      expect(result.balance.remainingDays).toBeNull();
    });
  });
});
