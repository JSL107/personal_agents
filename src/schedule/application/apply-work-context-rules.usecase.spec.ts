import { WorkContextRepositoryPort } from '../../work-context/domain/port/work-context.repository.port';
import {
  WorkContextRule,
  WorkContextRuleEffect,
  WorkContextRuleSignal,
  WorkContextScope,
} from '../../work-context/domain/work-context.type';
import { ScheduleSource } from '../domain/schedule.type';
import { buildScheduleItemRecord } from '../domain/schedule-item.fixture';
import { ApplyWorkContextRulesUsecase } from './apply-work-context-rules.usecase';
import { ResolvedTurn } from './resolve-work-turns.usecase';

const now = new Date('2026-12-16T05:00:00Z');
const item = buildScheduleItemRecord({
  id: 10,
  slackUserId: 'U1',
  source: ScheduleSource.GITHUB_PR,
  sourceKey: 'https://github.com/schoolbell-e/api/pull/10',
});
const signal: ResolvedTurn = {
  turn: 'MY_TURN',
  reason: 'CI 실패',
  observed: true,
  wait: null,
  signalRevision: 'revision-1',
};
const rule = (overrides: Partial<WorkContextRule> = {}): WorkContextRule => ({
  scope: WorkContextScope.REPOSITORY,
  scopeKey: 'schoolbell-e/api',
  signal: WorkContextRuleSignal.ALWAYS,
  effect: WorkContextRuleEffect.NOT_MINE,
  exceptions: [],
  expiresAt: null,
  ...overrides,
});

const createUsecase = (rules: WorkContextRule[]) => {
  const findActive = jest.fn().mockResolvedValue({
    version: 1,
    document: { entries: [], rules },
  });
  const repository = { findActive } as unknown as WorkContextRepositoryPort;
  const usecase = new ApplyWorkContextRulesUsecase(repository);
  return { usecase, findActive };
};

describe('ApplyWorkContextRulesUsecase', () => {
  it('승인된 저장소 소유 규칙이 GitHub 내 차례 신호보다 우선한다', async () => {
    const { usecase, findActive } = createUsecase([rule()]);
    const result = await usecase.execute({
      ownerId: 'U1',
      items: [item],
      signals: new Map([[item.id, signal]]),
      now,
    });

    expect(findActive).toHaveBeenCalledWith({ ownerUserId: 'U1' });
    expect(result.get(10)).toEqual(
      expect.objectContaining({
        turn: 'UNKNOWN',
        notMine: true,
        reason: null,
      }),
    );
  });

  it('유효한 항목 정정은 상충하는 승인 규칙보다 우선한다', async () => {
    const { usecase } = createUsecase([rule()]);
    const corrected: ResolvedTurn = { ...signal, corrected: true };
    const result = await usecase.execute({
      ownerId: 'U1',
      items: [item],
      signals: new Map([[10, corrected]]),
      now,
    });
    expect(result.get(10)).toEqual(corrected);
  });

  it('상충하는 승인 규칙은 내 차례로 확정하지 않고 확인 필요로 둔다', async () => {
    const mine = rule({
      scope: WorkContextScope.GLOBAL,
      scopeKey: null,
      effect: WorkContextRuleEffect.MINE,
    });
    const { usecase } = createUsecase([rule(), mine]);
    const result = await usecase.execute({
      ownerId: 'U1',
      items: [item],
      signals: new Map([[10, signal]]),
      now,
    });
    expect(result.get(10)).toEqual(
      expect.objectContaining({ turn: 'UNKNOWN', notMine: false }),
    );
  });

  it('만료·예외·다른 저장소의 규칙은 원래 판정을 바꾸지 않는다', async () => {
    const { usecase } = createUsecase([
      rule({ expiresAt: '2026-12-15T00:00:00Z' }),
      rule({ exceptions: ['schedule:10'] }),
      rule({ scopeKey: 'schoolbell-e/other' }),
    ]);
    const result = await usecase.execute({
      ownerId: 'U1',
      items: [item],
      signals: new Map([[10, signal]]),
      now,
    });
    expect(result.get(10)).toEqual(signal);
  });

  it('프로젝트와 작성자 증거가 없으면 그 조건의 규칙을 적용하지 않는다', async () => {
    const { usecase } = createUsecase([
      rule({ scope: WorkContextScope.PROJECT, scopeKey: '교내 쿠폰' }),
      rule({ signal: WorkContextRuleSignal.AUTHORED_BY_OWNER }),
    ]);
    const result = await usecase.execute({
      ownerId: 'U1',
      items: [item],
      signals: new Map([[10, signal]]),
      now,
    });
    expect(result.get(10)).toEqual(signal);
  });

  it('관측 부족이면 소유 규칙이 있어도 내 차례라고 확정하지 않는다', async () => {
    const { usecase } = createUsecase([
      rule({
        scope: WorkContextScope.GLOBAL,
        scopeKey: null,
        effect: WorkContextRuleEffect.MINE,
      }),
    ]);
    const unobserved: ResolvedTurn = { ...signal, observed: false };
    const result = await usecase.execute({
      ownerId: 'U1',
      items: [item],
      signals: new Map([[10, unobserved]]),
      now,
    });
    expect(result.get(10)).toEqual(
      expect.objectContaining({ turn: 'UNKNOWN', observed: false }),
    );
  });

  it('다른 owner 항목이나 소유자를 모를 때 노트를 적용하지 않는다', async () => {
    const { usecase, findActive } = createUsecase([rule()]);
    const otherItem = buildScheduleItemRecord({ ...item, slackUserId: 'U2' });
    const other = await usecase.execute({
      ownerId: 'U1',
      items: [otherItem],
      signals: new Map([[10, signal]]),
      now,
    });
    const missingOwner = await usecase.execute({
      ownerId: null,
      items: [item],
      signals: new Map([[10, signal]]),
      now,
    });
    expect(other.get(10)).toEqual(signal);
    expect(missingOwner.get(10)).toEqual(signal);
    expect(findActive).toHaveBeenCalledTimes(1);
  });

  it('승인 노트 읽기 실패 시 정정되지 않은 항목을 확인 필요로 둔다', async () => {
    const { usecase, findActive } = createUsecase([rule()]);
    findActive.mockRejectedValue(new Error('DB 장애'));
    const corrected: ResolvedTurn = { ...signal, corrected: true };
    const result = await usecase.execute({
      ownerId: 'U1',
      items: [item, buildScheduleItemRecord({ ...item, id: 11 })],
      signals: new Map([
        [10, signal],
        [11, corrected],
      ]),
      now,
    });
    expect(result.get(10)).toEqual(
      expect.objectContaining({
        turn: 'UNKNOWN',
        observed: false,
        signalRevision: undefined,
        workContextUnavailable: true,
      }),
    );
    expect(result.get(11)).toEqual(corrected);
  });
});
