import { wrapUntrustedInput } from '../../../common/llm/untrusted-input.util';
import { extractJsonObjectText } from '../../../common/util/llm-json-extract.util';
import { isRecord } from '../../../common/util/type-guard.util';
import {
  DetectionSeverity,
  HumanizeResearchProposal,
  ProposalSkipReason,
  RegressionCaseDraft,
  RegressionCaseInclude,
  TaxonomySectionDraft,
  TextEdit,
} from './humanize-research.type';
import {
  buildTaxonomyEdits,
  extractTaxonomySection,
  lastSectionIdOfCategory,
  nextTaxonomyVersion,
  TAXONOMY_LINE_HEADROOM,
  TAXONOMY_SECTION_TEXT_LIMIT,
} from './taxonomy-section';

const REGRESSION_NAME = /^[a-z0-9][a-z0-9-]{2,60}$/u;
const REGRESSION_INPUT_LIMIT = 1_500;
const SEVERITIES: readonly DetectionSeverity[] =
  Object.values(DetectionSeverity);

export interface TaxonomyDraft {
  sections: TaxonomySectionDraft[];
  regression: RegressionCaseDraft | null;
}

export type TaxonomyGateResult =
  | { edits: TextEdit[] }
  | { reason: ProposalSkipReason };

export const buildTaxonomyDraftPrompt = ({
  proposal,
  ruleIds,
  taxonomy,
}: {
  proposal: HumanizeResearchProposal;
  ruleIds: string[];
  taxonomy: string;
}): string => {
  const blocks = ruleIds.map((id) => {
    const current = extractTaxonomySection({ taxonomy, id });
    if (current !== null) {
      return `[${id} 현재 절]\n${current}`;
    }
    const anchorId = lastSectionIdOfCategory({ taxonomy, id });
    const reference =
      anchorId === null
        ? '(같은 대분류 없음)'
        : extractTaxonomySection({ taxonomy, id: anchorId });
    return `[${id} 현재 절 없음 — 새 패턴. 형식 참고]\n${reference}`;
  });
  // 제안 문구는 외부 수집물에서 모델이 만든 것이라 경계 안에 싣는다.
  const change = wrapUntrustedInput(
    [
      `목표 지표: ${proposal.targetMetric}`,
      `근거: ${proposal.rationale}`,
      `quick-rules 이전:\n${proposal.oldString}`,
      `quick-rules 이후:\n${proposal.newString || '(행 삭제)'}`,
    ].join('\n\n'),
  );
  const version = nextTaxonomyVersion(taxonomy);
  const prompt = [
    `대상 패턴 ID: ${ruleIds.join(', ')}`,
    ...(version === null ? [] : [`다음 버전: ${version}`]),
    `fast 정본 변경:\n${change}`,
    `strict 정본 절:\n${blocks.join('\n\n')}`,
  ].join('\n\n');
  return prompt;
};

export const parseTaxonomyDraft = (text: string): TaxonomyDraft | null => {
  const parsed = parseJson(text);
  if (!isRecord(parsed) || !Array.isArray(parsed.sections)) {
    return null;
  }
  const sections = parsed.sections.filter(isSectionDraft);
  if (sections.length !== parsed.sections.length) {
    return null;
  }
  const regression = parseRegression(parsed.regression);
  return { sections, regression };
};

export const gateTaxonomyDraft = ({
  ruleIds,
  sections,
  taxonomy,
}: {
  ruleIds: string[];
  sections: TaxonomySectionDraft[];
  taxonomy: string;
}): TaxonomyGateResult => {
  const mismatch = { reason: ProposalSkipReason.CANON_PAIR_MISMATCH };
  const sectionIds = sections.map((section) => section.id).sort();
  const sameIds =
    ruleIds.length > 0 &&
    sectionIds.length === ruleIds.length &&
    [...ruleIds].sort().every((id, index) => id === sectionIds[index]);
  if (!sameIds || !sections.every(isWellFormedSection)) {
    return mismatch;
  }
  const textLength = sections.reduce(
    (total, section) => total + section.text.length,
    0,
  );
  if (textLength > TAXONOMY_SECTION_TEXT_LIMIT) {
    return { reason: ProposalSkipReason.RULEBOOK_TOO_LONG };
  }
  const edits = buildTaxonomyEdits({ taxonomy, sections });
  if (edits === null) {
    return mismatch;
  }
  const addedLines = edits.reduce(
    (total, edit) =>
      total +
      edit.newString.split('\n').length -
      edit.oldString.split('\n').length,
    0,
  );
  if (addedLines > TAXONOMY_LINE_HEADROOM) {
    return { reason: ProposalSkipReason.RULEBOOK_TOO_LONG };
  }
  return { edits };
};

// 형식만 본다. 이름 중복은 검사 SHA 기준으로 정본 검사기가 본다(로컬 클론은 뒤처질 수 있다).
export const checkRegressionCase = ({
  regression,
  ruleIds,
}: {
  regression: RegressionCaseDraft;
  ruleIds: string[];
}): RegressionCaseDraft | null => {
  const input = regression.input.trim();
  const ids = [
    ...regression.include.map((entry) => entry.id),
    ...regression.exclude,
  ];
  const valid =
    REGRESSION_NAME.test(regression.name) &&
    input.length > 0 &&
    input.length <= REGRESSION_INPUT_LIMIT &&
    ids.length > 0 &&
    ids.every((id) => ruleIds.includes(id)) &&
    regression.include.every((entry) => SEVERITIES.includes(entry.severity));
  if (!valid) {
    return null;
  }
  return regression;
};

const isWellFormedSection = (section: TaxonomySectionDraft): boolean => {
  const lines = section.text.trimEnd().split('\n');
  const header = lines[0] ?? '';
  const headerValid =
    header.startsWith(`### ${section.id}. `) && /\[S\d/u.test(header);
  const bodyValid = lines
    .slice(1)
    .every(
      (line) =>
        !line.startsWith('### ') &&
        !line.startsWith('## ') &&
        line.trim() !== '---',
    );
  const wellFormed = headerValid && bodyValid;
  return wellFormed;
};

const parseRegression = (value: unknown): RegressionCaseDraft | null => {
  if (!isRecord(value) || typeof value.name !== 'string' || value.name === '') {
    return null;
  }
  if (typeof value.input !== 'string') {
    return null;
  }
  if (!Array.isArray(value.include) || !Array.isArray(value.exclude)) {
    return null;
  }
  const include = value.include.filter(isIncludeEntry);
  const exclude = value.exclude.filter(
    (id: unknown): id is string => typeof id === 'string',
  );
  const complete =
    include.length === value.include.length &&
    exclude.length === value.exclude.length;
  if (!complete) {
    return null;
  }
  const regression = { name: value.name, input: value.input, include, exclude };
  return regression;
};

const isSectionDraft = (section: unknown): section is TaxonomySectionDraft => {
  const valid =
    isRecord(section) &&
    typeof section.id === 'string' &&
    typeof section.text === 'string';
  return valid;
};

const isIncludeEntry = (entry: unknown): entry is RegressionCaseInclude => {
  if (!isRecord(entry) || typeof entry.id !== 'string') {
    return false;
  }
  const severityValid = SEVERITIES.some(
    (severity) => severity === entry.severity,
  );
  return severityValid;
};

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(extractJsonObjectText(text)) as unknown;
  } catch {
    return null;
  }
};
