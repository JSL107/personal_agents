import {
  isPositiveSafeInteger,
  isRecord,
} from '../../common/util/type-guard.util';
import {
  PriorityCells,
  PriorityEntryContent,
  PriorityEntryType,
  PriorityField,
  PriorityPayloadAction,
  PriorityRecordPayload,
} from './priority-record.type';

// 카드 payload 와 DB 내용은 JSON 을 한 바퀴 돌아온 값이라 형태부터 다시 확인한다.

const FIELDS: ReadonlySet<string> = new Set(Object.values(PriorityField));

const isStringArray = (value: unknown): value is string[] => {
  if (!Array.isArray(value)) {
    return false;
  }
  return value.every((item) => typeof item === 'string');
};

export const readPriorityCells = (value: unknown): PriorityCells | null => {
  if (!isRecord(value)) {
    return null;
  }
  const isValid = Object.entries(value).every(
    ([field, cell]) => FIELDS.has(field) && isStringArray(cell),
  );
  if (!isValid) {
    return null;
  }
  return value as PriorityCells;
};

const readNullableText = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  return value;
};

export const readPriorityEntryContent = (
  value: unknown,
): PriorityEntryContent | null => {
  if (!isRecord(value)) {
    return null;
  }
  const cells = readPriorityCells(value.cells);
  const type = Object.values(PriorityEntryType).find(
    (candidate) => candidate === value.type,
  );
  if (cells === null || type === undefined) {
    return null;
  }
  return {
    type,
    cells,
    correctionType: readNullableText(value.correctionType),
    reason: readNullableText(value.reason),
  };
};

export const readPriorityPayload = (
  value: unknown,
): PriorityRecordPayload | null => {
  if (!isRecord(value)) {
    return null;
  }
  const { action, decisionId, writtenAt } = value;
  if (action === PriorityPayloadAction.REDACT) {
    if (!isPositiveSafeInteger(decisionId)) {
      return null;
    }
    return { action, decisionId };
  }
  if (typeof writtenAt !== 'string' || Number.isNaN(Date.parse(writtenAt))) {
    return null;
  }
  if (action === PriorityPayloadAction.CREATE) {
    const cells = readPriorityCells(value.cells);
    if (cells === null) {
      return null;
    }
    return { action, writtenAt, cells };
  }
  const entry = readPriorityEntryContent(value.entry);
  if (action !== PriorityPayloadAction.APPEND || entry === null) {
    return null;
  }
  if (!isPositiveSafeInteger(decisionId)) {
    return null;
  }
  return { action, writtenAt, decisionId, entry };
};
