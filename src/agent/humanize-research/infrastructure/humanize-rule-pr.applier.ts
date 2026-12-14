import { Inject, Injectable, Logger } from '@nestjs/common';
import { isMatching } from 'ts-pattern';

import { DomainStatus } from '../../../common/exception/domain-status.enum';
import { getTodayKstDate } from '../../../common/util/kst-date.util';
import { GithubException } from '../../../github/domain/github.exception';
import {
  GITHUB_CLIENT_PORT,
  GithubClientPort,
} from '../../../github/domain/port/github-client.port';
import { ApplyResult } from '../../../preview-gate/domain/apply-result.type';
import { PreviewApplier } from '../../../preview-gate/domain/port/preview-applier.port';
import { PreviewActionException } from '../../../preview-gate/domain/preview-action.exception';
import {
  PREVIEW_KIND,
  PreviewAction,
  PreviewKind,
} from '../../../preview-gate/domain/preview-action.type';
import { PreviewActionErrorCode } from '../../../preview-gate/domain/preview-action-error-code.enum';
import {
  BLOG_PROMPT_FILE,
  isSafeBlogLiteral,
} from '../domain/blog-editable-surface';
import {
  CanonProposal,
  ProposalTarget,
  RegressionCaseDraft,
  TextEdit,
} from '../domain/humanize-research.type';
import {
  BLOG_REPO,
  CANON_REPO,
  HUMANIZE_RULE_PR_PAYLOAD_PATTERN,
  HumanizeRulePrPayload,
  RULE_LINKS_FILE,
} from '../domain/humanize-rule-pr.type';
import {
  CANON_RULES_FILE,
  countMatches,
  touchedQuickRuleIds,
} from '../domain/proposal-gate';
import {
  alignDraftVersion,
  buildDetectionCaseFiles,
  RepositoryFile,
  stampTaxonomyVersion,
  TAXONOMY_RULES_FILE,
} from '../domain/taxonomy-section';
import { CanonCheckRunner } from './canon-check.runner';

const PR_BODY_CAP = 4_000;
const COMMIT_SUBJECT_CAP = 50;
const LEGACY_CANON_MESSAGE =
  '옛 형식 정본 제안입니다. strict 정본이 빠져 있어 적용하지 않습니다 — 회차를 재실행하세요.';

interface CanonChange {
  files: RepositoryFile[];
  strictIds: string[];
  regression: RegressionCaseDraft | null;
  // 버전 표기를 적용 시점에 맞춘 편집 — PR 본문도 실제 커밋 내용을 보인다.
  taxonomyEdits: TextEdit[];
}

@Injectable()
export class HumanizeRulePrApplier implements PreviewApplier {
  readonly kind: PreviewKind = PREVIEW_KIND.HUMANIZE_RULE_PR;
  private readonly logger = new Logger(HumanizeRulePrApplier.name);

  constructor(
    @Inject(GITHUB_CLIENT_PORT) private readonly githubClient: GithubClientPort,
    private readonly canonCheckRunner: CanonCheckRunner,
  ) {}

  async apply(preview: PreviewAction): Promise<ApplyResult> {
    const payload = preview.payload;
    const validPayload = isMatching(HUMANIZE_RULE_PR_PAYLOAD_PATTERN, payload);
    if (!validPayload) {
      throw new PreviewActionException({
        code: PreviewActionErrorCode.NO_APPLIER_FOR_KIND,
        message: 'HUMANIZE_RULE_PR payload 형식이 맞지 않습니다.',
        status: DomainStatus.INTERNAL,
      });
    }
    const canon = payload.target === ProposalTarget.CANON;
    const repo = canon ? CANON_REPO : BLOG_REPO;
    if (payload.repo !== repo || payload.baseBranch !== 'main') {
      throw new Error('제안 대상 저장소 또는 기준 브랜치가 맞지 않습니다.');
    }
    const allowedFile = canon ? CANON_RULES_FILE : BLOG_PROMPT_FILE;
    if (payload.file !== allowedFile) {
      throw new Error('제안 대상 파일이 맞지 않습니다.');
    }
    if (!canon) {
      const safeOldString = isSafeBlogLiteral(payload.oldString);
      const safeNewString = isSafeBlogLiteral(payload.newString);
      if (!safeOldString || !safeNewString) {
        throw new Error('UNSAFE_BLOG_LITERAL');
      }
    }
    const taxonomyEdits = payload.taxonomyEdits ?? [];
    // quick-rules 만 고치는 옛 카드는 strict 와 기준이 갈린 PR 을 만든다(#19~#21).
    if (canon && taxonomyEdits.length === 0) {
      throw new PreviewActionException({
        code: PreviewActionErrorCode.NO_APPLIER_FOR_KIND,
        message: LEGACY_CANON_MESSAGE,
        status: DomainStatus.BAD_REQUEST,
      });
    }
    const canonChange = canon
      ? await this.buildCanonChange({ payload, repo, taxonomyEdits })
      : null;
    const files =
      canonChange?.files ?? (await this.buildBlogFiles({ payload, repo }));
    const branchName = `humanize-rule/${preview.id}`;
    const subjectPrefix = canon ? 'docs(taxonomy): ' : 'feat(humanize): ';
    const subject = `${subjectPrefix}${payload.targetMetric}`.slice(
      0,
      COMMIT_SUBJECT_CAP,
    );
    const commitMessage = `${subject}\n\n${payload.rationale}`;
    const prTitle = `윤문 규칙 제안: ${payload.targetMetric}`.slice(0, 80);
    const prBody = buildPrBody({ payload, canonChange });
    try {
      const result = await this.githubClient.pushBranchAndOpenPr({
        repo,
        baseBranch: 'main',
        branchName,
        commitMessage,
        files,
        prTitle,
        prBody,
        assignees: ['JSL107'],
      });
      const message = `윤문 규칙 PR 생성됨: <${result.prUrl}|#${result.prNumber}>. 머지 전 사람 검토 필수.`;
      return {
        message,
        artifacts: [{ type: 'github_pr', repo, prNumber: result.prNumber }],
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`윤문 규칙 PR open 실패: ${message}`);
      const previewMessage = message.slice(0, 300);
      throw new PreviewActionException({
        code: PreviewActionErrorCode.NO_APPLIER_FOR_KIND,
        message: `윤문 규칙 PR open 실패: ${previewMessage}`,
        status: DomainStatus.BAD_GATEWAY,
      });
    }
  }

