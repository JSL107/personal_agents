import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import {
  ApproveWorkContextProposalInput,
  FindWorkContextInput,
  WorkContextVersionInput,
} from '../domain/port/work-context.repository.port';
import {
  AdvanceCorrectionHeadInput,
  AdvanceWorkContextInput,
  ClearCorrectionSnapshotsInput,
  CorrectionHeadInput,
  CorrectionHistoryEntry,
  DeletionTombstone,
  FeedbackVerdict,
  FindCorrectionInput,
  FindCorrectionItemInput,
  FindCorrectionReportInput,
  FindFeedbackInput,
  ResolveWorkContextProposalInput,
  SaveWorkContextVersionInput,
  UpdateCorrectionSnapshotInput,
  WorkContextProposal,
  WorkContextTransactionPort,
  WorkContextUnitOfWorkPort,
  WorkCorrectionReport,
  WorkCorrectionReportItem,
} from '../domain/port/work-context.unit-of-work.port';
import { parseWorkContextDocument } from '../domain/work-context.parser';
import {
  SavedWorkCorrection,
  WorkContextDocument,
  WorkContextProposalStatus,
  WorkCorrectionChoice,
  WorkCorrectionRecordMarker,
} from '../domain/work-context.type';
import { toWorkContextJson } from './work-context-json.util';

class CorrectionCollisionError extends Error {}

const parseOptionalDocument = (
  value: Prisma.JsonValue,
): WorkContextDocument | null => {
  if (value === null) {
    return null;
  }
  return parseWorkContextDocument(value);
};

const correctionChoiceOf = (value: string): WorkCorrectionChoice | null => {
  const choice = Object.values(WorkCorrectionChoice).find(
    (candidate) => candidate === value,
  );
  return choice ?? null;
};

@Injectable()
export class WorkContextPrismaUnitOfWork implements WorkContextUnitOfWorkPort {
  constructor(private readonly prisma: PrismaService) {}

  async run<T>(
    work: (transaction: WorkContextTransactionPort) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.prisma.$transaction(async (client) =>
        work(new PrismaWorkContextTransaction(client)),
      );
    } catch (error) {
      if (!(error instanceof CorrectionCollisionError)) {
        throw error;
      }
      return this.prisma.$transaction(async (client) =>
        work(new PrismaWorkContextTransaction(client)),
      );
    }
  }
}

class PrismaWorkContextTransaction implements WorkContextTransactionPort {
  constructor(private readonly client: Prisma.TransactionClient) {}

  async findFeedback({
    ownerUserId,
    agentRunId,
  }: FindFeedbackInput): Promise<FeedbackVerdict[]> {
    return this.client.agentRunVerdict.findMany({
      where: { slackUserId: ownerUserId, agentRunId },
      select: { verdict: true, note: true },
    });
  }

  async findHead({
    ownerUserId,
  }: FindWorkContextInput): Promise<number | null> {
    // 제안 생성이 같은 행을 잠근다. 이전 버전 삭제와 제안 생성을 직렬화한다.
    const head = await this.client.workContextHead.updateMany({
      where: { ownerUserId },
      data: { version: { increment: 0 } },
    });
    if (head.count === 0) {
      return null;
    }
    const found = await this.client.workContextHead.findUnique({
      where: { ownerUserId },
    });
    return found?.version ?? null;
  }

  async deleteVersion({
    ownerUserId,
    version,
  }: WorkContextVersionInput): Promise<boolean> {
    const deleted = await this.client.workContextVersion.deleteMany({
      where: { ownerUserId, version },
    });
    return deleted.count === 1;
  }

  async redactAppliedProposals({
    ownerUserId,
    version,
  }: WorkContextVersionInput): Promise<void> {
    const proposals = await this.client.workContextProposal.findMany({
      where: {
        ownerUserId,
        OR: [
          {
            appliedVersion: version,
            status: WorkContextProposalStatus.APPLIED,
          },
          {
            baseVersion: version,
            status: { not: WorkContextProposalStatus.APPLIED },
          },
        ],
      },
      select: { previewId: true },
    });
    const previewIds = proposals.flatMap((proposal) => {
      if (!proposal.previewId) {
        return [];
      }
      return [proposal.previewId];
    });
    if (previewIds.length > 0) {
      await this.client.previewAction.updateMany({
        where: { id: { in: previewIds }, slackUserId: ownerUserId },
        data: { previewText: '삭제된 업무 노트 이력', slackText: null },
      });
    }
    await this.client.workContextProposal.updateMany({
      where: {
        ownerUserId,
        OR: [
          {
            appliedVersion: version,
            status: WorkContextProposalStatus.APPLIED,
          },
          {
            baseVersion: version,
            status: { not: WorkContextProposalStatus.APPLIED },
          },
        ],
      },
      data: { documentJson: Prisma.JsonNull },
    });
    await this.client.workContextProposal.updateMany({
      where: {
        ownerUserId,
        baseVersion: version,
        status: WorkContextProposalStatus.PENDING,
      },
      data: { status: WorkContextProposalStatus.STALE, resolvedAt: new Date() },
    });
  }

