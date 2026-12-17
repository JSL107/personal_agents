import { classifyWorkContext } from './classify-work-context';
import {
  WorkContextRuleEffect,
  WorkContextRuleSignal,
  WorkContextScope,
} from './work-context.type';
import {
  WorkClassificationInput,
  WorkDispositionTurn,
  WorkOwnership,
} from './work-disposition.type';

const input = (
  overrides: Partial<WorkClassificationInput> = {},
): WorkClassificationInput => ({
  personalRepository: false,
  authoredByOwner: false,
  assignedToOwner: false,
  confirmedOtherOwner: false,
  observed: true,
  ownerActionRequired: false,
  reviewRequested: false,
  signalRevision: 'revision-1',
  correction: null,
  repository: 'schoolbell-e/api',
  project: null,
  itemId: 'schoolbell-e/api#10',
  now: '2026-12-16T00:00:00Z',
  rules: [],
  ...overrides,
});

describe('업무 소유와 차례 판정', () => {
  it.each([
    [false, false, WorkOwnership.UNKNOWN],
    [true, false, WorkOwnership.MINE],
    [false, true, WorkOwnership.NOT_MINE],
    [true, true, WorkOwnership.UNKNOWN],
  ])(
    '작성자 또는 담당자와 다른 소유자 신호를 함께 판정한다: %s, %s',
    (mine, other, expected) => {
      const result = classifyWorkContext(
        input({ authoredByOwner: mine, confirmedOtherOwner: other }),
      );
      expect(result.ownership).toBe(expected);
    },
  );

  it.each([
    [false, false, WorkOwnership.UNKNOWN],
    [true, false, WorkOwnership.MINE],
    [false, true, WorkOwnership.NOT_MINE],
    [true, true, WorkOwnership.UNKNOWN],
  ])(
    '승인된 내 일과 내 일 아님 기준을 함께 판정한다: %s, %s',
    (mine, other, expected) => {
      const rule = {
        scope: WorkContextScope.REPOSITORY,
        scopeKey: 'schoolbell-e/api',
        signal: WorkContextRuleSignal.ALWAYS,
        effect: WorkContextRuleEffect.MINE,
        exceptions: [],
        expiresAt: null,
      };
      const rules = [
        ...(mine ? [rule] : []),
        ...(other ? [{ ...rule, effect: WorkContextRuleEffect.NOT_MINE }] : []),
      ];
      expect(classifyWorkContext(input({ rules })).ownership).toBe(expected);
    },
  );

  it('개인 PR은 내 일로 보되 리뷰어가 없다는 이유만으로 승인 대기로 보지 않는다', () => {
    const result = classifyWorkContext(input({ personalRepository: true }));
    expect(result.ownership).toBe(WorkOwnership.MINE);
    expect(result.turn).toBe(WorkDispositionTurn.UNKNOWN);
  });

  it('다른 사람의 PR을 검토한 뒤 응답을 기다려도 내 일 승인 대기로 표시하지 않는다', () => {
    const result = classifyWorkContext(
      input({ confirmedOtherOwner: true, reviewRequested: true }),
    );
    expect(result.ownership).toBe(WorkOwnership.NOT_MINE);
    expect(result.turn).toBe(WorkDispositionTurn.UNKNOWN);
  });

  it('내 PR에 수정할 일이 있으면 리뷰 요청과 함께 있어도 내 차례다', () => {
    const result = classifyWorkContext(
      input({
        authoredByOwner: true,
        ownerActionRequired: true,
        reviewRequested: true,
      }),
    );
    expect(result.ownership).toBe(WorkOwnership.MINE);
    expect(result.turn).toBe(WorkDispositionTurn.MY_ACTION);
  });

  it('내 PR의 명시적인 리뷰 요청이 관측되면 승인 대기로 분류한다', () => {
    const result = classifyWorkContext(
      input({ authoredByOwner: true, reviewRequested: true }),
    );
    expect(result.turn).toBe(WorkDispositionTurn.WAITING_APPROVAL);
  });

  it('관측에 실패하면 지난 리뷰 요청만으로 승인 대기를 확정하지 않는다', () => {
    const result = classifyWorkContext(
      input({ authoredByOwner: true, observed: false, reviewRequested: true }),
    );
    expect(result.turn).toBe(WorkDispositionTurn.UNKNOWN);
  });

  it('사용자 정정은 같은 신호 버전에서 우선하고 새 신호가 오면 다시 판정한다', () => {
    const correction = {
      ownership: WorkOwnership.MINE,
      turn: WorkDispositionTurn.WAITING_APPROVAL,
      signalRevision: 'revision-1',
    };
    expect(
      classifyWorkContext(input({ correction, ownerActionRequired: true }))
        .turn,
    ).toBe(WorkDispositionTurn.WAITING_APPROVAL);
    expect(
      classifyWorkContext(
        input({
          correction,
          signalRevision: 'revision-2',
          authoredByOwner: true,
          ownerActionRequired: true,
        }),
      ).turn,
    ).toBe(WorkDispositionTurn.MY_ACTION);
  });

  it('승인된 저장소 기준은 그 저장소에만 적용하고 충돌하면 소유를 확정하지 않는다', () => {
    const rule = {
      scope: WorkContextScope.REPOSITORY,
      scopeKey: 'schoolbell-e/api',
      signal: WorkContextRuleSignal.ALWAYS,
      effect: WorkContextRuleEffect.MINE,
      exceptions: [],
      expiresAt: null,
    };
    expect(classifyWorkContext(input({ rules: [rule] })).ownership).toBe(
      WorkOwnership.MINE,
    );
    expect(
      classifyWorkContext(
        input({ repository: 'schoolbell-e/other', rules: [rule] }),
      ).ownership,
    ).toBe(WorkOwnership.UNKNOWN);
    expect(
      classifyWorkContext(
        input({
          rules: [rule, { ...rule, effect: WorkContextRuleEffect.NOT_MINE }],
        }),
      ).ownership,
    ).toBe(WorkOwnership.UNKNOWN);
  });

  it('만료된 기준이나 명시적 예외가 있는 기준은 판정에 적용하지 않는다', () => {
    const rule = {
      scope: WorkContextScope.REPOSITORY,
      scopeKey: 'schoolbell-e/api',
      signal: WorkContextRuleSignal.ALWAYS,
      effect: WorkContextRuleEffect.MINE,
      exceptions: [],
      expiresAt: '2026-12-15T00:00:00Z',
    };
    expect(classifyWorkContext(input({ rules: [rule] })).ownership).toBe(
      WorkOwnership.UNKNOWN,
    );
    expect(
      classifyWorkContext(
        input({
          rules: [
            { ...rule, expiresAt: null, exceptions: ['schoolbell-e/api#10'] },
          ],
        }),
      ).ownership,
    ).toBe(WorkOwnership.UNKNOWN);
  });
});
