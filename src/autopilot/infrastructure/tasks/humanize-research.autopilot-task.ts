import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { RunHumanizeResearchUsecase } from '../../../agent/humanize-research/application/run-humanize-research.usecase';
import {
  CollectedItem,
  GatedProposal,
  ProposalTarget,
} from '../../../agent/humanize-research/domain/humanize-research.type';
import {
  BLOG_REPO,
  CANON_REPO,
  HumanizeRulePrPayload,
} from '../../../agent/humanize-research/domain/humanize-rule-pr.type';
import { escapeSlackMrkdwn } from '../../../common/util/slack-mrkdwn-escape.util';
import { HUMANIZE_RULE_LINKS } from '../../../humanize/domain/humanize-rule-links';
import { PREVIEW_KIND } from '../../../preview-gate/domain/preview-action.type';
import { formatHumanizeResearch } from '../../../slack/format/humanize-research.formatter';
import {
  AutopilotPreviewRequest,
  AutopilotTask,
  AutopilotTaskResult,
} from '../../domain/autopilot-task.port';

@Injectable()
export class HumanizeResearchAutopilotTask implements AutopilotTask {
  readonly id = 'humanize-research';
  private readonly logger = new Logger(HumanizeResearchAutopilotTask.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly research: RunHumanizeResearchUsecase,
  ) {}

  async run(): Promise<AutopilotTaskResult> {
    const enabled =
      this.configService.get<string>('HUMANIZE_RESEARCH_ENABLED') === 'true';
    if (!enabled) {
      this.logger.log('skip — 게이트 OFF (HUMANIZE_RESEARCH_ENABLED !== true)');
      return { skip: true };
    }
    const result = await this.research.execute();
    const summaryText = formatHumanizeResearch(result.output);
    const prEnabled =
      this.configService.get<string>('HUMANIZE_RULE_PR_ENABLED') === 'true';
    if (!prEnabled) {
      return { skip: false, summaryText };
    }
    const previews = result.output.proposals.map((proposal) => {
      const preview = buildHumanizeRulePreview({
        proposal,
        included: result.included,
      });
      return preview;
    });
    return { skip: false, summaryText, previews };
  }
}

const buildHumanizeRulePreview = ({
  proposal,
  included,
}: {
  proposal: GatedProposal;
  included: CollectedItem[];
}): AutopilotPreviewRequest => {
  const canon = proposal.target === ProposalTarget.CANON;
  const evidenceExcerpts = proposal.evidence.flatMap((id) => {
    const item = included.find((entry) => entry.id === id);
    if (!item) {
      return [];
    }
    const excerpt = item.text.slice(0, 600);
    const labeledExcerpt = `[${id}] ${excerpt}`;
    return [labeledExcerpt];
  });
  const linked = HUMANIZE_RULE_LINKS.filter((entry) => {
    const matches =
      entry.upstream?.kind === 'quick-rule' &&
      proposal.ruleIds.includes(entry.upstream.ruleId);
    return matches;
  });
  const linkedTexts = linked.map((entry) => entry.local.text);
  const joinedTexts = linkedTexts.join('\n');
  const linkedBlogText = canon && joinedTexts.length > 0 ? joinedTexts : null;
  const payload: HumanizeRulePrPayload = {
    ...proposal,
    repo: canon ? CANON_REPO : BLOG_REPO,
    baseBranch: 'main',
    evidenceExcerpts,
    linkedBlogText,
  };
  const target = canon ? '정본' : '블로그';
  const safeFile = escapeSlackMrkdwn(proposal.file);
  const safeTargetMetric = escapeSlackMrkdwn(proposal.targetMetric);
  const safeRationale = escapeSlackMrkdwn(proposal.rationale);
  const safeOldString = escapeSlackMrkdwn(proposal.oldString);
  const safeNewString = escapeSlackMrkdwn(proposal.newString);
  const replacement =
    proposal.newString.length > 0 ? safeNewString : '(규칙 행 삭제)';
  const safeEvidenceExcerpts = evidenceExcerpts.map(escapeSlackMrkdwn);
  const excerpts = safeEvidenceExcerpts.join('\n');
  const safeLinkedBlogText = escapeNullableSlackMrkdwn(linkedBlogText);
  const warning = safeLinkedBlogText
    ? `\n블로그 쪽 미반영: ${safeLinkedBlogText}`
    : '';
  const disclosure = canon
    ? []
    : [
        '⚠️ 공개 저장소(JSL107/personal_agents) PR 입니다. 지표·근거 문구와 근거 id 가 공개됩니다(근거 발췌는 싣지 않음).',
      ];
  const previewText = [
    `대상: ${target}`,
    `파일: ${safeFile}`,
    `지표: ${safeTargetMetric}`,
    `근거: ${safeRationale}`,
    `전 문구:\n${safeOldString}`,
    `후 문구:\n${replacement}`,
    ...strictPreviewLines(proposal),
    `근거 발췌:\n${excerpts}${warning}`,
    ...disclosure,
    '✅ 적용 시 PR 이 열립니다(머지는 사람)',
  ].join('\n\n');
  // 카드에 보이는 쪽. 위 previewText(근거 발췌·커밋 diff 원문 포함)는 원장·콘솔에 남기고,
  // 사람에게는 "무엇이 일어나나" 한 줄 + 이유 + 이전→바뀐 문장만 보인다(2026-12 피드백).
  // 경고는 해당할 때만 한 줄씩 붙인다.
  // 이전/바뀐 문구는 자르지 않는다 — PR 에는 전문이 그대로 커밋되므로, 카드에서 자르면 승인자가
  // 못 본 뒷부분이 (공개 저장소일 수도 있는) PR 로 나간다. 줄바꿈도 실제 변경 그대로 둔다.
  const slackText = [
    `📏 *승인하면 ${canon ? '윤문 스킬' : '블로그 윤문'} 규칙을 바꾸는 PR 이 열려요* (머지는 사람)`,
    `왜: ${clipLine(proposal.rationale)}`,
    `이전: ${safeOldString}`,
    `바뀐: ${replacement}`,
    // 규칙 문구만으로는 무엇이 달라지는지 안 보여 예문을 붙인다. 표시 전용이고 PR 에는 안 들어간다.
    // 파서가 걸렀거나 이 필드 도입 전 카드면 줄 자체를 생략한다.
    ...(proposal.exampleBefore && proposal.exampleAfter
      ? [
          `예: 「${escapeSlackMrkdwn(proposal.exampleBefore)}」 → 「${escapeSlackMrkdwn(proposal.exampleAfter)}」`,
        ]
      : []),
    ...strictCardLines(proposal),
    ...(linkedBlogText
      ? ['⚠️ 블로그 쪽 같은 규칙은 이번 PR 에 들어가지 않아요.']
      : []),
    ...(canon ? [] : ['⚠️ 공개 저장소 PR 이라 지표·근거 문구가 공개돼요.']),
  ].join('\n');
  return {
    kind: PREVIEW_KIND.HUMANIZE_RULE_PR,
    payload,
    previewText,
    slackText,
  };
};

