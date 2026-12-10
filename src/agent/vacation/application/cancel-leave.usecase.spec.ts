import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import { stubOf } from '../../../common/testing/stub.helper';
import {
  LEAVE_USAGE_REPOSITORY_PORT,
  LeaveUsageRepositoryPort,
} from '../domain/port/leave-usage.repository.port';
import { VacationException } from '../domain/vacation.exception';
import { CancelLeaveUsecase } from './cancel-leave.usecase';

// 키별 설정값 — 키를 가리지 않고 같은 값을 돌려주면 선지급 일수 자리에 입사일 문자열이 들어간다.
const configFor =
  (values: Record<string, unknown> = {}) =>
  (key: string): unknown =>
    ({ VACATION_HIRE_DATE: '2024-01-15', ...values })[key];

describe('CancelLeaveUsecase', () => {
  let configGet: jest.Mock;
  let softCancel: jest.Mock;
  let findActiveByUser: jest.Mock;
  let execute: jest.Mock;
  let usecase: CancelLeaveUsecase;

  beforeEach(() => {
    configGet = jest.fn(configFor());
    softCancel = jest.fn().mockResolvedValue(true);
    findActiveByUser = jest.fn().mockResolvedValue([]);
    execute = jest.fn(async (input) => {
      const r = await input.run({ agentRunId: 9 });
      return { result: r.result, modelUsed: r.modelUsed, agentRunId: 9 };
    });
    usecase = new CancelLeaveUsecase(
      stubOf<ConfigService>({ get: configGet }),
      stubOf<LeaveUsageRepositoryPort>({ softCancel, findActiveByUser }),
      stubOf<AgentRunService>({ execute }),
      () => new Date('2026-06-10T00:00:00.000Z'),
    );
  });

  it('존재하지 않거나 남의 것이면 USAGE_NOT_FOUND', async () => {
    softCancel.mockResolvedValue(false);
    await expect(
      usecase.execute({
        slackUserId: 'U1',
        usageId: 99,
        asOf: { year: 2026, month: 6, day: 10 },
      }),
    ).rejects.toBeInstanceOf(VacationException);
  });

  it('취소 성공 시 갱신 잔여 반환', async () => {
    const result = await usecase.execute({
      slackUserId: 'U1',
      usageId: 10,
      asOf: { year: 2026, month: 6, day: 10 },
    });
    expect(softCancel).toHaveBeenCalled();
    expect(result.result.canceledId).toBe(10);
  });

  it('1년차 선지급 설정 시 취소 후 잔여도 선지급 일수 기준 (부여 8 · 사용 0 → 잔여 8)', async () => {
    configGet.mockImplementation(
      configFor({
        VACATION_HIRE_DATE: '2026-04-06',
        VACATION_FIRST_YEAR_ADVANCE_DAYS: 8,
      }),
    );
    const result = await usecase.execute({
      slackUserId: 'U1',
      usageId: 10,
      asOf: { year: 2026, month: 10, day: 7 },
    });
    expect(result.result.balance.grantedDays).toBe(8);
    expect(result.result.balance.remainingDays).toBe(8);
  });
});

describe('CancelLeaveUsecase DI', () => {
  it('Nest 가 now 파라미터 주입 없이 provider 를 resolve 한다 (@Optional)', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        CancelLeaveUsecase,
        { provide: ConfigService, useValue: { get: configFor() } },
        { provide: LEAVE_USAGE_REPOSITORY_PORT, useValue: {} },
        { provide: AgentRunService, useValue: {} },
      ],
    }).compile();
    expect(moduleRef.get(CancelLeaveUsecase)).toBeDefined();
  });
});
