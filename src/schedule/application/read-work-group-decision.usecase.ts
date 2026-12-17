import { Inject, Injectable } from '@nestjs/common';

import {
  WORK_GROUP_DECISION_REPOSITORY_PORT,
  WorkGroupDecisionRepositoryPort,
} from '../domain/port/work-group-decision.repository.port';
import {
  CurrentWorkGroupCandidate,
  parseWorkGroupMembers,
  snapshotWorkGroupCandidate,
  WorkGroupDecisionChoice,
} from '../domain/work-group-decision';

export interface ReadWorkGroupDecisionInput {
  ownerUserId: string;
  candidate: CurrentWorkGroupCandidate;
}

export interface ApplicableWorkGroupDecision {
  choice: WorkGroupDecisionChoice;
  version: number;
}

export interface ListCurrentConfirmedGroupsInput {
  ownerUserId: string;
  currentItemIds: ReadonlySet<number>;
}

export interface ConfirmedWorkGroupMembers {
  groupKey: string;
  scheduleItemIds: number[];
  version: number;
}

@Injectable()
export class ReadWorkGroupDecisionUsecase {
  constructor(
    @Inject(WORK_GROUP_DECISION_REPOSITORY_PORT)
    private readonly repository: WorkGroupDecisionRepositoryPort,
  ) {}

  async execute({
    ownerUserId,
    candidate,
  }: ReadWorkGroupDecisionInput): Promise<ApplicableWorkGroupDecision | null> {
    const snapshot = snapshotWorkGroupCandidate(candidate);
    if (!ownerUserId.trim() || !snapshot) {
      return null;
    }
    const found = await this.repository.findCurrent({
      ownerUserId,
      groupKey: snapshot.groupKey,
    });
    if (!found) {
      return null;
    }
    const sameIdentity =
      found.ownerUserId === ownerUserId && found.groupKey === snapshot.groupKey;
    if (!sameIdentity || found.memberDigest !== snapshot.memberDigest) {
      return null;
    }
    return { choice: found.choice, version: found.version };
  }

  async listConfirmed({
    ownerUserId,
    currentItemIds,
  }: ListCurrentConfirmedGroupsInput): Promise<ConfirmedWorkGroupMembers[]> {
    if (!ownerUserId.trim()) {
      return [];
    }
    const records = await this.repository.listConfirmed({ ownerUserId });
    const valid = records.flatMap((record) => {
      if (
        record.ownerUserId !== ownerUserId ||
        record.choice !== WorkGroupDecisionChoice.CONFIRMED
      ) {
        return [];
      }
      const parsed = parseWorkGroupMembers(record.groupKey);
      if (!parsed || parsed.memberDigest !== record.memberDigest) {
        return [];
      }
      const stillPresent = parsed.memberIds.every((id) =>
        currentItemIds.has(id),
      );
      if (!stillPresent) {
        return [];
      }
      return [
        {
          groupKey: parsed.groupKey,
          scheduleItemIds: parsed.memberIds,
          version: record.version,
        },
      ];
    });
    const counts = new Map<number, number>();
    valid.forEach((group) => {
      group.scheduleItemIds.forEach((id) => {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      });
    });
    const unambiguous = valid.filter((group) =>
      group.scheduleItemIds.every((id) => counts.get(id) === 1),
    );
    return unambiguous;
  }
}
