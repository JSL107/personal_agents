import {
  CollectionStatus,
  HumanizeResearchOutput,
  HumanizeResearchSource,
  ProposalSkipReason,
  ProposalTarget,
} from '../../agent/humanize-research/domain/humanize-research.type';
import { strictIdsOf } from '../../agent/humanize-research/domain/taxonomy-section';
import { escapeSlackMrkdwn } from '../../common/util/slack-mrkdwn-escape.util';

const EDIT_PREVIEW_LENGTH = 120;

const SOURCE_LABELS: Record<HumanizeResearchSource, string> = {
  [HumanizeResearchSource.HUMANIZER]: '윤문 지표',
  [HumanizeResearchSource.BLOG]: '블로그 수정',
  [HumanizeResearchSource.UPSTREAM]: '상위 규칙 변경',
  [HumanizeResearchSource.ARXIV]: 'arXiv 초록',
  [HumanizeResearchSource.CANON_LOG]: '정본 커밋',
  [HumanizeResearchSource.REVIEW_CANDIDATE]: '윤문 리뷰 후보',
};

const TARGET_LABELS: Record<ProposalTarget, string> = {
  // 사람이 읽는 말로 — 내부 용어 "정본" 대신 무엇의 규칙인지를 적는다.
  [ProposalTarget.CANON]: '윤문 스킬',
  [ProposalTarget.BLOG]: '블로그 윤문',
};

const SKIP_LABELS: Record<ProposalSkipReason, string> = {
  [ProposalSkipReason.INVALID_SHAPE]: '형태 오류',
  [ProposalSkipReason.NO_EVIDENCE]: '근거 불일치',
  [ProposalSkipReason.OVER_LIMIT]: '제안 상한 초과',
  [ProposalSkipReason.EVIDENCE_SOURCE_MISMATCH]: '근거 출처 불일치',
  [ProposalSkipReason.FILE_NOT_ALLOWED]: '허용되지 않은 파일',
  [ProposalSkipReason.UNSAFE_BLOG_LITERAL]: '안전하지 않은 블로그 문구',
  [ProposalSkipReason.MATCH_NOT_UNIQUE]: '일치 항목 유일하지 않음',
  [ProposalSkipReason.OUTSIDE_EDITABLE_SURFACE]: '편집 가능 범위 밖',
  [ProposalSkipReason.DELETE_NOT_ALLOWED]: '삭제 불가',
  [ProposalSkipReason.PROTECTED_ASSET]: '보호 자산',
  [ProposalSkipReason.RULEBOOK_TOO_LONG]: '규칙 줄 수 초과',
  [ProposalSkipReason.SELFCHECK_FAILED]: '정본 자체 검사 실패',
  [ProposalSkipReason.SEVERITY_SYNC_FAILED]: '심각도 동기화 검사 실패',
  [ProposalSkipReason.GOLDEN_FAILED]: '골든 검사 실패',
  [ProposalSkipReason.CANON_CHECK_ERROR]: '정본 검사 실행 오류',
  [ProposalSkipReason.WEAK_REVIEW_EVIDENCE]: '리뷰 후보 반복 근거 부족',
  [ProposalSkipReason.CANON_PAIR_MISMATCH]: 'strict 정본 짝 불일치',
  [ProposalSkipReason.TAXONOMY_DRAFT_FAILED]: 'strict 정본 초안 실패',
};

const escapeField = (value: string): string =>
  escapeSlackMrkdwn(value.replace(/[\r\n\t]+/g, ' '));

const preview = (value: string): string => {
  const clipped = value.length > EDIT_PREVIEW_LENGTH;
  const visible = clipped ? `${value.slice(0, EDIT_PREVIEW_LENGTH)}…` : value;
  return escapeField(visible);
};

// 사람이 읽는 요약 — 첫 줄 결론, 제안마다 "이전 → 바뀐" 한 줄.
// 출처 수집 상태·입력의 지시문 감지는 이상이 있을 때만 한 줄 경고로 남긴다(2026-12 피드백:
// 정상 상태를 구구절절 나열하면 정작 바뀌는 규칙이 묻힌다). 상세는 agent_run 원장에 그대로 있다.
export const formatHumanizeResearch = (
  output: HumanizeResearchOutput,
): string => {
  const count = output.proposals.length;
  const lines = [
    count === 0
      ? '🔬 *윤문 규칙 연구* · 이번 회차는 바꿀 규칙이 없어요'
      : `🔬 *윤문 규칙 연구* · 규칙 변경 제안 ${count}건`,
  ];

  for (const [index, proposal] of output.proposals.entries()) {
    const after =
      proposal.newString.length > 0
        ? preview(proposal.newString)
        : '(규칙 행 삭제)';
    const strictIds = strictIdsOf(proposal.taxonomyEdits);
    const strict =
      strictIds.length > 0 ? ` (+strict ${strictIds.join('·')})` : '';
    lines.push(
      `${index + 1}. ${TARGET_LABELS[proposal.target]}: ${preview(proposal.oldString)} → ${after}${strict}`,
    );
  }

  const failed = output.sources.filter(
    (source) => source.status === CollectionStatus.FAILED,
  );
  if (failed.length > 0) {
    lines.push(
      `⚠️ 수집 실패: ${failed
        .map((source) => {
          const reason = source.error ? `(${preview(source.error)})` : '';
          return `${SOURCE_LABELS[source.source]}${reason}`;
        })
        .join(', ')}`,
    );
  }

  if (output.skipped.length > 0) {
    const counts = new Map<ProposalSkipReason, number>();
    for (const skipped of output.skipped) {
      counts.set(skipped.reason, (counts.get(skipped.reason) ?? 0) + 1);
    }
    lines.push(
      `제외된 제안: ${[...counts.entries()]
        .map(
          ([reason, skippedCount]) =>
            `${SKIP_LABELS[reason]} ${skippedCount}건`,
        )
        .join(' · ')}`,
    );
  }

  // 규칙 id(A-10 등)는 내부 식별자라 싣지 않는다. 개수만 알린다 — 상세는 원장에 있다.
  if (output.enforcementGaps.length > 0) {
    lines.push(
      `검사가 실제로 안 걸리는 규칙 ${output.enforcementGaps.length}개`,
    );
  }

  if (output.injectionNotices.length > 0) {
    lines.push(
      `⚠️ 입력에서 지시문 ${output.injectionNotices.length}건을 감지해 따르지 않았어요`,
    );
  }

  return lines.join('\n');
};
