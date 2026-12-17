import { isRecord } from '../../common/util/type-guard.util';
import {
  WorkContextDocument,
  WorkContextEntry,
  WorkContextRule,
  WorkContextRuleEffect,
  WorkContextRuleSignal,
  WorkContextScope,
} from './work-context.type';

const parseEntry = (value: unknown): WorkContextEntry => {
  if (!isRecord(value) || typeof value.text !== 'string') {
    throw new Error('업무 노트 항목이 올바르지 않습니다.');
  }
  for (const key of ['scope', 'source', 'approvedAt']) {
    if (value[key] !== undefined && typeof value[key] !== 'string') {
      throw new Error('업무 노트 항목 속성이 올바르지 않습니다.');
    }
  }
  return {
    text: value.text,
    ...(typeof value.scope === 'string' && { scope: value.scope }),
    ...(typeof value.source === 'string' && { source: value.source }),
    ...(typeof value.approvedAt === 'string' && {
      approvedAt: value.approvedAt,
    }),
  };
};

const parseRule = (value: unknown): WorkContextRule => {
  if (!isRecord(value)) {
    throw new Error('업무 노트 기준이 올바르지 않습니다.');
  }
  const scope = Object.values(WorkContextScope).find(
    (entry) => entry === value.scope,
  );
  const signal = Object.values(WorkContextRuleSignal).find(
    (entry) => entry === value.signal,
  );
  const effect = Object.values(WorkContextRuleEffect).find(
    (entry) => entry === value.effect,
  );
  if (!scope || !signal) {
    throw new Error('업무 노트 기준의 선택값이 올바르지 않습니다.');
  }
  if (!effect) {
    throw new Error('업무 노트 기준의 선택값이 올바르지 않습니다.');
  }
  if (value.scopeKey !== null && typeof value.scopeKey !== 'string') {
    throw new Error('업무 노트 기준의 범위가 올바르지 않습니다.');
  }
  if (!Array.isArray(value.exceptions)) {
    throw new Error('업무 노트 기준의 예외가 올바르지 않습니다.');
  }
  const exceptions = value.exceptions.map((entry: unknown) => {
    if (typeof entry !== 'string') {
      throw new Error('업무 노트 기준의 예외가 올바르지 않습니다.');
    }
    return entry;
  });
  if (value.expiresAt !== null && typeof value.expiresAt !== 'string') {
    throw new Error('업무 노트 기준의 만료일이 올바르지 않습니다.');
  }
  return {
    scope,
    scopeKey: value.scopeKey,
    signal,
    effect,
    exceptions,
    expiresAt: value.expiresAt,
  };
};

export const parseWorkContextDocument = (
  value: unknown,
): WorkContextDocument => {
  if (!isRecord(value)) {
    throw new Error('업무 노트가 올바르지 않습니다.');
  }
  if (!Array.isArray(value.entries) || !Array.isArray(value.rules)) {
    throw new Error('업무 노트가 올바르지 않습니다.');
  }
  const entries = value.entries.map(parseEntry);
  const rules = value.rules.map(parseRule);
  return { entries, rules };
};
