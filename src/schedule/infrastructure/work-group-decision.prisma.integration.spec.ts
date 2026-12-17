import { randomUUID } from 'node:crypto';

import { PrismaClient } from '@prisma/client';

import { stubOf } from '../../common/testing/stub.helper';
import { PrismaService } from '../../prisma/prisma.service';
import { WorkGroupDecisionSaveStatus } from '../domain/port/work-group-decision.repository.port';
import { WorkGroupKind } from '../domain/work-group';
import {
  snapshotWorkGroupCandidate,
  WorkGroupDecisionChoice,
} from '../domain/work-group-decision';
import { WorkGroupDecisionPrismaRepository } from './work-group-decision.prisma.repository';

const describeDatabase = process.env.WORK_CONTEXT_TEST_DATABASE_URL
  ? describe
  : describe.skip;

describeDatabase('같은 일 결정의 실제 DB 경합', () => {
  const databaseUrl =
    process.env.WORK_CONTEXT_TEST_DATABASE_URL ??
    'postgresql://test:test@127.0.0.1:1/work_context_test';
  const parsed = new URL(databaseUrl);
  if (
    parsed.hostname !== '127.0.0.1' ||
    parsed.pathname !== '/work_context_test'
  ) {
    throw new Error(
      '같은 일 결정 테스트는 격리된 로컬 테스트 DB만 허용합니다.',
    );
  }
  const client = new PrismaClient({
    datasources: { db: { url: databaseUrl } },
  });
  const repository = new WorkGroupDecisionPrismaRepository(
    stubOf<PrismaService>(client),
  );
  const ownerUserId = `work-group-test-${randomUUID()}`;
  const groupKey = 'schedule:101,102';
  const revisions = [
    { scheduleItemId: 101, signalRevision: 'a'.repeat(64) },
    { scheduleItemId: 102, signalRevision: 'b'.repeat(64) },
  ];
  const snapshot = snapshotWorkGroupCandidate({
    kind: WorkGroupKind.CANDIDATE,
    key: groupKey,
    members: revisions,
  });
  if (!snapshot) {
    throw new Error('테스트 후보가 올바르지 않습니다.');
  }
  let reportListId: number;

  beforeEach(async () => {
    await client.workGroupDecisionRequest.deleteMany({
      where: { ownerUserId },
    });
    await client.workGroupDecision.deleteMany({ where: { ownerUserId } });
    await client.dailyTodoList.deleteMany({
      where: { slackUserId: ownerUserId },
    });
    const list = await client.dailyTodoList.create({
      data: {
        slackUserId: ownerUserId,
        kstDate: '2026-12-16',
        status: 'LISTED',
        entries: {
          create: revisions.map((member, position) => ({
            scheduleItemId: member.scheduleItemId,
            signalRevision: member.signalRevision,
            turn: 'MY_TURN',
            observed: true,
            position,
            groupKey,
            groupKind: WorkGroupKind.CANDIDATE,
          })),
        },
      },
    });
    reportListId = list.id;
  });

  afterAll(async () => {
    await client.workGroupDecisionRequest.deleteMany({
      where: { ownerUserId },
    });
    await client.workGroupDecision.deleteMany({ where: { ownerUserId } });
    await client.dailyTodoList.deleteMany({
      where: { slackUserId: ownerUserId },
    });
    await client.$disconnect();
  });

  const request = (requestId: string, choice: WorkGroupDecisionChoice) => ({
    ownerUserId,
    groupKey,
    memberDigest: snapshot.memberDigest,
    snapshotDigest: snapshot.snapshotDigest,
    reportListId,
    requestId,
    choice,
    expectedVersion: 0,
  });

  it('동일 클릭 경합은 한 번만 저장하고 재시도에 같은 결과를 준다', async () => {
    const input = request('same-click', WorkGroupDecisionChoice.CONFIRMED);
    const results = await Promise.all([
      repository.save(input),
      repository.save(input),
    ]);
    expect(results).toEqual([
      { status: WorkGroupDecisionSaveStatus.APPLIED, version: 1 },
      { status: WorkGroupDecisionSaveStatus.APPLIED, version: 1 },
    ]);
    const entries = await client.dailyTodoEntry.findMany({
      where: { listId: reportListId },
    });
    expect(entries).toHaveLength(2);
    expect(
      entries.every((entry) => entry.groupKind === WorkGroupKind.CONFIRMED),
    ).toBe(true);
    expect(
      await client.workGroupDecisionRequest.count({ where: { ownerUserId } }),
    ).toBe(1);
    expect(await repository.save(input)).toEqual({
      status: WorkGroupDecisionSaveStatus.APPLIED,
      version: 1,
    });
  });

  it('서로 다른 결정을 동시에 보내도 하나만 적용하고 원본은 두 행 남긴다', async () => {
    const results = await Promise.all([
      repository.save(request('confirm', WorkGroupDecisionChoice.CONFIRMED)),
      repository.save(request('separate', WorkGroupDecisionChoice.SEPARATE)),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([
      WorkGroupDecisionSaveStatus.APPLIED,
      WorkGroupDecisionSaveStatus.STALE,
    ]);
    const entries = await client.dailyTodoEntry.findMany({
      where: { listId: reportListId },
    });
    expect(entries).toHaveLength(2);
    const decision = await client.workGroupDecision.findUnique({
      where: { ownerUserId_groupKey: { ownerUserId, groupKey } },
    });
    expect(decision).not.toBeNull();
  });

  it('더 최신 보고 목록이 생긴 뒤에는 예전 후보를 승인하지 않는다', async () => {
    await client.dailyTodoList.create({
      data: {
        slackUserId: ownerUserId,
        kstDate: '2026-12-17',
        status: 'EMPTY',
      },
    });
    expect(
      await repository.save(
        request('old-report', WorkGroupDecisionChoice.CONFIRMED),
      ),
    ).toEqual({ status: WorkGroupDecisionSaveStatus.STALE, version: null });
    expect(
      await client.workGroupDecision.count({ where: { ownerUserId } }),
    ).toBe(0);
  });

  it('결정 버전 CAS 실패는 앞선 원본 그룹 변경까지 롤백한다', async () => {
    await client.workGroupDecision.create({
      data: {
        ownerUserId,
        groupKey,
        memberDigest: snapshot.memberDigest,
        snapshotDigest: snapshot.snapshotDigest,
        choice: WorkGroupDecisionChoice.SEPARATE,
        version: 2,
      },
    });
    const stale = {
      ...request('stale-version', WorkGroupDecisionChoice.CONFIRMED),
      expectedVersion: 1,
    };
    expect(await repository.save(stale)).toEqual({
      status: WorkGroupDecisionSaveStatus.STALE,
      version: null,
    });
    const entries = await client.dailyTodoEntry.findMany({
      where: { listId: reportListId },
    });
    expect(entries).toHaveLength(2);
    expect(
      entries.every((entry) => entry.groupKind === WorkGroupKind.CANDIDATE),
    ).toBe(true);
    expect(
      await client.workGroupDecisionRequest.count({ where: { ownerUserId } }),
    ).toBe(0);
  });
});
