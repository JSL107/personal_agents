import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../prisma/prisma.service';
import { plainDateToUtcDate, utcDateToPlainDate } from '../domain/plain-date';
import {
  LeaveUsageRepositoryPort,
  SaveLeaveInput,
  SoftCancelInput,
} from '../domain/port/leave-usage.repository.port';
import { LeaveUsageRecord } from '../domain/vacation.type';

type LeaveUsageRow = {
  id: number;
  slackUserId: string;
  startDate: Date;
  endDate: Date;
  businessDays: number;
  memo: string | null;
  createdAt: Date;
};

@Injectable()
export class LeaveUsagePrismaRepository implements LeaveUsageRepositoryPort {
  constructor(private readonly prisma: PrismaService) {}

  async save(input: SaveLeaveInput): Promise<LeaveUsageRecord> {
    const row = await this.prisma.leaveUsage.create({
      data: {
        slackUserId: input.slackUserId,
        startDate: plainDateToUtcDate(input.startDate),
        endDate: plainDateToUtcDate(input.endDate),
        businessDays: input.businessDays,
        memo: input.memo ?? null,
      },
    });
    return mapRow(row);
  }

  async findActiveByUser(slackUserId: string): Promise<LeaveUsageRecord[]> {
    const rows = await this.prisma.leaveUsage.findMany({
      where: { slackUserId, canceledAt: null },
      orderBy: { startDate: 'desc' },
    });
    return rows.map(mapRow);
  }

  // 본인 소유 + 아직 미취소 건만 취소. 영향 행이 0 이면 false (없거나 남의 것).
  async softCancel({
    slackUserId,
    usageId,
    canceledAt,
  }: SoftCancelInput): Promise<boolean> {
    const { count } = await this.prisma.leaveUsage.updateMany({
      where: { id: usageId, slackUserId, canceledAt: null },
      data: { canceledAt },
    });
    return count > 0;
  }
}

const mapRow = (row: LeaveUsageRow): LeaveUsageRecord => ({
  id: row.id,
  slackUserId: row.slackUserId,
  startDate: utcDateToPlainDate(row.startDate),
  endDate: utcDateToPlainDate(row.endDate),
  businessDays: row.businessDays,
  memo: row.memo,
  createdAt: row.createdAt,
});
