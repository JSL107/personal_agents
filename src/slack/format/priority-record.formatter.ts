import {
  formatKstDateTime,
  getKstDateOf,
} from '../../common/util/kst-date.util';
import { escapeSlackMrkdwn } from '../../common/util/slack-mrkdwn-escape.util';
import {
  CORRECTION_FIELDS,
  DECISION_FIELDS,
  RESULT_FIELDS,
} from '../../priority-record/domain/priority-record.form';
import {
  lastValuesOf,
  PriorityFieldChange,
  PrioritySummary,
  summarizePriorityRecord,
} from '../../priority-record/domain/priority-record.summary';
import {
  PriorityCells,
  PriorityCommand,
  PriorityEntryContent,
  PriorityEntryType,
  PriorityField,
  PriorityKept,
  PriorityRecord,
} from '../../priority-record/domain/priority-record.type';

// 카드 첫 줄. 아침 브리핑·지연 보고가 첫 줄만 뽑아 쓰므로 내용을 싣지 않는다.
export const PRIORITY_CARD_TITLE = '우선순위 기록 확인';
export const PRIORITY_CARD_CLEARED_TEXT = `${PRIORITY_CARD_TITLE}\n(내용을 지웠어요)`;

const COMPANY_NOTICE = '회사 정보는 빼고, 사람은 역할로 적어 주세요';
const CARD_FOOTER = `${COMPANY_NOTICE}\n24시간 안에 ✅ 적용을 눌러야 저장돼요.`;
const SELF_REPORTED = '본인 기록';
const URL_PATTERN = /https?:\/\/\S+/;

const FIELD_GUIDES: Partial<Record<PriorityField, string>> = {
  [PriorityField.DECIDER]:
    '내가 정함, 내가 제안하고 승인받음, 같이 정함, 정해진 것을 받음 중 하나',
  [PriorityField.FIRST]: '할 일 / 담당 / 기한 (여러 개면 줄을 늘려 주세요)',
  [PriorityField.LATER]: '할 일 / 이유 (나중이나 안 함 하나 이상)',
  [PriorityField.NEVER]: '할 일 / 이유',
  [PriorityField.DECIDED_ON]: '비우면 오늘',
  [PriorityField.CHECK_ON]: '비우면 2주 뒤',
  [PriorityField.METRIC]: '무엇 / 지금 값 (비워도 돼요)',
  [PriorityField.KEPT]: '지킴, 일부, 못 지킴, 모름 중 하나',
  [PriorityField.DELAYED]: '비워도 돼요',
  [PriorityField.RESULT_METRIC]: '비워도 돼요',
  [PriorityField.EVIDENCE]: `링크 (비우면 "${SELF_REPORTED}"으로 표시)`,
  [PriorityField.CORRECTION_TYPE]: '상황이 바뀜, 잘못 적음 중 하나',
  [PriorityField.TARGET]: '고칠 칸 이름',
  [PriorityField.NEW_VALUE]:
    '먼저·나중·안 함은 남길 것까지 모두, 하나에 한 줄씩 `새 값:`으로',
};

const FORM_FIELDS: Partial<Record<PriorityCommand, readonly PriorityField[]>> =
  {
    [PriorityCommand.RECORD]: DECISION_FIELDS,
    [PriorityCommand.RESULT]: RESULT_FIELDS,
    [PriorityCommand.CORRECT]: CORRECTION_FIELDS,
  };

export interface PriorityFormTarget {
  command: PriorityCommand;
  number: number | null;
}

export const toCommandText = ({
  command,
  number,
}: PriorityFormTarget): string => {
  const suffix = number === null ? '' : ` ${number}`;
  return `우선순위 ${command}${suffix}`;
};

const codeBlock = (lines: string[]): string => {
  const body = escapeSlackMrkdwn(lines.join('\n'));
  return `\`\`\`\n${body}\n\`\`\``;
};

const formatGuides = (fields: readonly PriorityField[]): string[] =>
  fields.flatMap((field) => {
    const guide = FIELD_GUIDES[field];
    if (guide === undefined) {
      return [];
    }
    return [`• ${field}: ${guide}`];
  });

export const formatBlankForm = (target: PriorityFormTarget): string => {
  const fields = FORM_FIELDS[target.command] ?? [];
  const blankLines = fields.map((field) => `${field}:`);
  return [
    '우선순위 기록 양식이에요. 복사해서 채워 보내 주세요.',
    codeBlock([toCommandText(target), ...blankLines]),
    ...formatGuides(fields),
    COMPANY_NOTICE,
  ].join('\n');
};

