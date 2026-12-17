import { Inject, Injectable, Logger } from '@nestjs/common';

import { classifyWorkContext } from '../../work-context/domain/classify-work-context';
import {
  WORK_CONTEXT_REPOSITORY_PORT,
  WorkContextRepositoryPort,
} from '../../work-context/domain/port/work-context.repository.port';
import { WorkContextRule } from '../../work-context/domain/work-context.type';
import {
  WorkClassificationInput,
  WorkDispositionTurn,
  WorkOwnership,
} from '../../work-context/domain/work-disposition.type';
import { parsePullRequestUrl } from '../domain/github-source-url';
import { ScheduleItemRecord, ScheduleSource } from '../domain/schedule.type';
import { ResolvedTurn } from './resolve-work-turns.usecase';

export interface ApplyWorkContextRulesInput {
  ownerId: string | null;
  items: ScheduleItemRecord[];
  signals: Map<number, ResolvedTurn>;
  now: Date;
}

@Injectable()
export class ApplyWorkContextRulesUsecase {
  private readonly logger = new Logger(ApplyWorkContextRulesUsecase.name);
  constructor(
    @Inject(WORK_CONTEXT_REPOSITORY_PORT)
    private readonly repository: WorkContextRepositoryPort,
  ) {}

  async execute({
    ownerId,
    items,
    signals,
    now,
  }: ApplyWorkContextRulesInput): Promise<Map<number, ResolvedTurn>> {
    const result = new Map(signals);
    if (!ownerId) {
      return result;
    }
    const rules = await this.readRules(ownerId);
    if (rules === null) {
      for (const item of items) {
        const signal = signals.get(item.id);
        if (item.slackUserId !== ownerId) {
          continue;
        }
        if (!signal || signal.corrected) {
          continue;
        }
        result.set(item.id, {
          ...signal,
          turn: 'UNKNOWN',
          reason: null,
          observed: false,
          wait: null,
          reviewers: [],
          signalRevision: undefined,
          notMine: false,
          workContextUnavailable: true,
        });
      }
      return result;
    }
    if (rules.length === 0) {
      return result;
    }
    for (const item of items) {
      if (item.slackUserId !== ownerId) {
        continue;
      }
      const signal = signals.get(item.id);
      if (!signal || signal.corrected) {
        continue;
      }
      const classification = classificationInput({ item, signal, now, rules });
      const applicable = rules.some((rule) => {
        const singleRule = classifyWorkContext({
          ...classification,
          rules: [rule],
        });
        return singleRule.ownership !== WorkOwnership.UNKNOWN;
      });
      if (!applicable) {
        continue;
      }
      const disposition = classifyWorkContext(classification);
      const turn = turnOf(disposition.turn);
      const sameTurn = turn === signal.turn;
      result.set(item.id, {
        ...signal,
        turn,
        reason: sameTurn ? signal.reason : null,
        wait: sameTurn ? signal.wait : null,
        reviewers: turn === 'WAITING_OTHERS' ? signal.reviewers : [],
        observed: disposition.observed,
        notMine: disposition.ownership === WorkOwnership.NOT_MINE,
      });
    }
    return result;
  }

  private async readRules(
    ownerUserId: string,
  ): Promise<WorkContextRule[] | null> {
    try {
      const active = await this.repository.findActive({ ownerUserId });
      return active?.document.rules ?? [];
    } catch {
      this.logger.warn(
        '승인된 업무 노트를 읽지 못해 차례를 확인 필요로 표시합니다.',
      );
      return null;
    }
  }
}

const classificationInput = ({
  item,
  signal,
  now,
  rules,
}: {
  item: ScheduleItemRecord;
  signal: ResolvedTurn;
  now: Date;
  rules: WorkContextRule[];
}): WorkClassificationInput => ({
  personalRepository: false,
  authoredByOwner: false,
  assignedToOwner: false,
  confirmedOtherOwner: false,
  observed: signal.observed,
  ownerActionRequired: signal.turn === 'MY_TURN',
  reviewRequested: signal.turn === 'WAITING_OTHERS',
  signalRevision: signal.signalRevision ?? null,
  correction: null,
  repository: repositoryOf({ item, signal }),
  project: null,
  itemId: `schedule:${item.id}`,
  now: now.toISOString(),
  rules,
});

const repositoryOf = ({
  item,
  signal,
}: {
  item: ScheduleItemRecord;
  signal: ResolvedTurn;
}): string | null => {
  const linked = signal.groupEvidence ?? [];
  if (linked.length > 0) {
    const repositories = new Set(
      linked.map((evidence) => evidence.ref.repo.toLowerCase()),
    );
    if (repositories.size === 1) {
      return linked[0].ref.repo;
    }
    return null;
  }
  if (item.source === ScheduleSource.GITHUB_PR && item.sourceKey) {
    const reference = parsePullRequestUrl(item.sourceKey);
    return reference?.repo ?? null;
  }
  return null;
};

const turnOf = (turn: WorkDispositionTurn): ResolvedTurn['turn'] => {
  if (turn === WorkDispositionTurn.MY_ACTION) {
    return 'MY_TURN';
  }
  if (turn === WorkDispositionTurn.WAITING_APPROVAL) {
    return 'WAITING_OTHERS';
  }
  return 'UNKNOWN';
};
