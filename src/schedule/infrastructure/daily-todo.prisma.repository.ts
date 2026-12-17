import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service';
import {
  WorkCorrectionChoice,
  WorkCorrectionRecordMarker,
} from '../../work-context/domain/work-context.type';
import {
  DailyTodoHistoryRecord,
  DailyTodoListRecord,
  DailyTodoListStatus,
  DailyTodoTurn,
  FindDailyTodoHistoryInput,
  FindDailyTodoInput,
  ReplaceDailyTodoInput,
} from '../domain/daily-todo.type';
import { DailyTodoRepositoryPort } from '../domain/port/daily-todo.repository.port';
import { WorkGroupKind } from '../domain/work-group';
import {
  parseWorkGroupMembers,
  WorkGroupDecisionChoice,
} from '../domain/work-group-decision';

@Injectable()
export class DailyTodoPrismaRepository implements DailyTodoRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async replaceForDate(input: ReplaceDailyTodoInput): Promise<void> {
    await this.prisma.$transaction(async (client) => {
      // 새 날짜 목록을 만드는 동안에도 직전 목록의 그룹 결정을 막아 원장과 저장본을 직렬화한다.
      const priorLists = await client.dailyTodoList.findMany({
        where: { slackUserId: input.slackUserId },
        orderBy: { id: 'asc' },
        select: { id: true, kstDate: true },
      });
      const target = priorLists.find(
        (found) => found.kstDate === input.kstDate,
      );
      const newest = [...priorLists].sort((left, right) =>
        right.kstDate.localeCompare(left.kstDate),
      )[0];
      for (const lockedList of priorLists) {
        if (lockedList.id !== target?.id && lockedList.id !== newest?.id) {
          continue;
        }
        await client.dailyTodoList.updateMany({
          where: { id: lockedList.id, slackUserId: input.slackUserId },
          data: { id: { increment: 0 } },
        });
      }
      const list = await client.dailyTodoList.upsert({
        where: {
          slackUserId_kstDate: {
            slackUserId: input.slackUserId,
            kstDate: input.kstDate,
          },
        },
        create: {
          slackUserId: input.slackUserId,
          kstDate: input.kstDate,
          status: input.status,
        },
        update: { status: input.status },
      });
      const itemIds = [
        ...new Set(input.entries.map((entry) => entry.scheduleItemId)),
      ]
        .sort((left, right) => left - right)
        .map((scheduleItemId) => `schedule:${scheduleItemId}`);
      // 정정 저장과 삭제도 목록 행 다음에 correction head를 잠근다.
      for (const itemId of itemIds) {
        await client.workContextCorrectionHead.updateMany({
          where: { ownerUserId: input.slackUserId, itemId },
          data: { version: { increment: 0 } },
        });
      }
      const corrections = await client.workContextCorrection.findMany({
        where: { ownerUserId: input.slackUserId, itemId: { in: itemIds } },
        orderBy: [{ itemId: 'asc' }, { version: 'desc' }],
        select: { itemId: true, signalRevision: true, choice: true },
      });
      const latest = new Map<string, (typeof corrections)[number]>();
      const redactedRevisions = new Set<string>();
      for (const correction of corrections) {
        if (!latest.has(correction.itemId)) {
          latest.set(correction.itemId, correction);
        }
        if (correction.choice === WorkCorrectionRecordMarker.REDACTED) {
          redactedRevisions.add(
            `${correction.itemId}\0${correction.signalRevision}`,
          );
        }
      }
      const correctedEntries = input.entries.map((entry) => {
        if (!entry.observed || !entry.signalRevision) {
          return entry;
        }
        const itemId = `schedule:${entry.scheduleItemId}`;
        const correction = latest.get(itemId);
        const activeChoice = Object.values(WorkCorrectionChoice).find(
          (choice) => choice === correction?.choice,
        );
        if (
          activeChoice &&
          correction?.signalRevision === entry.signalRevision
        ) {
          return { ...entry, turn: activeChoice };
        }
        if (redactedRevisions.has(`${itemId}\0${entry.signalRevision}`)) {
          return { ...entry, turn: 'UNKNOWN' as const, observed: false };
        }
        return entry;
      });
      const groupKeys = new Set<string>();
      for (const entry of correctedEntries) {
        if (entry.groupKey) {
          groupKeys.add(entry.groupKey);
        }
      }
      const decisions = await client.workGroupDecision.findMany({
        where: {
          ownerUserId: input.slackUserId,
          groupKey: { in: [...groupKeys] },
        },
      });
      const decisionByKey = new Map(
        decisions.map((decision) => [decision.groupKey, decision]),
      );
      const matchingGroups = new Map<string, WorkGroupDecisionChoice>();
      for (const groupKey of groupKeys) {
        const decision = decisionByKey.get(groupKey);
        const parsed = parseWorkGroupMembers(groupKey);
        if (!decision || !parsed) {
          continue;
        }
        if (parsed.memberDigest !== decision.memberDigest) {
          continue;
        }
        const members = correctedEntries.filter(
          (entry) => entry.groupKey === groupKey,
        );
        const actualIds = members
          .map((entry) => entry.scheduleItemId)
          .sort((left, right) => left - right);
        const sameMembers =
          actualIds.length === parsed.memberIds.length &&
          actualIds.every((id, index) => id === parsed.memberIds[index]);
        if (!sameMembers) {
          continue;
        }
        if (decision.choice === WorkGroupDecisionChoice.CONFIRMED) {
          matchingGroups.set(groupKey, WorkGroupDecisionChoice.CONFIRMED);
        }
        if (decision.choice === WorkGroupDecisionChoice.SEPARATE) {
          matchingGroups.set(groupKey, WorkGroupDecisionChoice.SEPARATE);
        }
      }
      const entries = correctedEntries.map((entry) => {
        if (!entry.groupKey) {
          return entry;
        }
        const choice = matchingGroups.get(entry.groupKey);
        if (choice === WorkGroupDecisionChoice.CONFIRMED) {
          return { ...entry, groupKind: WorkGroupKind.CONFIRMED };
        }
        if (choice === WorkGroupDecisionChoice.SEPARATE) {
          return { ...entry, groupKey: null, groupKind: null };
        }
        return entry;
      });
      await client.dailyTodoEntry.deleteMany({ where: { listId: list.id } });
      if (entries.length > 0) {
        await client.dailyTodoEntry.createMany({
          data: entries.map((entry) => ({ ...entry, listId: list.id })),
        });
      }
    });
  }

  async findForDate(
    input: FindDailyTodoInput,
  ): Promise<DailyTodoListRecord | null> {
    const list = await this.prisma.dailyTodoList.findUnique({
      where: {
        slackUserId_kstDate: {
          slackUserId: input.slackUserId,
          kstDate: input.kstDate,
        },
      },
      include: { entries: { orderBy: { position: 'asc' } } },
    });
    if (!list) {
      return null;
    }
    return {
      status: list.status as DailyTodoListStatus,
      entries: list.entries.map((entry) => ({
        scheduleItemId: entry.scheduleItemId,
        turn: entry.turn as DailyTodoTurn,
        observed: entry.observed,
        ...(entry.signalRevision
          ? { signalRevision: entry.signalRevision }
          : {}),
        position: entry.position,
        ...(entry.groupKey && entry.groupKind === WorkGroupKind.CONFIRMED
          ? { groupKey: entry.groupKey, groupKind: WorkGroupKind.CONFIRMED }
          : {}),
        ...(entry.groupKey && entry.groupKind === WorkGroupKind.CANDIDATE
          ? { groupKey: entry.groupKey, groupKind: WorkGroupKind.CANDIDATE }
          : {}),
      })),
    };
  }

  async findBetweenDates(
    input: FindDailyTodoHistoryInput,
  ): Promise<DailyTodoHistoryRecord[]> {
    const lists = await this.prisma.dailyTodoList.findMany({
      where: {
        slackUserId: input.slackUserId,
        kstDate: {
          gte: input.fromKstDate,
          lte: input.throughKstDate,
        },
      },
      orderBy: { kstDate: 'desc' },
      include: { entries: { orderBy: { position: 'asc' } } },
    });
    return lists.map((list) => ({
      kstDate: list.kstDate,
      status: list.status as DailyTodoListStatus,
      entries: list.entries.map((entry) => ({
        scheduleItemId: entry.scheduleItemId,
        turn: entry.turn as DailyTodoTurn,
        observed: entry.observed,
        position: entry.position,
      })),
    }));
  }
}
