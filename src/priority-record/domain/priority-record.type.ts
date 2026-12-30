export enum PriorityCommand {
  RECORD = '기록',
  RESULT = '결과',
  CORRECT = '수정',
  REDACT = '가림',
  LIST = '목록',
  EXPORT = '내보내기',
}

// 양식의 칸. 값이 곧 사용자가 적는 이름표다.
export enum PriorityField {
  WORK = '일',
  DECIDER = '정한 사람',
  CRITERION = '기준',
  FIRST = '먼저',
  LATER = '나중',
  NEVER = '안 함',
  DECIDED_ON = '정한 날',
  CHECK_ON = '확인',
  METRIC = '볼 숫자',
  KEPT = '지킴',
  ACTUAL = '실제',
  DELAYED = '미룬 일',
  RESULT_METRIC = '숫자',
  EVIDENCE = '근거',
  CORRECTION_TYPE = '종류',
  TARGET = '칸',
  NEW_VALUE = '새 값',
  REASON = '이유',
}

export enum PriorityDecider {
  SELF = '내가 정함',
  PROPOSED = '내가 제안하고 승인받음',
  TOGETHER = '같이 정함',
  GIVEN = '정해진 것을 받음',
}

export enum PriorityKept {
  KEPT = '지킴',
  PARTLY = '일부',
  MISSED = '못 지킴',
  UNKNOWN = '모름',
}

export enum PriorityCorrectionType {
  CHANGED = '상황이 바뀜',
  WRONG = '잘못 적음',
}

export enum PriorityEntryType {
  RESULT = 'RESULT',
  CORRECTION = 'CORRECTION',
}

export enum PriorityPayloadAction {
  CREATE = 'CREATE',
  APPEND = 'APPEND',
  REDACT = 'REDACT',
}

// 칸마다 적은 값. 여러 줄을 받는 칸(먼저·나중·안 함) 때문에 전부 배열로 둔다.
// 날짜는 연도까지 채운 YYYY-MM-DD, 나머지는 사용자가 적은 말 그대로다.
export type PriorityCells = Partial<Record<PriorityField, string[]>>;

export interface PriorityEntryContent {
  type: PriorityEntryType;
  cells: PriorityCells;
  // 수정에만 있다.
  correctionType: string | null;
  reason: string | null;
}

export interface PriorityRecordEntry {
  id: number;
  // 가린 뒤에는 null.
  content: PriorityEntryContent | null;
  // 카드를 만든 서버 시각 / 승인한 시각.
  writtenAt: Date;
  approvedAt: Date;
}

export interface PriorityRecord {
  id: number;
  cells: PriorityCells | null;
  writtenAt: Date;
  approvedAt: Date;
  redactedAt: Date | null;
  entries: PriorityRecordEntry[];
}

export interface PriorityCreatePayload {
  action: PriorityPayloadAction.CREATE;
  writtenAt: string;
  cells: PriorityCells;
}

export interface PriorityAppendPayload {
  action: PriorityPayloadAction.APPEND;
  writtenAt: string;
  decisionId: number;
  entry: PriorityEntryContent;
}

export interface PriorityRedactPayload {
  action: PriorityPayloadAction.REDACT;
  decisionId: number;
}

export type PriorityRecordPayload =
  | PriorityCreatePayload
  | PriorityAppendPayload
  | PriorityRedactPayload;