  async findCorrection({
    ownerUserId,
    requestId,
  }: FindCorrectionInput): Promise<SavedWorkCorrection | null> {
    const found = await this.client.workContextCorrection.findUnique({
      where: { ownerUserId_requestId: { ownerUserId, requestId } },
    });
    if (!found) {
      return null;
    }
    const choice = Object.values(WorkCorrectionChoice).find(
      (value) => value === found.choice,
    );
    if (!choice) {
      const removed =
        found.choice === WorkCorrectionRecordMarker.REDACTED ||
        found.choice === WorkCorrectionRecordMarker.DELETED;
      if (removed) {
        return null;
      }
      throw new Error('잘못된 정정 선택입니다.');
    }
    const expectedVersion = found.version - 1;
    return {
      ...found,
      choice,
      expectedVersion,
    };
  }

  async findDeletionTombstone({
    ownerUserId,
    requestId,
  }: FindCorrectionInput): Promise<DeletionTombstone | null> {
    const found = await this.client.workContextCorrection.findUnique({
      where: { ownerUserId_requestId: { ownerUserId, requestId } },
    });
    if (found?.choice !== WorkCorrectionRecordMarker.DELETED) {
      return null;
    }
    const expectedVersion = found.version - 1;
    return {
      ownerUserId,
      itemId: found.itemId,
      reportRunId: found.reportRunId,
      requestId,
      expectedVersion,
      signalRevision: found.signalRevision || null,
      version: found.version,
    };
  }

  async isCorrectionRequestRedacted({
    ownerUserId,
    requestId,
  }: FindCorrectionInput): Promise<boolean> {
    const found = await this.client.workContextCorrection.findFirst({
      where: {
        ownerUserId,
        requestId,
        choice: {
          in: [
            WorkCorrectionRecordMarker.REDACTED,
            WorkCorrectionRecordMarker.DELETED,
          ],
        },
      },
      select: { id: true },
    });
    return found !== null;
  }

  async findCorrectionHistory({
    ownerUserId,
    itemId,
  }: CorrectionHeadInput): Promise<CorrectionHistoryEntry[]> {
    const records = await this.client.workContextCorrection.findMany({
      where: {
        ownerUserId,
        itemId,
        choice: {
          notIn: [
            WorkCorrectionRecordMarker.REDACTED,
            WorkCorrectionRecordMarker.DELETED,
          ],
        },
      },
      orderBy: { version: 'desc' },
      select: { signalRevision: true, choice: true },
    });
    const history = records.map((record) => {
      const choice = correctionChoiceOf(record.choice);
      if (!choice) {
        throw new Error('잘못된 정정 선택입니다.');
      }
      return { signalRevision: record.signalRevision, choice };
    });
    return history;
  }

  async redactCorrectionHistory({
    ownerUserId,
    itemId,
  }: CorrectionHeadInput): Promise<void> {
    await this.client.workContextCorrection.updateMany({
      where: {
        ownerUserId,
        itemId,
        choice: {
          notIn: [
            WorkCorrectionRecordMarker.REDACTED,
            WorkCorrectionRecordMarker.DELETED,
          ],
        },
      },
      data: { choice: WorkCorrectionRecordMarker.REDACTED, note: null },
    });
  }

