import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import {
  AppendPriorityEntryInput,
  AppendPriorityEntryResult,
  CreatePriorityDecisionInput,
  FindPriorityRecordInput,
  PriorityRecordRepositoryPort,
  RedactPriorityRecordInput,
} from '../domain/port/priority-record.repository.port';
import {
  readPriorityCells,
  readPriorityEntryContent,
} from '../domain/priority-record.payload';
import { PriorityRecord } from '../domain/priority-record.type';

// 적은 순서대로. 승인 순서가 뒤바뀌어도 나중에 적은 값이 마지막 값이다.
const ENTRY_ORDER: Prisma.PriorityDecisionEntryOrderByWithRelationInput[] = [
  { writtenAt: 'asc' },
  { id: 'asc' },
];

const WITH_ENTRIES = {
  entries: { orderBy: ENTRY_ORDER },
} satisfies Prisma.PriorityDecisionInclude;

type DecisionRow = Prisma.PriorityDecisionGetPayload<{
  include: typeof WITH_ENTRIES;
}>;

const toRecord = (row: DecisionRow): PriorityRecord => ({
  id: row.id,
  cells: readPriorityCells(row.cells),
  writtenAt: row.writtenAt,
  approvedAt: row.approvedAt,
  redactedAt: row.redactedAt,
  entries: row.entries.map((entry) => ({
    id: entry.id,
    content: readPriorityEntryContent(entry.content),
    writtenAt: entry.writtenAt,
    approvedAt: entry.approvedAt,
  })),
});

@Injectable()
export class PriorityRecordPrismaRepository implements PriorityRecordRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async create({
    slackUserId,
    previewId,
    cells,
    writtenAt,
    approvedAt,
  }: CreatePriorityDecisionInput): Promise<number> {
    const row = await this.prisma.priorityDecision.upsert({
      where: { previewId },
      update: {},
      create: { slackUserId, previewId, cells, writtenAt, approvedAt },
      select: { id: true },
    });
    return row.id;
  }

  async append({
    slackUserId,
    decisionId,
    previewId,
    content,
    writtenAt,
    approvedAt,
  }: AppendPriorityEntryInput): Promise<AppendPriorityEntryResult> {
    return this.prisma.$transaction(async (transaction) => {
      // 값은 그대로 두고 행 잠금만 얻는다. 가림과 겹치면 한쪽이 끝날 때까지 기다린다 —
      // 가림이 먼저면 여기서 0행이고, 저장이 먼저면 가림이 방금 넣은 줄까지 지운다.
      const locked = await transaction.priorityDecision.updateMany({
        where: { id: decisionId, slackUserId, redactedAt: null },
        data: { redactedAt: null },
      });
      if (locked.count === 0) {
        const count = await transaction.priorityDecision.count({
          where: { id: decisionId, slackUserId },
        });
        const isRedacted = count > 0;
        if (isRedacted) {
          return AppendPriorityEntryResult.REDACTED;
        }
        return AppendPriorityEntryResult.NOT_FOUND;
      }
      await transaction.priorityDecisionEntry.upsert({
        where: { previewId },
        update: {},
        create: {
          decisionId,
          previewId,
          content: { ...content },
          writtenAt,
          approvedAt,
        },
      });
      return AppendPriorityEntryResult.SAVED;
    });
  }

  async redact({
    slackUserId,
    decisionId,
    redactedAt,
  }: RedactPriorityRecordInput): Promise<string[] | null> {
    return this.prisma.$transaction(async (transaction) => {
      // 처음 가린 시각을 지킨다 — 다시 가리면 아래 갱신은 0행이다.
      await transaction.priorityDecision.updateMany({
        where: { id: decisionId, slackUserId, redactedAt: null },
        data: { cells: Prisma.DbNull, redactedAt },
      });
      const row = await transaction.priorityDecision.findFirst({
        where: { id: decisionId, slackUserId },
        select: { previewId: true },
      });
      if (!row) {
        return null;
      }
      await transaction.priorityDecisionEntry.updateMany({
        where: { decisionId },
        data: { content: Prisma.DbNull },
      });
      const entries = await transaction.priorityDecisionEntry.findMany({
        where: { decisionId },
        select: { previewId: true },
      });
      return [row.previewId, ...entries.map(({ previewId }) => previewId)];
    });
  }

  async find({
    slackUserId,
    decisionId,
  }: FindPriorityRecordInput): Promise<PriorityRecord | null> {
    const row = await this.prisma.priorityDecision.findFirst({
      where: { id: decisionId, slackUserId },
      include: WITH_ENTRIES,
    });
    if (!row) {
      return null;
    }
    return toRecord(row);
  }

  async findAll(slackUserId: string): Promise<PriorityRecord[]> {
    const rows = await this.prisma.priorityDecision.findMany({
      where: { slackUserId },
      include: WITH_ENTRIES,
      orderBy: { id: 'asc' },
    });
    return rows.map(toRecord);
  }
}
