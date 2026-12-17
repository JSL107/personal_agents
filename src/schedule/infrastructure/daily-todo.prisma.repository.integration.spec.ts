import { randomUUID } from 'node:crypto';

import { PrismaClient } from '@prisma/client';

import { stubOf } from '../../common/testing/stub.helper';
import { PrismaService } from '../../prisma/prisma.service';
import { DeleteWorkCorrectionUsecase } from '../../work-context/application/delete-work-correction.usecase';
import { WorkContextUnitOfWorkPort } from '../../work-context/domain/port/work-context.unit-of-work.port';
import { WorkCorrectionChoice } from '../../work-context/domain/work-context.type';
import { WorkContextPrismaUnitOfWork } from '../../work-context/infrastructure/work-context.prisma.unit-of-work';
import { DailyTodoEntryInput } from '../domain/daily-todo.type';
import { WorkGroupKind } from '../domain/work-group';
import {
  snapshotWorkGroupCandidate,
  WorkGroupDecisionChoice,
} from '../domain/work-group-decision';
import { DailyTodoPrismaRepository } from './daily-todo.prisma.repository';
import { WorkGroupDecisionPrismaRepository } from './work-group-decision.prisma.repository';

const describeDatabase = process.env.WORK_CONTEXT_TEST_DATABASE_URL
  ? describe
  : describe.skip;

