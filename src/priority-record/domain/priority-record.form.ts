import { match } from 'ts-pattern';

import { FORM_MARK } from './priority-record.command';
import {
  countDaysBetween,
  parseDecidedOn,
  parseUpcomingDate,
} from './priority-record.date';
import {
  PriorityCells,
  PriorityCorrectionType,
  PriorityDecider,
  PriorityField,
  PriorityKept,
} from './priority-record.type';

// 값 안의 칸은 앞뒤에 공백이 있는 `/` 로만 나눈다. 링크 속 `/` 는 건드리지 않는다.
const PART_SEPARATOR = /(?<=^|\s)\/(?=\s|$)/;
export const NO_DUE_DATE = '없음';
export const DEFAULT_OWNER = '나';

const MULTIPLE_FIELDS: ReadonlySet<PriorityField> = new Set([
  PriorityField.FIRST,
  PriorityField.LATER,
  PriorityField.NEVER,
]);

export const DECISION_FIELDS: readonly PriorityField[] = [
  PriorityField.WORK,
  PriorityField.DECIDER,
  PriorityField.CRITERION,
  PriorityField.FIRST,
  PriorityField.LATER,
  PriorityField.NEVER,
  PriorityField.DECIDED_ON,
  PriorityField.CHECK_ON,
  PriorityField.METRIC,
];

export const RESULT_FIELDS: readonly PriorityField[] = [
  PriorityField.KEPT,
  PriorityField.ACTUAL,
  PriorityField.DELAYED,
  PriorityField.RESULT_METRIC,
  PriorityField.EVIDENCE,
];

export const CORRECTION_FIELDS: readonly PriorityField[] = [
  PriorityField.CORRECTION_TYPE,
  PriorityField.TARGET,
  PriorityField.NEW_VALUE,
  PriorityField.REASON,
];

const REQUIRED_DECISION_FIELDS: ReadonlySet<PriorityField> = new Set([
  PriorityField.WORK,
  PriorityField.DECIDER,
  PriorityField.CRITERION,
  PriorityField.FIRST,
]);

const REQUIRED_RESULT_FIELDS: ReadonlySet<PriorityField> = new Set([
  PriorityField.KEPT,
  PriorityField.ACTUAL,
]);

const FILL_IN = '적어 주세요';
const UNREAD_PROBLEM = '어느 칸인지 앞에 적어 주세요';

export const splitParts = (value: string): string[] =>
  value.split(PART_SEPARATOR).map((part) => part.trim());

// 첫 구분자에서만 나눈다. 이유에 ` / ` 가 들어가도 그대로 남는다.
export const splitFirstPart = (value: string): string[] => {
  const [head, ...rest] = value.split(PART_SEPARATOR);
  const tail = rest.join('/');
  return [head.trim(), tail.trim()];
};

interface NormalizedValue {
  value: string | null;
  problem: string | null;
}

const accepted = (value: string): NormalizedValue => ({ value, problem: null });
const rejected = (problem: string): NormalizedValue => ({
  value: null,
  problem,
});

export interface FormDates {
  today: string;
  // 정한 날은 이 날(기록을 적은 날)보다 뒤일 수 없다.
  writtenOn: string;
  // 기한·확인에서 빠진 연도를 채우는 기준.
  decidedOn: string;
}

interface NormalizeInput {
  field: PriorityField;
  raw: string;
  dates: FormDates;
}

const squeeze = (text: string): string => text.replace(/\s+/g, '');

const normalizeChoice = ({
  raw,
  choices,
}: {
  raw: string;
  choices: string[];
}): NormalizedValue => {
  const found = choices.find((choice) => squeeze(choice) === squeeze(raw));
  if (found === undefined) {
    return rejected(`${choices.join(', ')} 중 하나로 적어 주세요`);
  }
  return accepted(found);
};

const DATE_PROBLEM = '날짜를 읽지 못했어요. 1월 10일처럼 적어 주세요';

