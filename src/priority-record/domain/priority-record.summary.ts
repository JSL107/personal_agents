import { addDaysTo, getKstDateOf } from '../../common/util/kst-date.util';
import { countDaysBetween } from './priority-record.date';
import { RESULT_FIELDS } from './priority-record.form';
import {
  PriorityCells,
  PriorityEntryContent,
  PriorityEntryType,
  PriorityField,
  PriorityKept,
  PriorityRecord,
} from './priority-record.type';

export const DEFAULT_CHECK_DAYS = 14;
const DATE_NOT_GIVEN_NOTE = '정한 날 안 적음(적은 날로 봄)';

export interface PriorityFieldChange {
  values: string[];
  // 그 값을 적은 날. 처음 값이면 null.
  on: string | null;
}

export interface PrioritySummary {
  id: number;
  // 칸별 값의 변천(적은 순서). 마지막이 지금 값이다.
  history: Map<PriorityField, PriorityFieldChange[]>;
  decidedOn: string;
  checkOn: string;
  // 마지막으로 적은 지킴. 모름도 그대로 담는다.
  kept: string | null;
  // 결과가 있는가. 모름은 결과가 없는 것으로 본다.
  hasResult: boolean;
  isLate: boolean;
  // "나중에 적음(N일 뒤)" 등. 수정해도 처음 표시는 남는다.
  dateNotes: string[];
}

const lateNote = ({
  decidedOn,
  writtenOn,
}: {
  decidedOn: string;
  writtenOn: string;
}): string | null => {
  const days = countDaysBetween({ from: decidedOn, to: writtenOn });
  if (days <= 0) {
    return null;
  }
  return `나중에 적음(${days}일 뒤)`;
};

// 결과는 통째로 새로 적은 것이다. 이전 결과에만 있던 칸은 비운 것으로 보고, 한 칸만 바꾸는 수정과 구분한다.
const withClearedCells = ({
  content,
  history,
}: {
  content: PriorityEntryContent | null;
  history: Map<PriorityField, PriorityFieldChange[]>;
}): PriorityCells => {
  if (content?.type !== PriorityEntryType.RESULT) {
    return content?.cells ?? {};
  }
  const cleared: PriorityCells = {};
  for (const field of RESULT_FIELDS) {
    if (history.has(field)) {
      cleared[field] = [];
    }
  }
  return { ...cleared, ...content.cells };
};

const buildHistory = (
  record: PriorityRecord,
): Map<PriorityField, PriorityFieldChange[]> => {
  const history = new Map<PriorityField, PriorityFieldChange[]>();
  const addCells = ({
    cells,
    on,
  }: {
    cells: PriorityCells;
    on: string | null;
  }): void => {
    for (const field of Object.values(PriorityField)) {
      const values = cells[field];
      const changes = history.get(field) ?? [];
      const last = changes.at(-1)?.values.join('\n');
      if (values !== undefined && values.join('\n') !== last) {
        history.set(field, [...changes, { values, on }]);
      }
    }
  };
  addCells({ cells: record.cells ?? {}, on: null });
  for (const entry of record.entries) {
    addCells({
      cells: withClearedCells({ content: entry.content, history }),
      on: getKstDateOf(entry.writtenAt),
    });
  }
  return history;
};

// 가린 기록은 내용이 없어 요약할 수 없다 — 부르는 쪽이 redactedAt 을 먼저 본다.
export const summarizePriorityRecord = (
  record: PriorityRecord,
): PrioritySummary => {
  const history = buildHistory(record);
  const writtenOn = getKstDateOf(record.writtenAt);
  const lastOf = (field: PriorityField): string | undefined =>
    history.get(field)?.at(-1)?.values[0];
  const lateNotes = (history.get(PriorityField.DECIDED_ON) ?? [])
    .map(({ values }) => lateNote({ decidedOn: values[0], writtenOn }))
    .filter((note) => note !== null);
  const isDateGiven = record.cells?.[PriorityField.DECIDED_ON] !== undefined;
  const missingNotes = isDateGiven ? [] : [DATE_NOT_GIVEN_NOTE];
  const kept = lastOf(PriorityField.KEPT) ?? null;
  const hasResult = kept !== null && kept !== PriorityKept.UNKNOWN;
  const decidedOn = lastOf(PriorityField.DECIDED_ON) ?? writtenOn;
  const checkOn =
    lastOf(PriorityField.CHECK_ON) ?? addDaysTo(writtenOn, DEFAULT_CHECK_DAYS);
  const isLate = lateNotes.length > 0;
  const dateNotes = [...new Set([...missingNotes, ...lateNotes])];
  return {
    id: record.id,
    history,
    decidedOn,
    checkOn,
    kept,
    hasResult,
    isLate,
    dateNotes,
  };
};

export const lastValuesOf = ({
  summary,
  field,
}: {
  summary: PrioritySummary;
  field: PriorityField;
}): string[] => summary.history.get(field)?.at(-1)?.values ?? [];

// 확인 날짜가 지났는데 결과가 비었거나 모름인 기록의 번호.
export const findOverdueRecordIds = ({
  records,
  today,
}: {
  records: PriorityRecord[];
  today: string;
}): number[] =>
  records
    .filter((record) => record.redactedAt === null)
    .map(summarizePriorityRecord)
    .filter(({ hasResult, checkOn }) => !hasResult && checkOn < today)
    .map(({ id }) => id);
