import { ConfigService } from '@nestjs/config';

import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import { stubOf } from '../../../common/testing/stub.helper';
import { PlainDate } from '../domain/plain-date';
import { LeaveUsageRepositoryPort } from '../domain/port/leave-usage.repository.port';
import { VacationException } from '../domain/vacation.exception';
import { CalculateBalanceUsecase } from './calculate-balance.usecase';

// 키별 설정값 — 키를 가리지 않고 같은 값을 돌려주면 선지급 일수 자리에 입사일 문자열이 들어간다.
const configFor =
  (values: Record<string, unknown> = {}) =>
  (key: string): unknown =>
    ({ VACATION_HIRE_DATE: '2024-01-15', ...values })[key];

describe('CalculateBalanceUsecase', () => {
  let configGet: jest.Mock;
  let findActiveByUser: jest.Mock;
  let execute: jest.Mock;
  let usecase: CalculateBalanceUsecase;

  beforeEach(() => {
    configGet = jest.fn(configFor());
    findActiveByUser = jest.fn().mockResolvedValue([
      {
        id: 1,
        slackUserId: 'U1',
        startDate: { year: 2026, month: 3, day: 2 },
        endDate: { year: 2026, month: 3, day: 6 },
        businessDays: 5,
        memo: null,
        createdAt: new Date('2026-03-01T00:00:00.000Z'),
      },
    ]);
    execute = jest.fn(async (input) => {
      const r = await input.run({ agentRunId: 7 });
      return { result: r.result, modelUsed: r.modelUsed, agentRunId: 7 };
    });
    usecase = new CalculateBalanceUsecase(
      stubOf<ConfigService>({ get: configGet }),
      stubOf<LeaveUsageRepositoryPort>({ findActiveByUser }),
      stubOf<AgentRunService>({ execute }),
    );
  });

  it('VACATION_HIRE_DATE 미설정 시 HIRE_DATE_NOT_CONFIGURED', async () => {
    configGet.mockReturnValue(undefined);
    await expect(
      usecase.execute({
        slackUserId: 'U1',
        asOf: { year: 2026, month: 6, day: 10 },
      }),
    ).rejects.toBeInstanceOf(VacationException);
    expect(findActiveByUser).not.toHaveBeenCalled();
  });

  it('현재 회기 잔여 계산 (부여 15, 사용 5 → 잔여 10)', async () => {
    const result = await usecase.execute({
      slackUserId: 'U1',
      asOf: { year: 2026, month: 6, day: 10 },
    });
    expect(result.result.grantedDays).toBe(15);
    expect(result.result.usedDays).toBe(5);
    expect(result.result.remainingDays).toBe(10);
  });

  it('1년차 선지급 설정 시 부여는 선지급 일수로 고정 (월 발생분 6일 대신 8일)', async () => {
    configGet.mockImplementation(
      configFor({
        VACATION_HIRE_DATE: '2026-04-06',
        VACATION_FIRST_YEAR_ADVANCE_DAYS: 8,
      }),
    );
    const result = await usecase.execute({
      slackUserId: 'U1',
      asOf: { year: 2026, month: 10, day: 7 },
    });
    expect(result.result.grantedDays).toBe(8);
    expect(result.result.remainingDays).toBe(8);
  });

  it('선지급 설정은 2년차 이후 부여(15일)에 영향을 주지 않는다', async () => {
    configGet.mockImplementation(
      configFor({ VACATION_FIRST_YEAR_ADVANCE_DAYS: 8 }),
    );
    const result = await usecase.execute({
      slackUserId: 'U1',
      asOf: { year: 2026, month: 6, day: 10 },
    });
    expect(result.result.grantedDays).toBe(15);
  });

  describe('연도별 통보값 설정 (2027:20)', () => {
    beforeEach(() => {
      configGet.mockImplementation(
        configFor({
          VACATION_HIRE_DATE: '2026-04-06',
          VACATION_FIRST_YEAR_ADVANCE_DAYS: 8,
          VACATION_YEARLY_GRANTED_DAYS: '2027:20,2028:18.5',
        }),
      );
      const usage = (id: number, date: PlainDate, businessDays: number) => ({
        id,
        slackUserId: 'U1',
        startDate: date,
        endDate: date,
        businessDays,
        memo: null,
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
      });
      findActiveByUser.mockResolvedValue([
        usage(1, { year: 2026, month: 12, day: 4 }, 5),
        usage(2, { year: 2027, month: 1, day: 15 }, 1),
      ]);
    });

    it.each([
      // 새해 휴가를 미리 등록해도 올해 잔여에서 빠지지 않는다.
      [{ year: 2026, month: 12, day: 31 }, 8, 5, 3],
      [{ year: 2027, month: 1, day: 1 }, 20, 1, 19],
      // 입사 1주년에 다시 초기화되지 않는다.
      [{ year: 2027, month: 4, day: 6 }, 20, 1, 19],
      [{ year: 2028, month: 1, day: 1 }, 18.5, 0, 18.5],
    ])('%j → 부여 %d, 사용 %d, 잔여 %d', async (asOf, granted, used, left) => {
      const { result } = await usecase.execute({ slackUserId: 'U1', asOf });
      expect(result.grantedDays).toBe(granted);
      expect(result.usedDays).toBe(used);
      expect(result.remainingDays).toBe(left);
      expect(result.periodEnd).toEqual({
        year: asOf.year,
        month: 12,
        day: 31,
      });
    });

    it('전환 뒤 통보값이 없는 해는 입사일 계산 대신 미입력(null)이다', async () => {
      const { result } = await usecase.execute({
        slackUserId: 'U1',
        asOf: { year: 2029, month: 1, day: 2 },
      });
      expect(result).toMatchObject({
        grantedDays: null,
        remainingDays: null,
        periodStart: { year: 2029, month: 1, day: 1 },
        periodEnd: { year: 2029, month: 12, day: 31 },
      });
    });
  });

  it('결정론 경로라 modelUsed=deterministic 로 audit', async () => {
    await usecase.execute({
      slackUserId: 'U1',
      asOf: { year: 2026, month: 6, day: 10 },
    });
    const call = execute.mock.calls[0][0];
    expect(call.agentType).toBe('VACATION');
    expect(call.triggerType).toBe('SLACK_COMMAND_VACATION');
    const runResult = await call.run({ agentRunId: 1 });
    expect(runResult.modelUsed).toBe('deterministic');
  });
});