export const formatRetryForm = ({
  target,
  lines,
}: {
  target: PriorityFormTarget;
  lines: string[];
}): string =>
  [
    '우선순위 기록에 채우거나 고칠 칸이 있어요. ⟵ 표시한 곳만 고쳐 전체를 다시 보내 주세요.',
    codeBlock([toCommandText(target), ...lines]),
    COMPANY_NOTICE,
  ].join('\n');

const describeCells = (cells: PriorityCells): string[] =>
  Object.values(PriorityField).flatMap((field) =>
    (cells[field] ?? []).map((value) => `${field}: ${value}`),
  );

const describeEvidence = (evidence: string[]): string => {
  const text = evidence.join(', ');
  if (text === '') {
    return `근거: ${SELF_REPORTED}`;
  }
  if (URL_PATTERN.test(text)) {
    return `근거: ${text}`;
  }
  return `근거: ${text} (${SELF_REPORTED})`;
};

const describeChange = ({ values, on }: PriorityFieldChange): string => {
  const text = values.join('; ') || '비움';
  if (on === null) {
    return text;
  }
  return `${text}(${on})`;
};

// 값이 바뀐 칸만 `못 지킴 → 지킴(2027-02-01)` 으로 보여 준다.
export const describeChangedFields = (summary: PrioritySummary): string[] =>
  [...summary.history.entries()]
    .filter(([, changes]) => changes.length > 1)
    .map(([field, changes]) => {
      const chain = changes.map(describeChange).join(' → ');
      return `${field}: ${chain}`;
    });

// 적은 칸에 날짜 기본값과 "나중에 적음" 표시를 더한 처음 결정.
export const describeDecision = (record: PriorityRecord): string[] => {
  const cells = record.cells ?? {};
  const original = summarizePriorityRecord({ ...record, entries: [] });
  const notes = original.dateNotes.map((note) => ` · ${note}`).join('');
  const isCheckGiven = cells[PriorityField.CHECK_ON] !== undefined;
  const checkNote = isCheckGiven ? '' : ' · 안 적어서 2주 뒤로';
  const withoutDates = describeCells({
    ...cells,
    [PriorityField.DECIDED_ON]: undefined,
    [PriorityField.CHECK_ON]: undefined,
  });
  return [
    ...withoutDates,
    `정한 날: ${original.decidedOn}${notes}`,
    `확인: ${original.checkOn}${checkNote}`,
  ];
};

// 카드 본문 줄. 콘솔은 이 줄을 그대로 그리고, Slack 은 toPriorityCardText 로 감싼다.
export const toPriorityCardText = (lines: string[]): string => {
  const body = escapeSlackMrkdwn(lines.join('\n'));
  return `${PRIORITY_CARD_TITLE}\n${body}\n\n${CARD_FOOTER}`;
};

export const describeDecisionCard = ({
  cells,
  writtenAt,
}: {
  cells: PriorityCells;
  writtenAt: Date;
}): string[] => [
  ...describeDecision({
    id: 0,
    cells,
    writtenAt,
    approvedAt: writtenAt,
    redactedAt: null,
    entries: [],
  }),
  `적은 시각: ${formatKstDateTime(writtenAt)}`,
];

export const describeEntry = (content: PriorityEntryContent): string[] => {
  if (content.type === PriorityEntryType.RESULT) {
    const evidence = content.cells[PriorityField.EVIDENCE] ?? [];
    return [
      ...describeCells({
        ...content.cells,
        [PriorityField.EVIDENCE]: undefined,
      }),
      describeEvidence(evidence),
    ];
  }
  return [
    ...describeCells(content.cells),
    `종류: ${content.correctionType ?? '-'}`,
    `이유: ${content.reason ?? '-'}`,
  ];
};

const describePrevious = ({
  record,
  content,
}: {
  record: PriorityRecord;
  content: PriorityEntryContent;
}): string[] => {
  if (content.type === PriorityEntryType.RESULT) {
    return [];
  }
  const summary = summarizePriorityRecord(record);
  const changedFields = Object.values(PriorityField).filter(
    (field) => content.cells[field] !== undefined,
  );
  return changedFields.map((field) => {
    const values = lastValuesOf({ summary, field }).join('; ');
    return `지금 값(${field}): ${values || '안 적음'}`;
  });
};

export const describeEntryCard = ({
  record,
  content,
}: {
  record: PriorityRecord;
  content: PriorityEntryContent;
}): string[] => {
  const kind = content.type === PriorityEntryType.RESULT ? '결과를' : '수정을';
  return [
    `${record.id}번에 ${kind} 덧붙여요. 처음 결정은 그대로 남아요.`,
    `처음 결정의 일: ${(record.cells?.[PriorityField.WORK] ?? []).join('')}`,
    ...describePrevious({ record, content }),
    ...describeEntry(content),
  ];
};

