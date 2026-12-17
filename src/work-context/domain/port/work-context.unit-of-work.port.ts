import {
  DeleteWorkCorrectionInput,
  SavedWorkCorrection,
  WorkContextDocument,
  WorkContextProposalStatus,
  WorkCorrectionChoice,
} from '../work-context.type';
import {
  ApproveWorkContextProposalInput,
  FindWorkContextInput,
  WorkContextVersionInput,
} from './work-context.repository.port';

export const WORK_CONTEXT_UNIT_OF_WORK_PORT = Symbol(
  'WORK_CONTEXT_UNIT_OF_WORK_PORT',
);

export interface WorkContextProposal {
  baseVersion: number;
  status: string;
  appliedVersion: number | null;
  document: WorkContextDocument | null;
  sourceRunId: number | null;
}

export interface FindFeedbackInput {
  ownerUserId: string;
  agentRunId: number;
}
export interface FeedbackVerdict {
  verdict: string;
  note: string | null;
}

export interface AdvanceWorkContextInput extends FindWorkContextInput {
  baseVersion: number;
}

export interface SaveWorkContextVersionInput extends FindWorkContextInput {
  version: number;
  document: WorkContextDocument;
}

export interface ResolveWorkContextProposalInput extends ApproveWorkContextProposalInput {
  status: WorkContextProposalStatus;
  version: number | null;
}

export interface FindCorrectionInput {
  ownerUserId: string;
  requestId: string;
}
export interface CorrectionHeadInput {
  ownerUserId: string;
  itemId: string;
}
export interface AdvanceCorrectionHeadInput extends CorrectionHeadInput {
  expectedVersion: number;
}

export interface FindCorrectionReportInput {
  ownerUserId: string;
  kstDate: string;
}

export interface FindCorrectionItemInput {
  ownerUserId: string;
  reportListId: number;
  scheduleItemId: number;
}

export interface WorkCorrectionReportItem {
  scheduleItemId: number;
  title: string;
  url: string | null;
  turn: string;
  signalRevision: string | null;
  expectedVersion: number;
  latestChoice: WorkCorrectionChoice | null;
  note: string | null;
  groupKey: string | null;
  groupKind: string | null;
}

export interface WorkCorrectionReport {
  reportListId: number;
  kstDate: string;
  items: WorkCorrectionReportItem[];
}

export interface UpdateCorrectionSnapshotInput extends FindCorrectionItemInput {
  signalRevision: string;
  choice: WorkCorrectionChoice;
}

export interface CorrectionHistoryEntry {
  signalRevision: string;
  choice: WorkCorrectionChoice;
}

export interface DeletionTombstone extends DeleteWorkCorrectionInput {
  version: number;
}

export interface ClearCorrectionSnapshotsInput extends CorrectionHeadInput {
  history: CorrectionHistoryEntry[];
}

export interface WorkContextTransactionPort {
  findFeedback(input: FindFeedbackInput): Promise<FeedbackVerdict[]>;
  findHead(input: FindWorkContextInput): Promise<number | null>;
  deleteVersion(input: WorkContextVersionInput): Promise<boolean>;
  redactAppliedProposals(input: WorkContextVersionInput): Promise<void>;
  findCorrection(
    input: FindCorrectionInput,
  ): Promise<SavedWorkCorrection | null>;
  findDeletionTombstone(
    input: FindCorrectionInput,
  ): Promise<DeletionTombstone | null>;
  isCorrectionRequestRedacted(input: FindCorrectionInput): Promise<boolean>;
  findCorrectionHistory(
    input: CorrectionHeadInput,
  ): Promise<CorrectionHistoryEntry[]>;
  redactCorrectionHistory(input: CorrectionHeadInput): Promise<void>;
  saveDeletionTombstone(input: DeletionTombstone): Promise<void>;
  clearCorrectionSnapshots(input: ClearCorrectionSnapshotsInput): Promise<void>;
  lockCorrectionReportsForItem(
    input: FindCorrectionItemInput,
  ): Promise<boolean>;
  findCorrectionReport(
    input: FindCorrectionReportInput,
  ): Promise<WorkCorrectionReport | null>;
  findCorrectionItem(
    input: FindCorrectionItemInput,
  ): Promise<WorkCorrectionReportItem | null>;
  lockCorrectionReport(input: FindCorrectionItemInput): Promise<boolean>;
  updateCorrectionSnapshot(
    input: UpdateCorrectionSnapshotInput,
  ): Promise<boolean>;
  ensureCorrectionHead(input: CorrectionHeadInput): Promise<void>;
  advanceCorrectionHead(input: AdvanceCorrectionHeadInput): Promise<boolean>;
  saveCorrection(input: SavedWorkCorrection): Promise<void>;
  findProposal(
    input: ApproveWorkContextProposalInput,
  ): Promise<WorkContextProposal | null>;
  advanceHead(input: AdvanceWorkContextInput): Promise<boolean>;
  saveVersion(input: SaveWorkContextVersionInput): Promise<void>;
  resolveProposal(input: ResolveWorkContextProposalInput): Promise<boolean>;
}

export interface WorkContextUnitOfWorkPort {
  run<T>(
    work: (transaction: WorkContextTransactionPort) => Promise<T>,
  ): Promise<T>;
}
