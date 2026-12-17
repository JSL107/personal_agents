import { Inject, Injectable, Logger } from '@nestjs/common';

import {
  WORK_CONTEXT_REPOSITORY_PORT,
  WorkContextRepositoryPort,
} from '../../work-context/domain/port/work-context.repository.port';
import { WorkCorrectionChoice } from '../../work-context/domain/work-context.type';
import { ResolvedTurn } from './resolve-work-turns.usecase';

export interface CorrectedTurn extends ResolvedTurn {
  notMine?: boolean;
  corrected?: true;
}

export interface ApplyWorkContextCorrectionsInput {
  ownerId: string | null;
  turns: Map<number, ResolvedTurn>;
}

@Injectable()
export class ApplyWorkContextCorrectionsUsecase {
  private readonly logger = new Logger(ApplyWorkContextCorrectionsUsecase.name);

  constructor(
    @Inject(WORK_CONTEXT_REPOSITORY_PORT)
    private readonly repository: WorkContextRepositoryPort,
  ) {}

  async execute({
    ownerId,
    turns,
  }: ApplyWorkContextCorrectionsInput): Promise<Map<number, CorrectedTurn>> {
    const corrected = new Map<number, CorrectedTurn>(turns);
    if (!ownerId) {
      return corrected;
    }
    for (const [scheduleItemId, current] of turns) {
      if (!current.observed || !current.signalRevision) {
        continue;
      }
      const itemId = `schedule:${scheduleItemId}`;
      try {
        const saved = await this.repository.findLatestCorrection({
          ownerUserId: ownerId,
          itemId,
        });
        const identityMatches =
          saved?.ownerUserId === ownerId && saved.itemId === itemId;
        const sameRevision =
          identityMatches && saved?.signalRevision === current.signalRevision;
        if (sameRevision && saved?.choice === WorkCorrectionChoice.NOT_MINE) {
          corrected.set(scheduleItemId, {
            ...current,
            notMine: true,
            corrected: true,
          });
          continue;
        }
        if (sameRevision && saved?.choice === WorkCorrectionChoice.MY_TURN) {
          corrected.set(scheduleItemId, {
            ...current,
            turn: 'MY_TURN',
            reason: null,
            wait: null,
            reviewers: [],
            notMine: false,
            corrected: true,
          });
          continue;
        }
        if (
          sameRevision &&
          saved?.choice === WorkCorrectionChoice.WAITING_OTHERS
        ) {
          corrected.set(scheduleItemId, {
            ...current,
            turn: 'WAITING_OTHERS',
            reason: '리뷰 대기',
            wait: { label: '리뷰 대기', days: null },
            reviewers: [],
            notMine: false,
            corrected: true,
          });
          continue;
        }
        const redacted = await this.repository.hasRedactedCorrectionRevision({
          ownerUserId: ownerId,
          itemId,
          signalRevision: current.signalRevision,
        });
        if (redacted) {
          corrected.set(scheduleItemId, {
            ...current,
            turn: 'UNKNOWN',
            reason: null,
            observed: false,
            wait: null,
            reviewers: [],
          });
        }
      } catch {
        this.logger.warn(
          '업무 항목 정정 조회 실패; 차례를 확인 필요로 표시합니다.',
        );
        corrected.set(scheduleItemId, {
          ...current,
          turn: 'UNKNOWN',
          reason: null,
          observed: false,
          wait: null,
          reviewers: [],
        });
      }
    }
    return corrected;
  }
}
