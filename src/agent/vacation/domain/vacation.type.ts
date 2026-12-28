import { PlainDate } from './plain-date';

export interface LeaveUsageRecord {
  id: number;
  slackUserId: string;
  startDate: PlainDate;
  endDate: PlainDate;
  businessDays: number;
  memo: string | null;
  createdAt: Date;
}

// 잔여 조회 결과 (asOf 가 속한 회기 기준). 부여 일수가 미입력이면 부여·잔여가 null 이다.
export interface VacationBalance {
  hireDate: PlainDate;
  asOf: PlainDate;
  periodStart: PlainDate;
  periodEnd: PlainDate;
  grantedDays: number | null;
  usedDays: number;
  remainingDays: number | null;
  usagesInPeriod: LeaveUsageRecord[];
}

export interface RegisterLeaveInput {
  slackUserId: string;
  startDate: PlainDate;
  endDate: PlainDate;
  memo?: string;
}

export interface RegisterLeaveResult {
  registered: LeaveUsageRecord;
  balance: VacationBalance;
}

export interface ListUsageInput {
  slackUserId: string;
}

export interface CancelLeaveResult {
  canceledId: number;
  balance: VacationBalance;
}
