import { WorkGroupDecisionChoice } from '../work-group-decision';

export const WORK_GROUP_DECISION_REPOSITORY_PORT = Symbol(
  'WORK_GROUP_DECISION_REPOSITORY_PORT',
);

export interface FindWorkGroupDecisionInput {
  ownerUserId: string;
  groupKey: string;
}

export interface ListConfirmedGroupDecisionsInput {
  ownerUserId: string;
}

export interface WorkGroupDecisionRecord extends FindWorkGroupDecisionInput {
  choice: WorkGroupDecisionChoice;
  memberDigest: string;
  snapshotDigest: string;
  version: number;
}

export interface SaveWorkGroupDecisionInput extends FindWorkGroupDecisionInput {
  reportListId: number;
  choice: WorkGroupDecisionChoice;
  memberDigest: string;
  snapshotDigest: string;
  requestId: string;
  expectedVersion: number;
}

export enum WorkGroupDecisionSaveStatus {
  APPLIED = 'APPLIED',
  STALE = 'STALE',
  CONFLICT = 'CONFLICT',
}

export interface WorkGroupDecisionSaveResult {
  status: WorkGroupDecisionSaveStatus;
  version: number | null;
}

export interface WorkGroupDecisionRepositoryPort {
  findCurrent(
    input: FindWorkGroupDecisionInput,
  ): Promise<WorkGroupDecisionRecord | null>;
  listConfirmed(
    input: ListConfirmedGroupDecisionsInput,
  ): Promise<WorkGroupDecisionRecord[]>;
  save(input: SaveWorkGroupDecisionInput): Promise<WorkGroupDecisionSaveResult>;
}
