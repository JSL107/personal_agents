import { DomainStatus } from '../../../common/exception/domain-status.enum';
import { stubOf } from '../../../common/testing/stub.helper';
import { GithubException } from '../../../github/domain/github.exception';
import { GithubErrorCode } from '../../../github/domain/github-error-code.enum';
import { GithubClientPort } from '../../../github/domain/port/github-client.port';
import {
  PREVIEW_KIND,
  PREVIEW_STATUS,
  PreviewAction,
} from '../../../preview-gate/domain/preview-action.type';
import { BLOG_PROMPT_FILE } from '../domain/blog-editable-surface';
import { ProposalTarget } from '../domain/humanize-research.type';
import { CANON_RULES_FILE } from '../domain/proposal-gate';
import { TAXONOMY_RULES_FILE } from '../domain/taxonomy-section';
import { CanonCheckRunner } from './canon-check.runner';
import { HumanizeRulePrApplier } from './humanize-rule-pr.applier';

const CANON_ROW =
  '| A-8 | 이중 피동 "~되어진다" | S1 | 능동 또는 단일 피동 ("판단되어진다" → "판단된다") |';
const BLOG_TEXT =
  '  - 이중 피동 "~되어진다/~보여진다" → 단일 피동("판단된다") 또는 능동';
const RULE_LINKS_FILE = 'src/humanize/domain/humanize-rule-links.ts';
const A8_SECTION = '### A-8. 이중 피동 [S1] · 근거:observed\n- 패턴: a8';
const NEW_A8_SECTION = '### A-8. 이중 피동 [S2] · 근거:observed\n- 패턴: a8';
const TAXONOMY = [
  '# AI 한글 티 분류 체계 v2.6 (Korean AI-Tell Taxonomy)',
  '',
  '## A. 번역투',
  '',
  A8_SECTION,
  '',
  '## 버전 관리',
  '',
  '- **v2.6** (2026-12-14): 이전',
  '',
].join('\n');
const REGRESSION = {
  name: 'a8-double-passive',
  input: '판단되어진다.',
  include: [{ id: 'A-8', severity: 'S2' }],
  exclude: [],
};
const notFound = (): GithubException =>
  new GithubException({
    message: 'not found',
    code: GithubErrorCode.REQUEST_FAILED,
    status: DomainStatus.NOT_FOUND,
  });
const contentOf = (path: string): string => {
  if (path.startsWith('tests/detection/')) {
    throw notFound();
  }
  if (path === CANON_RULES_FILE) {
    return CANON_ROW;
  }
  return path === TAXONOMY_RULES_FILE ? TAXONOMY : BLOG_TEXT;
};

const makePreview = (target: ProposalTarget): PreviewAction => ({
  id: 'preview-1',
  slackUserId: 'U1',
  kind: PREVIEW_KIND.HUMANIZE_RULE_PR,
  payload: {
    target,
    repo:
      target === ProposalTarget.CANON
        ? 'JSL107/humanize-korean'
        : 'JSL107/personal_agents',
    baseBranch: 'main',
    baseSha: target === ProposalTarget.CANON ? 'base-sha' : null,
    file: target === ProposalTarget.CANON ? CANON_RULES_FILE : BLOG_PROMPT_FILE,
    oldString: target === ProposalTarget.CANON ? CANON_ROW : BLOG_TEXT,
    newString: '새 문구',
    rationale: '근거',
    targetMetric: '중복 피동 감소',
    evidence: ['canon:abc'],
    evidenceExcerpts: ['실제 근거 발췌'],
    linkedBlogText: target === ProposalTarget.CANON ? BLOG_TEXT : null,
    // 옛 blog 카드에는 이 필드가 없다 — blog 는 없는 채로 둬서 호환을 함께 검사한다.
    ...(target === ProposalTarget.CANON
      ? {
          taxonomyEdits: [{ oldString: A8_SECTION, newString: NEW_A8_SECTION }],
          regression: REGRESSION,
        }
      : {}),
  },
  status: PREVIEW_STATUS.PENDING,
  previewText: '미리보기',
  expiresAt: new Date('2026-11-17'),
  createdAt: new Date('2026-11-16'),
  appliedAt: null,
  cancelledAt: null,
  slackChannelId: null,
  slackMessageTs: null,
  slackThreadTs: null,
  lastFailedAt: null,
  lastFailureReason: null,
  applyProgress: null,
});