export const formatRedactCard = (id: number): string =>
  [
    PRIORITY_CARD_TITLE,
    `${id}번 기록의 내용을 모두 지워요. 되돌릴 수 없어요.`,
    '번호, 시각, "가림" 표시만 남아요. 아직 승인하지 않은 이 번호의 카드도 취소돼요.',
    '24시간 안에 ✅ 적용을 눌러야 지워져요.',
  ].join('\n');

export const formatRedactedResult = (id: number): string =>
  [
    `우선순위 기록 ${id}번을 가렸어요.`,
    'Slack에 보낸 원문과 제가 답한 글은 여기서 지우지 못해요. Slack에서 직접 지워 주세요. DB 백업이 있으면 거기에도 남아 있을 수 있어요.',
  ].join('\n');

export const formatSensitiveNotice = (kinds: string[]): string =>
  [
    `우선순위 기록을 만들지 않았어요. 적으면 안 되는 것으로 보이는 내용이 있어요: ${kinds.join(', ')}`,
    '방금 보낸 메시지는 제가 지우지 못해요. Slack에서 직접 지우고, 그 부분을 빼서 다시 보내 주세요.',
  ].join('\n');

export const formatNeedsNumber = (command: PriorityCommand): string =>
  `우선순위 기록 번호를 적어 주세요. 예: \`우선순위 ${command} 3\`\n번호는 \`우선순위 목록\`에서 볼 수 있어요.`;

export const formatNotFound = (id: number): string =>
  `우선순위 기록 ${id}번을 찾지 못했어요. \`우선순위 목록\`에서 번호를 확인해 주세요.`;

export const formatAlreadyRedacted = (id: number): string =>
  `우선순위 기록 ${id}번은 가린 기록이라 덧붙일 수 없어요.`;

export const formatRecordOverview = ({
  record,
  target,
}: {
  record: PriorityRecord;
  target: PriorityFormTarget;
}): string => {
  const changed = describeChangedFields(summarizePriorityRecord(record));
  const changedLines = changed.length > 0 ? ['', '바뀐 값', ...changed] : [];
  const overview = escapeSlackMrkdwn(
    [...describeDecision(record), ...changedLines].join('\n'),
  );
  return [
    `우선순위 기록 ${record.id}번의 처음 결정이에요.`,
    overview,
    '',
    formatBlankForm(target),
  ].join('\n');
};

const describeKept = (summary: PrioritySummary): string => {
  if (summary.kept === null) {
    return '결과 없음';
  }
  const changes = summary.history.get(PriorityField.KEPT) ?? [];
  const chain = changes.map(({ values }) => values[0]).join(' → ');
  const lastOn = changes.at(-1)?.on ?? '';
  const isUnknown = summary.kept === String(PriorityKept.UNKNOWN);
  const suffix = isUnknown ? ' · 결과 없음으로 봄' : '';
  return `${chain}(${lastOn})${suffix}`;
};

const formatListLine = (record: PriorityRecord): string => {
  if (record.redactedAt !== null) {
    return `• ${record.id}번 · 가림(${getKstDateOf(record.redactedAt)})`;
  }
  const summary = summarizePriorityRecord(record);
  const work = lastValuesOf({ summary, field: PriorityField.WORK }).join('');
  return [
    `• ${record.id}번 ${escapeSlackMrkdwn(work)}`,
    `정한 날 ${summary.decidedOn}`,
    ...summary.dateNotes,
    `확인 ${summary.checkOn}`,
    describeKept(summary),
  ].join(' · ');
};

export const formatPriorityList = (records: PriorityRecord[]): string => {
  if (records.length === 0) {
    return '우선순위 기록이 아직 없어요. `우선순위 기록`을 보내면 양식을 드려요.';
  }
  const withoutResult = records
    .filter((record) => record.redactedAt === null)
    .filter((record) => !summarizePriorityRecord(record).hasResult)
    .map(({ id }) => `${id}번`);
  const emptyLine =
    withoutResult.length === 0 ? '없음' : withoutResult.join(', ');
  return [
    `우선순위 기록 ${records.length}건이에요.`,
    ...records.map(formatListLine),
    '',
    `결과가 빈 기록: ${emptyLine}`,
  ].join('\n');
};

export const formatPriorityCheckin = (ids: number[]): string => {
  const numbers = ids.map((id) => `${id}번`).join(', ');
  return [
    `우선순위 기록 결과를 물어볼 때가 됐어요: ${numbers}`,
    `\`우선순위 결과 ${ids[0]}\`처럼 보내면 처음 결정과 양식을 드려요.`,
  ].join('\n');
};

export { describeEvidence };
