import { BLOG_PROMPT_FILE, isSafeBlogLiteral } from './blog-editable-surface';
import {
  CollectedItem,
  HumanizeResearchProposal,
  HumanizeResearchSource,
  ProposalSkipReason,
  ProposalTarget,
} from './humanize-research.type';

export const PROTECTED_QUICK_RULE_MARKERS = [
  '**근거 등급과 강도:**',
  '**보존 신호 (지우지 말 것):**',
  '| B-1 |',
  '| B-2 |',
  '8. **보존 신호 유지**',
  '## 등급 기준',
];
export const QUICK_RULES_LINE_HEADROOM = 20;
// 리뷰 후보만 근거인 정본 제안의 최소 반복 — 서로 다른 실행 수 또는 한 문서 안 반복 수.
const REVIEW_MIN_RUNS = 2;
const REVIEW_MIN_FREQUENCY = 3;
// 리뷰 후보 말고 정본 제안을 혼자 받칠 수 있는 근거 출처.
const CANON_PRIMARY_SOURCES = [
  HumanizeResearchSource.UPSTREAM,
  HumanizeResearchSource.CANON_LOG,
  HumanizeResearchSource.ARXIV,
];
export const CANON_RULES_FILE = 'references/quick-rules.md';
const QUICK_RULE_ROW = /^\| [A-Z]-\d+ \|[^\n]*\|$/u;
export interface GateContext {
  included: readonly CollectedItem[];
  quickRules: string;
  blogEditableTexts: readonly string[];
}

export const gateProposal = ({
  proposal,
  context,
}: {
  proposal: HumanizeResearchProposal;
  context: GateContext;
}): ProposalSkipReason | null => {
  const canon = proposal.target === ProposalTarget.CANON;
  const allowedSources = canon
    ? [...CANON_PRIMARY_SOURCES, HumanizeResearchSource.REVIEW_CANDIDATE]
    : [HumanizeResearchSource.BLOG, HumanizeResearchSource.HUMANIZER];
  const sourceMatches = context.included.some(
    (item) =>
      proposal.evidence.includes(item.id) &&
      allowedSources.includes(item.source),
  );
  if (!sourceMatches) {
    return ProposalSkipReason.EVIDENCE_SOURCE_MISMATCH;
  }
  if (canon && !hasRepeatedReviewEvidence({ proposal, context })) {
    return ProposalSkipReason.WEAK_REVIEW_EVIDENCE;
  }
  const allowedFile = canon ? CANON_RULES_FILE : BLOG_PROMPT_FILE;
  if (proposal.file !== allowedFile) {
    return ProposalSkipReason.FILE_NOT_ALLOWED;
  }
  if (!canon) {
    const safeOldString = isSafeBlogLiteral(proposal.oldString);
    const safeNewString = isSafeBlogLiteral(proposal.newString);
    if (!safeOldString || !safeNewString) {
      return ProposalSkipReason.UNSAFE_BLOG_LITERAL;
    }
  }
  if (canon) {
    const canonReason = gateCanonText({
      proposal,
      quickRules: context.quickRules,
    });
    return canonReason;
  }
  const matches = context.blogEditableTexts.reduce(
    (count, text) => count + countMatches({ text, search: proposal.oldString }),
    0,
  );
  if (matches === 0) {
    return ProposalSkipReason.OUTSIDE_EDITABLE_SURFACE;
  }
  if (matches !== 1) {
    return ProposalSkipReason.MATCH_NOT_UNIQUE;
  }
  const replacement = proposal.newString.trim();
  if (replacement === '') {
    return ProposalSkipReason.DELETE_NOT_ALLOWED;
  }
  return null;
};

// 정본 quick-rules 텍스트만으로 판정하는 게이트 3~6. 회차의 로컬 판정과 정본 검사(검사한 SHA 의 파일)가
// 같은 규칙을 쓰게 한다 — 로컬이 원격보다 뒤처지면 로컬 판정만으로는 보호 구역 이동을 못 본다.
export const gateCanonText = ({
  proposal,
  quickRules,
}: {
  proposal: HumanizeResearchProposal;
  quickRules: string;
}): ProposalSkipReason | null => {
  const matches = countMatches({
    text: quickRules,
    search: proposal.oldString,
  });
  if (matches !== 1) {
    return ProposalSkipReason.MATCH_NOT_UNIQUE;
  }
  const tableRow = isWholeRuleRow({
    quickRules,
    oldString: proposal.oldString,
  });
  const replacement = proposal.newString.trim();
  if (replacement === '' && !tableRow) {
    return ProposalSkipReason.DELETE_NOT_ALLOWED;
  }
  const protectedAsset = overlapsProtectedLine({
    quickRules,
    oldString: proposal.oldString,
  });
  if (protectedAsset) {
    return ProposalSkipReason.PROTECTED_ASSET;
  }
  const changed = quickRules.replace(
    proposal.oldString,
    () => proposal.newString,
  );
  const lineCount = changed.split('\n').length;
  const maxLines = quickRules.split('\n').length + QUICK_RULES_LINE_HEADROOM;
  if (lineCount > maxLines) {
    return ProposalSkipReason.RULEBOOK_TOO_LONG;
  }
  return null;
};

