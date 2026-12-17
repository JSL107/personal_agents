import { Inject, Injectable } from '@nestjs/common';

import {
  WORK_CONTEXT_UNIT_OF_WORK_PORT,
  WorkContextUnitOfWorkPort,
} from '../domain/port/work-context.unit-of-work.port';
import {
  SavedWorkCorrection,
  SaveWorkCorrectionInput,
  SaveWorkCorrectionResult,
  WorkCorrectionStatus,
} from '../domain/work-context.type';

interface PreviousResultInput {
  input: SaveWorkCorrectionInput;
  found: SavedWorkCorrection;
}

function previousResult({
  input,
  found,
}: PreviousResultInput): SaveWorkCorrectionResult {
  const same =
    input.ownerUserId === found.ownerUserId &&
    input.itemId === found.itemId &&
    input.reportRunId === found.reportRunId &&
    input.requestId === found.requestId &&
    input.expectedVersion === found.expectedVersion &&
    input.signalRevision === found.signalRevision &&
    input.choice === found.choice &&
    input.note === found.note;
  if (same) {
    return { status: WorkCorrectionStatus.APPLIED, version: found.version };
  }
  return { status: WorkCorrectionStatus.CONFLICT, version: null };
}

@Injectable()
export class SaveWorkCorrectionUsecase {
  constructor(
    @Inject(WORK_CONTEXT_UNIT_OF_WORK_PORT)
    private readonly unitOfWork: WorkContextUnitOfWorkPort,
  ) {}

  async execute(
    input: SaveWorkCorrectionInput,
  ): Promise<SaveWorkCorrectionResult> {
    return this.unitOfWork.run(async (transaction) => {
      const match = /^schedule:([1-9][0-9]*)$/.exec(input.itemId);
      if (!match) {
        return { status: WorkCorrectionStatus.STALE, version: null };
      }
      const scheduleItemId = Number(match[1]);
      if (!Number.isSafeInteger(scheduleItemId)) {
        return { status: WorkCorrectionStatus.STALE, version: null };
      }
      // reportRunId 열은 기존 이름을 유지한다. 이 경로에서는 DailyTodoList.id를 담는다.
      const reportListId = input.reportRunId;
      const targetInput = {
        ownerUserId: input.ownerUserId,
        reportListId,
        scheduleItemId,
      };
      const locked = await transaction.lockCorrectionReport(targetInput);
      if (!locked) {
        return { status: WorkCorrectionStatus.STALE, version: null };
      }
      const target = await transaction.findCorrectionItem(targetInput);
      if (!target?.signalRevision) {
        return { status: WorkCorrectionStatus.STALE, version: null };
      }
      if (target.signalRevision !== input.signalRevision) {
        return { status: WorkCorrectionStatus.STALE, version: null };
      }
      const redacted = await transaction.isCorrectionRequestRedacted(input);
      if (redacted) {
        return { status: WorkCorrectionStatus.CONFLICT, version: null };
      }
      const found = await transaction.findCorrection(input);
      if (found) {
        return previousResult({ input, found });
      }
      if (target.expectedVersion !== input.expectedVersion) {
        return { status: WorkCorrectionStatus.STALE, version: null };
      }
      await transaction.ensureCorrectionHead(input);
      const advanced = await transaction.advanceCorrectionHead(input);
      if (!advanced) {
        const current = await transaction.findCorrection(input);
        if (current) {
          return previousResult({ input, found: current });
        }
        return { status: WorkCorrectionStatus.STALE, version: null };
      }
      const version = input.expectedVersion + 1;
      await transaction.saveCorrection({ ...input, version });
      const updated = await transaction.updateCorrectionSnapshot({
        ...targetInput,
        signalRevision: input.signalRevision,
        choice: input.choice,
      });
      if (!updated) {
        throw new Error('저장된 아침 목록이 정정 중 바뀌었습니다.');
      }
      return { status: WorkCorrectionStatus.APPLIED, version };
    });
  }
}
