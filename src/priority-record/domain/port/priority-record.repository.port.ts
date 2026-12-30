import {
  PriorityCells,
  PriorityEntryContent,
  PriorityRecord,
} from '../priority-record.type';

export const PRIORITY_RECORD_REPOSITORY_PORT = Symbol(
  'PRIORITY_RECORD_REPOSITORY_PORT',
);

export interface CreatePriorityDecisionInput {
  slackUserId: string;
  previewId: string;
  cells: PriorityCells;
  writtenAt: Date;
  approvedAt: Date;
}

export interface AppendPriorityEntryInput {
  slackUserId: string;
  decisionId: number;
  previewId: string;
  content: PriorityEntryContent;
  writtenAt: Date;
  approvedAt: Date;
}

export interface FindPriorityRecordInput {
  slackUserId: string;
  decisionId: number;
}

export interface RedactPriorityRecordInput {
  slackUserId: string;
  decisionId: number;
  redactedAt: Date;
}

export enum AppendPriorityEntryResult {
  SAVED = 'SAVED',
  REDACTED = 'REDACTED',
  NOT_FOUND = 'NOT_FOUND',
}

// 처음 결정과 덧붙인 내용을 고치는 메서드는 두지 않는다. 내용을 바꾸는 유일한 길은 redact 다.
export interface PriorityRecordRepositoryPort {
  // 같은 카드(previewId)를 다시 승인하면 새로 만들지 않고 처음 만든 번호를 돌려준다.
  create(input: CreatePriorityDecisionInput): Promise<number>;
  // 가림 여부를 저장과 같은 트랜잭션 안에서 다시 본다.
  append(input: AppendPriorityEntryInput): Promise<AppendPriorityEntryResult>;
  // 내용을 지우고 이 기록에 얽힌 카드 id 를 돌려준다. 이미 가렸어도 카드 id 는 돌려준다(다시 시도용).
  // 없거나 남의 기록이면 null.
  redact(input: RedactPriorityRecordInput): Promise<string[] | null>;
  find(input: FindPriorityRecordInput): Promise<PriorityRecord | null>;
  findAll(slackUserId: string): Promise<PriorityRecord[]>;
}