  // 승인 시 다시 검사한 SHA 의 두 정본이 main 과 같을 때만, main 본문에 편집·버전 줄·회귀 사례를 얹는다.
  private async buildCanonChange({
    payload,
    repo,
    taxonomyEdits,
  }: {
    payload: HumanizeRulePrPayload;
    repo: string;
    taxonomyEdits: TextEdit[];
  }): Promise<CanonChange> {
    const proposal: CanonProposal = {
      target: payload.target,
      file: payload.file,
      oldString: payload.oldString,
      newString: payload.newString,
      rationale: payload.rationale,
      targetMetric: payload.targetMetric,
      evidence: payload.evidence,
      taxonomyEdits,
      regression: payload.regression ?? null,
      taxonomyVersion: payload.taxonomyVersion ?? null,
    };
    const check = await this.canonCheckRunner.check(proposal);
    if (check.reason !== null) {
      throw new Error(`정본 검사 실패: ${check.reason}`);
    }
    const quickRules = await this.readUnchangedFile({
      repo,
      checkedSha: check.baseSha,
      path: CANON_RULES_FILE,
    });
    const editedQuickRules = applyEdits({
      path: CANON_RULES_FILE,
      content: quickRules,
      edits: [{ oldString: payload.oldString, newString: payload.newString }],
    });
    const taxonomy = await this.readUnchangedFile({
      repo,
      checkedSha: check.baseSha,
      path: TAXONOMY_RULES_FILE,
    });
    const alignedEdits = alignDraftVersion({
      edits: taxonomyEdits,
      draftVersion: proposal.taxonomyVersion,
      taxonomy,
    });
    const editedTaxonomy = applyEdits({
      path: TAXONOMY_RULES_FILE,
      content: taxonomy,
      edits: alignedEdits,
    });
    const strictIds = touchedQuickRuleIds({
      quickRules,
      oldString: payload.oldString,
      newString: payload.newString,
    });
    const files: RepositoryFile[] = [
      { path: CANON_RULES_FILE, content: editedQuickRules },
      {
        path: TAXONOMY_RULES_FILE,
        content: stampTaxonomyVersion({
          taxonomy: editedTaxonomy,
          targetMetric: payload.targetMetric,
          ruleIds: strictIds,
          date: getTodayKstDate(),
        }),
      },
    ];
    // 재검사가 검사 SHA 기준으로 거른 사례를, 그 뒤 main 에 같은 이름이 생겼는지 한 번 더 본다.
    const regression = await this.keepNewRegression({
      repo,
      regression: check.regression,
    });
    if (regression !== null) {
      files.push(
        ...buildDetectionCaseFiles({
          regression,
          targetMetric: payload.targetMetric,
        }),
      );
    }
    return { files, strictIds, regression, taxonomyEdits: alignedEdits };
  }

  private async keepNewRegression({
    repo,
    regression,
  }: {
    repo: string;
    regression: RegressionCaseDraft | null;
  }): Promise<RegressionCaseDraft | null> {
    if (regression === null) {
      return null;
    }
    const [inputFile] = buildDetectionCaseFiles({
      regression,
      targetMetric: '',
    });
    try {
      await this.githubClient.getFileFromBranch({
        repo,
        branch: 'main',
        path: inputFile.path,
      });
    } catch (error: unknown) {
      const missing =
        error instanceof GithubException &&
        error.status === DomainStatus.NOT_FOUND;
      if (missing) {
        return regression;
      }
      throw error;
    }
    // 사람이 넣은 사례를 덮어쓰지 않는다 — 사례만 버리고 정본 변경은 그대로 연다.
    return null;
  }

