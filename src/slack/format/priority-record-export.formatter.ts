import { match } from 'ts-pattern';

import { formatKstDateTime } from '../../common/util/kst-date.util';
import { escapeSlackMrkdwn } from '../../common/util/slack-mrkdwn-escape.util';
import {
  splitFirstPart,
  splitParts,
} from '../../priority-record/domain/priority-record.form';
import {
  lastValuesOf,
  PrioritySummary,
  summarizePriorityRecord,
} from '../../priority-record/domain/priority-record.summary';
import {
  PriorityDecider,
  PriorityEntryType,
  PriorityField,
  PriorityKept,
  PriorityRecord,
} from '../../priority-record/domain/priority-record.type';
import { chunkMrkdwnText } from './preview-message.builder';
import {
  describeChangedFields,
  describeDecision,
  describeEntry,
  describeEvidence,
} from './priority-record.formatter';

const EXPORT_CHUNK_LENGTH = 3000;
const DROPPED_FIELDS = [PriorityField.LATER, PriorityField.NEVER];

const bullets = (lines: string[]): string[] => lines.map((line) => `- ${line}`);

const describeDropped = (record: PriorityRecord): string[] =>
  DROPPED_FIELDS.flatMap((field) =>
    (record.cells?.[field] ?? []).map((value) => {
      const [task, reason] = splitFirstPart(value);
      return `${field}: ${task} / 이유: ${reason}`;
    }),
  );

const describeEntries = (record: PriorityRecord): string[] => {
  if (record.entries.length === 0) {
    return ['- 없음'];
  }
  return record.entries.flatMap(({ content, writtenAt, approvedAt }) => {
    const label = content?.type === PriorityEntryType.RESULT ? '결과' : '수정';
    const head = `- ${formatKstDateTime(writtenAt)} ${label} (승인 ${formatKstDateTime(approvedAt)})`;
    const lines = content === null ? [] : describeEntry(content);
    return [head, ...lines.map((line) => `  - ${line}`)];
  });
};

const joinTasks = (values: string[]): string =>
  values.map((value) => splitParts(value)[0]).join(', ');

// "정했습니다" 는 내가 정함일 때만 쓴다. 나머지는 한 일보다 크게 들리지 않는 말로 적는다.
const deciderPhrase = (decider: string): string => {
  const phrase = match(decider)
    .with(PriorityDecider.SELF, () => '순서를 정했습니다')
    .with(PriorityDecider.PROPOSED, () => '순서를 제안하고 승인받았습니다')
    .with(PriorityDecider.TOGETHER, () => '순서를 함께 논의해 맞췄습니다')
    .otherwise(() => '순서를 전달받아 일했습니다');
  return phrase;
};

const trimEnd = (text: string): string => text.replace(/[\s.]+$/, '');

// 적힌 칸만 틀에 끼운다. 숫자는 나란히 적기만 하고, 순서 때문에 바뀌었다고 쓰지 않는다.
const buildResumeDraft = (summary: PrioritySummary): string => {
  const textOf = (field: PriorityField): string =>
    lastValuesOf({ summary, field }).join(', ');
  const tasksOf = (field: PriorityField): string =>
    joinTasks(lastValuesOf({ summary, field }));
  const orders = [
    { label: '먼저', tasks: tasksOf(PriorityField.FIRST) },
    { label: '나중', tasks: tasksOf(PriorityField.LATER) },
    { label: '하지 않음', tasks: tasksOf(PriorityField.NEVER) },
  ]
    .filter(({ tasks }) => tasks !== '')
    .map(({ label, tasks }) => `${label}: ${tasks}`)
    .join(' / ');
  const keptPhrase =
    summary.kept === String(PriorityKept.PARTLY)
      ? '그 순서를 일부만 지켰습니다'
      : '그 순서를 지켰습니다';
  const [metricName, metricBefore] = splitFirstPart(
    textOf(PriorityField.METRIC),
  );
  const metrics = [
    ...(metricName ? [`정할 때 ${metricName} ${metricBefore}`] : []),
    ...(textOf(PriorityField.RESULT_METRIC)
      ? [`결과 때 ${textOf(PriorityField.RESULT_METRIC)}`]
      : []),
  ].join(', ');
  const metricPhrase = metrics === '' ? '' : ` 기록한 숫자: ${metrics}.`;
  return [
    `"${trimEnd(textOf(PriorityField.WORK))}"에서`,
    `"${trimEnd(textOf(PriorityField.CRITERION))}" 기준으로`,
    `일의 ${deciderPhrase(textOf(PriorityField.DECIDER))}(${orders}).`,
    `${keptPhrase}(실제: ${trimEnd(textOf(PriorityField.ACTUAL))}).${metricPhrase}`,
  ].join(' ');
};