export const countMatches = ({
  text,
  search,
}: {
  text: string;
  search: string;
}): number => {
  if (search.length === 0) {
    return 0;
  }
  const positions = Array.from({ length: text.length }, (_, index) => index);
  const matches = positions.filter((index) => text.startsWith(search, index));
  return matches.length;
};

export const findQuickRuleIds = ({
  quickRules,
  oldString,
}: {
  quickRules: string;
  oldString: string;
}): string[] => {
  if (oldString.length === 0) {
    return [];
  }
  const matchStart = quickRules.indexOf(oldString);
  if (matchStart < 0) {
    return [];
  }
  const matchEnd = matchStart + oldString.length - 1;
  const startLine = quickRules.slice(0, matchStart).split('\n').length - 1;
  const endLine = quickRules.slice(0, matchEnd).split('\n').length - 1;
  const lines = quickRules.split('\n');
  const touchedLines = lines.slice(startLine, endLine + 1);
  const ids: string[] = [];
  for (const line of touchedLines) {
    const match = /^\| ([A-Z]-\d+) \|/u.exec(line);
    const id = match?.[1];
    if (id && !ids.includes(id)) {
      ids.push(id);
    }
  }
  return ids;
};

// strict 정본 짝을 맞출 패턴 ID — 바꾼(지운) 행과 newString 이 새로 넣는 행. 정렬해 집합 비교에 쓴다.
export const touchedQuickRuleIds = ({
  quickRules,
  oldString,
  newString,
}: {
  quickRules: string;
  oldString: string;
  newString: string;
}): string[] => {
  const replaced = findQuickRuleIds({ quickRules, oldString });
  const added = Array.from(
    newString.matchAll(/^\| ([A-Z]-\d+) \|/gmu),
    (match) => match[1],
  );
  const ids = [...new Set([...replaced, ...added])].sort();
  return ids;
};

// 행 앞부분만 지우면 뒤 칸이 남으므로, quick-rules 의 한 줄 전체와 같은 규칙 행만 삭제로 인정한다.
const isWholeRuleRow = ({
  quickRules,
  oldString,
}: {
  quickRules: string;
  oldString: string;
}): boolean => {
  const target = oldString.trim();
  const isRuleRow = QUICK_RULE_ROW.test(target);
  const isWholeLine = quickRules
    .split('\n')
    .some((line) => line.trim() === target);
  const whole = isRuleRow && isWholeLine;
  return whole;
};

const overlapsProtectedLine = ({
  quickRules,
  oldString,
}: {
  quickRules: string;
  oldString: string;
}): boolean => {
  const start = quickRules.indexOf(oldString);
  const end = start + oldString.length;
  const startLine = quickRules.slice(0, start).split('\n').length - 1;
  const endLine = quickRules.slice(0, end - 1).split('\n').length - 1;
  const lines = quickRules.split('\n');
  for (const [index, line] of lines.entries()) {
    const precedingLines = lines.slice(0, index + 1).reverse();
    const sectionHeading = precedingLines.find((text) =>
      text.startsWith('## '),
    );
    const inGradeSection = sectionHeading?.startsWith('## 등급 기준') ?? false;
    const hasMarker = PROTECTED_QUICK_RULE_MARKERS.some((marker) =>
      line.includes(marker),
    );
    const overlaps = index >= startLine && index <= endLine;
    const protectedLine = inGradeSection || hasMarker;
    if (overlaps && protectedLine) {
      return true;
    }
  }
  return false;
};

// 프롬프트의 반복 기준을 코드로도 강제한다. 상위 규칙·정본 커밋·논문 근거가 함께 있으면 검사하지 않는다.
const hasRepeatedReviewEvidence = ({
  proposal,
  context,
}: {
  proposal: HumanizeResearchProposal;
  context: GateContext;
}): boolean => {
  const cited = context.included.filter((item) =>
    proposal.evidence.includes(item.id),
  );
  const primary = cited.some((item) =>
    CANON_PRIMARY_SOURCES.includes(item.source),
  );
  if (primary) {
    return true;
  }
  const reviews = cited.filter(
    (item) => item.source === HumanizeResearchSource.REVIEW_CANDIDATE,
  );
  const runs = new Set(reviews.map((item) => item.review?.run).filter(Boolean));
  const frequent = reviews.some(
    (item) => (item.review?.frequency ?? 0) >= REVIEW_MIN_FREQUENCY,
  );
  const repeated = runs.size >= REVIEW_MIN_RUNS || frequent;
  return repeated;
};