  private async buildBlogFiles({
    payload,
    repo,
  }: {
    payload: HumanizeRulePrPayload;
    repo: string;
  }): Promise<RepositoryFile[]> {
    const files: RepositoryFile[] = [];
    for (const path of [BLOG_PROMPT_FILE, RULE_LINKS_FILE]) {
      const content = await this.readFile({ repo, branch: 'main', path });
      const edited = applyEdits({
        path,
        content,
        edits: [{ oldString: payload.oldString, newString: payload.newString }],
      });
      files.push({ path, content: edited });
    }
    return files;
  }

  private async readUnchangedFile({
    repo,
    checkedSha,
    path,
  }: {
    repo: string;
    checkedSha: string;
    path: string;
  }): Promise<string> {
    const checked = await this.readFile({ repo, branch: checkedSha, path });
    const main = await this.readFile({ repo, branch: 'main', path });
    if (main !== checked) {
      throw new Error(
        `STALE_PROPOSAL: ${path} 가 검사 이후 main 에서 바뀌었습니다`,
      );
    }
    return main;
  }

  private async readFile({
    repo,
    branch,
    path,
  }: {
    repo: string;
    branch: string;
    path: string;
  }): Promise<string> {
    const file = await this.githubClient.getFileFromBranch({
      repo,
      branch,
      path,
    });
    if (file.content === undefined) {
      throw new Error(`${path} 본문을 받지 못했습니다.`);
    }
    return file.content;
  }
}

const applyEdits = ({
  path,
  content,
  edits,
}: {
  path: string;
  content: string;
  edits: TextEdit[];
}): string => {
  const edited = edits.reduce((current, edit) => {
    const count = countMatches({ text: current, search: edit.oldString });
    if (count !== 1) {
      throw new Error(
        `STALE_PROPOSAL: ${path} 에서 기존 문구가 ${count}회 나옵니다`,
      );
    }
    return current.replace(edit.oldString, () => edit.newString);
  }, content);
  return edited;
};

const buildPrBody = ({
  payload,
  canonChange,
}: {
  payload: HumanizeRulePrPayload;
  canonChange: CanonChange | null;
}): string => {
  const target = payload.target === ProposalTarget.CANON ? '정본' : '블로그';
  const evidence = payload.evidence.map((id) => {
    const line = `- ${id}`;
    return line;
  });
  const lines = [
    `대상: ${target} (${payload.file})`,
    ...(payload.baseSha ? [`기준 SHA: ${payload.baseSha}`] : []),
    `목표 지표: ${payload.targetMetric}`,
    `근거: ${payload.rationale}`,
    ...evidence,
  ];
  if (canonChange !== null) {
    lines.push(...buildStrictLines(canonChange));
    const excerpts = payload.evidenceExcerpts.map((excerpt) => {
      const line = `- ${excerpt}`;
      return line;
    });
    lines.push(...excerpts);
  } else {
    lines.push('증거 발췌는 공개 저장소이므로 생략했습니다.');
  }
  if (
    payload.target === ProposalTarget.CANON &&
    payload.linkedBlogText !== null
  ) {
    lines.push(`블로그 쪽 미반영: ${payload.linkedBlogText}`);
  }
  const footer = '\n\n머지 전 사람 검토 필수';
  const content = lines.join('\n\n');
  const trimmed = content.slice(0, PR_BODY_CAP - footer.length);
  const body = `${trimmed}${footer}`;
  return body;
};

// 기계 검사가 못 보는 판정 조건의 의미 일치는 사람이 본다 — 두 정본 변경과 확인 목록을 앞에 둔다.
const buildStrictLines = (canonChange: CanonChange): string[] => {
  const regressionLine =
    canonChange.regression === null
      ? '회귀 사례: 없음'
      : `회귀 사례: tests/detection/${canonChange.regression.name} (초안 — strict 탐지기 결과를 check_detection.py 로 대조한 뒤 머지)`;
  const sections = canonChange.taxonomyEdits.map(
    (edit) => `taxonomy 이후:\n${edit.newString}`,
  );
  const lines = [
    `strict 정본 함께 수정: ${canonChange.strictIds.join('·')}`,
    ...sections,
    regressionLine,
    '- [ ] quick-rules 행과 taxonomy 절의 판정 조건(임계·단위·제외 장르)이 같은 뜻인지 확인',
    '- [ ] rewriting-playbook.md · agents/*.md · taxonomy 상단 장르 표의 같은 패턴 언급 확인',
  ];
  return lines;
};
