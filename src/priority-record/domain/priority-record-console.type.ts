// 콘솔 앱(PriorityRecords.swift)과 맞춘 응답 모양.

export interface ConsolePriorityValue {
  field: string;
  values: string[];
}

export interface ConsolePriorityEntry {
  kind: string;
  writtenAt: string;
  lines: string[];
}

export interface ConsolePriorityRecord {
  id: number;
  // 가린 기록이면 가린 시각이 있고, 아래 내용 칸은 모두 비어 있다.
  redactedAt: string | null;
  writtenAt: string;
  approvedAt: string;
  decidedOn: string | null;
  checkOn: string | null;
  dateNotes: string[];
  kept: string | null;
  hasResult: boolean;
  // 확인 날짜가 지났는데 결과가 없다.
  isOverdue: boolean;
  // 처음 결정(고쳐지지 않는다).
  original: string[];
  // 칸마다 지금 값. 수정 양식을 채우는 데도 쓴다.
  current: ConsolePriorityValue[];
  // 값이 바뀐 칸의 변천.
  changes: string[];
  entries: ConsolePriorityEntry[];
}

export interface ConsolePriorityProblem {
  field: string | null;
  raw: string;
  message: string;
}

export interface ConsolePriorityCard {
  // 확인 카드가 만들어졌으면 그 id. 아니면 null 이고 notice 나 problems 에 까닭이 있다.
  previewId: string | null;
  lines: string[];
  notice: string | null;
  problems: ConsolePriorityProblem[];
}

export interface ConsolePriorityExport {
  markdown: string;
}

export interface ConsolePriorityMessage {
  message: string;
}
