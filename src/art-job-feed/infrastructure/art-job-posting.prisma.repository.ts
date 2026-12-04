import { Injectable } from '@nestjs/common';

import {
  PlainDate,
  plainDateToUtcDate,
  utcDateToPlainDate,
} from '../../agent/vacation/domain/plain-date';
import { PrismaService } from '../../prisma/prisma.service';
import { crossSourceKey, exclusionKey } from '../domain/art-job-exclusion';
import { ArtJobListing } from '../domain/art-job-feed.type';
import {
  ArtJobPostingRepositoryPort,
  ArtJobReminderPosting,
  InterestedPosting,
  MarkNotifiedInput,
} from '../domain/port/art-job-posting.repository.port';

const SEED_REASON = 'SEED';

const toBaseFields = (listing: ArtJobListing) => {
  return {
    source: listing.source,
    company: listing.company,
    title: listing.title,
    detailUrl: listing.detailUrl,
  };
};

@Injectable()
export class ArtJobPostingPrismaRepository implements ArtJobPostingRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async isEmpty(): Promise<boolean> {
    const found = await this.prisma.artJobPosting.findFirst({
      select: { id: true },
    });
    return found === null;
  }

  async findKnownSourceIds(sourceIds: string[]): Promise<Set<string>> {
    if (sourceIds.length === 0) {
      return new Set();
    }
    const rows = await this.prisma.artJobPosting.findMany({
      // sourceId 는 출처를 가로질러 유일하다(다른 출처는 접두사) — 출처 조건 없이 찾는다.
      where: {
        sourceId: { in: sourceIds },
        // 첫 실행에서 상한을 넘겨 보류만 한 공고(SEED, 미발송)는 아직 안 본 것으로 친다. 예전에는 이것도
        // "본 것" 이라 영영 안 나갔다(2026-10-16: 시프트업 니케 원화가 등 열린 공고 15건).
        NOT: { skippedReason: SEED_REASON, notifiedAt: null },
      },
      select: { sourceId: true },
    });
    return new Set(rows.map((row) => row.sourceId));
  }

  async markNotified({
    listing,
    resolved,
    deadlineDate,
  }: MarkNotifiedInput): Promise<void> {
    const fields = {
      ...toBaseFields(listing),
      deadlineDate: deadlineDate ? plainDateToUtcDate(deadlineDate) : null,
      gameTitle: resolved.gameTitle,
      imageUrl: resolved.image?.url ?? null,
      imageOrigin: resolved.image?.origin ?? null,
      notifiedAt: new Date(),
      skippedReason: null,
    };
    await this.prisma.artJobPosting.upsert({
      where: {
        source_sourceId: { source: listing.source, sourceId: listing.sourceId },
      },
      create: { sourceId: listing.sourceId, ...fields },
      update: fields,
    });
  }

  async markSeeded(listings: ArtJobListing[]): Promise<void> {
    if (listings.length === 0) {
      return;
    }
    await this.prisma.artJobPosting.createMany({
      data: listings.map((listing) => {
        return {
          sourceId: listing.sourceId,
          ...toBaseFields(listing),
          skippedReason: SEED_REASON,
        };
      }),
      skipDuplicates: true,
    });
  }

  async findExcludedKeys(): Promise<Set<string>> {
    const rows = await this.prisma.artJobPosting.findMany({
      where: { excludedAt: { not: null } },
      select: { company: true, title: true },
    });
    return new Set(rows.map((row) => exclusionKey(row.company, row.title)));
  }

  async findNotifiedSourcesByKey(): Promise<Map<string, Set<string>>> {
    const rows = await this.prisma.artJobPosting.findMany({
      where: { notifiedAt: { not: null } },
      select: { source: true, company: true, title: true },
    });
    const sourcesByKey = new Map<string, Set<string>>();
    for (const row of rows) {
      const key = crossSourceKey(row);
      const sources = sourcesByKey.get(key) ?? new Set<string>();
      sources.add(row.source);
      sourcesByKey.set(key, sources);
    }
    return sourcesByKey;
  }

  async findExcludedSourceIds(sourceIds: string[]): Promise<Set<string>> {
    if (sourceIds.length === 0) {
      return new Set();
    }
    const rows = await this.prisma.artJobPosting.findMany({
      where: {
        sourceId: { in: sourceIds },
        excludedAt: { not: null },
      },
      select: { sourceId: true },
    });
    return new Set(rows.map((row) => row.sourceId));
  }

  async setExcluded(sourceId: string, excluded: boolean): Promise<boolean> {
    const found = await this.prisma.artJobPosting.findFirst({
      where: { sourceId },
      select: { id: true, company: true, title: true },
    });
    if (!found) {
      return false;
    }
    if (excluded) {
      await this.prisma.artJobPosting.update({
        where: { id: found.id },
        data: { excludedAt: new Date() },
      });
      return true;
    }
    // 되돌리기는 같은 공고(회사 + 제목) 전부를 푼다. 발송 필터가 그 단위로 거르므로, 같은 제목의
    // 다른 번호가 제외로 남아 있으면 이 행만 풀어도 재등록은 계속 걸러진다.
    const key = exclusionKey(found.company, found.title);
    const excludedRows = await this.prisma.artJobPosting.findMany({
      where: { excludedAt: { not: null } },
      select: { id: true, company: true, title: true },
    });
    const ids = excludedRows
      .filter((row) => exclusionKey(row.company, row.title) === key)
      .map((row) => row.id);
    await this.prisma.artJobPosting.updateMany({
      where: { id: { in: ids } },
      data: { excludedAt: null },
    });
    return true;
  }

  async findInterestedSourceIds(sourceIds: string[]): Promise<Set<string>> {
    if (sourceIds.length === 0) {
      return new Set();
    }
    const rows = await this.prisma.artJobPosting.findMany({
      where: {
        sourceId: { in: sourceIds },
        interestedAt: { not: null },
      },
      select: { sourceId: true },
    });
    return new Set(rows.map((row) => row.sourceId));
  }

  async setInterested(
    sourceId: string,
    interested: boolean,
    userId: string,
  ): Promise<InterestedPosting | null> {
    const found = await this.prisma.artJobPosting.findFirst({
      where: { sourceId },
      select: { id: true, deadlineDate: true },
    });
    if (!found) {
      return null;
    }
    await this.prisma.artJobPosting.update({
      where: { id: found.id },
      data: interested
        ? { interestedAt: new Date(), interestedBy: userId }
        : { interestedAt: null, interestedBy: null },
    });
    return {
      deadlineDate: found.deadlineDate
        ? utcDateToPlainDate(found.deadlineDate)
        : null,
    };
  }

  async findDueReminders(
    deadline: PlainDate,
    remindedBefore: Date,
  ): Promise<ArtJobReminderPosting[]> {
    return await this.prisma.artJobPosting.findMany({
      where: {
        deadlineDate: plainDateToUtcDate(deadline),
        interestedAt: { not: null },
        excludedAt: null,
        OR: [
          { deadlineRemindedAt: null },
          { deadlineRemindedAt: { lt: remindedBefore } },
        ],
      },
      select: {
        id: true,
        company: true,
        title: true,
        detailUrl: true,
        interestedBy: true,
      },
      orderBy: { id: 'asc' },
    });
  }

  async markReminded(ids: number[], at: Date): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    await this.prisma.artJobPosting.updateMany({
      where: { id: { in: ids } },
      data: { deadlineRemindedAt: at },
    });
  }
}