describeDatabase('아침 목록 저장과 정정 삭제의 실제 DB 경합', () => {
  const databaseUrl =
    process.env.WORK_CONTEXT_TEST_DATABASE_URL ??
    'postgresql://test:test@127.0.0.1:1/work_context_test';
  const parsed = new URL(databaseUrl);
  if (
    parsed.hostname !== '127.0.0.1' ||
    parsed.pathname !== '/work_context_test'
  ) {
    throw new Error('정정 경합 테스트는 격리된 로컬 테스트 DB만 허용합니다.');
  }
  const client = new PrismaClient({
    datasources: { db: { url: databaseUrl } },
  });
  const ownerUserId = `daily-correction-test-${randomUUID()}`;
  const repository = new DailyTodoPrismaRepository(
    stubOf<PrismaService>(client),
  );
  const groupRepository = new WorkGroupDecisionPrismaRepository(
    stubOf<PrismaService>(client),
  );
  const unitOfWork = new WorkContextPrismaUnitOfWork(
    stubOf<PrismaService>(client),
  );
  const deleteCorrection = new DeleteWorkCorrectionUsecase(
    stubOf<WorkContextUnitOfWorkPort>(unitOfWork),
  );

  beforeEach(async () => {
    await client.workGroupDecisionRequest.deleteMany({
      where: { ownerUserId },
    });
    await client.workGroupDecision.deleteMany({ where: { ownerUserId } });
    await client.dailyTodoList.deleteMany({
      where: { slackUserId: ownerUserId },
    });
    await client.workContextCorrection.deleteMany({ where: { ownerUserId } });
    await client.workContextCorrectionHead.deleteMany({
      where: { ownerUserId },
    });
    await client.scheduleItem.deleteMany({
      where: { slackUserId: ownerUserId },
    });
  });

  afterAll(async () => {
    await client.workGroupDecisionRequest.deleteMany({
      where: { ownerUserId },
    });
    await client.workGroupDecision.deleteMany({ where: { ownerUserId } });
    await client.dailyTodoList.deleteMany({
      where: { slackUserId: ownerUserId },
    });
    await client.workContextCorrection.deleteMany({ where: { ownerUserId } });
    await client.workContextCorrectionHead.deleteMany({
      where: { ownerUserId },
    });
    await client.scheduleItem.deleteMany({
      where: { slackUserId: ownerUserId },
    });
    await client.$disconnect();
  });

  const seed = async () => {
    const [item, other] = await Promise.all([
      client.scheduleItem.create({
        data: {
          slackUserId: ownerUserId,
          title: '지울 정정',
          status: 'IN_PROGRESS',
        },
      }),
      client.scheduleItem.create({
        data: {
          slackUserId: ownerUserId,
          title: '다른 항목',
          status: 'IN_PROGRESS',
        },
      }),
    ]);
    const report = await client.dailyTodoList.create({
      data: {
        slackUserId: ownerUserId,
        kstDate: '2026-12-15',
        status: 'LISTED',
        entries: {
          create: [
            {
              scheduleItemId: item.id,
              signalRevision: 'revision-1',
              turn: WorkCorrectionChoice.MY_TURN,
              observed: true,
              position: 0,
            },
            {
              scheduleItemId: other.id,
              signalRevision: 'other-revision',
              turn: WorkCorrectionChoice.WAITING_OTHERS,
              observed: true,
              position: 1,
            },
          ],
        },
      },
    });
    const itemId = `schedule:${item.id}`;
    await client.workContextCorrectionHead.create({
      data: { ownerUserId, itemId, version: 1 },
    });
    await client.workContextCorrection.create({
      data: {
        ownerUserId,
        itemId,
        reportRunId: report.id,
        requestId: `saved-${item.id}`,
        version: 1,
        signalRevision: 'revision-1',
        choice: WorkCorrectionChoice.MY_TURN,
        note: '지울 설명',
      },
    });
    return { item, other, report, itemId };
  };

  const staleEntries = (itemId: number, otherId: number) => [
    {
      scheduleItemId: itemId,
      signalRevision: 'revision-1',
      turn: WorkCorrectionChoice.MY_TURN,
      observed: true,
      position: 0,
    },
    {
      scheduleItemId: otherId,
      signalRevision: 'other-revision',
      turn: WorkCorrectionChoice.WAITING_OTHERS,
      observed: true,
      position: 1,
    },
  ];

  const seedGroup = async () => {
    const [first, second] = await Promise.all([
      client.scheduleItem.create({
        data: {
          slackUserId: ownerUserId,
          title: '개발 PR',
          status: 'IN_PROGRESS',
        },
      }),
      client.scheduleItem.create({
        data: {
          slackUserId: ownerUserId,
          title: '운영 PR',
          status: 'IN_PROGRESS',
        },
      }),
    ]);
    const members = [first.id, second.id]
      .sort((left, right) => left - right)
      .map((scheduleItemId, index) => ({
        scheduleItemId,
        signalRevision: index === 0 ? 'a'.repeat(64) : 'b'.repeat(64),
      }));
    const groupKey = `schedule:${members.map((member) => member.scheduleItemId).join(',')}`;
    const snapshot = snapshotWorkGroupCandidate({
      kind: WorkGroupKind.CANDIDATE,
      key: groupKey,
      members,
    });
    if (!snapshot) {
      throw new Error('테스트 후보 구성 오류');
    }
    const entries: DailyTodoEntryInput[] = members.map((member, position) => ({
      ...member,
      turn: WorkCorrectionChoice.MY_TURN,
      observed: true,
      position,
      groupKey,
      groupKind: WorkGroupKind.CANDIDATE,
    }));
    const report = await client.dailyTodoList.create({
      data: {
        slackUserId: ownerUserId,
        kstDate: '2026-12-15',
        status: 'LISTED',
        entries: { create: entries },
      },
    });
    return { groupKey, snapshot, entries, report };
  };

  const decideGroup = async (
    seeded: Awaited<ReturnType<typeof seedGroup>>,
    choice: WorkGroupDecisionChoice,
  ) =>
    groupRepository.save({
      ownerUserId,
      groupKey: seeded.groupKey,
      memberDigest: seeded.snapshot.memberDigest,
      snapshotDigest: seeded.snapshot.snapshotDigest,
      reportListId: seeded.report.id,
      requestId: `decision-${choice}`,
      choice,
      expectedVersion: 0,
    });

  it('확정과 오래 계산한 같은 날짜 저장이 겹쳐도 후보로 되돌아가지 않는다', async () => {
    const seeded = await seedGroup();
    const [decision] = await Promise.all([
      decideGroup(seeded, WorkGroupDecisionChoice.CONFIRMED),
      repository.replaceForDate({
        slackUserId: ownerUserId,
        kstDate: '2026-12-15',
        status: 'LISTED',
        entries: seeded.entries,
      }),
    ]);
    expect(decision.status).toBe('APPLIED');
    const saved = await repository.findForDate({
      slackUserId: ownerUserId,
      kstDate: '2026-12-15',
    });
    expect(saved?.entries.map((entry) => entry.groupKind)).toEqual([
      WorkGroupKind.CONFIRMED,
      WorkGroupKind.CONFIRMED,
    ]);
  });

  it('분리 결정은 같은 원본의 새 신호 판본에도 유지하되 구성 변경에는 적용하지 않는다', async () => {
    const seeded = await seedGroup();
    expect(
      (await decideGroup(seeded, WorkGroupDecisionChoice.SEPARATE)).status,
    ).toBe('APPLIED');
    await repository.replaceForDate({
      slackUserId: ownerUserId,
      kstDate: '2026-12-16',
      status: 'LISTED',
      entries: seeded.entries,
    });
    const separated = await repository.findForDate({
      slackUserId: ownerUserId,
      kstDate: '2026-12-16',
    });
    expect(separated?.entries.every((entry) => !entry.groupKey)).toBe(true);

    await repository.replaceForDate({
      slackUserId: ownerUserId,
      kstDate: '2026-12-17',
      status: 'LISTED',
      entries: seeded.entries.map((entry) => ({
        ...entry,
        signalRevision: 'c'.repeat(64),
      })),
    });
    const changed = await repository.findForDate({
      slackUserId: ownerUserId,
      kstDate: '2026-12-17',
    });
    expect(changed?.entries.every((entry) => !entry.groupKey)).toBe(true);

    const third = await client.scheduleItem.create({
      data: {
        slackUserId: ownerUserId,
        title: '다른 원본',
        status: 'IN_PROGRESS',
      },
    });
    await repository.replaceForDate({
      slackUserId: ownerUserId,
      kstDate: '2026-12-18',
      status: 'LISTED',
      entries: [
        seeded.entries[0],
        { ...seeded.entries[1], scheduleItemId: third.id },
      ],
    });
    const changedMembers = await repository.findForDate({
      slackUserId: ownerUserId,
      kstDate: '2026-12-18',
    });
    expect(changedMembers?.entries.map((entry) => entry.groupKind)).toEqual([
      WorkGroupKind.CANDIDATE,
      WorkGroupKind.CANDIDATE,
    ]);
  });

  it('확정된 동일 원본 쌍은 다음 날 신호 판본이 바뀌어도 확정을 보존한다', async () => {
    const seeded = await seedGroup();
    expect(
      (await decideGroup(seeded, WorkGroupDecisionChoice.CONFIRMED)).status,
    ).toBe('APPLIED');
    await repository.replaceForDate({
      slackUserId: ownerUserId,
      kstDate: '2026-12-16',
      status: 'LISTED',
      entries: seeded.entries.map((entry) => ({
        ...entry,
        signalRevision: 'c'.repeat(64),
        groupKind: WorkGroupKind.CONFIRMED,
      })),
    });
    const saved = await repository.findForDate({
      slackUserId: ownerUserId,
      kstDate: '2026-12-16',
    });
    expect(saved?.entries.map((entry) => entry.groupKind)).toEqual([
      WorkGroupKind.CONFIRMED,
      WorkGroupKind.CONFIRMED,
    ]);
  });

  it('저장 직전 유효한 정정이 있으면 오래된 계산 결과 대신 그 선택을 보존한다', async () => {
    const { item, other } = await seed();
    await repository.replaceForDate({
      slackUserId: ownerUserId,
      kstDate: '2026-12-16',
      status: 'LISTED',
      entries: [
        {
          ...staleEntries(item.id, other.id)[0],
          turn: WorkCorrectionChoice.WAITING_OTHERS,
        },
        staleEntries(item.id, other.id)[1],
      ],
    });
    const saved = await repository.findForDate({
      slackUserId: ownerUserId,
      kstDate: '2026-12-16',
    });
    expect(saved?.entries[0]).toEqual(
      expect.objectContaining({ turn: WorkCorrectionChoice.MY_TURN }),
    );
    expect(saved?.entries[1]).toEqual(
      expect.objectContaining({ turn: WorkCorrectionChoice.WAITING_OTHERS }),
    );
  });

  it('삭제 완료 후 늦게 도착한 아침 계산 결과에서 지운 선택만 확인 필요로 바꾼다', async () => {
    const { item, other, report, itemId } = await seed();
    const deleted = await deleteCorrection.execute({
      ownerUserId,
      itemId,
      reportRunId: report.id,
      requestId: `delete-${item.id}`,
      expectedVersion: 1,
      signalRevision: 'revision-1',
    });
    expect(deleted.status).toBe('APPLIED');

    await repository.replaceForDate({
      slackUserId: ownerUserId,
      kstDate: '2026-12-16',
      status: 'LISTED',
      entries: staleEntries(item.id, other.id),
    });
    const saved = await repository.findForDate({
      slackUserId: ownerUserId,
      kstDate: '2026-12-16',
    });
    expect(saved?.entries).toEqual([
      expect.objectContaining({
        scheduleItemId: item.id,
        turn: 'UNKNOWN',
        observed: false,
      }),
      expect.objectContaining({
        scheduleItemId: other.id,
        turn: WorkCorrectionChoice.WAITING_OTHERS,
        observed: true,
      }),
    ]);
  });

  it('정정 기능과 통합된 저장소에서 아침 목록 이력을 날짜 범위로 읽는다', async () => {
    const { item } = await seed();
    const history = await repository.findBetweenDates({
      slackUserId: ownerUserId,
      fromKstDate: '2026-12-15',
      throughKstDate: '2026-12-15',
    });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      kstDate: '2026-12-15',
      status: 'LISTED',
    });
    expect(history[0].entries).toContainEqual(
      expect.objectContaining({ scheduleItemId: item.id, turn: 'MY_TURN' }),
    );
  });

  it('동시 삭제와 같은 날짜의 새 목록 저장이 끝난 뒤 지운 선택이 되살아나지 않는다', async () => {
    const { item, other, report, itemId } = await seed();
    const [deleted] = await Promise.all([
      deleteCorrection.execute({
        ownerUserId,
        itemId,
        reportRunId: report.id,
        requestId: `delete-${item.id}`,
        expectedVersion: 1,
        signalRevision: 'revision-1',
      }),
      repository.replaceForDate({
        slackUserId: ownerUserId,
        kstDate: '2026-12-15',
        status: 'LISTED',
        entries: staleEntries(item.id, other.id),
      }),
    ]);
    expect(deleted.status).toBe('APPLIED');
    const saved = await repository.findForDate({
      slackUserId: ownerUserId,
      kstDate: '2026-12-15',
    });
    expect(saved?.entries[0]).toEqual(
      expect.objectContaining({ turn: 'UNKNOWN', observed: false }),
    );
    expect(saved?.entries[1]).toEqual(
      expect.objectContaining({
        turn: WorkCorrectionChoice.WAITING_OTHERS,
        observed: true,
      }),
    );
  });
});