const normalizeDecidedOn = ({
  raw,
  dates,
}: NormalizeInput): NormalizedValue => {
  const date = parseDecidedOn({
    text: raw,
    today: dates.today,
    latest: dates.writtenOn,
  });
  if (date === null) {
    return rejected(DATE_PROBLEM);
  }
  if (date > dates.writtenOn) {
    return rejected('적은 날보다 뒤의 날짜는 쓸 수 없어요');
  }
  return accepted(date);
};

const normalizeCheckOn = ({ raw, dates }: NormalizeInput): NormalizedValue => {
  const date = parseUpcomingDate({
    text: raw,
    today: dates.today,
    earliest: dates.decidedOn,
  });
  if (date === null) {
    return rejected(DATE_PROBLEM);
  }
  if (countDaysBetween({ from: dates.decidedOn, to: date }) < 0) {
    return rejected('정한 날보다 앞이에요');
  }
  return accepted(date);
};

const normalizeFirst = ({ raw, dates }: NormalizeInput): NormalizedValue => {
  const [task, owner = '', due = '', ...extra] = splitParts(raw);
  if (task === '') {
    return rejected('할 일을 적어 주세요');
  }
  if (extra.length > 0) {
    return rejected('할 일 / 담당 / 기한 순서로 셋까지만 적어 주세요');
  }
  const ownerText = owner || DEFAULT_OWNER;
  if (due === '' || due === NO_DUE_DATE) {
    return accepted([task, ownerText, NO_DUE_DATE].join(' / '));
  }
  const date = parseUpcomingDate({
    text: due,
    today: dates.today,
    earliest: dates.decidedOn,
  });
  if (date === null) {
    return rejected(`기한 ${DATE_PROBLEM}`);
  }
  return accepted([task, ownerText, date].join(' / '));
};

const normalizePair = ({
  raw,
  problem,
}: {
  raw: string;
  problem: string;
}): NormalizedValue => {
  const [head, tail] = splitFirstPart(raw);
  if (head === '' || tail === '') {
    return rejected(problem);
  }
  return accepted(`${head} / ${tail}`);
};

const normalizeValue = (input: NormalizeInput): NormalizedValue => {
  const { field, raw } = input;
  const normalized = match(field)
    .with(PriorityField.DECIDER, () =>
      normalizeChoice({ raw, choices: Object.values(PriorityDecider) }),
    )
    .with(PriorityField.KEPT, () =>
      normalizeChoice({ raw, choices: Object.values(PriorityKept) }),
    )
    .with(PriorityField.CORRECTION_TYPE, () =>
      normalizeChoice({ raw, choices: Object.values(PriorityCorrectionType) }),
    )
    .with(PriorityField.DECIDED_ON, () => normalizeDecidedOn(input))
    .with(PriorityField.CHECK_ON, () => normalizeCheckOn(input))
    .with(PriorityField.FIRST, () => normalizeFirst(input))
    .with(PriorityField.LATER, PriorityField.NEVER, () =>
      normalizePair({ raw, problem: '할 일 / 이유로 적어 주세요' }),
    )
    .with(PriorityField.METRIC, () =>
      normalizePair({ raw, problem: '무엇 / 지금 값으로 적어 주세요' }),
    )
    .otherwise(() => accepted(raw));
  return normalized;
};

interface FormLine {
  field: PriorityField;
  raw: string;
}

interface CollectedForm {
  lines: FormLine[];
  // 어느 칸인지 알 수 없는 줄. 버리지 않고 돌려준다.
  unread: string[];
}

const LABELED_LINE = /^[\s•*\-·]*([^:：]+?)\s*[:：]\s*(.*)$/;

const findField = ({
  label,
  fields,
}: {
  label: string;
  fields: readonly PriorityField[];
}): PriorityField | undefined =>
  fields.find((field) => squeeze(field) === squeeze(label));

const collectLines = ({
  lines,
  fields,
}: {
  lines: string[];
  fields: readonly PriorityField[];
}): CollectedForm => {
  const collected: CollectedForm = { lines: [], unread: [] };
  for (const line of lines) {
    const matched = LABELED_LINE.exec(line);
    const field = matched
      ? findField({ label: matched[1], fields })
      : undefined;
    if (!matched || field === undefined) {
      collected.unread.push(line);
      continue;
    }
    const raw = matched[2].trim();
    if (raw !== '') {
      collected.lines.push({ field, raw });
    }
  }
  return collected;
};

