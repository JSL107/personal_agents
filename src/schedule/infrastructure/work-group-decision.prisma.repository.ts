import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import {
  FindWorkGroupDecisionInput,
  ListConfirmedGroupDecisionsInput,
  SaveWorkGroupDecisionInput,
  WorkGroupDecisionRecord,
  WorkGroupDecisionRepositoryPort,
  WorkGroupDecisionSaveResult,
  WorkGroupDecisionSaveStatus,
} from '../domain/port/work-group-decision.repository.port';
import { WorkGroupKind } from '../domain/work-group';
import {
  snapshotWorkGroupCandidate,
  WorkGroupDecisionChoice,
} from '../domain/work-group-decision';

interface PriorRequest {
  groupKey: string;
  snapshotDigest: string;
  choice: string;
  expectedVersion: number;
  appliedVersion: number;
  reportListId: number;
}

class StaleWorkGroupDecisionError extends Error {}

const resultOfPriorRequest = ({
  prior,
  input,
}: {
  prior: PriorRequest;
  input: SaveWorkGroupDecisionInput;
}): WorkGroupDecisionSaveResult => {
  const same =
    prior.groupKey === input.groupKey &&
    prior.snapshotDigest === input.snapshotDigest &&
    prior.choice === input.choice &&
    prior.expectedVersion === input.expectedVersion;
  const sameReport = prior.reportListId === input.reportListId;
  if (!same || !sameReport) {
    return { status: WorkGroupDecisionSaveStatus.CONFLICT, version: null };
  }
  return {
    status: WorkGroupDecisionSaveStatus.APPLIED,
    version: prior.appliedVersion,
  };
};

