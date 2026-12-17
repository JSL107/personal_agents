import { stubOf } from '../../common/testing/stub.helper';
import { WorkContextRepositoryPort } from '../../work-context/domain/port/work-context.repository.port';
import { WorkCorrectionChoice } from '../../work-context/domain/work-context.type';
import { ApplyWorkContextCorrectionsUsecase } from './apply-work-context-corrections.usecase';
import { ResolvedTurn } from './resolve-work-turns.usecase';

const current: ResolvedTurn = {
  turn: 'UNKNOWN',
  reason: null,
  observed: true,
  wait: null,
  signalRevision: 'github-v1',
};

describe('ApplyWorkContextCorrectionsUsecase', () => {
  const findLatestCorrection = jest.fn();
  const hasRedactedCorrectionRevision = jest.fn();
  const usecase = new ApplyWorkContextCorrectionsUsecase(
    stubOf<WorkContextRepositoryPort>({
      findLatestCorrection,
      hasRedactedCorrectionRevision,
    }),
  );
  const correction = (choice: WorkCorrectionChoice) => ({
    ownerUserId: 'U1',
    itemId: 'schedule:7',
    reportRunId: 12,
    requestId: 'request-1',
    expectedVersion: 0,
    version: 1,
    signalRevision: 'github-v1',
    choice,
    note: null,
  });

  beforeEach(() => {
    findLatestCorrection.mockReset();
    hasRedactedCorrectionRevision.mockReset().mockResolvedValue(false);
  });

  it('소유자와 항목 ID로 최신 정정을 읽고 내 차례를 적용한다', async () => {
    findLatestCorrection.mockResolvedValue(
      correction(WorkCorrectionChoice.MY_TURN),
    );
    const result = await usecase.execute({
      ownerId: 'U1',
      turns: new Map([[7, current]]),
    });
    expect(findLatestCorrection).toHaveBeenCalledWith({
      ownerUserId: 'U1',
      itemId: 'schedule:7',
    });
    expect(result.get(7)).toEqual({
      ...current,
      turn: 'MY_TURN',
      reason: null,
      wait: null,
      reviewers: [],
      notMine: false,
      corrected: true,
    });
  });

  it('남 차례와 내 일 아님을 서로 다른 의미로 보존한다', async () => {
    findLatestCorrection.mockResolvedValueOnce(
      correction(WorkCorrectionChoice.WAITING_OTHERS),
    );
    findLatestCorrection.mockResolvedValueOnce({
      ...correction(WorkCorrectionChoice.NOT_MINE),
      itemId: 'schedule:8',
    });
    const result = await usecase.execute({
      ownerId: 'U1',
      turns: new Map([
        [7, current],
        [8, { ...current, turn: 'MY_TURN' }],
      ]),
    });
    expect(result.get(7)).toMatchObject({
      turn: 'WAITING_OTHERS',
      wait: { label: '리뷰 대기', days: null },
      notMine: false,
      corrected: true,
    });
    expect(result.get(8)).toMatchObject({
      turn: 'MY_TURN',
      notMine: true,
      corrected: true,
    });
  });

  it('신호가 바뀌거나 소유자가 다르면 과거 정정을 무시한다', async () => {
    findLatestCorrection.mockResolvedValueOnce({
      ...correction(WorkCorrectionChoice.MY_TURN),
      signalRevision: 'github-v0',
    });
    findLatestCorrection.mockResolvedValueOnce({
      ...correction(WorkCorrectionChoice.NOT_MINE),
      ownerUserId: 'U2',
      itemId: 'schedule:8',
    });
    const turns = new Map<number, ResolvedTurn>([
      [7, current],
      [8, current],
    ]);
    const result = await usecase.execute({ ownerId: 'U1', turns });
    expect(result).toEqual(turns);
  });

  it('삭제된 같은 판본은 확인 필요로 바꾸고 다른 판본과 소유자는 유지한다', async () => {
    findLatestCorrection.mockResolvedValue(null);
    hasRedactedCorrectionRevision
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false);
    const result = await usecase.execute({
      ownerId: 'U1',
      turns: new Map([
        [7, { ...current, turn: 'MY_TURN' }],
        [8, { ...current, signalRevision: 'github-v2' }],
        [9, { ...current, turn: 'WAITING_OTHERS' }],
      ]),
    });
    expect(hasRedactedCorrectionRevision).toHaveBeenCalledWith({
      ownerUserId: 'U1',
      itemId: 'schedule:7',
      signalRevision: 'github-v1',
    });
    expect(result.get(7)).toMatchObject({
      turn: 'UNKNOWN',
      observed: false,
    });
    expect(result.get(8)).toMatchObject({ signalRevision: 'github-v2' });
    expect(result.get(9)).toMatchObject({ turn: 'WAITING_OTHERS' });
  });

  it('같은 판본의 새 유효한 정정은 삭제 이력보다 우선한다', async () => {
    findLatestCorrection.mockResolvedValue(
      correction(WorkCorrectionChoice.WAITING_OTHERS),
    );
    hasRedactedCorrectionRevision.mockResolvedValue(true);
    const result = await usecase.execute({
      ownerId: 'U1',
      turns: new Map([[7, current]]),
    });
    expect(result.get(7)).toMatchObject({ turn: 'WAITING_OTHERS' });
    expect(hasRedactedCorrectionRevision).not.toHaveBeenCalled();
  });

  it('미관측 또는 판본 누락이면 조회하지 않고 기존 판정을 둔다', async () => {
    const turns = new Map<number, ResolvedTurn>([
      [7, { ...current, observed: false }],
      [8, { ...current, signalRevision: undefined }],
    ]);
    const result = await usecase.execute({ ownerId: 'U1', turns });
    expect(findLatestCorrection).not.toHaveBeenCalled();
    expect(result).toEqual(turns);
  });

  it('한 항목의 조회 실패는 다른 항목의 정정을 막지 않는다', async () => {
    findLatestCorrection.mockRejectedValueOnce(new Error('DB unavailable'));
    findLatestCorrection.mockResolvedValueOnce({
      ...correction(WorkCorrectionChoice.NOT_MINE),
      itemId: 'schedule:8',
    });
    const result = await usecase.execute({
      ownerId: 'U1',
      turns: new Map([
        [7, current],
        [8, current],
      ]),
    });
    expect(result.get(7)).toMatchObject({ turn: 'UNKNOWN', observed: false });
    expect(result.get(8)).toMatchObject({ notMine: true });
  });

  it('소유자가 없으면 저장된 정정을 읽지 않는다', async () => {
    const result = await usecase.execute({
      ownerId: null,
      turns: new Map([[7, current]]),
    });
    expect(findLatestCorrection).not.toHaveBeenCalled();
    expect(result.get(7)).toEqual(current);
  });
});