export interface PriorityFormProblem {
  // 어느 칸인지 알 수 없는 줄이면 null.
  field: PriorityField | null;
  // 사용자가 적은 값. 빈칸이면 빈 문자열.
  raw: string;
  message: string;
}

export interface PriorityForm {
  cells: PriorityCells;
  // 칸마다 고칠 점. 화면처럼 칸이 나뉜 곳에서 쓴다. 없으면 빈 배열.
  problems: PriorityFormProblem[];
  // 고칠 곳이 있으면 적은 내용을 그대로 두고 표시만 붙인 양식 줄. 없으면 null.
  retryLines: string[] | null;
}

interface CheckedLine {
  field: PriorityField;
  raw: string;
  value: string | null;
  problem: string | null;
}

const checkLines = ({
  collected,
  normalize,
  multiple,
}: {
  collected: CollectedForm;
  normalize: (line: FormLine) => NormalizedValue;
  multiple: ReadonlySet<PriorityField>;
}): CheckedLine[] => {
  const seen = new Set<PriorityField>();
  return collected.lines.map((line) => {
    const isRepeated = seen.has(line.field) && !multiple.has(line.field);
    seen.add(line.field);
    if (isRepeated) {
      return { ...line, value: null, problem: '이 칸은 한 번만 적어 주세요' };
    }
    return { ...line, ...normalize(line) };
  });
};

interface CheckedForm {
  checked: CheckedLine[];
  unread: string[];
  // 비어 있으면 안 되는데 빈 칸과, 그 칸에 붙일 안내.
  missing: Map<PriorityField, string>;
}

interface BuildFormInput extends CheckedForm {
  fields: readonly PriorityField[];
}

const withMark = ({
  text,
  problem,
}: {
  text: string;
  problem: string;
}): string => `${text} ${FORM_MARK} ${problem}`;

const listProblems = ({
  checked,
  unread,
  missing,
}: CheckedForm): PriorityFormProblem[] => {
  const written = checked.flatMap(({ field, raw, problem }) => {
    if (problem === null) {
      return [];
    }
    return [{ field, raw, message: problem }];
  });
  const blank = [...missing].map(([field, message]) => ({
    field,
    raw: '',
    message,
  }));
  const unknown = unread.map((raw) => ({
    field: null,
    raw,
    message: UNREAD_PROBLEM,
  }));
  return [...written, ...blank, ...unknown];
};

const buildForm = ({
  fields,
  checked,
  unread,
  missing,
}: BuildFormInput): PriorityForm => {
  const cells: PriorityCells = {};
  for (const { field, value } of checked) {
    if (value !== null) {
      cells[field] = [...(cells[field] ?? []), value];
    }
  }
  const problems = listProblems({ checked, unread, missing });
  if (problems.length === 0) {
    return { cells, problems, retryLines: null };
  }
  const retryLines = fields.flatMap((field) => {
    const written = checked
      .filter((line) => line.field === field)
      .map(({ raw, problem }) => {
        const text = `${field}: ${raw}`;
        if (problem === null) {
          return text;
        }
        return withMark({ text, problem });
      });
    const guide = missing.get(field);
    if (guide === undefined) {
      return written;
    }
    return [...written, withMark({ text: `${field}:`, problem: guide })];
  });
  const unreadLines = unread.map((text) =>
    withMark({ text, problem: UNREAD_PROBLEM }),
  );
  return { cells, problems, retryLines: [...retryLines, ...unreadLines] };
};

const findMissing = ({
  required,
  checked,
}: {
  required: ReadonlySet<PriorityField>;
  checked: CheckedLine[];
}): Map<PriorityField, string> => {
  const written = new Set(checked.map(({ field }) => field));
  const missing = [...required].filter((field) => !written.has(field));
  return new Map(missing.map((field) => [field, FILL_IN]));
};

