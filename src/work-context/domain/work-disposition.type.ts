export enum WorkOwnership {
  MINE = 'MINE',
  NOT_MINE = 'NOT_MINE',
  UNKNOWN = 'UNKNOWN',
}

export enum WorkDispositionTurn {
  MY_ACTION = 'MY_ACTION',
  WAITING_APPROVAL = 'WAITING_APPROVAL',
  UNKNOWN = 'UNKNOWN',
}

export interface WorkCorrection {
  ownership: WorkOwnership;
  turn: WorkDispositionTurn;
  signalRevision: string;
}

export interface WorkClassificationInput {
  personalRepository: boolean;
  authoredByOwner: boolean;
  assignedToOwner: boolean;
  confirmedOtherOwner: boolean;
  observed: boolean;
  ownerActionRequired: boolean;
  reviewRequested: boolean;
  signalRevision: string | null;
  correction: WorkCorrection | null;
  repository: string | null;
  project: string | null;
  itemId: string;
  now: string;
  rules: WorkContextRule[];
}

export interface WorkDisposition {
  ownership: WorkOwnership;
  turn: WorkDispositionTurn;
  observed: boolean;
}
import { WorkContextRule } from './work-context.type';
