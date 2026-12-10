import { Inject, Injectable } from '@nestjs/common';

import {
  LEAVE_USAGE_REPOSITORY_PORT,
  LeaveUsageRepositoryPort,
} from '../domain/port/leave-usage.repository.port';
import { LeaveUsageRecord, ListUsageInput } from '../domain/vacation.type';

// 단순 조회라 AgentRun 라이프사이클 미사용 (audit 가치 낮음 — 부작용 없음).
@Injectable()
export class ListUsageUsecase {
  constructor(
    @Inject(LEAVE_USAGE_REPOSITORY_PORT)
    private readonly repository: LeaveUsageRepositoryPort,
  ) {}

  async execute({ slackUserId }: ListUsageInput): Promise<LeaveUsageRecord[]> {
    return this.repository.findActiveByUser(slackUserId);
  }
}
