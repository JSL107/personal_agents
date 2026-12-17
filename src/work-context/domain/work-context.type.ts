export enum WorkContextProposalStatus {
  PENDING = 'PENDING',
  APPLIED = 'APPLIED',
  STALE = 'STALE',
  REJECTED = 'REJECTED',
  EXPIRED = 'EXPIRED',
}

export enum WorkCorrectionChoice {
  MY_TURN = 'MY_TURN',
  WAITING_OTHERS = 'WAITING_OTHERS',
  NOT_MINE = 'NOT_MINE',
}

// DB 이력의 내부 표식. 사용자에게 보여 주는 정정 선택은 위 세 가지뿐이다.
export enum WorkCorrectionRecordMarker {
  REDACTED = 'REDACTED',
  DELETED = 'DELETED',
}

export enum WorkCorrectionDeletionScope {
  ALL_ITEM_CORRECTIONS = 'ALL_ITEM_CORRECTIONS',
}

export enum WorkCorrectionStatus {
  APPLIED = 'APPLIED',
  STALE = 'STALE',
  CONFLICT = 'CONFLICT',
}

export interface SaveWorkCorrectionInput {
  ownerUserId: string;
  itemId: string;
  reportRunId: number;
  requestId: string;
  expectedVersion: number;
  signalRevision: string;
  choice: WorkCorrectionChoice;
  note: string | null;
}

export interface SavedWorkCorrection extends SaveWorkCorrectionInput {
  version: number;
}

export interface SaveWorkCorrectionResult {
  status: WorkCorrectionStatus;
  version: number | null;
}

export interface DeleteWorkCorrectionInput {
  ownerUserId: string;
  itemId: string;
  reportRunId: number;
  requestId: string;
  expectedVersion: number;
  signalRevision: string | null;
}

export interface DeleteWorkCorrectionResult {
  status: WorkCorrectionStatus;
  version: number | null;
  scope: WorkCorrectionDeletionScope;
}

export interface WorkContextEntry {
  text: string;
  scope?: string;
  source?: string;
  approvedAt?: string;
}

export enum WorkContextScope {
  GLOBAL = 'GLOBAL',
  REPOSITORY = 'REPOSITORY',
  PROJECT = 'PROJECT',
}

export enum WorkContextRuleSignal {
  ALWAYS = 'ALWAYS',
  AUTHORED_BY_OWNER = 'AUTHORED_BY_OWNER',
  ASSIGNED_TO_OWNER = 'ASSIGNED_TO_OWNER',
}

export enum WorkContextRuleEffect {
  MINE = 'MINE',
  NOT_MINE = 'NOT_MINE',
}

export interface WorkContextRule {
  scope: WorkContextScope;
  scopeKey: string | null;
  signal: WorkContextRuleSignal;
  effect: WorkContextRuleEffect;
  exceptions: string[];
  expiresAt: string | null;
}

export interface WorkContextDocument {
  entries: WorkContextEntry[];
  rules: WorkContextRule[];
}

export interface ActiveWorkContext {
  version: number;
  document: WorkContextDocument;
}

export interface WorkContextVersionSummary {
  version: number;
  createdAt: string;
}
export interface WorkContextVersionPage {
  items: WorkContextVersionSummary[];
  nextBefore: number | null;
}

export interface WorkContextApprovalResult {
  status: WorkContextProposalStatus;
  version: number | null;
}