  async saveDeletionTombstone(input: DeletionTombstone): Promise<void> {
    try {
      await this.client.workContextCorrection.create({
        data: {
          ownerUserId: input.ownerUserId,
          itemId: input.itemId,
          reportRunId: input.reportRunId,
          requestId: input.requestId,
          version: input.version,
          signalRevision: input.signalRevision ?? '',
          choice: WorkCorrectionRecordMarker.DELETED,
          note: null,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new CorrectionCollisionError();
      }
      throw error;
    }
  }

  async clearCorrectionSnapshots({
    ownerUserId,
    itemId,
    history,
  }: ClearCorrectionSnapshotsInput): Promise<void> {
    const match = /^schedule:([1-9][0-9]*)$/.exec(itemId);
    if (!match) {
      throw new Error('정정할 항목 식별자가 올바르지 않습니다.');
    }
    const scheduleItemId = Number(match[1]);
    const seen = new Set<string>();
    for (const correction of history) {
      const key = `${correction.signalRevision}\0${correction.choice}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      await this.client.dailyTodoEntry.updateMany({
        where: {
          scheduleItemId,
          signalRevision: correction.signalRevision,
          turn: correction.choice,
          list: { slackUserId: ownerUserId },
        },
        data: { turn: 'UNKNOWN', observed: false },
      });
    }
  }

  async lockCorrectionReportsForItem({
    ownerUserId,
    reportListId,
    scheduleItemId,
  }: FindCorrectionItemInput): Promise<boolean> {
    const lists = await this.client.dailyTodoList.findMany({
      where: {
        slackUserId: ownerUserId,
        entries: { some: { scheduleItemId } },
      },
      orderBy: { id: 'asc' },
      select: { id: true, status: true },
    });
    const requested = lists.find((list) => list.id === reportListId);
    if (requested?.status !== 'LISTED') {
      return false;
    }
    for (const list of lists) {
      const locked = await this.client.dailyTodoList.updateMany({
        where: { id: list.id, slackUserId: ownerUserId, status: list.status },
        data: { status: list.status },
      });
      if (locked.count !== 1) {
        return false;
      }
    }
    return true;
  }

  async findCorrectionReport({
    ownerUserId,
    kstDate,
  }: FindCorrectionReportInput): Promise<WorkCorrectionReport | null> {
    const list = await this.client.dailyTodoList.findUnique({
      where: { slackUserId_kstDate: { slackUserId: ownerUserId, kstDate } },
      include: { entries: { orderBy: { position: 'asc' } } },
    });
    if (list?.status !== 'LISTED') {
      return null;
    }
    const scheduleItemIds = list.entries.map((entry) => entry.scheduleItemId);
    const itemIds = scheduleItemIds.map((id) => `schedule:${id}`);
    const [scheduleItems, heads, corrections] = await Promise.all([
      this.client.scheduleItem.findMany({
        where: { id: { in: scheduleItemIds }, slackUserId: ownerUserId },
        select: { id: true, title: true, sourceUrl: true, linkUrl: true },
      }),
      this.client.workContextCorrectionHead.findMany({
        where: { ownerUserId, itemId: { in: itemIds } },
      }),
      this.client.workContextCorrection.findMany({
        where: { ownerUserId, itemId: { in: itemIds } },
        orderBy: { version: 'desc' },
      }),
    ]);
    const scheduleById = new Map(scheduleItems.map((item) => [item.id, item]));
    const headById = new Map(heads.map((head) => [head.itemId, head.version]));
    const correctionById = new Map<string, (typeof corrections)[number]>();
    for (const correction of corrections) {
      if (!correctionById.has(correction.itemId)) {
        correctionById.set(correction.itemId, correction);
      }
    }
    const items = list.entries.flatMap((entry): WorkCorrectionReportItem[] => {
      const scheduleItem = scheduleById.get(entry.scheduleItemId);
      if (!scheduleItem) {
        return [];
      }
      const itemId = `schedule:${entry.scheduleItemId}`;
      const correction = correctionById.get(itemId);
      const applies =
        entry.signalRevision !== null &&
        correction?.signalRevision === entry.signalRevision;
      const choiceValue = applies && correction ? correction.choice : '';
      const latestChoice = correctionChoiceOf(choiceValue);
      return [
        {
          scheduleItemId: entry.scheduleItemId,
          title: scheduleItem.title,
          url: scheduleItem.sourceUrl ?? scheduleItem.linkUrl,
          turn: entry.turn,
          signalRevision: entry.signalRevision,
          expectedVersion: headById.get(itemId) ?? 0,
          latestChoice,
          note: applies ? (correction.note ?? null) : null,
          groupKey: entry.groupKey,
          groupKind: entry.groupKind,
        },
      ];
    });
    return { reportListId: list.id, kstDate, items };
  }

  async findCorrectionItem({
    ownerUserId,
    reportListId,
    scheduleItemId,
  }: FindCorrectionItemInput): Promise<WorkCorrectionReportItem | null> {
    const list = await this.client.dailyTodoList.findFirst({
      where: { id: reportListId, slackUserId: ownerUserId, status: 'LISTED' },
      select: { kstDate: true },
    });
    if (!list) {
      return null;
    }
    const report = await this.findCorrectionReport({
      ownerUserId,
      kstDate: list.kstDate,
    });
    if (report?.reportListId !== reportListId) {
      return null;
    }
    const found = report.items.find(
      (item) => item.scheduleItemId === scheduleItemId,
    );
    return found ?? null;
  }

  async lockCorrectionReport({
    ownerUserId,
    reportListId,
  }: FindCorrectionItemInput): Promise<boolean> {
    // 아침 목록 교체(upsert)도 이 행을 갱신한다. 정정 중 원본이 바뀌지 않게 잠근다.
    const locked = await this.client.dailyTodoList.updateMany({
      where: { id: reportListId, slackUserId: ownerUserId, status: 'LISTED' },
      data: { status: 'LISTED' },
    });
    return locked.count === 1;
  }

  async updateCorrectionSnapshot({
    ownerUserId,
    reportListId,
    scheduleItemId,
    signalRevision,
    choice,
  }: UpdateCorrectionSnapshotInput): Promise<boolean> {
    const updated = await this.client.dailyTodoEntry.updateMany({
      where: {
        listId: reportListId,
        scheduleItemId,
        signalRevision,
        list: { slackUserId: ownerUserId, status: 'LISTED' },
      },
      data: { turn: choice, observed: true },
    });
    return updated.count === 1;
  }

  async ensureCorrectionHead({
    ownerUserId,
    itemId,
  }: CorrectionHeadInput): Promise<void> {
    await this.client.workContextCorrectionHead.createMany({
      data: [{ ownerUserId, itemId }],
      skipDuplicates: true,
    });
  }

  async advanceCorrectionHead({
    ownerUserId,
    itemId,
    expectedVersion,
  }: AdvanceCorrectionHeadInput): Promise<boolean> {
    const result = await this.client.workContextCorrectionHead.updateMany({
      where: { ownerUserId, itemId, version: expectedVersion },
      data: { version: expectedVersion + 1 },
    });
    return result.count === 1;
  }

  async saveCorrection(input: SavedWorkCorrection): Promise<void> {
    try {
      await this.client.workContextCorrection.create({
        data: {
          ownerUserId: input.ownerUserId,
          itemId: input.itemId,
          reportRunId: input.reportRunId,
          requestId: input.requestId,
          version: input.version,
          signalRevision: input.signalRevision,
          choice: input.choice,
          note: input.note,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new CorrectionCollisionError();
      }
      throw error;
    }
  }

  async findProposal({
    ownerUserId,
    proposalId,
  }: ApproveWorkContextProposalInput): Promise<WorkContextProposal | null> {
    const found = await this.client.workContextProposal.findFirst({
      where: { id: proposalId, ownerUserId },
    });
    if (!found) {
      return null;
    }
    const document = parseOptionalDocument(found.documentJson);
    return {
      baseVersion: found.baseVersion,
      status: found.status,
      appliedVersion: found.appliedVersion,
      sourceRunId: found.sourceRunId,
      document,
    };
  }

  async advanceHead({
    ownerUserId,
    baseVersion,
  }: AdvanceWorkContextInput): Promise<boolean> {
    const result = await this.client.workContextHead.updateMany({
      where: { ownerUserId, version: baseVersion },
      data: { version: baseVersion + 1 },
    });
    return result.count === 1;
  }

  async saveVersion({
    ownerUserId,
    version,
    document,
  }: SaveWorkContextVersionInput): Promise<void> {
    await this.client.workContextVersion.create({
      data: { ownerUserId, version, documentJson: toWorkContextJson(document) },
    });
  }

  async resolveProposal({
    ownerUserId,
    proposalId,
    status,
    version,
  }: ResolveWorkContextProposalInput): Promise<boolean> {
    const result = await this.client.workContextProposal.updateMany({
      where: {
        id: proposalId,
        ownerUserId,
        status: WorkContextProposalStatus.PENDING,
      },
      data: { status, appliedVersion: version, resolvedAt: new Date() },
    });
    return result.count === 1;
  }
}
