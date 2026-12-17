import { stubOf } from '../../common/testing/stub.helper';
import { PrismaService } from '../../prisma/prisma.service';
import { WorkGroupDecisionSaveStatus } from '../domain/port/work-group-decision.repository.port';
import { WorkGroupKind } from '../domain/work-group';
import {
  snapshotWorkGroupCandidate,
  WorkGroupDecisionChoice,
} from '../domain/work-group-decision';
import { WorkGroupDecisionPrismaRepository } from './work-group-decision.prisma.repository';

const revisions = [
  { scheduleItemId: 1, signalRevision: 'a'.repeat(64) },
  { scheduleItemId: 2, signalRevision: 'b'.repeat(64) },
];
const snapshot = snapshotWorkGroupCandidate({
  kind: WorkGroupKind.CANDIDATE,
  key: 'schedule:1,2',
  members: revisions,
});
if (!snapshot) {
  throw new Error('테스트 후보가 올바르지 않습니다.');
}
const input = {
  ownerUserId: 'U1',
  groupKey: 'schedule:1,2',
  memberDigest: snapshot.memberDigest,
  snapshotDigest: snapshot.snapshotDigest,
  choice: WorkGroupDecisionChoice.CONFIRMED,
  requestId: 'click-1',
  reportListId: 10,
  expectedVersion: 0,
};

