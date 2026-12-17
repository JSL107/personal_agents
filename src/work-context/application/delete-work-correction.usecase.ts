import { Inject, Injectable } from '@nestjs/common';

import {
  WORK_CONTEXT_UNIT_OF_WORK_PORT,
  WorkContextUnitOfWorkPort,
} from '../domain/port/work-context.unit-of-work.port';
import {
  DeleteWorkCorrectionInput,
  DeleteWorkCorrectionResult,
  WorkCorrectionDeletionScope,
  WorkCorrectionStatus,
} from '../domain/work-context.type';

const scope = WorkCorrectionDeletionScope.ALL_ITEM_CORRECTIONS;

const deletionResult = ({
  status,
  version,
}: {
  status: WorkCorrectionStatus;
  version: number | null;
}): DeleteWorkCorrectionResult => ({ status, version, scope });

@Injectable()
export class DeleteWorkCorrectionUsecase {
  constructor(
    @Inject(WORK_CONTEXT_UNIT_OF_WORK_PORT)
    private readonly unitOfWork: WorkContextUnitOfWorkPort,
  ) {}

  async execute(
    input: DeleteWorkCorrectionInput,
  ): Promise<DeleteWorkCorrectionResult> {
    return this.unitOfWork.run(async (transaction) => {
      const foundTombstone = await transaction.findDeletionTombstone(input);
      if (foundTombstone) {
        const same =
          foundTombstone.itemId === input.itemId &&
          foundTombstone.reportRunId === input.reportRunId &&
          foundTombstone.expectedVersion === input.expectedVersion &&
          foundTombstone.signalRevision === input.signalRevision;
        if (same) {
          return deletionResult({
            status: WorkCorrectionStatus.APPLIED,
            version: foundTombstone.version,
          });
        }
        return deletionResult({
          status: WorkCorrectionStatus.CONFLICT,
          version: null,
        });
      }
      const used = await transaction.isCorrectionRequestRedacted(input);
      if (used) {
        return deletionResult({
          status: WorkCorrectionStatus.CONFLICT,
          version: null,
        });
      }
      const priorSave = await transaction.findCorrection(input);
      if (priorSave) {
        return deletionResult({
          status: WorkCorrectionStatus.CONFLICT,
          version: null,
        });
      }
      const match = /^schedule:([1-9][0-9]*)$/.exec(input.itemId);
      if (!match) {
        return deletionResult({
          status: WorkCorrectionStatus.STALE,
          version: null,
        });
      }
      const scheduleItemId = Number(match[1]);
      if (!Number.isSafeInteger(scheduleItemId)) {
        return deletionResult({
          status: WorkCorrectionStatus.STALE,
          version: null,
        });
      }
      // reportRunId는 기존 DB 열 이름이며 이 API에서는 DailyTodoList.id다.
      const targetInput = {
        ownerUserId: input.ownerUserId,
        reportListId: input.reportRunId,
        scheduleItemId,
      };
      const locked =
        await transaction.lockCorrectionReportsForItem(targetInput);
      if (!locked) {
        return deletionResult({
          status: WorkCorrectionStatus.STALE,
          version: null,
        });
      }
      const target = await transaction.findCorrectionItem(targetInput);
      if (!target || target.signalRevision !== input.signalRevision) {
        return deletionResult({
          status: WorkCorrectionStatus.STALE,
          version: null,
        });
      }
      if (target.expectedVersion !== input.expectedVersion) {
        return deletionResult({
          status: WorkCorrectionStatus.STALE,
          version: null,
        });
      }
      const history = await transaction.findCorrectionHistory(input);
      if (history.length === 0) {
        return deletionResult({
          status: WorkCorrectionStatus.STALE,
          version: null,
        });
      }
      const advanced = await transaction.advanceCorrectionHead(input);
      if (!advanced) {
        return deletionResult({
          status: WorkCorrectionStatus.STALE,
          version: null,
        });
      }
      await transaction.clearCorrectionSnapshots({
        ownerUserId: input.ownerUserId,
        itemId: input.itemId,
        history,
      });
      await transaction.redactCorrectionHistory(input);
      const version = input.expectedVersion + 1;
      await transaction.saveDeletionTombstone({ ...input, version });
      return deletionResult({ status: WorkCorrectionStatus.APPLIED, version });
    });
  }
}
