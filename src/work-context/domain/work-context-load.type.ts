export const WORK_CONTEXT_MAX_BYTES = 8_000;

export enum WorkContextLoadStatus {
  READY = 'READY',
  MISSING = 'MISSING',
  UNAVAILABLE = 'UNAVAILABLE',
  TOO_LARGE = 'TOO_LARGE',
}

export interface ReadWorkContextInput {
  ownerUserId: string;
  maxBytes: number;
}

export interface WorkContextLoadResult {
  status: WorkContextLoadStatus;
  version: number | null;
  block: string | null;
}