const buildResumeSection = (summary: PrioritySummary): string[] => {
  if (!summary.hasResult) {
    const missing =
      summary.kept === null
        ? `${PriorityField.KEPT}, ${PriorityField.ACTUAL}`
        : `${PriorityField.KEPT}(지금 모름)`;
    return ['### 이력서', `아직 이력서에 쓸 수 없음. 빠진 칸: ${missing}`];
  }
  if (summary.kept === String(PriorityKept.MISSED)) {
    return ['### 면접용 기록', '못 지킨 기록이라 이력서 문장을 만들지 않음.'];
  }
  return ['### 이력서 문장 (초안, 본인 확인 필요)', buildResumeDraft(summary)];
};

const formatRecord = (record: PriorityRecord): string[] => {
  if (record.redactedAt !== null) {
    return [
      `## ${record.id}번 (가림)`,
      `- 적은 시각: ${formatKstDateTime(record.writtenAt)}`,
      `- 승인한 시각: ${formatKstDateTime(record.approvedAt)}`,
      `- 가린 시각: ${formatKstDateTime(record.redactedAt)}`,
    ];
  }
  const summary = summarizePriorityRecord(record);
  const changed = describeChangedFields(summary);
  const changedSection =
    changed.length > 0 ? ['### 바뀐 값', ...bullets(changed)] : [];
  const evidence = lastValuesOf({ summary, field: PriorityField.EVIDENCE });
  return [
    `## ${record.id}번`,
    '### 처음 결정',
    ...bullets(describeDecision(record)),
    `- 적은 시각: ${formatKstDateTime(record.writtenAt)}`,
    `- 승인한 시각: ${formatKstDateTime(record.approvedAt)}`,
    `- 날짜 표시: ${summary.dateNotes.join(', ') || '없음'}`,
    '### 버린 것과 이유',
    ...bullets(describeDropped(record)),
    '### 수정·결과 (시각순)',
    ...describeEntries(record),
    ...changedSection,
    '### 근거',
    `- ${describeEvidence(evidence)}`,
    ...buildResumeSection(summary),
  ];
};

export const buildPriorityExportMarkdown = (
  records: PriorityRecord[],
): string => {
  const summaries = records
    .filter((record) => record.redactedAt === null)
    .map(summarizePriorityRecord);
  const redactedCount = records.length - summaries.length;
  const withoutResult = summaries.filter(({ hasResult }) => !hasResult);
  const missed = summaries.filter(
    ({ kept }) => kept === String(PriorityKept.MISSED),
  );
  const late = summaries.filter(({ isLate }) => isLate);
  const redactedNote =
    redactedCount > 0 ? ` (가림 ${redactedCount}건 포함)` : '';
  return [
    '# 우선순위 기록',
    `- 전체 ${records.length}건${redactedNote}`,
    `- 결과 없음 ${withoutResult.length}건`,
    `- 못 지킴 ${missed.length}건`,
    `- 나중에 적음 ${late.length}건`,
    ...records.flatMap((record) => ['', ...formatRecord(record)]),
  ].join('\n');
};

// Slack 한 메시지에 다 담기지 않으면 줄 경계에서 나눈다. 코드블록에 넣어 마크다운을 그대로 복사하게 한다.
export const formatPriorityExport = (records: PriorityRecord[]): string[] => {
  const chunks = chunkMrkdwnText(
    buildPriorityExportMarkdown(records),
    EXPORT_CHUNK_LENGTH,
  );
  return chunks.map((chunk, index) => {
    const title = `우선순위 기록 내보내기 (${index + 1}/${chunks.length})`;
    return `${title}\n\`\`\`\n${escapeSlackMrkdwn(chunk)}\n\`\`\``;
  });
};
