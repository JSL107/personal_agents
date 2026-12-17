import { createHash, randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../prisma/prisma.service';
import {
  CreateDirectProposalInput,
  CreateFeedbackProposalInput,
  CreateWorkContextProposalInput,
  FeedbackProposalIdentity,
  FindCorrectionRevisionInput,
  FindItemCorrectionInput,
  FindWorkContextInput,
  ListWorkContextVersionsInput,
  WorkContextRepositoryPort,
  WorkContextVersionInput,
} from '../domain/port/work-context.repository.port';
import { parseWorkContextDocument } from '../domain/work-context.parser';
import {
  ActiveWorkContext,
  SavedWorkCorrection,
  WorkContextVersionPage,
  WorkCorrectionChoice,
  WorkCorrectionRecordMarker,
} from '../domain/work-context.type';
import { WorkContextStaleBaseError } from '../domain/work-context-stale-base.error';
import { toWorkContextJson } from './work-context-json.util';

@Injectable()
export class WorkContextPrismaRepository implements WorkContextRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  private async withHeadLock<T>({
    ownerUserId,
    work,
  }: {
    ownerUserId: string;
    work: (input: {
      client: Prisma.TransactionClient;
      version: number;
    }) => Promise<T>;
  }): Promise<T> {
    return this.prisma.$transaction(async (client) => {
      await client.workContextHead.createMany({
        data: [{ ownerUserId }],
        skipDuplicates: true,
      });
      // 삭제도 같은 head 행을 갱신해 잠그므로 제안 생성과 순서가 정해진다.
      const head = await client.workContextHead.update({
        where: { ownerUserId },
        data: { version: { increment: 0 } },
        select: { version: true },
      });
      const result = await work({ client, version: head.version });
      return result;
    });
  }

  async findLatestCorrection({
    ownerUserId,
    itemId,
  }: FindItemCorrectionInput): Promise<SavedWorkCorrection | null> {
    const found = await this.prisma.workContextCorrection.findFirst({
      where: { ownerUserId, itemId },
      orderBy: { version: 'desc' },
    });
    if (!found || found.choice === WorkCorrectionRecordMarker.DELETED) {
      return null;
    }
    if (found.choice === WorkCorrectionRecordMarker.REDACTED) {
      return null;
    }
    const choice = Object.values(WorkCorrectionChoice).find(
      (entry) => entry === found.choice,
    );
    if (!choice) {
      throw new Error('잘못된 정정 선택입니다.');
    }
    const expectedVersion = found.version - 1;
    return { ...found, choice, expectedVersion };
  }

  async hasRedactedCorrectionRevision({
    ownerUserId,
    itemId,
    signalRevision,
  }: FindCorrectionRevisionInput): Promise<boolean> {
    const found = await this.prisma.workContextCorrection.findFirst({
      where: {
        ownerUserId,
        itemId,
        signalRevision,
        choice: WorkCorrectionRecordMarker.REDACTED,
      },
      select: { id: true },
    });
    return found !== null;
  }

  async createDirectProposal({
    ownerUserId,
    baseVersion,
    document,
    requestId,
  }: CreateDirectProposalInput): Promise<number> {
    const requestKey = `console:${requestId}`;
    const requestDigest = createHash('sha256')
      .update(requestId)
      .update('\0')
      .update(String(baseVersion))
      .update('\0')
      .update(JSON.stringify(document))
      .digest('hex');
    return this.withHeadLock({
      ownerUserId,
      work: async ({ client, version }) => {
        const found = await client.workContextProposal.findUnique({
          where: { ownerUserId_requestKey: { ownerUserId, requestKey } },
        });
        if (found) {
          if (found.requestDigest !== requestDigest) {
            throw new Error(
              '요청 식별자가 다른 업무 노트 저장에 사용됐습니다.',
            );
          }
          return found.id;
        }
        if (version !== baseVersion) {
          throw new WorkContextStaleBaseError();
        }
        const proposal = await client.workContextProposal.create({
          data: {
            ownerUserId,
            requestKey,
            requestDigest,
            baseVersion,
            documentJson: toWorkContextJson(document),
          },
        });
        return proposal.id;
      },
    });
  }

  async createFeedbackProposal({
    ownerUserId,
    requestKey,
    baseVersion,
    document,
    agentRunId,
  }: CreateFeedbackProposalInput): Promise<FeedbackProposalIdentity> {
    return this.withHeadLock({
      ownerUserId,
      work: async ({ client, version }) => {
        const found = await client.workContextProposal.findUnique({
          where: { ownerUserId_requestKey: { ownerUserId, requestKey } },
        });
        if (found) {
          if (!found.previewId || found.documentJson === null) {
            throw new Error('이미 삭제된 제안의 요청입니다.');
          }
          const saved = parseWorkContextDocument(found.documentJson).entries.at(
            -1,
          );
          const requested = document.entries.at(-1);
          const sameText = saved?.text === requested?.text;
          const sameScope =
            saved?.scope === requested?.scope &&
            saved?.source === requested?.source;
          if (!saved || !requested) {
            throw new Error('요청 식별자가 다른 피드백에 사용됐습니다.');
          }
          if (!sameText || !sameScope) {
            throw new Error('요청 식별자가 다른 피드백에 사용됐습니다.');
          }
          return { proposalId: found.id, previewId: found.previewId };
        }
        if (version !== baseVersion) {
          throw new WorkContextStaleBaseError();
        }
        const previewId = randomUUID();
        const proposal = await client.workContextProposal.create({
          data: {
            ownerUserId,
            requestKey,
            baseVersion,
            sourceRunId: agentRunId,
            documentJson: toWorkContextJson(document),
            previewId,
          },
        });
        return { proposalId: proposal.id, previewId };
      },
    });
  }

  async findVersions({
    ownerUserId,
    before,
  }: ListWorkContextVersionsInput): Promise<WorkContextVersionPage> {
    const rows = await this.prisma.workContextVersion.findMany({
      where: {
        ownerUserId,
        ...(before === null ? {} : { version: { lt: before } }),
      },
      orderBy: { version: 'desc' },
      select: { version: true, createdAt: true },
      take: 21,
    });
    const shown = rows.slice(0, 20);
    const items = shown.map((row) => ({
      version: row.version,
      createdAt: row.createdAt.toISOString(),
    }));
    const nextBefore =
      rows.length > 20 ? (shown.at(-1)?.version ?? null) : null;
    return { items, nextBefore };
  }

  async findVersion({
    ownerUserId,
    version,
  }: WorkContextVersionInput): Promise<ActiveWorkContext | null> {
    const found = await this.prisma.workContextVersion.findUnique({
      where: { ownerUserId_version: { ownerUserId, version } },
    });
    if (!found) {
      return null;
    }
    return {
      version: found.version,
      document: parseWorkContextDocument(found.documentJson),
    };
  }

  async findActive({
    ownerUserId,
  }: FindWorkContextInput): Promise<ActiveWorkContext | null> {
    const head = await this.prisma.workContextHead.findUnique({
      where: { ownerUserId },
    });
    if (!head || head.version === 0) {
      return null;
    }
    const found = await this.prisma.workContextVersion.findUnique({
      where: { ownerUserId_version: { ownerUserId, version: head.version } },
    });
    if (!found) {
      throw new Error('업무 노트의 활성 버전을 찾을 수 없습니다.');
    }
    return {
      version: found.version,
      document: parseWorkContextDocument(found.documentJson),
    };
  }

  async createProposal({
    ownerUserId,
    baseVersion,
    document,
  }: CreateWorkContextProposalInput): Promise<number> {
    return this.withHeadLock({
      ownerUserId,
      work: async ({ client, version }) => {
        if (version !== baseVersion) {
          throw new WorkContextStaleBaseError();
        }
        const proposal = await client.workContextProposal.create({
          data: {
            ownerUserId,
            baseVersion,
            documentJson: toWorkContextJson(document),
          },
        });
        return proposal.id;
      },
    });
  }
}
