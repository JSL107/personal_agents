import { LeaveUsageRecord, RegisterLeaveInput } from '../vacation.type';

export const LEAVE_USAGE_REPOSITORY_PORT = Symbol(
  'LEAVE_USAGE_REPOSITORY_PORT',
);

// businessDays 는 호출자(usecase)가 계산해 넘긴다. repo 는 저장/조회만.
export interface SaveLeaveInput extends RegisterLeaveInput {
  businessDays: number;
}

export interface SoftCancelInput {
  slackUserId: string;
  usageId: number;
  canceledAt: Date;
}

export interface LeaveUsageRepositoryPort {
  save(input: SaveLeaveInput): Promise<LeaveUsageRecord>;
  findActiveByUser(slackUserId: string): Promise<LeaveUsageRecord[]>;
  // 본인 소유 + 아직 미취소 건만 취소. 영향 행이 0 이면 false (없거나 남의 것).
  softCancel(input: SoftCancelInput): Promise<boolean>;
}