// strict 정본(taxonomy) 절과 회귀 사례도 PR 에 커밋되므로 카드에서 자르지 않는다. blog 는 해당 없음.
const strictCardLines = (proposal: GatedProposal): string[] => {
  if (!hasStrictChange(proposal)) {
    return [];
  }
  const edits = proposal.taxonomyEdits.flatMap((edit) => [
    `strict 이전: ${escapeSlackMrkdwn(edit.oldString)}`,
    `strict 바뀐: ${escapeSlackMrkdwn(edit.newString)}`,
  ]);
  return [...edits, ...regressionLines(proposal)];
};

const strictPreviewLines = (proposal: GatedProposal): string[] => {
  if (!hasStrictChange(proposal)) {
    return [];
  }
  const edits = proposal.taxonomyEdits.flatMap((edit) => [
    `strict 정본 전 문구:\n${escapeSlackMrkdwn(edit.oldString)}`,
    `strict 정본 후 문구:\n${escapeSlackMrkdwn(edit.newString)}`,
  ]);
  return [...edits, ...regressionLines(proposal)];
};

const hasStrictChange = (proposal: GatedProposal): boolean => {
  const canon = proposal.target === ProposalTarget.CANON;
  const changed = canon && proposal.taxonomyEdits.length > 0;
  return changed;
};

// expect.json 도 PR 에 커밋되므로 기대 판정까지 보인다 — 승인자가 잘못된 기대값을 걸러야 한다.
const regressionLines = (proposal: GatedProposal): string[] => {
  const regression = proposal.regression;
  if (regression === null) {
    return ['회귀 사례 없음'];
  }
  const name = escapeSlackMrkdwn(regression.name);
  const input = escapeSlackMrkdwn(regression.input);
  const include = regression.include
    .map((entry) => `${entry.id}(${entry.severity})`)
    .join('·');
  const exclude = regression.exclude.join('·');
  const expectation = `회귀 기대: 나와야 함 ${include || '없음'} · 없어야 함 ${exclude || '없음'}`;
  return [`회귀 사례 초안(${name}): ${input}`, escapeSlackMrkdwn(expectation)];
};

const CARD_LINE_LIMIT = 160;

// 카드의 설명 줄(왜)용 — 줄바꿈을 접고 길면 자른 뒤 escape 한다. 승인 대상인 문구에는 쓰지 않는다. escape 를 먼저 하면 `&amp;` 가
// 중간에서 잘려 깨진 엔티티가 남는다.
const clipLine = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  const clipped =
    flat.length > CARD_LINE_LIMIT ? `${flat.slice(0, CARD_LINE_LIMIT)}…` : flat;
  return escapeSlackMrkdwn(clipped);
};

const escapeNullableSlackMrkdwn = (text: string | null): string | null => {
  if (text === null) {
    return null;
  }
  const escaped = escapeSlackMrkdwn(text);
  return escaped;
};
