import {
  ActiveWorkContext,
  SavedWorkCorrection,
  WorkContextDocument,
  WorkContextVersionPage,
} from '../work-context.type';

export const WORK_CONTEXT_REPOSITORY_PORT = Symbol(
  'WORK_CONTEXT_REPOSITORY_PORT',
);

export interface FindWorkContextInput {
  ownerUserId: string;
}

export interface CreateWorkContextProposalInput {
  ownerUserId: string;
  baseVersion: number;
  document: WorkContextDocument;
}

export interface CreateFeedbackProposalInput extends CreateWorkContextProposalInput {
  requestKey: string;
  agentRunId: number;
}
export interface CreateDirectProposalInput extends CreateWorkContextProposalInput {
  requestId: string;
}
export interface FeedbackProposalIdentity {
  proposalId: number;
  previewId: string;
}

export interface ApproveWorkContextProposalInput {
  ownerUserId: string;
  proposalId: number;
}

export interface WorkContextVersionInput extends FindWorkContextInput {
  version: number;
}
export interface ListWorkContextVersionsInput extends FindWorkContextInput {
  before: number | null;
}
export interface FindItemCorrectionInput extends FindWorkContextInput {
  itemId: string;
}
export interface FindCorrectionRevisionInput extends FindItemCorrectionInput {
  signalRevision: string;
}

export interface WorkContextRepositoryPort {
  findActive(input: FindWorkContextInput): Promise<ActiveWorkContext | null>;
  findVersions(
    input: ListWorkContextVersionsInput,
  ): Promise<WorkContextVersionPage>;
  findVersion(
    input: WorkContextVersionInput,
  ): Promise<ActiveWorkContext | null>;
  findLatestCorrection(
    input: FindItemCorrectionInput,
  ): Promise<SavedWorkCorrection | null>;
  hasRedactedCorrectionRevision(
    input: FindCorrectionRevisionInput,
  ): Promise<boolean>;
  createProposal(input: CreateWorkContextProposalInput): Promise<number>;
  createDirectProposal(input: CreateDirectProposalInput): Promise<number>;
  createFeedbackProposal(
    input: CreateFeedbackProposalInput,
  ): Promise<FeedbackProposalIdentity>;
}