@Injectable()
export class WorkGroupDecisionPrismaRepository implements WorkGroupDecisionRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async findCurrent({
    ownerUserId,
    groupKey,
  }: FindWorkGroupDecisionInput): Promise<WorkGroupDecisionRecord | null> {
    const found = await this.prisma.workGroupDecision.findUnique({
      where: { ownerUserId_groupKey: { ownerUserId, groupKey } },
    });
    if (!found) {
      return null;
    }
    const choice = Object.values(WorkGroupDecisionChoice).find(
      (value) => value === found.choice,
    );
    if (!choice) {
      throw new Error('알 수 없는 같은 일 결정입니다.');
    }
    return {
      ownerUserId,
      groupKey,
      choice,
      memberDigest: found.memberDigest,
      snapshotDigest: found.snapshotDigest,
      version: found.version,
    };
  }

  async listConfirmed({
    ownerUserId,
  }: ListConfirmedGroupDecisionsInput): Promise<WorkGroupDecisionRecord[]> {
    const rows = await this.prisma.workGroupDecision.findMany({
      where: { ownerUserId, choice: WorkGroupDecisionChoice.CONFIRMED },
      orderBy: { groupKey: 'asc' },
    });
    const records = rows.map((row) => ({
      ownerUserId: row.ownerUserId,
      groupKey: row.groupKey,
      choice: WorkGroupDecisionChoice.CONFIRMED,
      memberDigest: row.memberDigest,
      snapshotDigest: row.snapshotDigest,
      version: row.version,
    }));
    return records;
  }

  async save(
    input: SaveWorkGroupDecisionInput,
  ): Promise<WorkGroupDecisionSaveResult> {
    try {
      return await this.prisma.$transaction(async (client) => {
        const prior = await client.workGroupDecisionRequest.findUnique({
          where: {
            ownerUserId_requestId: {
              ownerUserId: input.ownerUserId,
              requestId: input.requestId,
            },
          },
        });
        if (prior) {
          return resultOfPriorRequest({ prior, input });
        }
        const locked = await client.dailyTodoList.updateMany({
          where: {
            id: input.reportListId,
            slackUserId: input.ownerUserId,
            status: 'LISTED',
          },
          data: { status: 'LISTED' },
        });
        if (locked.count !== 1) {
          return { status: WorkGroupDecisionSaveStatus.STALE, version: null };
        }
        const priorAfterLock = await client.workGroupDecisionRequest.findUnique(
          {
            where: {
              ownerUserId_requestId: {
                ownerUserId: input.ownerUserId,
                requestId: input.requestId,
              },
            },
          },
        );
        if (priorAfterLock) {
          return resultOfPriorRequest({ prior: priorAfterLock, input });
        }
        const newestList = await client.dailyTodoList.findFirst({
          where: { slackUserId: input.ownerUserId },
          orderBy: { kstDate: 'desc' },
          select: { id: true },
        });
        if (newestList?.id !== input.reportListId) {
          return { status: WorkGroupDecisionSaveStatus.STALE, version: null };
        }
        const entries = await client.dailyTodoEntry.findMany({
          where: {
            listId: input.reportListId,
            groupKey: input.groupKey,
            groupKind: WorkGroupKind.CANDIDATE,
          },
          select: {
            scheduleItemId: true,
            signalRevision: true,
            observed: true,
          },
        });
        const members = entries.flatMap((entry) => {
          if (!entry.observed || !entry.signalRevision) {
            return [];
          }
          return [
            {
              scheduleItemId: entry.scheduleItemId,
              signalRevision: entry.signalRevision,
            },
          ];
        });
        const candidate = snapshotWorkGroupCandidate({
          kind: WorkGroupKind.CANDIDATE,
          key: input.groupKey,
          members,
        });
        const complete = entries.length === members.length;
        if (!complete || candidate?.snapshotDigest !== input.snapshotDigest) {
          return { status: WorkGroupDecisionSaveStatus.STALE, version: null };
        }
        const memberIds = members.map((member) => member.scheduleItemId);
        const groupUpdate =
          input.choice === WorkGroupDecisionChoice.CONFIRMED
            ? { groupKind: WorkGroupKind.CONFIRMED }
            : { groupKey: null, groupKind: null };
        const changed = await client.dailyTodoEntry.updateMany({
          where: {
            listId: input.reportListId,
            groupKey: input.groupKey,
            groupKind: WorkGroupKind.CANDIDATE,
            scheduleItemId: { in: memberIds },
          },
          data: groupUpdate,
        });
        if (changed.count !== members.length) {
          throw new StaleWorkGroupDecisionError();
        }
        const appliedVersion = input.expectedVersion + 1;
        if (input.expectedVersion === 0) {
          await client.workGroupDecision.create({
            data: {
              ownerUserId: input.ownerUserId,
              groupKey: input.groupKey,
              memberDigest: input.memberDigest,
              snapshotDigest: input.snapshotDigest,
              choice: input.choice,
              version: appliedVersion,
            },
          });
        } else {
          const updated = await client.workGroupDecision.updateMany({
            where: {
              ownerUserId: input.ownerUserId,
              groupKey: input.groupKey,
              version: input.expectedVersion,
            },
            data: {
              memberDigest: input.memberDigest,
              snapshotDigest: input.snapshotDigest,
              choice: input.choice,
              version: appliedVersion,
            },
          });
          if (updated.count !== 1) {
            throw new StaleWorkGroupDecisionError();
          }
        }
        await client.workGroupDecisionRequest.create({
          data: {
            ownerUserId: input.ownerUserId,
            requestId: input.requestId,
            groupKey: input.groupKey,
            reportListId: input.reportListId,
            snapshotDigest: input.snapshotDigest,
            choice: input.choice,
            expectedVersion: input.expectedVersion,
            appliedVersion,
          },
        });
        return {
          status: WorkGroupDecisionSaveStatus.APPLIED,
          version: appliedVersion,
        };
      });
    } catch (error) {
      if (error instanceof StaleWorkGroupDecisionError) {
        return { status: WorkGroupDecisionSaveStatus.STALE, version: null };
      }
      const isUniqueConflict =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002';
      if (!isUniqueConflict) {
        throw error;
      }
      const prior = await this.prisma.workGroupDecisionRequest.findUnique({
        where: {
          ownerUserId_requestId: {
            ownerUserId: input.ownerUserId,
            requestId: input.requestId,
          },
        },
      });
      if (prior) {
        return resultOfPriorRequest({ prior, input });
      }
      return { status: WorkGroupDecisionSaveStatus.STALE, version: null };
    }
  }
}
