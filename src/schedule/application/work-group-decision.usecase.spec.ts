import { stubOf } from '../../common/testing/stub.helper';
import {
  WorkGroupDecisionRepositoryPort,
  WorkGroupDecisionSaveStatus,
} from '../domain/port/work-group-decision.repository.port';
import { WorkGroupKind } from '../domain/work-group';
import {
  CurrentWorkGroupCandidate,
  snapshotWorkGroupCandidate,
  WorkGroupDecisionChoice,
} from '../domain/work-group-decision';
import { ReadWorkGroupDecisionUsecase } from './read-work-group-decision.usecase';
import { SaveWorkGroupDecisionUsecase } from './save-work-group-decision.usecase';

const candidate: CurrentWorkGroupCandidate = {
  kind: WorkGroupKind.CANDIDATE,
  key: 'schedule:1,2',
  members: [
    { scheduleItemId: 1, signalRevision: 'a'.repeat(64) },
    { scheduleItemId: 2, signalRevision: 'b'.repeat(64) },
  ],
};

describe('같은 일 후보 결정', () => {
  const save = jest.fn();
  const findCurrent = jest.fn();
  const listConfirmed = jest.fn();
  const repository = stubOf<WorkGroupDecisionRepositoryPort>({
    save,
    findCurrent,
    listConfirmed,
  });
  const writer = new SaveWorkGroupDecisionUsecase(repository);
  const reader = new ReadWorkGroupDecisionUsecase(repository);

  beforeEach(() => {
    save.mockReset();
    findCurrent.mockReset();
    listConfirmed.mockReset();
  });

  it('현재 후보의 원본과 판본을 함께 저장하며 후보를 자동 확정하지 않는다', async () => {
    save.mockResolvedValue({
      status: WorkGroupDecisionSaveStatus.APPLIED,
      version: 1,
    });
    const result = await writer.execute({
      ownerUserId: 'U1',
      candidate,
      choice: WorkGroupDecisionChoice.CONFIRMED,
      requestId: 'request-1',
      reportListId: 10,
      expectedVersion: 0,
    });
    expect(result).toEqual({
      status: WorkGroupDecisionSaveStatus.APPLIED,
      version: 1,
    });
    expect(save).toHaveBeenCalledWith({
      ownerUserId: 'U1',
      groupKey: 'schedule:1,2',
      memberDigest: snapshotWorkGroupCandidate(candidate)?.memberDigest,
      snapshotDigest: snapshotWorkGroupCandidate(candidate)?.snapshotDigest,
      choice: WorkGroupDecisionChoice.CONFIRMED,
      requestId: 'request-1',
      reportListId: 10,
      expectedVersion: 0,
    });
  });

  it('같은 원본의 CI·리뷰 신호만 바뀌면 연결 결정을 유지한다', async () => {
    findCurrent.mockResolvedValue({
      ownerUserId: 'U1',
      groupKey: 'schedule:1,2',
      memberDigest: snapshotWorkGroupCandidate(candidate)?.memberDigest,
      snapshotDigest: snapshotWorkGroupCandidate(candidate)?.snapshotDigest,
      choice: WorkGroupDecisionChoice.SEPARATE,
      version: 1,
    });
    const changed = {
      ...candidate,
      members: [
        candidate.members[0],
        { scheduleItemId: 2, signalRevision: 'c'.repeat(64) },
      ],
    };
    expect(
      await reader.execute({ ownerUserId: 'U1', candidate: changed }),
    ).toEqual({
      choice: WorkGroupDecisionChoice.SEPARATE,
      version: 1,
    });
    expect(await reader.execute({ ownerUserId: 'U1', candidate })).toEqual({
      choice: WorkGroupDecisionChoice.SEPARATE,
      version: 1,
    });
  });

  it('다른 사용자 결정은 같은 그룹 키여도 적용하지 않는다', async () => {
    findCurrent.mockResolvedValue({
      ownerUserId: 'U2',
      groupKey: 'schedule:1,2',
      memberDigest: snapshotWorkGroupCandidate(candidate)?.memberDigest,
      snapshotDigest: snapshotWorkGroupCandidate(candidate)?.snapshotDigest,
      choice: WorkGroupDecisionChoice.CONFIRMED,
      version: 1,
    });
    expect(await reader.execute({ ownerUserId: 'U1', candidate })).toBeNull();
    expect(findCurrent).toHaveBeenCalledWith({
      ownerUserId: 'U1',
      groupKey: 'schedule:1,2',
    });
  });

  it('원본 PR 구성이 달라진 후보에는 이전 연결 결정을 적용하지 않는다', async () => {
    findCurrent.mockResolvedValue({
      ownerUserId: 'U1',
      groupKey: 'schedule:1,2',
      memberDigest: snapshotWorkGroupCandidate(candidate)?.memberDigest,
      snapshotDigest: snapshotWorkGroupCandidate(candidate)?.snapshotDigest,
      choice: WorkGroupDecisionChoice.CONFIRMED,
      version: 1,
    });
    const changed = {
      ...candidate,
      key: 'schedule:1,3',
      members: [
        candidate.members[0],
        { scheduleItemId: 3, signalRevision: 'c'.repeat(64) },
      ],
    };
    expect(
      await reader.execute({ ownerUserId: 'U1', candidate: changed }),
    ).toBeNull();
  });

  it('미관측 판본과 잘못된 키는 저장·재사용하지 않는다', async () => {
    const incomplete = {
      ...candidate,
      members: [
        candidate.members[0],
        { scheduleItemId: 2, signalRevision: '' },
      ],
    };
    await expect(
      writer.execute({
        ownerUserId: 'U1',
        candidate: incomplete,
        choice: WorkGroupDecisionChoice.CONFIRMED,
        requestId: 'request-2',
        reportListId: 10,
        expectedVersion: 0,
      }),
    ).rejects.toThrow();
    expect(
      await reader.execute({ ownerUserId: 'U1', candidate: incomplete }),
    ).toBeNull();
    expect(save).not.toHaveBeenCalled();
    expect(findCurrent).not.toHaveBeenCalled();
  });

  it('현재 원본 ID가 남은 사용자 확정 연결만 목록으로 돌려준다', async () => {
    const valid = {
      ownerUserId: 'U1',
      groupKey: 'schedule:1,2',
      memberDigest: snapshotWorkGroupCandidate(candidate)?.memberDigest,
      snapshotDigest: snapshotWorkGroupCandidate(candidate)?.snapshotDigest,
      choice: WorkGroupDecisionChoice.CONFIRMED,
      version: 1,
    };
    listConfirmed.mockResolvedValue([
      valid,
      { ...valid, groupKey: 'schedule:3,4', memberDigest: 'wrong' },
      { ...valid, ownerUserId: 'U2' },
      { ...valid, choice: WorkGroupDecisionChoice.SEPARATE },
    ]);
    const result = await reader.listConfirmed({
      ownerUserId: 'U1',
      currentItemIds: new Set([1, 2, 3, 4]),
    });
    expect(listConfirmed).toHaveBeenCalledWith({ ownerUserId: 'U1' });
    expect(result).toEqual([
      { groupKey: 'schedule:1,2', scheduleItemIds: [1, 2], version: 1 },
    ]);
  });

  it('원본 누락·겹치는 확정 결정은 적용하지 않는다', async () => {
    const valid = {
      ownerUserId: 'U1',
      groupKey: 'schedule:1,2',
      memberDigest: snapshotWorkGroupCandidate(candidate)?.memberDigest,
      snapshotDigest: snapshotWorkGroupCandidate(candidate)?.snapshotDigest,
      choice: WorkGroupDecisionChoice.CONFIRMED,
      version: 1,
    };
    listConfirmed.mockResolvedValue([valid]);
    expect(
      await reader.listConfirmed({
        ownerUserId: 'U1',
        currentItemIds: new Set([1]),
      }),
    ).toEqual([]);
    const overlapping = snapshotWorkGroupCandidate({
      kind: WorkGroupKind.CANDIDATE,
      key: 'schedule:1,3',
      members: [
        candidate.members[0],
        { scheduleItemId: 3, signalRevision: 'c'.repeat(64) },
      ],
    });
    listConfirmed.mockResolvedValue([
      valid,
      {
        ...valid,
        groupKey: 'schedule:1,3',
        memberDigest: overlapping?.memberDigest,
      },
    ]);
    expect(
      await reader.listConfirmed({
        ownerUserId: 'U1',
        currentItemIds: new Set([1, 2, 3]),
      }),
    ).toEqual([]);
  });
});