describe('WorkGroupDecisionPrismaRepository', () => {
  const setup = () => {
    const requestFind = jest.fn().mockResolvedValue(null);
    const requestCreate = jest.fn().mockResolvedValue({});
    const decisionCreate = jest.fn().mockResolvedValue({});
    const decisionUpdate = jest.fn().mockResolvedValue({ count: 1 });
    const lockList = jest.fn().mockResolvedValue({ count: 1 });
    const findNewestList = jest.fn().mockResolvedValue({ id: 10 });
    const findEntries = jest
      .fn()
      .mockResolvedValue(
        revisions.map((member) => ({ ...member, observed: true })),
      );
    const updateEntries = jest.fn().mockResolvedValue({ count: 2 });
    const transaction = {
      dailyTodoList: { updateMany: lockList, findFirst: findNewestList },
      dailyTodoEntry: { findMany: findEntries, updateMany: updateEntries },
      workGroupDecision: { create: decisionCreate, updateMany: decisionUpdate },
      workGroupDecisionRequest: {
        findUnique: requestFind,
        create: requestCreate,
      },
    };
    const prisma = {
      $transaction: jest.fn(
        async (work: (client: typeof transaction) => Promise<unknown>) =>
          work(transaction),
      ),
      workGroupDecisionRequest: { findUnique: requestFind },
      workGroupDecision: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
    };
    const repository = new WorkGroupDecisionPrismaRepository(
      stubOf<PrismaService>(prisma),
    );
    return {
      repository,
      requestFind,
      requestCreate,
      decisionCreate,
      decisionUpdate,
      lockList,
      findNewestList,
      findEntries,
      updateEntries,
      decisionFindMany: prisma.workGroupDecision.findMany,
    };
  };

  it('소유자 목록을 잠그고 현재 원본 집합을 확인한 뒤 한 번 저장한다', async () => {
    const {
      repository,
      lockList,
      findEntries,
      decisionCreate,
      requestCreate,
      updateEntries,
    } = setup();
    expect(await repository.save(input)).toEqual({
      status: WorkGroupDecisionSaveStatus.APPLIED,
      version: 1,
    });
    expect(lockList).toHaveBeenCalledWith({
      where: { id: 10, slackUserId: 'U1', status: 'LISTED' },
      data: { status: 'LISTED' },
    });
    expect(findEntries).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          listId: 10,
          groupKey: 'schedule:1,2',
          groupKind: WorkGroupKind.CANDIDATE,
        },
      }),
    );
    expect(decisionCreate).toHaveBeenCalledTimes(1);
    expect(requestCreate).toHaveBeenCalledTimes(1);
    expect(updateEntries).toHaveBeenCalledWith({
      where: {
        listId: 10,
        groupKey: 'schedule:1,2',
        groupKind: WorkGroupKind.CANDIDATE,
        scheduleItemId: { in: [1, 2] },
      },
      data: { groupKind: WorkGroupKind.CONFIRMED },
    });
  });

  it('분리 선택은 그룹 필드만 해제해 원본 두 행을 유지한다', async () => {
    const { repository, updateEntries } = setup();
    const result = await repository.save({
      ...input,
      choice: WorkGroupDecisionChoice.SEPARATE,
    });
    expect(result.status).toBe(WorkGroupDecisionSaveStatus.APPLIED);
    expect(updateEntries).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { groupKey: null, groupKind: null },
      }),
    );
  });

  it('그룹 행 일부가 경합으로 바뀌면 거래를 실패 처리한다', async () => {
    const { repository, updateEntries, decisionCreate, requestCreate } =
      setup();
    updateEntries.mockResolvedValue({ count: 1 });
    expect(await repository.save(input)).toEqual({
      status: WorkGroupDecisionSaveStatus.STALE,
      version: null,
    });
    expect(decisionCreate).not.toHaveBeenCalled();
    expect(requestCreate).not.toHaveBeenCalled();
  });

  it('보고 목록이 바뀌었거나 원본 신호가 바뀌면 저장하지 않는다', async () => {
    const { repository, lockList, findEntries, decisionCreate, requestCreate } =
      setup();
    lockList.mockResolvedValueOnce({ count: 0 });
    expect(await repository.save(input)).toEqual({
      status: WorkGroupDecisionSaveStatus.STALE,
      version: null,
    });
    findEntries.mockResolvedValueOnce([
      { ...revisions[0], observed: true },
      { ...revisions[1], signalRevision: 'c'.repeat(64), observed: true },
    ]);
    expect(await repository.save(input)).toEqual({
      status: WorkGroupDecisionSaveStatus.STALE,
      version: null,
    });
    expect(decisionCreate).not.toHaveBeenCalled();
    expect(requestCreate).not.toHaveBeenCalled();
  });

  it('더 최근 아침 목록이 있으면 오래된 후보 결정을 거절한다', async () => {
    const { repository, findNewestList, decisionCreate, requestCreate } =
      setup();
    findNewestList.mockResolvedValue({ id: 11 });
    expect(await repository.save(input)).toEqual({
      status: WorkGroupDecisionSaveStatus.STALE,
      version: null,
    });
    expect(decisionCreate).not.toHaveBeenCalled();
    expect(requestCreate).not.toHaveBeenCalled();
  });

  it('확정 연결 목록은 요청 소유자와 CONFIRMED로만 조회한다', async () => {
    const { repository, decisionFindMany } = setup();
    decisionFindMany.mockResolvedValue([
      {
        ownerUserId: 'U1',
        groupKey: 'schedule:1,2',
        memberDigest: input.memberDigest,
        snapshotDigest: input.snapshotDigest,
        choice: WorkGroupDecisionChoice.CONFIRMED,
        version: 1,
      },
    ]);
    expect(await repository.listConfirmed({ ownerUserId: 'U1' })).toEqual([
      {
        ownerUserId: 'U1',
        groupKey: 'schedule:1,2',
        memberDigest: input.memberDigest,
        snapshotDigest: input.snapshotDigest,
        choice: WorkGroupDecisionChoice.CONFIRMED,
        version: 1,
      },
    ]);
    expect(decisionFindMany).toHaveBeenCalledWith({
      where: { ownerUserId: 'U1', choice: WorkGroupDecisionChoice.CONFIRMED },
      orderBy: { groupKey: 'asc' },
    });
  });

  it('동일 요청의 재시도는 이전 결과를 돌려주고 다른 내용 재사용은 거절한다', async () => {
    const { repository, requestFind, decisionCreate, requestCreate } = setup();
    requestFind.mockResolvedValue({
      ...input,
      appliedVersion: 1,
    });
    expect(await repository.save(input)).toEqual({
      status: WorkGroupDecisionSaveStatus.APPLIED,
      version: 1,
    });
    expect(
      await repository.save({
        ...input,
        choice: WorkGroupDecisionChoice.SEPARATE,
      }),
    ).toEqual({
      status: WorkGroupDecisionSaveStatus.CONFLICT,
      version: null,
    });
    expect(decisionCreate).not.toHaveBeenCalled();
    expect(requestCreate).not.toHaveBeenCalled();
  });
});
