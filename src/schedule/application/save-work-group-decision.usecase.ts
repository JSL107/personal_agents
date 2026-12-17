import { Inject, Injectable } from '@nestjs/common';

import {
  WORK_GROUP_DECISION_REPOSITORY_PORT,
  WorkGroupDecisionRepositoryPort,
  WorkGroupDecisionSaveResult,
} from '../domain/port/work-group-decision.repository.port';
import {
  CurrentWorkGroupCandidate,
  snapshotWorkGroupCandidate,
  WorkGroupDecisionChoice,
} from '../domain/work-group-decision';

export interface SaveWorkGroupDecisionRequest {
  ownerUserId: string;
  candidate: CurrentWorkGroupCandidate;
  choice: WorkGroupDecisionChoice;
  requestId: string;
  reportListId: number;
  expectedVersion: number;
}

@Injectable()
export class SaveWorkGroupDecisionUsecase {
  constructor(
    @Inject(WORK_GROUP_DECISION_REPOSITORY_PORT)
    private readonly repository: WorkGroupDecisionRepositoryPort,
  ) {}

  async execute({
    ownerUserId,
    candidate,
    choice,
    requestId,
    reportListId,
    expectedVersion,
  }: SaveWorkGroupDecisionRequest): Promise<WorkGroupDecisionSaveResult> {
    const snapshot = snapshotWorkGroupCandidate(candidate);
    const validRequest = /^[a-zA-Z0-9_-]{1,128}$/.test(requestId);
    const validVersion =
      Number.isSafeInteger(expectedVersion) && expectedVersion >= 0;
    const validReport = Number.isSafeInteger(reportListId) && reportListId > 0;
    const validChoice = Object.values(WorkGroupDecisionChoice).includes(choice);
    const validIdentity = Boolean(ownerUserId.trim() && snapshot);
    const validInput =
      validIdentity &&
      validRequest &&
      validVersion &&
      validReport &&
      validChoice;
    if (!validInput || !snapshot) {
      throw new Error('같은 일 후보 결정 요청이 올바르지 않습니다.');
    }
    const result = await this.repository.save({
      ownerUserId,
      groupKey: snapshot.groupKey,
      memberDigest: snapshot.memberDigest,
      snapshotDigest: snapshot.snapshotDigest,
      choice,
      requestId,
      reportListId,
      expectedVersion,
    });
    return result;
  }
}