export const parseDecisionForm = ({
  lines,
  today,
}: {
  lines: string[];
  today: string;
}): PriorityForm => {
  const collected = collectLines({ lines, fields: DECISION_FIELDS });
  // 기한·확인의 연도는 정한 날을 기준으로 채우므로 정한 날을 먼저 읽는다.
  const decidedRaw = collected.lines.find(
    ({ field }) => field === PriorityField.DECIDED_ON,
  )?.raw;
  const parsedDecidedOn =
    decidedRaw === undefined
      ? null
      : parseDecidedOn({ text: decidedRaw, today, latest: today });
  // 미래 날짜는 거절된다. 그 날을 기준으로 삼으면 멀쩡한 확인·기한까지 틀렸다고 나온다.
  const isUsable = parsedDecidedOn !== null && parsedDecidedOn <= today;
  const dates = {
    today,
    writtenOn: today,
    decidedOn: isUsable ? parsedDecidedOn : today,
  };
  const checked = checkLines({
    collected,
    normalize: (line) => normalizeValue({ ...line, dates }),
    multiple: MULTIPLE_FIELDS,
  });
  const missing = findMissing({ required: REQUIRED_DECISION_FIELDS, checked });
  const hasDropped = checked.some(({ field }) =>
    [PriorityField.LATER, PriorityField.NEVER].includes(field),
  );
  if (!hasDropped) {
    missing.set(
      PriorityField.LATER,
      '나중이나 안 함 가운데 하나는 할 일 / 이유로 적어 주세요',
    );
  }
  return buildForm({
    fields: DECISION_FIELDS,
    checked,
    unread: collected.unread,
    missing,
  });
};

export const parseResultForm = (lines: string[]): PriorityForm => {
  const collected = collectLines({ lines, fields: RESULT_FIELDS });
  const checked = checkLines({
    collected,
    normalize: ({ field, raw }) => {
      if (field !== PriorityField.KEPT) {
        return accepted(raw);
      }
      return normalizeChoice({ raw, choices: Object.values(PriorityKept) });
    },
    multiple: new Set(),
  });
  return buildForm({
    fields: RESULT_FIELDS,
    checked,
    unread: collected.unread,
    missing: findMissing({ required: REQUIRED_RESULT_FIELDS, checked }),
  });
};

export interface ParseCorrectionFormInput {
  lines: string[];
  dates: FormDates;
  // 결과가 없으면 결과 칸은 수정할 것이 없다.
  hasResult: boolean;
}

export const parseCorrectionForm = ({
  lines,
  dates,
  hasResult,
}: ParseCorrectionFormInput): PriorityForm => {
  const collected = collectLines({ lines, fields: CORRECTION_FIELDS });
  const targetRaw = collected.lines.find(
    ({ field }) => field === PriorityField.TARGET,
  )?.raw;
  const target = findField({
    label: targetRaw ?? '',
    fields: [...DECISION_FIELDS, ...RESULT_FIELDS],
  });
  const normalizeTarget = (): NormalizedValue => {
    if (target === undefined) {
      return rejected(
        `${[...DECISION_FIELDS, ...RESULT_FIELDS].join(', ')} 중 하나로 적어 주세요`,
      );
    }
    if (RESULT_FIELDS.includes(target) && !hasResult) {
      return rejected('아직 결과가 없어요. 우선순위 결과로 먼저 적어 주세요');
    }
    return accepted(target);
  };
  const isMultiple = target !== undefined && MULTIPLE_FIELDS.has(target);
  const checked = checkLines({
    collected,
    normalize: ({ field, raw }) => {
      if (field === PriorityField.TARGET) {
        return normalizeTarget();
      }
      // 칸을 못 읽었으면 새 값은 판정하지 않는다 — 칸을 고치면 그때 읽는다.
      if (field === PriorityField.NEW_VALUE && target !== undefined) {
        return normalizeValue({ field: target, raw, dates });
      }
      return normalizeValue({ field, raw, dates });
    },
    multiple: new Set(isMultiple ? [PriorityField.NEW_VALUE] : []),
  });
  return buildForm({
    fields: CORRECTION_FIELDS,
    checked,
    unread: collected.unread,
    missing: findMissing({ required: new Set(CORRECTION_FIELDS), checked }),
  });
};