describe('HumanizeRulePrApplier', () => {
  const getFileFromBranch = jest.fn();
  const pushBranchAndOpenPr = jest.fn();
  const check = jest.fn();
  const githubClient = stubOf<GithubClientPort>({
    getFileFromBranch,
    pushBranchAndOpenPr,
  });
  const runner = stubOf<CanonCheckRunner>({ check });
  const applier = new HumanizeRulePrApplier(githubClient, runner);

  beforeEach(() => {
    jest.clearAllMocks();
    getFileFromBranch.mockImplementation(async ({ path }) => ({
      fileUrl: path,
      content: contentOf(path),
    }));
    check.mockResolvedValue({
      reason: null,
      baseSha: 'base-sha',
      ruleIds: ['A-8'],
      regression: REGRESSION,
    });
    pushBranchAndOpenPr.mockResolvedValue({
      prUrl: 'https://github.com/x/pull/1',
      prNumber: 1,
    });
  });

  it('대상 파일에서 oldString 이 1회가 아니면 PR 을 열지 않고 STALE_PROPOSAL 메시지로 throw 한다', async () => {
    getFileFromBranch.mockResolvedValue({
      content: `${CANON_ROW}\n${CANON_ROW}`,
    });
    await expect(
      applier.apply(makePreview(ProposalTarget.CANON)),
    ).rejects.toThrow('STALE_PROPOSAL:');
    expect(pushBranchAndOpenPr).not.toHaveBeenCalled();
  });

  it('content 가 없으면 본문을 못 받았다는 메시지로 throw 한다', async () => {
    getFileFromBranch.mockResolvedValue({ fileUrl: 'x' });
    await expect(
      applier.apply(makePreview(ProposalTarget.CANON)),
    ).rejects.toThrow('본문을 받지 못했습니다');
    expect(pushBranchAndOpenPr).not.toHaveBeenCalled();
  });

  it('canon 검사 SHA 의 본문과 main 본문이 다르면 PR 을 열지 않는다', async () => {
    getFileFromBranch.mockImplementation(async ({ branch }) => {
      const content =
        branch === 'base-sha' ? CANON_ROW : `${CANON_ROW}\n추가 규칙`;
      return { fileUrl: CANON_RULES_FILE, content };
    });
    await expect(
      applier.apply(makePreview(ProposalTarget.CANON)),
    ).rejects.toThrow(
      `STALE_PROPOSAL: ${CANON_RULES_FILE} 가 검사 이후 main 에서 바뀌었습니다`,
    );
    expect(getFileFromBranch).toHaveBeenCalledWith({
      repo: 'JSL107/humanize-korean',
      branch: 'base-sha',
      path: CANON_RULES_FILE,
    });
    expect(pushBranchAndOpenPr).not.toHaveBeenCalled();
  });

  it('canon 검사 SHA 와 main 본문이 같으면 그 본문으로 PR 을 연다', async () => {
    check.mockResolvedValue({
      reason: null,
      baseSha: 'checked-sha',
      ruleIds: ['A-8'],
      regression: null,
    });
    await applier.apply(makePreview(ProposalTarget.CANON));
    expect(getFileFromBranch).toHaveBeenCalledWith({
      repo: 'JSL107/humanize-korean',
      branch: 'checked-sha',
      path: CANON_RULES_FILE,
    });
    expect(getFileFromBranch).toHaveBeenCalledWith({
      repo: 'JSL107/humanize-korean',
      branch: 'main',
      path: CANON_RULES_FILE,
    });
    expect(pushBranchAndOpenPr).toHaveBeenCalledTimes(1);
  });

  it('canon 검사 SHA 본문이 없으면 PR 을 열지 않는다', async () => {
    getFileFromBranch.mockImplementation(async ({ branch }) => ({
      fileUrl: CANON_RULES_FILE,
      content: branch === 'base-sha' ? undefined : CANON_ROW,
    }));
    await expect(
      applier.apply(makePreview(ProposalTarget.CANON)),
    ).rejects.toThrow('본문을 받지 못했습니다');
    expect(pushBranchAndOpenPr).not.toHaveBeenCalled();
  });

  it('canon 은 승인 시 CanonCheckRunner 를 다시 돌리고 실패하면 throw 한다', async () => {
    check.mockResolvedValue({
      reason: 'SELFCHECK_FAILED',
      baseSha: 'base-sha',
    });
    await expect(
      applier.apply(makePreview(ProposalTarget.CANON)),
    ).rejects.toThrow('정본 검사 실패: SELFCHECK_FAILED');
    expect(check).toHaveBeenCalledTimes(1);
    expect(getFileFromBranch).not.toHaveBeenCalled();
    expect(pushBranchAndOpenPr).not.toHaveBeenCalled();
  });

  it('canon 검사는 GitHub 파일 조회보다 먼저 끝난다', async () => {
    await applier.apply(makePreview(ProposalTarget.CANON));
    const checkOrder = check.mock.invocationCallOrder[0];
    const fileOrder = getFileFromBranch.mock.invocationCallOrder[0];
    const pushOrder = pushBranchAndOpenPr.mock.invocationCallOrder[0];
    expect(checkOrder).toBeLessThan(fileOrder);
    expect(fileOrder).toBeLessThan(pushOrder);
  });

  it('canon 재검사 자체가 실패하면 PR 을 열지 않는다', async () => {
    check.mockRejectedValue(new Error('fetch failed'));
    await expect(
      applier.apply(makePreview(ProposalTarget.CANON)),
    ).rejects.toThrow('fetch failed');
    expect(getFileFromBranch).not.toHaveBeenCalled();
    expect(pushBranchAndOpenPr).not.toHaveBeenCalled();
  });

  it('blog 는 프롬프트 파일과 humanize-rule-links.ts 두 파일을 한 커밋으로 연다', async () => {
    await applier.apply(makePreview(ProposalTarget.BLOG));
    expect(getFileFromBranch).toHaveBeenCalledWith({
      repo: 'JSL107/personal_agents',
      branch: 'main',
      path: RULE_LINKS_FILE,
    });
    expect(pushBranchAndOpenPr).toHaveBeenCalledWith(
      expect.objectContaining({
        files: [
          { path: BLOG_PROMPT_FILE, content: '새 문구' },
          { path: RULE_LINKS_FILE, content: '새 문구' },
        ],
      }),
    );
  });

  it('공개 blog PR 본문에는 증거 ID 만 싣고 비공개 발췌는 빼며 canon 본문은 발췌를 싣는다', async () => {
    const blogPreview = makePreview(ProposalTarget.BLOG);
    const blogPayload = blogPreview.payload as Record<string, unknown>;
    blogPayload.evidenceExcerpts = [
      '비공개 근거 첫째: 실제 근거 발췌',
      '비공개 근거 둘째: 원문은 외부 공개 금지',
    ];
    await applier.apply(blogPreview);
    const blogBody = pushBranchAndOpenPr.mock.calls[0][0].prBody;
    expect(blogBody).toContain('canon:abc');
    expect(blogBody).toContain('공개 저장소');
    for (const excerpt of blogPayload.evidenceExcerpts as string[]) {
      expect(blogBody).not.toContain(excerpt);
    }

    const canonPreview = makePreview(ProposalTarget.CANON);
    const canonPayload = canonPreview.payload as Record<string, unknown>;
    canonPayload.evidenceExcerpts = blogPayload.evidenceExcerpts;
    await applier.apply(canonPreview);
    const canonBody = pushBranchAndOpenPr.mock.calls[1][0].prBody;
    for (const excerpt of canonPayload.evidenceExcerpts as string[]) {
      expect(canonBody).toContain(excerpt);
    }
  });

  it('blog 문구에 위험 문자가 있으면 GitHub 호출 전에 거절한다', async () => {
    for (const field of ['oldString', 'newString']) {
      const preview = makePreview(ProposalTarget.BLOG);
      const payload = preview.payload as Record<string, unknown>;
      payload[field] = '${value}';
      await expect(applier.apply(preview)).rejects.toThrow(
        'UNSAFE_BLOG_LITERAL',
      );
      expect(getFileFromBranch).not.toHaveBeenCalled();
      expect(pushBranchAndOpenPr).not.toHaveBeenCalled();
    }
  });

  it('blog 연결표 문구가 달라졌으면 PR 을 열지 않는다', async () => {
    getFileFromBranch.mockImplementation(async ({ path }) => {
      const content = path === RULE_LINKS_FILE ? '다른 문구' : BLOG_TEXT;
      return { fileUrl: path, content };
    });
    await expect(
      applier.apply(makePreview(ProposalTarget.BLOG)),
    ).rejects.toThrow(`STALE_PROPOSAL: ${RULE_LINKS_FILE}`);
    expect(pushBranchAndOpenPr).not.toHaveBeenCalled();
  });

  it('성공 시 artifacts 에 github_pr 을 반환하고 assignees 에 JSL107 을 넣는다', async () => {
    const result = await applier.apply(makePreview(ProposalTarget.CANON));
    expect(result.artifacts).toEqual([
      { type: 'github_pr', repo: 'JSL107/humanize-korean', prNumber: 1 },
    ]);
    expect(pushBranchAndOpenPr).toHaveBeenCalledWith(
      expect.objectContaining({ assignees: ['JSL107'] }),
    );
  });

  it('긴 PR 본문에서도 4000자 상한과 사람 검토 문구를 지킨다', async () => {
    const preview = makePreview(ProposalTarget.CANON);
    const payload = preview.payload as Record<string, unknown>;
    payload.rationale = '근거'.repeat(3_000);
    await applier.apply(preview);
    const call = pushBranchAndOpenPr.mock.calls[0][0];
    expect(call.prBody.length).toBeLessThanOrEqual(4_000);
    expect(call.prBody).toContain('머지 전 사람 검토 필수');
  });

  // 예문은 승인 카드 표시 전용이다. 모델이 지은 문장이 PR·커밋에 섞이면 안 된다.
  it('payload 의 예문은 PR 본문·커밋 메시지·파일 어디에도 싣지 않는다', async () => {
    const preview = makePreview(ProposalTarget.CANON);
    const payload = preview.payload as Record<string, unknown>;
    payload.exampleBefore = '예문전문장표식';
    payload.exampleAfter = '예문후문장표식';
    await applier.apply(preview);
    const serialized = JSON.stringify(pushBranchAndOpenPr.mock.calls[0][0]);
    expect(serialized).not.toContain('예문전문장표식');
    expect(serialized).not.toContain('예문후문장표식');
  });

  it('newString 의 달러 표기를 치환 연산으로 해석하지 않는다', async () => {
    const preview = makePreview(ProposalTarget.CANON);
    const payload = preview.payload as Record<string, unknown>;
    payload.newString = '$&';
    await applier.apply(preview);
    const call = pushBranchAndOpenPr.mock.calls[0][0];
    expect(call.files[0].content).toBe('$&');
  });

  it('resumable 은 정의하지 않는다', () => {
    expect('resumable' in applier).toBe(false);
  });

  it('payload 형식이 틀리면 throw 한다', async () => {
    const preview = makePreview(ProposalTarget.CANON);
    preview.payload = { target: 'bad' };
    await expect(applier.apply(preview)).rejects.toThrow('payload');
    expect(pushBranchAndOpenPr).not.toHaveBeenCalled();
  });
  describe('strict 정본', () => {
    it('pushes quick-rules, taxonomy and detection case files', async () => {
      await applier.apply(makePreview(ProposalTarget.CANON));
      const call = pushBranchAndOpenPr.mock.calls[0][0];
      const paths = call.files.map((file: { path: string }) => file.path);
      expect(paths).toEqual([
        CANON_RULES_FILE,
        TAXONOMY_RULES_FILE,
        'tests/detection/a8-double-passive/input.txt',
        'tests/detection/a8-double-passive/expect.json',
      ]);
      const taxonomy = call.files[1].content;
      expect(taxonomy).toContain(NEW_A8_SECTION);
      expect(taxonomy).toContain('# AI 한글 티 분류 체계 v2.7');
      expect(taxonomy).toContain('): 중복 피동 감소 — A-8. 이대리 규칙 제안.');
    });

    it('uses regression from recheck, not payload', async () => {
      check.mockResolvedValue({
        reason: null,
        baseSha: 'base-sha',
        ruleIds: ['A-8'],
        regression: null,
      });
      await applier.apply(makePreview(ProposalTarget.CANON));
      const call = pushBranchAndOpenPr.mock.calls[0][0];
      expect(call.files).toHaveLength(2);
      expect(call.prBody).toContain('회귀 사례: 없음');
    });

    it('drops regression whose case already exists on main', async () => {
      getFileFromBranch.mockImplementation(async ({ path }) => ({
        fileUrl: path,
        content: path.startsWith('tests/detection/')
          ? '사람이 넣은 사례'
          : contentOf(path),
      }));
      await applier.apply(makePreview(ProposalTarget.CANON));
      const call = pushBranchAndOpenPr.mock.calls[0][0];
      expect(call.files).toHaveLength(2);
      expect(call.prBody).toContain('회귀 사례: 없음');
    });

    it('fails when case existence lookup errors for other reasons', async () => {
      getFileFromBranch.mockImplementation(async ({ path }) => {
        if (path.startsWith('tests/detection/')) {
          throw new GithubException({
            message: 'bad gateway',
            code: GithubErrorCode.REQUEST_FAILED,
          });
        }
        return { fileUrl: path, content: contentOf(path) };
      });
      await expect(
        applier.apply(makePreview(ProposalTarget.CANON)),
      ).rejects.toThrow('bad gateway');
      expect(pushBranchAndOpenPr).not.toHaveBeenCalled();
    });

    it('rewrites draft version when canon version moved after draft', async () => {
      const moved = TAXONOMY.replace('v2.6 (Korean', 'v2.7 (Korean');
      getFileFromBranch.mockImplementation(async ({ path }) => ({
        fileUrl: path,
        content: path === TAXONOMY_RULES_FILE ? moved : contentOf(path),
      }));
      const preview = makePreview(ProposalTarget.CANON);
      const payload = preview.payload as Record<string, unknown>;
      payload.taxonomyVersion = 'v2.7';
      payload.taxonomyEdits = [
        { oldString: A8_SECTION, newString: `${NEW_A8_SECTION} (v2.7, 기준)` },
      ];
      await applier.apply(preview);
      const call = pushBranchAndOpenPr.mock.calls[0][0];
      const taxonomy = call.files[1].content;
      expect(taxonomy).toContain(`${NEW_A8_SECTION} (v2.8, 기준)`);
      expect(taxonomy).not.toContain('(v2.7, 기준)');
      expect(taxonomy).toContain('# AI 한글 티 분류 체계 v2.8');
      expect(call.prBody).toContain('(v2.8, 기준)');
      expect(check).toHaveBeenCalledWith(
        expect.objectContaining({ taxonomyVersion: 'v2.7' }),
      );
    });

    it('rejects legacy canon payload with rerun message', async () => {
      for (const edits of [undefined, []]) {
        const preview = makePreview(ProposalTarget.CANON);
        const payload = preview.payload as Record<string, unknown>;
        payload.taxonomyEdits = edits;
        await expect(applier.apply(preview)).rejects.toThrow(
          '옛 형식 정본 제안입니다',
        );
      }
      expect(check).not.toHaveBeenCalled();
      expect(pushBranchAndOpenPr).not.toHaveBeenCalled();
    });

    it('applies legacy blog payload without new fields', async () => {
      const preview = makePreview(ProposalTarget.BLOG);
      expect('taxonomyEdits' in (preview.payload as object)).toBe(false);
      await applier.apply(preview);
      expect(pushBranchAndOpenPr).toHaveBeenCalledTimes(1);
    });

    it('throws STALE_PROPOSAL when taxonomy changed after check', async () => {
      getFileFromBranch.mockImplementation(async ({ path, branch }) => {
        const moved =
          path === TAXONOMY_RULES_FILE && branch === 'main'
            ? `${TAXONOMY}\n추가`
            : contentOf(path);
        return { fileUrl: path, content: moved };
      });
      await expect(
        applier.apply(makePreview(ProposalTarget.CANON)),
      ).rejects.toThrow(
        `STALE_PROPOSAL: ${TAXONOMY_RULES_FILE} 가 검사 이후 main 에서 바뀌었습니다`,
      );
      expect(pushBranchAndOpenPr).not.toHaveBeenCalled();
    });

    it('commit subject uses docs(taxonomy)', async () => {
      await applier.apply(makePreview(ProposalTarget.CANON));
      const call = pushBranchAndOpenPr.mock.calls[0][0];
      expect(call.commitMessage.startsWith('docs(taxonomy): ')).toBe(true);
    });

    it('pr body lists strict ids and regression draft note', async () => {
      await applier.apply(makePreview(ProposalTarget.CANON));
      const body = pushBranchAndOpenPr.mock.calls[0][0].prBody;
      expect(body).toContain('strict 정본 함께 수정: A-8');
      expect(body).toContain(NEW_A8_SECTION);
      expect(body).toContain(
        '회귀 사례: tests/detection/a8-double-passive (초안 — strict 탐지기 결과를 check_detection.py 로 대조한 뒤 머지)',
      );
      expect(body).toContain('rewriting-playbook.md');
    });
  });
});
