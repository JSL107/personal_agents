import { createHash } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';
import { Octokit } from '@octokit/rest';

import { appendIntegrationHint } from '../../common/domain/integration-failure-hint';
import { DomainStatus } from '../../common/exception/domain-status.enum';
import { pickLatestDateTime } from '../../common/util/date.util';
import { isSecretFilePath } from '../../common/util/secret-file.util';
import {
  AUTHOR_PR_SIGNAL_MAX,
  AuthorPullRequestSignals,
  PullRequestGroupEvidence,
} from '../domain/author-pr-signals.type';
import { GithubException } from '../domain/github.exception';
import {
  AssignedTasks,
  ChangedFileList,
  ChangedFileStat,
  ChangedFileStatus,
  CreateReviewCommentInput,
  CreateReviewCommentResult,
  GithubIssue,
  GithubPullRequest,
  GithubPullRequestSummary,
  PullRequestCommitState,
  PullRequestDetail,
  PullRequestDiff,
  TarballDownload,
  TarballDownloadKind,
} from '../domain/github.type';
import { GithubErrorCode } from '../domain/github-error-code.enum';
import {
  AddIssueLabelsInput,
  CommitFileToBranchInput,
  CommitFileToBranchResult,
  CompareCommitsOptions,
  CreatedIssue,
  CreateIssueInput,
  DownloadTarballInput,
  GetFileFromBranchInput,
  GetFileFromBranchResult,
  GetPullRequestDiffOptions,
  GithubClientPort,
  GithubItemLifecycle,
  IssueCommentSummary,
  ListAssignedTasksOptions,
  ListAuthorMergedPullRequestsOptions,
  ListIssueCommentsInput,
  ListOpenPullRequestRefsOptions,
  ListReviewThreadsResult,
  ListTreeInput,
  OCTOKIT_INSTANCE,
  OpenPullRequestRef,
  PullRequestRef,
  PushBranchAndOpenPrInput,
  PushBranchAndOpenPrResult,
  RepoLabel,
  RepoTree,
  ReviewThread,
  SearchCodeInput,
  UpdateIssueCommentInput,
} from '../domain/port/github-client.port';
import {
  MergeableState,
  PullRequestEngagementSignals,
} from '../domain/pr-engagement.type';
import { ReviewWait, ReviewWaitInput } from '../domain/review-wait';

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
// 잘린 미탐 12건 재생(각 3회, 테스트 뒤로 재배열)에서 50K 16.7·16.7·0% → 120K 16.7·25·16.7%,
// 200K 는 120K 와 같은 재현율에 더 느렸다. 120K 는 응답 최대 221초(codex 시간 초과 300초),
// 잘리는 카드 7장의 오탐 재현은 기준선과 같은 0/9. diff 1KB ≈ 233 토큰(2026-10-06 실측).
const DEFAULT_DIFF_MAX_BYTES = 120_000;
const ENGAGEMENT_ENRICH_MAX = 15;
const WAITING_LOOKBACK_HOURS = 48;
const MERGEABLE_STATES: ReadonlySet<string> = new Set([
  'clean',
  'dirty',
  'blocked',
  'behind',
  'unstable',
  'draft',
]);
// PR 한 건에서 changedFiles 로 노출할 최대 파일 수.
// 이 이상은 잘리고 PullRequestDetail.changedFilesTruncated=true 로 호출자에게 알린다.
const CHANGED_FILES_MAX = 500;
const CHANGED_FILES_PAGE_SIZE = 100;
// GitHub 코드 검색 API 는 인증 사용자 기준 분당 10회로 다른 API 와 따로 제한된다.
const CODE_SEARCH_PER_MINUTE = 10;
const CODE_SEARCH_WINDOW_MS = 60_000;
const LIST_REVIEW_THREADS_QUERY = `
  query($owner:String!, $name:String!, $number:Int!) {
    repository(owner:$owner, name:$name) {
      pullRequest(number:$number) {
        author { login }
        state
        merged
        reviewThreads(first:50) {
          nodes {
            id
            isResolved
            path
            comments(first:20) {
              nodes {
                databaseId
                body
                createdAt
                author { login }
                reactions(first:20) {
                  nodes { content createdAt user { login } }
                  pageInfo { hasNextPage }
                }
              }
              pageInfo { hasNextPage }
            }
          }
          pageInfo { hasNextPage }
        }
      }
    }
  }
`;
const RESOLVE_REVIEW_THREAD_MUTATION = `
  mutation($threadId:ID!) {
    resolveReviewThread(input:{threadId:$threadId}) { thread { id } }
  }
`;

// 「내 활동」 중 리뷰·push 를 뺀 나머지. cross-reference·라벨·멘션은 남의 맥락이라 아예 받지 않는다.
const AUTHOR_TIMELINE_QUERY = `
  query($owner:String!, $name:String!, $number:Int!) {
    repository(owner:$owner, name:$name) {
      pullRequest(number:$number) {
        timelineItems(last:100, itemTypes:[ISSUE_COMMENT, READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT]) {
          nodes {
            ... on IssueComment { createdAt author { login } }
            ... on ReadyForReviewEvent { createdAt actor { login } }
            ... on ConvertToDraftEvent { createdAt actor { login } }
          }
          pageInfo { hasPreviousPage }
        }
      }
    }
  }
`;
const ACTIVITY_PAGE_SIZE = 100;
const PUSH_ACTIVITY_TYPES = new Set(['push', 'force_push']);

interface GraphqlPageInfo {
  hasNextPage: boolean;
}

// AUTHOR_TIMELINE_QUERY 의 timelineItems 노드. 코멘트는 author, draft 전환은 actor 로 행위자가 온다.
interface AuthorTimelineGraphqlNode {
  createdAt?: string;
  author?: { login: string } | null;
  actor?: { login: string } | null;
}

interface AuthorTimelineGraphqlResponse {
  repository: {
    pullRequest: {
      timelineItems: {
        nodes: AuthorTimelineGraphqlNode[];
        pageInfo: { hasPreviousPage: boolean };
      };
    };
  };
}

// GitHub REST `GET /repos/{owner}/{repo}/activity` 응답 항목 본뜸 — 판정에 쓰는 필드만.
interface RepositoryActivity {
  timestamp: string;
  activity_type: string;
}

// Octokit `pulls.get` 응답 본뜸 — 활동 시각 판정에 쓰는 필드만.
interface AuthoredPullRequest {
  created_at: string;
  user: { login: string } | null;
  head: { ref: string; repo: { full_name: string } | null };
}

interface ReviewThreadGraphqlReaction {
  content: string;
  createdAt: string;
  user: { login: string } | null;
}

interface ReviewThreadGraphqlComment {
  databaseId: number;
  body: string;
  createdAt: string;
  author: { login: string } | null;
  reactions: {
    nodes: ReviewThreadGraphqlReaction[];
    pageInfo: GraphqlPageInfo;
  };
}

interface ReviewThreadGraphqlNode {
  id: string;
  isResolved: boolean;
  path: string | null;
  comments: {
    nodes: ReviewThreadGraphqlComment[];
    pageInfo: GraphqlPageInfo;
  };
}

interface ListReviewThreadsGraphqlResponse {
  repository: {
    pullRequest: {
      author: { login: string } | null;
      state: 'OPEN' | 'CLOSED';
      merged: boolean;
      reviewThreads: {
        nodes: ReviewThreadGraphqlNode[];
        pageInfo: GraphqlPageInfo;
      };
    };
  };
}

@Injectable()
export class OctokitGithubClient implements GithubClientPort {
  private readonly logger = new Logger(OctokitGithubClient.name);
  private cachedLogin: string | null = null;
  // 최근 1분 안의 코드 검색 호출 시각(오름차순). `searchCode` 의 분당 예산 판정용.
  private readonly codeSearchCalledAt: number[] = [];

  constructor(
    @Inject(OCTOKIT_INSTANCE) private readonly octokit: Octokit | null,
  ) {}

  async listMyAssignedTasks({
    limit = DEFAULT_LIMIT,
    updatedSinceIsoDate,
  }: ListAssignedTasksOptions = {}): Promise<AssignedTasks> {
    const perPage = Math.min(limit, MAX_LIMIT);

    const response = await this.invokeSearch(perPage, updatedSinceIsoDate);

    const issues: GithubIssue[] = [];
    const pullRequests: GithubPullRequest[] = [];
    for (const item of response.data.items) {
      if (item.pull_request) {
        pullRequests.push(this.toPullRequest(item));
      } else {
        issues.push(this.toIssue(item));
      }
    }

    // PR 별 review 상태 (APPROVED) 채움. assigned PR 수가 보통 ≤30 이라 N+1 부담은 작다.
    // 실패 시 isApproved=false 로 fallback — 리뷰 조회 실패가 plan 흐름을 막지 않도록 graceful.
    await Promise.all(
      pullRequests.map(async (pr) => {
        pr.isApproved = await this.fetchIsApprovedSafely(pr);
      }),
    );

    return { issues, pullRequests };
  }

  private async fetchIsApprovedSafely(pr: GithubPullRequest): Promise<boolean> {
    const octokit = this.requireOctokit();
    try {
      const [owner, repoName] = parseRepo(pr.repo);
      const reviews = await octokit.paginate(octokit.rest.pulls.listReviews, {
        owner,
        repo: repoName,
        pull_number: pr.number,
        per_page: 100,
      });
      return computeIsApprovedFromReviews(reviews);
    } catch (error: unknown) {
      // graceful — 권한 부족(scope 미충족)/rate limit/네트워크 실패 모두 isApproved=false 로 떨어진다.
      // 단, 가시성 확보를 위해 PR 정보와 함께 logger.warn 으로 기록 — silent drop 회피
      // (codex P1: 어떤 PR 의 승인 판정이 unknown 으로 떨어졌는지 추적 가능해야 함).
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `PR ${pr.repo}#${pr.number} listReviews 실패 — isApproved=false 로 fallback: ${message}`,
      );
      return false;
    }
  }

  async getPullRequest({
    repo,
    number,
  }: PullRequestRef): Promise<PullRequestDetail> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);

    try {
      const prResponse = await octokit.rest.pulls.get({
        owner,
        repo: repoName,
        pull_number: number,
      });

      const totalCount = prResponse.data.changed_files;
      const { changedFiles, changedLinesByFile, changedFileStatsByFile } =
        await this.fetchChangedFiles({
          owner,
          repoName,
          pullNumber: number,
        });

      return {
        number,
        title: prResponse.data.title,
        body: prResponse.data.body ?? '',
        repo,
        url: prResponse.data.html_url,
        baseRef: prResponse.data.base.ref,
        baseSha: prResponse.data.base.sha,
        headRef: prResponse.data.head.ref,
        authorLogin: prResponse.data.user?.login ?? 'unknown',
        mergedAt: prResponse.data.merged_at,
        changedFiles,
        changedFilesTotalCount: totalCount,
        changedLinesByFile,
        changedFileStatsByFile,
        changedFilesTruncated:
          totalCount > changedFiles.length || totalCount > CHANGED_FILES_MAX,
        additions: prResponse.data.additions,
        deletions: prResponse.data.deletions,
        headSha: prResponse.data.head.sha,
        isDraft: prResponse.data.draft === true,
      };
    } catch (error: unknown) {
      throw this.wrapRequestFailed(error, `PR #${number} 조회 실패`);
    }
  }

  // 회수 전용 경량 조회 — `getPullRequest` 와 달리 변경 파일 목록을 가져오지 않는다.
  // 지적한 항목이 머지됐는지 / 머지 없이 닫혔는지만 판별하면 되므로 `pulls.get` 한 번이면 끝난다.
  async getItemLifecycle({
    repo,
    number,
  }: PullRequestRef): Promise<GithubItemLifecycle> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);
    try {
      const response = await octokit.rest.issues.get({
        owner,
        repo: repoName,
        issue_number: number,
      });
      const pullRequest = response.data.pull_request;
      return {
        state: response.data.state === 'closed' ? 'closed' : 'open',
        closedAt: response.data.closed_at ?? null,
        stateReason: response.data.state_reason ?? null,
        mergedAt: pullRequest?.merged_at ?? null,
        isPullRequest: pullRequest !== undefined,
      };
    } catch (error: unknown) {
      throw this.wrapRequestFailed(error, `#${number} 상태 조회 실패`);
    }
  }

  // octokit.paginate 로 모든 페이지를 합치되 CHANGED_FILES_MAX 에서 끊는다.
  // 메모리 폭주 방지 + GitHub rate limit 보호 + Code Reviewer 프롬프트 길이 통제.
  private async fetchChangedFiles({
    owner,
    repoName,
    pullNumber,
  }: {
    owner: string;
    repoName: string;
    pullNumber: number;
  }): Promise<ChangedFileList> {
    const octokit = this.requireOctokit();
    const changedFiles: string[] = [];
    const changedLinesByFile: Record<string, number> = {};
    const changedFileStatsByFile: Record<string, ChangedFileStat> = {};
    const iterator = octokit.paginate.iterator(octokit.rest.pulls.listFiles, {
      owner,
      repo: repoName,
      pull_number: pullNumber,
      per_page: CHANGED_FILES_PAGE_SIZE,
    });
    for await (const page of iterator) {
      for (const file of page.data) {
        changedFiles.push(file.filename);
        changedLinesByFile[file.filename] = file.additions + file.deletions;
        changedFileStatsByFile[file.filename] = {
          status: toChangedFileStatus(file.status),
          deletions: file.deletions,
        };
        if (changedFiles.length >= CHANGED_FILES_MAX) {
          return { changedFiles, changedLinesByFile, changedFileStatsByFile };
        }
      }
    }
    return { changedFiles, changedLinesByFile, changedFileStatsByFile };
  }

  async getPullRequestDiff({
    repo,
    number,
    maxBytes = DEFAULT_DIFF_MAX_BYTES,
  }: GetPullRequestDiffOptions): Promise<PullRequestDiff> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);

    try {
      // mediaType: { format: 'diff' } 로 응답을 unified diff 텍스트로 직접 받는다.
      // octokit 타입은 JSON 으로 추론하지만 런타임은 string 이므로 cast 필요.
      const response = await octokit.rest.pulls.get({
        owner,
        repo: repoName,
        pull_number: number,
        mediaType: { format: 'diff' },
      });
      const { diff, omittedPaths, secretPaths, omittedDiff } = omitNoiseFiles(
        response.data as unknown as string,
      );
      return {
        ...truncateDiff(diff, maxBytes, { testFilesLast: true }),
        omittedPaths,
        secretPaths,
        omittedDiff,
      };
    } catch (error: unknown) {
      throw this.wrapRequestFailed(error, `PR #${number} diff 조회 실패`);
    }
  }

  async compareCommits({
    repo,
    baseSha,
    headSha,
    maxBytes = DEFAULT_DIFF_MAX_BYTES,
    testFilesLast = false,
  }: CompareCommitsOptions): Promise<PullRequestDiff> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);

    try {
      const response = await octokit.rest.repos.compareCommits({
        owner,
        repo: repoName,
        base: baseSha,
        head: headSha,
        mediaType: { format: 'diff' },
      });
      return truncateDiff(
        omitSecretFiles(response.data as unknown as string),
        maxBytes,
        { testFilesLast },
      );
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `커밋 비교 실패 (${baseSha.slice(0, 7)}..${headSha.slice(0, 7)})`,
      );
    }
  }

  // 토큰이 없으면 던지고, 있으면 그 인스턴스를 돌려준다. 돌려받은 값은 타입이 Octokit 이라
  // `this.octokit!` 단언이 필요 없고, 받아야만 쓸 수 있으니 확인을 빼먹을 수도 없다.
  private requireOctokit(): Octokit {
    if (!this.octokit) {
      throw new GithubException({
        code: GithubErrorCode.TOKEN_NOT_CONFIGURED,
        message:
          'GITHUB_TOKEN 이 .env 에 설정되지 않아 GitHub API 를 호출할 수 없습니다.',
        status: DomainStatus.PRECONDITION_FAILED,
      });
    }
    return this.octokit;
  }

  // 모든 Octokit 호출 실패가 이 한 지점을 지난다 — GitHub 이 준 status 를 여기서 한 번
  // 한국어 행동으로 옮기면 Slack 카드·로그·원장이 같은 안내를 함께 받는다.
  private wrapRequestFailed(error: unknown, prefix: string): GithubException {
    const reason = error instanceof Error ? error.message : String(error);
    return new GithubException({
      code: GithubErrorCode.REQUEST_FAILED,
      message: appendIntegrationHint(`${prefix}: ${reason}`, error),
      cause: error,
    });
  }

  // PM-2: Issue/PR 에 코멘트 append. PreviewAction 의 status 전이가 멱등성 보장 (같은 preview 두 번 apply 불가).
  async addIssueComment({
    repo,
    number,
    body,
  }: {
    repo: string;
    number: number;
    body: string;
  }): Promise<void> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);
    try {
      await octokit.rest.issues.createComment({
        owner,
        repo: repoName,
        issue_number: number,
        body,
      });
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `GitHub ${repo}#${number} 코멘트 추가 실패`,
      );
    }
  }

  async getPullRequestHeadSha({
    repo,
    number,
  }: PullRequestRef): Promise<string> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);
    try {
      const response = await octokit.rest.pulls.get({
        owner,
        repo: repoName,
        pull_number: number,
      });
      return response.data.head.sha;
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `GitHub ${repo}#${number} head 조회 실패`,
      );
    }
  }

  async getPullRequestCommitState({
    repo,
    number,
  }: PullRequestRef): Promise<PullRequestCommitState> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);
    try {
      const response = await octokit.rest.pulls.get({
        owner,
        repo: repoName,
        pull_number: number,
      });
      return {
        headSha: response.data.head.sha,
        baseSha: response.data.base.sha,
        mergedAt: response.data.merged_at,
      };
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `GitHub ${repo}#${number} 커밋 상태 조회 실패`,
      );
    }
  }

  async listIssueComments({
    repo,
    number,
  }: ListIssueCommentsInput): Promise<IssueCommentSummary[]> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);
    try {
      const comments = await octokit.paginate(
        octokit.rest.issues.listComments,
        { owner, repo: repoName, issue_number: number, per_page: 100 },
      );
      return comments.map((comment) => ({
        id: comment.id,
        body: comment.body ?? '',
        authorLogin: comment.user?.login ?? '',
      }));
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `GitHub ${repo}#${number} 코멘트 조회 실패`,
      );
    }
  }

  async updateIssueComment({
    repo,
    commentId,
    body,
  }: UpdateIssueCommentInput): Promise<void> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);
    try {
      await octokit.rest.issues.updateComment({
        owner,
        repo: repoName,
        comment_id: commentId,
        body,
      });
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `GitHub ${repo} 코멘트 ${commentId} 수정 실패`,
      );
    }
  }

  async createIssue({
    repo,
    title,
    body,
    assignees,
  }: CreateIssueInput): Promise<CreatedIssue> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);
    try {
      const { data } = await octokit.rest.issues.create({
        owner,
        repo: repoName,
        title,
        body,
        ...(assignees && assignees.length > 0 ? { assignees } : {}),
      });
      return { number: data.number, url: data.html_url };
    } catch (error: unknown) {
      throw this.wrapRequestFailed(error, `GitHub ${repo} issue 생성 실패`);
    }
  }

  // PR 리뷰 루프 Phase 1 — 카드 1장 = 코멘트 1건. 낱개 호출로 부분 실패를 격리한다.
  async createReviewComment({
    repo,
    pullNumber,
    commitSha,
    filePath,
    line,
    body,
  }: CreateReviewCommentInput): Promise<CreateReviewCommentResult> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);

    try {
      // line 이 있으면 줄 단위(side=RIGHT: 변경 후 파일 기준), 없으면 파일 단위.
      const response = await octokit.rest.pulls.createReviewComment(
        line === null
          ? {
              owner,
              repo: repoName,
              pull_number: pullNumber,
              commit_id: commitSha,
              path: filePath,
              body,
              subject_type: 'file',
            }
          : {
              owner,
              repo: repoName,
              pull_number: pullNumber,
              commit_id: commitSha,
              path: filePath,
              body,
              line,
              side: 'RIGHT',
            },
      );
      return {
        commentId: String(response.data.id),
        nodeId: response.data.node_id,
      };
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `인라인 리뷰 코멘트 게시 실패 (${repo}#${pullNumber} ${filePath}:${line ?? 'file'})`,
      );
    }
  }

  async listReviewThreads({
    repo,
    number,
  }: PullRequestRef): Promise<ListReviewThreadsResult> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);

    try {
      const response = await octokit.graphql<ListReviewThreadsGraphqlResponse>(
        LIST_REVIEW_THREADS_QUERY,
        { owner, name: repoName, number },
      );
      const pullRequest = response.repository.pullRequest;
      if (pullRequest.reviewThreads.pageInfo.hasNextPage) {
        this.logger.warn(
          `PR ${repo}#${number} 리뷰 스레드가 50건을 초과해 일부만 수확합니다.`,
        );
      }
      const truncated =
        pullRequest.reviewThreads.pageInfo.hasNextPage ||
        pullRequest.reviewThreads.nodes.some(
          (thread) =>
            thread.comments.pageInfo.hasNextPage ||
            thread.comments.nodes.some(
              (comment) => comment.reactions.pageInfo.hasNextPage,
            ),
        );
      const threads = pullRequest.reviewThreads.nodes.map((thread) =>
        this.toReviewThread({ repo, number, thread }),
      );
      return {
        threads,
        pullRequestAuthorLogin: pullRequest.author?.login ?? null,
        pullRequestState: pullRequest.merged ? 'MERGED' : pullRequest.state,
        truncated,
      };
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `GitHub ${repo}#${number} 리뷰 스레드 조회 실패`,
      );
    }
  }

  async resolveReviewThread(threadId: string): Promise<void> {
    const octokit = this.requireOctokit();

    try {
      await octokit.graphql(RESOLVE_REVIEW_THREAD_MUTATION, {
        threadId,
      });
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `GitHub 리뷰 스레드 resolve 실패 (${threadId})`,
      );
    }
  }

  private toReviewThread({
    repo,
    number,
    thread,
  }: {
    repo: string;
    number: number;
    thread: ReviewThreadGraphqlNode;
  }): ReviewThread {
    if (thread.comments.pageInfo.hasNextPage) {
      this.logger.warn(
        `PR ${repo}#${number} 스레드 ${thread.id} 코멘트가 20건을 초과해 일부만 수확합니다.`,
      );
    }
    return {
      threadId: thread.id,
      isResolved: thread.isResolved,
      ...(thread.path ? { path: thread.path } : {}),
      comments: thread.comments.nodes.map((comment) => {
        if (comment.reactions.pageInfo.hasNextPage) {
          this.logger.warn(
            `PR ${repo}#${number} 코멘트 ${comment.databaseId} 리액션이 20건을 초과해 일부만 수확합니다.`,
          );
        }
        return {
          databaseId: comment.databaseId,
          authorLogin: comment.author?.login ?? null,
          body: comment.body,
          createdAt: comment.createdAt,
          reactions: comment.reactions.nodes.map((reaction) => ({
            content: reaction.content,
            userLogin: reaction.user?.login ?? null,
            createdAt: reaction.createdAt,
          })),
        };
      }),
    };
  }

  // issues.opened webhook 자동 라벨링 — repo 의 label vocab 회복 (paginated, 자동 합산).
  // 정책: 새 label 생성 X — LLM 이 본 vocab 안에서만 선택. 보통 ≤100, monorepo 라도 ≤500 수준.
  async listRepoLabels(repo: string): Promise<RepoLabel[]> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);
    try {
      const labels = await octokit.paginate(
        octokit.rest.issues.listLabelsForRepo,
        { owner, repo: repoName, per_page: 100 },
      );
      return labels.map((label) => ({
        name: label.name,
        description: label.description ?? null,
      }));
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `GitHub ${repo} label vocab 조회 실패`,
      );
    }
  }

  async isRepositoryPublic(repo: string): Promise<boolean> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);
    try {
      const { data } = await octokit.rest.repos.get({
        owner,
        repo: repoName,
      });
      // `visibility` 가 `public` 일 때만 공개로 본다. `internal`(Enterprise 조직 내부 공개)과
      // 필드가 없는 응답은 비공개로 떨어진다 — 공개 계약은 코드를 원문 그대로 내보내므로
      // 모르면 엄격한 쪽이다(PR #790 리뷰 지적).
      return data.private === false && data.visibility === 'public';
    } catch (error: unknown) {
      throw this.wrapRequestFailed(error, `GitHub ${repo} 공개 여부 조회 실패`);
    }
  }

  // issues.opened webhook 자동 라벨링 — 멱등 (이미 붙은 label 은 noop). labels 빈 배열은 caller 가 skip.
  async addLabelsToIssue({
    repo,
    issueNumber,
    labels,
  }: AddIssueLabelsInput): Promise<void> {
    const octokit = this.requireOctokit();
    if (labels.length === 0) {
      return;
    }
    const [owner, repoName] = parseRepo(repo);
    try {
      await octokit.rest.issues.addLabels({
        owner,
        repo: repoName,
        issue_number: issueNumber,
        labels,
      });
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `GitHub ${repo}#${issueNumber} addLabels 실패`,
      );
    }
  }

  // BE 자율 개발 Phase 2b-2 — Git Data API 로 1 commit (모든 변경 파일) + 새 branch ref + PR open.
  // 흐름:
  //   1) getRef(base) → base commit SHA
  //   2) getCommit(baseCommit SHA) → base tree SHA
  //   3) for each file: createBlob(content, encoding='utf-8') → blob SHA
  //   4) createTree(base_tree=base tree SHA, tree=[{path, mode='100644', type='blob', sha}]) → new tree SHA
  //   5) createCommit(message, tree=new tree SHA, parents=[baseCommit SHA]) → new commit SHA
  //   6) createRef(`refs/heads/<branchName>`, new commit SHA) → 새 branch
  //   7) pulls.create(head=branchName, base=baseBranch) → PR
  // 실패 시 즉시 throw — 부분 진행된 branch / blob 은 정리 안 함 (GitHub 가 가비지 collection).
  async pushBranchAndOpenPr({
    repo,
    baseBranch,
    branchName,
    commitMessage,
    files,
    prTitle,
    prBody,
    assignees,
  }: PushBranchAndOpenPrInput): Promise<PushBranchAndOpenPrResult> {
    const octokit = this.requireOctokit();
    if (files.length === 0) {
      throw new GithubException({
        code: GithubErrorCode.REQUEST_FAILED,
        message:
          'pushBranchAndOpenPr: files 가 비어 있어 commit 을 생성할 수 없습니다.',
        status: DomainStatus.BAD_REQUEST,
      });
    }
    const [owner, repoName] = parseRepo(repo);

    try {
      // 1) base branch HEAD commit SHA.
      const baseRef = await octokit.rest.git.getRef({
        owner,
        repo: repoName,
        ref: `heads/${baseBranch}`,
      });
      const baseCommitSha = baseRef.data.object.sha;

      // 2) base commit → tree SHA.
      const baseCommit = await octokit.rest.git.getCommit({
        owner,
        repo: repoName,
        commit_sha: baseCommitSha,
      });
      const baseTreeSha = baseCommit.data.tree.sha;

      // 3) 각 파일 → blob.
      const treeEntries = await Promise.all(
        files.map(async (file) => {
          const blob = await octokit.rest.git.createBlob({
            owner,
            repo: repoName,
            content: file.content,
            encoding: 'utf-8',
          });
          return {
            path: file.path,
            mode: '100644' as const,
            type: 'blob' as const,
            sha: blob.data.sha,
          };
        }),
      );

      // 4) tree.
      const newTree = await octokit.rest.git.createTree({
        owner,
        repo: repoName,
        base_tree: baseTreeSha,
        tree: treeEntries,
      });

      // 5) commit.
      const newCommit = await octokit.rest.git.createCommit({
        owner,
        repo: repoName,
        message: commitMessage,
        tree: newTree.data.sha,
        parents: [baseCommitSha],
      });

      // 6) new branch ref. force=false — 동일 이름 branch 이미 존재 시 422 throw.
      const branchRef = `refs/heads/${branchName}`;
      await octokit.rest.git.createRef({
        owner,
        repo: repoName,
        ref: branchRef,
        sha: newCommit.data.sha,
      });

      // 7) PR open.
      const pr = await octokit.rest.pulls.create({
        owner,
        repo: repoName,
        title: prTitle,
        body: prBody,
        head: branchName,
        base: baseBranch,
      });

      if (assignees && assignees.length > 0) {
        try {
          await octokit.rest.issues.addAssignees({
            owner,
            repo: repoName,
            issue_number: pr.data.number,
            assignees,
          });
        } catch (error: unknown) {
          const message =
            error instanceof Error ? error.message : String(error);
          this.logger.warn(
            `PR #${pr.data.number} assignee 지정 실패: ${message}`,
          );
        }
      }

      return {
        prUrl: pr.data.html_url,
        prNumber: pr.data.number,
        branchRef,
        commitSha: newCommit.data.sha,
      };
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `GitHub ${repo} branch+commit+PR 실패 (base=${baseBranch} head=${branchName} files=${files.length})`,
      );
    }
  }

  // 승인된 블로그 글을 main 에 파일 1개로 커밋한다. sha 를 전달하지 않아 기존 path 의
  // update 를 원천 차단하며, GitHub 의 422를 사용자에게 재발행 안내로 변환한다.
  async commitFileToBranch({
    repo,
    branch,
    path,
    content,
    commitMessage,
  }: CommitFileToBranchInput): Promise<CommitFileToBranchResult> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);
    try {
      const response = await octokit.rest.repos.createOrUpdateFileContents({
        owner,
        repo: repoName,
        branch,
        path,
        message: commitMessage,
        content: Buffer.from(content, 'utf-8').toString('base64'),
      });
      const commitSha = response.data.commit.sha;
      if (!commitSha) {
        throw new Error('GitHub commit SHA 가 응답에 없습니다.');
      }
      return {
        commitSha,
        fileUrl: response.data.content?.html_url ?? '',
      };
    } catch (error: unknown) {
      if (isExistingFileWithoutShaConflict(error)) {
        throw new GithubException({
          code: GithubErrorCode.REQUEST_FAILED,
          message: `GitHub ${repo} 에 이미 발행된 경로입니다: ${path}`,
          status: DomainStatus.CONFLICT,
          cause: error,
        });
      }
      throw this.wrapRequestFailed(
        error,
        `GitHub ${repo} 파일 커밋 실패 (${branch}:${path})`,
      );
    }
  }

  // ResultVerifier 용 최소 재조회. 파일 내용은 소비하지 않고, 지정 branch/path 의 존재만
  // GitHub API 로 확인한다.
  async getFileFromBranch({
    repo,
    branch,
    path,
  }: GetFileFromBranchInput): Promise<GetFileFromBranchResult> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);
    try {
      const response = await octokit.rest.repos.getContent({
        owner,
        repo: repoName,
        path,
        ref: branch,
      });
      const data = response.data as {
        html_url?: string;
        content?: string;
        encoding?: string;
      };
      return {
        fileUrl: data.html_url ?? '',
        // 1MB 를 넘는 파일은 GitHub 이 본문을 비우고 encoding 을 'none' 으로 준다. 그때
        // base64 로 디코드하면 빈 문자열이 「내용이 없는 파일」로 읽히므로 아예 넘기지 않는다.
        content:
          data.encoding === 'base64' && typeof data.content === 'string'
            ? Buffer.from(data.content, 'base64').toString('utf8')
            : undefined,
      };
    } catch (error: unknown) {
      const wrapped = this.wrapRequestFailed(
        error,
        `GitHub ${repo} 파일 재조회 실패 (${branch}:${path})`,
      );
      // 없는 파일은 호출부가 "없음" 과 일시 실패를 가를 수 있게 NOT_FOUND 로 남긴다.
      if (hasHttpStatus(error, 404)) {
        throw new GithubException({
          code: wrapped.githubErrorCode,
          message: wrapped.message,
          status: DomainStatus.NOT_FOUND,
          cause: error,
        });
      }
      throw wrapped;
    }
  }

  async listTree({ repo, ref }: ListTreeInput): Promise<RepoTree> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);
    try {
      const response = await octokit.rest.git.getTree({
        owner,
        repo: repoName,
        tree_sha: ref,
        // 문자열 타입이다 — 값과 무관하게 이 키가 있으면 재귀로 받는다.
        recursive: 'true',
      });
      return {
        entries: response.data.tree.flatMap((entry) =>
          entry.type === 'blob' && typeof entry.path === 'string'
            ? [{ path: entry.path, size: entry.size ?? 0 }]
            : [],
        ),
        truncated: response.data.truncated,
      };
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `GitHub ${repo} 트리 조회 실패 (${ref})`,
      );
    }
  }

  async downloadTarball({
    repo,
    ref,
    maxBytes,
  }: DownloadTarballInput): Promise<TarballDownload> {
    const octokit = this.requireOctokit();
    const [owner, repoName] = parseRepo(repo);
    try {
      // ponytail: 크기는 받은 뒤에 잰다 — 상한 밖 레포도 메모리에 한 번 다 올라온다. 운영 스윕에는 압축 크기를
      // 실측해 상한 안인 레포만 PR_REVIEW_REPO_READ_REPOS 에 넣는다는 전제로 둔다. 넘는 레포를 켤 때 스트리밍으로.
      const response = await octokit.rest.repos.downloadTarballArchive({
        owner,
        repo: repoName,
        ref,
      });
      const data = Buffer.from(response.data as ArrayBuffer);
      if (data.byteLength > maxBytes) {
        return { kind: TarballDownloadKind.TOO_LARGE, bytes: data.byteLength };
      }
      return { kind: TarballDownloadKind.OK, data };
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `GitHub ${repo} tarball 다운로드 실패 (${ref})`,
      );
    }
  }

  async searchCode({ repo, query, limit }: SearchCodeInput): Promise<string[]> {
    const octokit = this.requireOctokit();
    // 예산을 넘기면 기다리지 않고 거절한다 — 호출자(리뷰 맥락 보강)는 best-effort 라 맥락 없이
    // 진행하는 편이 리뷰를 1분 붙잡는 것보다 낫다. 403 을 맞으면 그 뒤 검색이 더 오래 막힌다.
    // ponytail: 프로세스 단위 창이다 — 같은 토큰을 쓰는 다른 프로세스 호출은 세지 못한다.
    const now = Date.now();
    while (
      this.codeSearchCalledAt.length > 0 &&
      now - this.codeSearchCalledAt[0] >= CODE_SEARCH_WINDOW_MS
    ) {
      this.codeSearchCalledAt.shift();
    }
    if (this.codeSearchCalledAt.length >= CODE_SEARCH_PER_MINUTE) {
      throw new GithubException({
        code: GithubErrorCode.REQUEST_FAILED,
        message: `GitHub 코드 검색 분당 ${CODE_SEARCH_PER_MINUTE}회 예산 소진 — 호출하지 않음 (${query})`,
      });
    }
    this.codeSearchCalledAt.push(now);
    try {
      const response = await octokit.rest.search.code({
        q: `${query} repo:${repo}`,
        per_page: Math.min(Math.max(1, limit), MAX_LIMIT),
      });
      return response.data.items.map((item) => item.path);
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `GitHub ${repo} 코드 검색 실패 (${query})`,
      );
    }
  }

  // `/impact-report --recent <N>d` — author 가 sinceIsoDate 이후 merge 한 PR summary.
  // 흐름: search.issuesAndPullRequests 로 PR number 목록 회복 → 각 PR 에 pulls.get 으로
  // additions/deletions/changed_files/body 보강. N+1 호출이지만 limit 상한 (보통 ≤20) 이라 OK.
  // body cap 은 caller (usecase) 책임 — 본 client 는 full body 반환.
  async listAuthorMergedPullRequestsSince({
    repo,
    author,
    sinceIsoDate,
    untilIsoDate,
    limit,
    throwOnDetailFailure,
  }: ListAuthorMergedPullRequestsOptions): Promise<GithubPullRequestSummary[]> {
    const octokit = this.requireOctokit();
    const perPage = Math.min(Math.max(1, limit), 100);
    // repo null/empty → author 의 모든 repo 머지 PR (본인 작성 PR 만). qualifier 없는 search 가
    // user repo + contributor repo (fork merge 등) 모두 포함. repo 지정 시 해당 repo 한정.
    const repoQualifier = repo ? `repo:${repo} ` : '';
    const mergedQualifier = untilIsoDate
      ? `merged:${sinceIsoDate}..${untilIsoDate}`
      : `merged:>=${sinceIsoDate}`;
    const q = `${repoQualifier}is:pr is:merged author:${author} ${mergedQualifier}`;
    const scopeLabel = repo ?? `author=${author} (all repos)`;
    let searchResponse;
    try {
      searchResponse = await octokit.rest.search.issuesAndPullRequests({
        q,
        per_page: perPage,
        sort: 'updated',
        order: 'desc',
      });
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `GitHub ${scopeLabel} merged PR 검색 실패`,
      );
    }

    // search 결과는 PullRequestSummary 의 일부 필드만 반환 — additions/deletions 등은 pulls.get
    // 으로 별도 회복. Promise.all 로 병렬화 (limit 작아 rate-limit 위험 낮음).
    // repo null 모드: per-PR 의 repository_url 에서 owner/repo 추출 (다른 repo 의 PR 포함).
    const itemsToFetch = searchResponse.data.items.slice(0, perPage);

    let detailFailureCount = 0;
    const details = await Promise.all(
      itemsToFetch.map(async (item) => {
        const itemRepo = repo ?? extractRepo(item.repository_url);
        const [owner, repoName] = parseRepo(itemRepo);
        try {
          const detail = await octokit.rest.pulls.get({
            owner,
            repo: repoName,
            pull_number: item.number,
          });
          if (!detail.data.merged_at) {
            return null;
          }
          const summary: GithubPullRequestSummary = {
            number: item.number,
            title: detail.data.title,
            body: detail.data.body ?? '',
            repo: itemRepo,
            url: detail.data.html_url,
            state: 'merged',
            mergedAt: detail.data.merged_at,
            updatedAt: detail.data.updated_at,
            additions: detail.data.additions,
            deletions: detail.data.deletions,
            changedFilesCount: detail.data.changed_files,
            createdAt: detail.data.created_at,
            headRef: detail.data.head?.ref,
          };
          return summary;
        } catch (error: unknown) {
          detailFailureCount += 1;
          const message =
            error instanceof Error ? error.message : String(error);
          this.logger.warn(
            `GitHub PR ${itemRepo}#${item.number} 상세 조회 실패 (skip): ${message}`,
          );
          return null;
        }
      }),
    );

    if (throwOnDetailFailure && detailFailureCount > 0) {
      // 실적 집계는 일부 성공 결과도 완전한 결과처럼 보이게 만든다. 실적을 잃더라도 틀린
      // 0건/부분 집계보다 조회 불가로 처리하도록 strict caller에는 전체 실패를 알린다.
      throw this.wrapRequestFailed(
        new Error('불완전한 상세 조회 결과'),
        `GitHub ${scopeLabel} 머지 PR 상세 조회 ${detailFailureCount}/${itemsToFetch.length}건 실패`,
      );
    }

    return details
      .filter((d): d is NonNullable<typeof d> => d !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  // `/impact-report --recent <N>d` open PR 확장 — author 의 sinceIsoDate 이후 업데이트된
  // open PR 목록. listAuthorMergedPullRequestsSince 와 동일 패턴이되 search 쿼리만 다름.
  // 반환: state='open', mergedAt=null, updatedAt=updated_at (updatedAt DESC 정렬).
  async listAuthorOpenPullRequests({
    repo,
    author,
    sinceIsoDate,
    limit,
    throwOnDetailFailure,
    includeDraft,
  }: ListAuthorMergedPullRequestsOptions): Promise<GithubPullRequestSummary[]> {
    const octokit = this.requireOctokit();
    const perPage = Math.min(Math.max(1, limit), 100);
    const repoQualifier = repo ? `repo:${repo} ` : '';
    // draft:false — draft(미완성) PR 은 임팩트 종합 노이즈라 제외. updated:>= 로 stale open 컷.
    const draftQualifier = includeDraft ? '' : 'draft:false ';
    const q = `${repoQualifier}is:pr is:open ${draftQualifier}author:${author} updated:>=${sinceIsoDate}`;
    const scopeLabel = repo ?? `author=${author} (all repos)`;
    let searchResponse;
    try {
      searchResponse = await octokit.rest.search.issuesAndPullRequests({
        q,
        per_page: perPage,
        sort: 'updated',
        order: 'desc',
      });
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `GitHub ${scopeLabel} open PR 검색 실패`,
      );
    }

    const itemsToFetch = searchResponse.data.items.slice(0, perPage);

    const results = await Promise.all(
      itemsToFetch.map(async (item) => {
        const itemRepo = repo ?? extractRepo(item.repository_url);
        const [owner, repoName] = parseRepo(itemRepo);
        try {
          const detail = await octokit.rest.pulls.get({
            owner,
            repo: repoName,
            pull_number: item.number,
          });
          // 검색-상세 race: is:open 검색 후 상세 조회 사이에 머지된 PR 은 merged 결과셋과
          // 중복되므로 skip (merged 메서드의 merged_at null-skip 과 대칭).
          if (detail.data.merged_at) {
            return { summary: null, failed: false };
          }
          const summary: GithubPullRequestSummary = {
            number: item.number,
            title: detail.data.title,
            body: detail.data.body ?? '',
            repo: itemRepo,
            url: detail.data.html_url,
            state: 'open',
            mergedAt: null,
            updatedAt: detail.data.updated_at,
            additions: detail.data.additions,
            deletions: detail.data.deletions,
            changedFilesCount: detail.data.changed_files,
            createdAt: detail.data.created_at,
            headRef: detail.data.head?.ref,
          };
          return { summary, failed: false };
        } catch (error: unknown) {
          const message =
            error instanceof Error ? error.message : String(error);
          this.logger.warn(
            `GitHub open PR ${itemRepo}#${item.number} 상세 조회 실패 (skip): ${message}`,
          );
          return { summary: null, failed: true };
        }
      }),
    );
    const detailFailureCount = results.filter(({ failed }) => failed).length;

    if (throwOnDetailFailure && detailFailureCount > 0) {
      throw this.wrapRequestFailed(
        new Error('불완전한 상세 조회 결과'),
        `GitHub ${scopeLabel} 열린 PR 상세 조회 ${detailFailureCount}/${itemsToFetch.length}건 실패`,
      );
    }

    const details = results.map(({ summary }) => summary);
    const sortedDetails = details
      .filter((d): d is NonNullable<typeof d> => d !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return sortedDetails;
  }

  // 열린 PR 의 repo#number 만 조회한다 — PR 상세(pulls.get)를 치지 않고 검색 결과만 쓴다.
  // 레포마다 검색을 따로 치고 PR 마다 상세를 또 치던 경로가 스윕 1회에 GitHub 호출을
  // (레포 수 + 레포 수 x PR 수) 만큼 쏘아 secondary rate limit 을 유발했다.
  async listOpenPullRequestRefs({
    repos,
    author,
    sinceIsoDate,
    limit,
  }: ListOpenPullRequestRefsOptions): Promise<OpenPullRequestRef[]> {
    const octokit = this.requireOctokit();
    if (repos.length === 0) {
      return [];
    }
    const perPage = Math.min(Math.max(1, limit), 100);
    // 같은 qualifier 를 여러 번 쓰면 GitHub 검색이 OR 로 묶어 준다. 문서에 적힌 256자
    // 쿼리 상한이 걸릴까 싶어 나눠 보내던 것을 실측으로 확인해 걷어냈다 — 2026-09-14
    // 기준 레포 50개(1769자) 쿼리도 정상 응답한다(레포 5/8/12/20/30/50 전부 200).
    const repoQualifier = repos.map((item) => `repo:${item}`).join(' ');
    // draft 도 후보에 넣는다 — 이 조회는 리뷰 스윕 전용이고, 작업 중인 PR 도 리뷰를 받는다.
    // 원래는 `draft:false` 였는데, 그것은 성과 집계(impact-reporter)가 draft 를 노이즈로 걸러
    // 낸 조건을 스윕이 물려받은 것이었다. 집계 쪽(listAuthorOpenPullRequests)은 그대로 둔다.
    // 같은 PR 을 draft 때와 ready 때 두 번 리뷰하는 판정은 호출자(judgeLatestReview) 몫이다.
    const authorQualifier = author ? ` author:${author}` : '';
    const searchQuery = `${repoQualifier} is:pr is:open${authorQualifier} updated:>=${sinceIsoDate}`;
    let searchResponse;
    try {
      searchResponse = await octokit.rest.search.issuesAndPullRequests({
        q: searchQuery,
        per_page: perPage,
        sort: 'updated',
        order: 'desc',
      });
    } catch (error: unknown) {
      throw this.wrapRequestFailed(
        error,
        `GitHub open PR 검색 실패 (${repos.length}개 레포)`,
      );
    }

    return searchResponse.data.items.slice(0, perPage).map((item) => ({
      repo: extractRepo(item.repository_url),
      number: item.number,
      updatedAt: item.updated_at,
      // 검색 응답의 draft 는 optional 이다. 값이 없으면 ready 로 본다 — 모르는 것을 draft 로
      // 접으면 ready 전환 재리뷰가 한 번 더 돌아 같은 PR 에 코멘트가 두 벌 달린다.
      isDraft: item.draft === true,
    }));
  }

  private async resolveLogin(): Promise<string | null> {
    const octokit = this.requireOctokit();
    if (this.cachedLogin) {
      return this.cachedLogin;
    }
    try {
      const me = await octokit.rest.users.getAuthenticated();
      this.cachedLogin = me.data.login;
      return this.cachedLogin;
    } catch {
      return null;
    }
  }

  async fetchAuthorPullRequestSignals(
    refs: PullRequestRef[],
  ): Promise<AuthorPullRequestSignals[]> {
    return Promise.all(
      refs.map((ref, index) =>
        this.fetchAuthorPullRequestSignal({ ref, index }),
      ),
    );
  }

  private async fetchAuthorPullRequestSignal({
    ref,
    index,
  }: {
    ref: PullRequestRef;
    index: number;
  }): Promise<AuthorPullRequestSignals> {
    const neutral: AuthorPullRequestSignals = {
      ref,
      open: true,
      draft: false,
      mergeableState: 'unknown',
      isApproved: false,
      pendingReviewers: [],
      changesRequestedBy: [],
      observed: false,
    };
    if (index >= AUTHOR_PR_SIGNAL_MAX) {
      return neutral;
    }
    try {
      const octokit = this.requireOctokit();
      const [owner, repo] = parseRepo(ref.repo);
      const detail = await octokit.rest.pulls.get({
        owner,
        repo,
        pull_number: ref.number,
      });
      const reviews = await octokit.paginate(octokit.rest.pulls.listReviews, {
        owner,
        repo,
        pull_number: ref.number,
        per_page: 100,
      });
      const humans = reviews.filter((review) => review.user?.type !== 'Bot');
      const latest = new Map<string, PullsReview>();
      for (const review of humans) {
        const login = review.user?.login;
        if (
          !login ||
          !review.submitted_at ||
          !DECISIVE_REVIEW_STATES.has(review.state ?? '')
        ) {
          continue;
        }
        const previous = latest.get(login);
        if (!previous || review.submitted_at > (previous.submitted_at ?? '')) {
          latest.set(login, review);
        }
      }
      const changesRequestedBy = [...latest.entries()]
        .filter(([, review]) => review.state === 'CHANGES_REQUESTED')
        .map(([reviewer]) => reviewer);
      const rawState = detail.data.mergeable_state ?? 'unknown';
      const groupEvidence = readGroupEvidence({
        title: detail.data.title,
        body: detail.data.body,
        baseRef: detail.data.base?.ref,
      });
      const lastAuthorActivityAt = await this.fetchLastAuthorActivityAt({
        ref,
        pullRequest: detail.data,
        reviews: humans,
      });
      const signal: AuthorPullRequestSignals = {
        ref,
        open: detail.data.state === 'open',
        draft: detail.data.draft ?? false,
        mergeableState: MERGEABLE_STATES.has(rawState)
          ? (rawState as MergeableState)
          : 'unknown',
        isApproved: computeIsApprovedFromReviews(humans),
        pendingReviewers: [
          ...(detail.data.requested_reviewers ?? []).map(
            (reviewer) => reviewer.login,
          ),
          ...(detail.data.requested_teams ?? []).map((team) => team.slug),
        ],
        changesRequestedBy,
        observed: true,
        ...(groupEvidence ? { groupEvidence } : {}),
        lastAuthorActivityAt,
      };
      const updatedAt = detail.data.updated_at;
      const headSha = detail.data.head?.sha;
      const canVersion = Boolean(updatedAt && headSha && lastAuthorActivityAt);
      if (canVersion) {
        const content = JSON.stringify({
          ref: `${ref.repo.toLowerCase()}#${ref.number}`,
          updatedAt,
          headSha,
          open: signal.open,
          draft: signal.draft,
          mergeableState: signal.mergeableState,
          isApproved: signal.isApproved,
          pendingReviewers: [...signal.pendingReviewers].sort(),
          changesRequestedBy: [...signal.changesRequestedBy].sort(),
          lastAuthorActivityAt,
        });
        const signalRevision = createHash('sha256')
          .update(content)
          .digest('hex');
        return { ...signal, signalRevision };
      }
      return signal;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `PR ${ref.repo}#${ref.number} 차례 신호 조회 실패 — 미관측으로 둔다: ${message}`,
      );
      return neutral;
    }
  }

  // 내 push·리뷰(스레드 답글 포함)·PR 코멘트·draft 전환과 PR 생성 중 가장 늦은 시각. 모르면 undefined 로 판정을 보류한다.
  private async fetchLastAuthorActivityAt({
    ref,
    pullRequest,
    reviews,
  }: {
    ref: PullRequestRef;
    pullRequest: AuthoredPullRequest;
    reviews: PullsReview[];
  }): Promise<string | undefined> {
    try {
      const { created_at: createdAt, head } = pullRequest;
      const headRepo = head.repo?.full_name;
      // 토큰 계정이 아니라 PR 작성자 — 수집 대상(IMPACT_REPORT_GITHUB_AUTHOR)의 PR 이라 이쪽이 「나」다.
      const login = pullRequest.user?.login;
      if (!login || !headRepo) {
        return undefined;
      }
      const octokit = this.requireOctokit();
      const [owner, repo] = parseRepo(ref.repo);
      const [headOwner, headName] = parseRepo(headRepo);
      const [activities, timeline] = await Promise.all([
        octokit.request('GET /repos/{owner}/{repo}/activity', {
          owner: headOwner,
          repo: headName,
          ref: `refs/heads/${head.ref}`,
          actor: login,
          per_page: ACTIVITY_PAGE_SIZE,
        }),
        octokit.graphql<AuthorTimelineGraphqlResponse>(AUTHOR_TIMELINE_QUERY, {
          owner,
          name: repo,
          number: ref.number,
        }),
      ]);
      const activityItems = activities.data as RepositoryActivity[];
      const pushes = activityItems
        .filter((activity) => PUSH_ACTIVITY_TYPES.has(activity.activity_type))
        .map((activity) => activity.timestamp);
      const { nodes, pageInfo } = timeline.repository.pullRequest.timelineItems;
      const timelineDates = nodes
        .filter((node) => (node.author?.login ?? node.actor?.login) === login)
        .map((node) => node.createdAt ?? createdAt);
      // 받은 범위에 내 흔적이 없는데 더 오래된 기록이 남아 있으면 그 안에 내 활동이 있을 수 있다.
      const pushesCut =
        pushes.length === 0 && activityItems.length === ACTIVITY_PAGE_SIZE;
      const timelineCut =
        timelineDates.length === 0 && pageInfo.hasPreviousPage;
      if (pushesCut || timelineCut) {
        return undefined;
      }
      const reviewDates = reviews
        .filter((review) => review.user?.login === login)
        .map((review) => review.submitted_at ?? createdAt);
      return pickLatestDateTime([
        createdAt,
        ...pushes,
        ...timelineDates,
        ...reviewDates,
      ]);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `PR ${ref.repo}#${ref.number} 내 활동 시각 조회 실패 — 멈춤 판정을 보류한다: ${message}`,
      );
      return undefined;
    }
  }

  async fetchReviewWaits(input: ReviewWaitInput[]): Promise<ReviewWait[]> {
    return Promise.all(
      input.map(({ ref, pendingReviewers }) =>
        this.fetchReviewWait({ ref, pendingReviewers }),
      ),
    );
  }

  private async fetchReviewWait({
    ref,
    pendingReviewers,
  }: ReviewWaitInput): Promise<ReviewWait> {
    try {
      const octokit = this.requireOctokit();
      const [owner, repo] = parseRepo(ref.repo);
      // Timeline 이벤트 중 리뷰 요청에 필요한 필드만 사용한다.
      const events = (await octokit.paginate(
        octokit.rest.issues.listEventsForTimeline,
        { owner, repo, issue_number: ref.number, per_page: 100 },
      )) as Array<{
        event?: string;
        created_at?: string;
        requested_reviewer?: { login?: string } | null;
        requested_team?: { slug?: string } | null;
      }>;
      const waits = pendingReviewers.flatMap((reviewer) => {
        const dates = events
          .filter(
            (event) =>
              event.event === 'review_requested' &&
              (event.requested_reviewer?.login === reviewer ||
                event.requested_team?.slug === reviewer),
          )
          .map((event) => event.created_at)
          .filter((date): date is string => !!date)
          .sort();
        const requestedAt = dates.at(-1);
        return requestedAt ? [{ reviewer, requestedAt }] : [];
      });
      return {
        ref,
        waits,
        complete: waits.length === pendingReviewers.length,
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `PR ${ref.repo}#${ref.number} 리뷰 요청 이력 조회 실패 — 기간을 쓰지 않는다: ${message}`,
      );
      return { ref, waits: [], complete: false };
    }
  }

  async fetchPullRequestEngagement(
    pullRequests: GithubPullRequest[],
  ): Promise<PullRequestEngagementSignals[]> {
    const login = await this.resolveLogin();
    const cutoffMs = Date.now() - WAITING_LOOKBACK_HOURS * 60 * 60 * 1000;

    return Promise.all(
      pullRequests.map((pr, index) => {
        if (index >= ENGAGEMENT_ENRICH_MAX) {
          if (index === ENGAGEMENT_ENRICH_MAX) {
            this.logger.log(
              `engagement 보강 캡(${ENGAGEMENT_ENRICH_MAX}) 초과 — ${pullRequests.length - ENGAGEMENT_ENRICH_MAX}건은 ACTIVE 처리`,
            );
          }
          return Promise.resolve(neutralSignals(pr));
        }
        return this.fetchSingleEngagementSafely(pr, login, cutoffMs);
      }),
    );
  }

  private async fetchSingleEngagementSafely(
    pr: GithubPullRequest,
    login: string | null,
    cutoffMs: number,
  ): Promise<PullRequestEngagementSignals> {
    const octokit = this.requireOctokit();
    try {
      const [owner, repoName] = parseRepo(pr.repo);
      const detail = await octokit.rest.pulls.get({
        owner,
        repo: repoName,
        pull_number: pr.number,
      });
      const reviews = await octokit.paginate(octokit.rest.pulls.listReviews, {
        owner,
        repo: repoName,
        pull_number: pr.number,
        per_page: 100,
      });
      const comments = await octokit.paginate(
        octokit.rest.issues.listComments,
        { owner, repo: repoName, issue_number: pr.number, per_page: 100 },
      );

      const author = detail.data.user?.login ?? '';
      const requestedReviewers = (
        (detail.data.requested_reviewers ?? []) as Array<{ login?: string }>
      )
        .map((reviewer) => reviewer.login)
        .filter((loginValue): loginValue is string => !!loginValue);
      const rawState = detail.data.mergeable_state ?? 'unknown';
      const mergeableState: MergeableState = MERGEABLE_STATES.has(rawState)
        ? (rawState as MergeableState)
        : 'unknown';

      const myLatestReview = latestReviewBy(reviews, login);
      const myLastActivityMs = computeMyLastActivityMs(
        reviews,
        comments,
        login,
      );
      const latestOtherActivityMs = computeLatestOtherActivityMs(
        reviews,
        comments,
        login,
      );

      return {
        repo: pr.repo,
        number: pr.number,
        title: pr.title,
        url: pr.url,
        isApproved: computeIsApprovedFromReviews(reviews),
        iAmAuthor: !!login && author === login,
        iAmRequestedReviewer: !!login && requestedReviewers.includes(login),
        iRequestedChanges: myLatestReview === 'CHANGES_REQUESTED',
        iActedRecently:
          myLastActivityMs !== null &&
          myLastActivityMs >= cutoffMs &&
          (latestOtherActivityMs === null ||
            latestOtherActivityMs <= myLastActivityMs),
        mergeableState,
      };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `PR ${pr.repo}#${pr.number} engagement 보강 실패 — 중립 신호(ACTIVE)로 fallback: ${message}`,
      );
      return neutralSignals(pr);
    }
  }

  private async invokeSearch(perPage: number, updatedSinceIsoDate?: string) {
    const octokit = this.requireOctokit();
    try {
      // assignee:@me 는 인증된 사용자에게 할당된 모든 open issue/PR 을 한 번에 조회한다.
      // PR 도 GitHub API 상 issue 의 일종이라 search/issues 엔드포인트로 함께 받는다.
      // OPS-6: updatedSinceIsoDate 가 있으면 `updated:>=YYYY-MM-DD` qualifier 추가 — long-tail 컷.
      const baseQuery = 'assignee:@me state:open';
      const q = updatedSinceIsoDate
        ? `${baseQuery} updated:>=${updatedSinceIsoDate}`
        : baseQuery;
      return await octokit.rest.search.issuesAndPullRequests({
        q,
        per_page: perPage,
        sort: 'updated',
        order: 'desc',
      });
    } catch (error: unknown) {
      throw this.wrapRequestFailed(error, 'GitHub assigned tasks 조회 실패');
    }
  }

  private toIssue(item: SearchItem): GithubIssue {
    return {
      number: item.number,
      title: item.title,
      repo: extractRepo(item.repository_url),
      url: item.html_url,
      labels: extractLabels(item.labels),
      updatedAt: item.updated_at,
      body: item.body ?? undefined,
      ...(item.user?.login ? { authorLogin: item.user.login } : {}),
    };
  }

  private toPullRequest(item: SearchItem): GithubPullRequest {
    return {
      number: item.number,
      title: item.title,
      repo: extractRepo(item.repository_url),
      url: item.html_url,
      draft: item.draft ?? false,
      updatedAt: item.updated_at,
      requestedReviewers: [],
      isApproved: false, // listMyAssignedTasks 가 reviews 조회 후 덮어씀.
      ...(item.user?.login ? { authorLogin: item.user.login } : {}),
    };
  }
}

interface GroupEvidenceInput {
  title: unknown;
  body: unknown;
  baseRef: unknown;
}
const readGroupEvidence = ({
  title,
  body,
  baseRef,
}: GroupEvidenceInput): PullRequestGroupEvidence | null => {
  if (typeof title !== 'string' || typeof body !== 'string') {
    return null;
  }
  if (typeof baseRef !== 'string') {
    return null;
  }
  return { title, body, baseRef };
};

// pulls.listReviews 응답에서 PR 의 approval 여부 계산.
// reviewer 별 최신 결정적 review 만 본다 (decisive = APPROVED / CHANGES_REQUESTED / DISMISSED).
// COMMENTED 는 approval 상태에 영향 X → 제외.
// DISMISSED 는 직전 APPROVED 가 무효화된 상태 → reduction 에 기록은 하되 최종 판정에서 non-approved 처리
// (omc/codex P1: APPROVED→DISMISSED 시퀀스 오판 방지).
// reviewer 식별이 불가능한 review (user=null 이고 login 도 없음) 는 reduction 에서 제외
// (omc P1: user:null reviewer 둘이 login:unknown 으로 머지되어 한쪽이 다른쪽을 덮는 오판 방지).
export type PullsReview = {
  state?: string | null;
  submitted_at?: string | null;
  user?: { id?: number; login?: string } | null;
};

const DECISIVE_REVIEW_STATES = new Set([
  'APPROVED',
  'CHANGES_REQUESTED',
  'DISMISSED',
]);

export const computeIsApprovedFromReviews = (
  reviews: PullsReview[],
): boolean => {
  const latestByReviewer = new Map<string, PullsReview>();
  for (const review of reviews) {
    const state = review.state ?? '';
    if (!DECISIVE_REVIEW_STATES.has(state)) {
      continue;
    }
    const reviewerKey = buildReviewerKey(review);
    if (reviewerKey === null) {
      continue;
    }
    const previous = latestByReviewer.get(reviewerKey);
    if (
      !previous ||
      (review.submitted_at ?? '') > (previous.submitted_at ?? '')
    ) {
      latestByReviewer.set(reviewerKey, review);
    }
  }
  if (latestByReviewer.size === 0) {
    return false;
  }
  for (const review of latestByReviewer.values()) {
    if (review.state === 'CHANGES_REQUESTED' || review.state === 'DISMISSED') {
      return false;
    }
  }
  return Array.from(latestByReviewer.values()).some(
    (review) => review.state === 'APPROVED',
  );
};

const buildReviewerKey = (review: PullsReview): string | null => {
  if (review.user?.id !== undefined && review.user.id !== null) {
    return `id:${review.user.id}`;
  }
  const login = review.user?.login;
  if (login !== undefined && login.length > 0) {
    return `login:${login}`;
  }
  return null;
};

// search.issuesAndPullRequests 응답 item 의 구조 (필요한 필드만 추출).
type SearchItem = {
  number: number;
  title: string;
  html_url: string;
  repository_url: string;
  updated_at: string;
  body?: string | null;
  draft?: boolean;
  pull_request?: unknown;
  labels?: Array<{ name?: string } | string>;
  user?: { login?: string } | null;
};

const extractRepo = (repositoryUrl: string): string => {
  // repository_url 예: https://api.github.com/repos/owner/repo
  const match = repositoryUrl.match(/\/repos\/([^/]+\/[^/]+)$/);
  return match ? match[1] : repositoryUrl;
};

// `pulls.listFiles` 의 status 중 위험 지도가 구분하는 셋만 남긴다(copied·changed·unchanged → modified).
const toChangedFileStatus = (status: string): ChangedFileStatus =>
  status === 'added' || status === 'removed' || status === 'renamed'
    ? status
    : 'modified';

// "owner/repo" 형태의 string 을 [owner, repo] 로 분리한다.
const parseRepo = (repo: string): [string, string] => {
  const slash = repo.indexOf('/');
  if (slash <= 0 || slash === repo.length - 1) {
    throw new GithubException({
      code: GithubErrorCode.REQUEST_FAILED,
      message: `잘못된 repo 형식: "${repo}" (expected "owner/repo")`,
      status: DomainStatus.BAD_REQUEST,
    });
  }
  return [repo.slice(0, slash), repo.slice(slash + 1)];
};

const hasHttpStatus = (error: unknown, expectedStatus: number): boolean => {
  if (!error || typeof error !== 'object' || !('status' in error)) {
    return false;
  }
  return error.status === expectedStatus;
};

// createOrUpdateFileContents의 422는 branch protection·validation 등에도 쓰인다. 기존 파일을
// sha 없이 update하려다 생긴 충돌임이 응답 메시지로 확인될 때만 재발행 안내로 바꾼다.
const isExistingFileWithoutShaConflict = (error: unknown): boolean => {
  if (!hasHttpStatus(error, 422)) {
    return false;
  }
  return /["']?sha["']?\s+(?:wasn't|was not)\s+supplied|already exists/iu.test(
    getGithubErrorMessage(error),
  );
};

const getGithubErrorMessage = (error: unknown): string => {
  if (!error || typeof error !== 'object') {
    return '';
  }
  const candidate = error as {
    message?: unknown;
    response?: { data?: { message?: unknown } };
  };
  const messages = [
    candidate.message,
    candidate.response?.data?.message,
  ].filter((message): message is string => typeof message === 'string');
  return messages.join('\n');
};

const extractLabels = (labels: SearchItem['labels']): string[] => {
  if (!Array.isArray(labels)) {
    return [];
  }
  const out: string[] = [];
  for (const label of labels) {
    if (typeof label === 'string') {
      out.push(label);
    } else if (label && typeof label.name === 'string') {
      out.push(label.name);
    }
  }
  return out;
};

const neutralSignals = (
  pr: GithubPullRequest,
): PullRequestEngagementSignals => ({
  repo: pr.repo,
  number: pr.number,
  title: pr.title,
  url: pr.url,
  isApproved: pr.isApproved,
  iAmAuthor: false,
  iAmRequestedReviewer: false,
  iRequestedChanges: false,
  iActedRecently: false,
  mergeableState: 'unknown',
});

// reviews 중 내 최신 결정적 리뷰 state (없으면 null).
const latestReviewBy = (
  reviews: PullsReview[],
  login: string | null,
): string | null => {
  if (!login) {
    return null;
  }
  const mine = reviews
    .filter(
      (review) => (review.user?.login ?? '') === login && !!review.submitted_at,
    )
    .sort((a, b) => (a.submitted_at! > b.submitted_at! ? 1 : -1));
  return mine.length > 0 ? (mine[mine.length - 1].state ?? null) : null;
};

type IssueComment = {
  created_at?: string | null;
  user?: { login?: string } | null;
};

const toMs = (iso?: string | null): number | null =>
  iso ? new Date(iso).getTime() : null;

const computeMyLastActivityMs = (
  reviews: PullsReview[],
  comments: IssueComment[],
  login: string | null,
): number | null => {
  if (!login) {
    return null;
  }
  const times: number[] = [];
  for (const review of reviews) {
    if ((review.user?.login ?? '') === login) {
      const ms = toMs(review.submitted_at);
      if (ms !== null) {
        times.push(ms);
      }
    }
  }
  for (const comment of comments) {
    if ((comment.user?.login ?? '') === login) {
      const ms = toMs(comment.created_at);
      if (ms !== null) {
        times.push(ms);
      }
    }
  }
  return times.length > 0 ? Math.max(...times) : null;
};

const computeLatestOtherActivityMs = (
  reviews: PullsReview[],
  comments: IssueComment[],
  login: string | null,
): number | null => {
  const times: number[] = [];
  for (const review of reviews) {
    if ((review.user?.login ?? '') !== login) {
      const ms = toMs(review.submitted_at);
      if (ms !== null) {
        times.push(ms);
      }
    }
  }
  for (const comment of comments) {
    if ((comment.user?.login ?? '') !== login) {
      const ms = toMs(comment.created_at);
      if (ms !== null) {
        times.push(ms);
      }
    }
  }
  return times.length > 0 ? Math.max(...times) : null;
};

// 판정과 절단을 같은 단위(UTF-8 바이트)로 한다. 예전에는 바이트로 판정하고 글자 수로 잘라
// 한글이 많은 diff 는 truncated=true 인데 전문이 들어가거나 50KB 를 훌쩍 넘겼다.
// 멀티바이트 문자 중간에서 자르면 U+FFFD 가 남으므로, 절단 지점이 연속 바이트(10xxxxxx)면
// 문자 경계까지 물린다. 디코딩 후 끝의 U+FFFD 를 지우면 원본에 있던 U+FFFD 까지 지운다.
//
// testFilesLast 면 넘칠 때만 테스트 파일을 뒤로 보낸 뒤 자른다. GitHub 은 경로 순으로 주므로 테스트가 앞에
// 오면 상한을 먹고 정작 동작 코드가 잘린다 — 잘린 미탐 12건 중 지적 줄이 상한 안에 든 것이
// 이 순서로 2건 → 7건이 됐다(2026-10-06 실측). 안 넘치면 순서를 건드리지 않아 기존 리뷰
// 입력은 그대로다. 인라인 좌표(parseDiffHunks)·해소 판정(parseDiffBaseHunks)은 파일 경로로
// 찾고 줄 번호는 파일 내부 기준이라 파일 순서와 무관하다. 리뷰 입력에만 켠다 — 해소 판정은
// 지적한 파일 하나만 뽑아 쓰므로 순서로 얻는 것이 없고, 테스트 파일에 단 카드만 상한 밖으로 밀린다.
const truncateDiff = (
  diff: string,
  maxBytes: number,
  { testFilesLast }: { testFilesLast: boolean },
): PullRequestDiff => {
  const bytes = Buffer.byteLength(diff, 'utf-8');
  if (bytes <= maxBytes) {
    return { diff, truncated: false, bytes };
  }
  const buffer = Buffer.from(
    testFilesLast ? moveTestFilesLast(diff) : diff,
    'utf-8',
  );
  let end = maxBytes;
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) {
    end--;
  }
  return {
    diff: buffer.subarray(0, end).toString('utf-8'),
    truncated: true,
    bytes,
  };
};

const TEST_FILE_PATH =
  /\.(spec|test)\.[cm]?[jt]sx?$|(^|\/)(test|tests|__tests__)\//;

// 사람이 리뷰하지 않는 파일. 큰 PR 에서 120KB 상한을 이런 파일이 먹으면 정작 동작 코드가 잘린다.
// 판단이 들어가지 않는 것만 둔다 — 마이그레이션·번역 파일은 리뷰할 가치가 있어 남긴다.
const NOISE_FILE_PATH = new RegExp(
  [
    // lockfile
    '(^|/)(pnpm-lock\\.yaml|package-lock\\.json|npm-shrinkwrap\\.json|yarn\\.lock|bun\\.lockb?|Cargo\\.lock|poetry\\.lock|Pipfile\\.lock|uv\\.lock|composer\\.lock|Gemfile\\.lock|go\\.sum)$',
    // 테스트 스냅샷
    '(^|/)__snapshots__/',
    '\\.snap$',
    // 압축본·소스맵
    '\\.min\\.(js|css)$',
    '\\.map$',
    // 빌드 산출물
    '(^|/)dist/',
  ].join('|'),
);

interface DiffSectionPaths {
  from: string;
  to: string;
}

// `diff --git a/<옛 경로> b/<새 경로>` 헤더의 두 경로. 비ASCII 경로는 git 이 따옴표로 감싸므로 따옴표만 벗긴다.
// 공백은 따옴표로 감싸지 않아 경로가 다를 때 헤더가 모호하다(`a/x b/.env b/y` 는 `x b/.env` → `y` 다).
// 그래서 이름이 바뀐 섹션은 git 이 한 줄에 하나씩 적는 `rename from`/`rename to` (복사는 `copy`) 를 믿는다.
const diffSectionPaths = (section: string): DiffSectionPaths | undefined => {
  const lines = section.split('\n');
  const matched = lines[0].match(/^diff --git "?a\/(.*?)"? "?b\/(.*?)"?$/);
  if (matched === null) {
    return undefined;
  }
  const extendedPath = (kind: 'from' | 'to'): string | undefined => {
    const line = lines.find((candidate) =>
      new RegExp(`^(rename|copy) ${kind} `).test(candidate),
    );
    return line?.replace(/^\S+ \S+ /, '').replace(/^"(.*)"$/, '$1');
  };
  return {
    from: extendedPath('from') ?? matched[1],
    to: extendedPath('to') ?? matched[2],
  };
};

// 옛·새 경로 중 한쪽만 걸려도 비밀 파일 섹션이다 — `.env` 를 다른 이름으로 옮긴 변경도 원문을 싣는다.
const isSecretSection = (paths: DiffSectionPaths): boolean =>
  isSecretFilePath(paths.from) || isSecretFilePath(paths.to);

// 커밋 비교 diff 에서 비밀 파일 섹션만 뺀다. 이 diff 도 지적 해소 판정 프롬프트로 간다
// (harvest-review-signals → finding-resolution.prompt). 노이즈 파일은 빼지 않는다 — 해소 판정은
// hunk 좌표로 카드 위치를 대조하므로, 리뷰 프롬프트용 거름을 그대로 쓰면 lockfile 카드의 판정이 바뀐다.
const omitSecretFiles = (diff: string): string =>
  diff
    .split(/^(?=diff --git )/m)
    .filter((section) => {
      const paths = diffSectionPaths(section);
      return paths === undefined || !isSecretSection(paths);
    })
    .join('');

interface OmittedDiffSections {
  diff: string;
  omittedPaths: string[];
  secretPaths: string[];
  omittedDiff: string;
}

// 상한으로 자르기 전에 뺀다 — 뺀 만큼 동작 코드가 상한 안에 더 들어온다. 뺀 경로는 프롬프트에 알린다.
// 이름이 바뀐 섹션은 옛 경로와 새 경로가 둘 다 노이즈일 때만 뺀다 — 소스 파일을 dist/ 로 옮긴
// 변경을 새 경로만 보고 숨기지 않는다.
// 비밀 파일(.env·*.pem 등)은 반대로 한쪽 경로만 걸려도 뺀다 — `.env` 를 다른 이름으로 옮긴 변경도
// 자격증명 원문을 싣는다. 이 diff 는 LLM 프롬프트로 가므로(코드 리뷰·PR 회고) 여기가 공통 관문이다.
// 뺀 원문은 omittedDiff 로 돌려 비밀값 탐지(risk-map)는 계속 본다.
const omitNoiseFiles = (diff: string): OmittedDiffSections => {
  const kept: string[] = [];
  const omitted: string[] = [];
  const omittedPaths: string[] = [];
  const secretPaths: string[] = [];
  for (const section of diff.split(/^(?=diff --git )/m)) {
    const paths = diffSectionPaths(section);
    if (paths !== undefined && isSecretSection(paths)) {
      omitted.push(section);
      secretPaths.push(paths.to);
    } else if (
      paths !== undefined &&
      NOISE_FILE_PATH.test(paths.from) &&
      NOISE_FILE_PATH.test(paths.to)
    ) {
      omitted.push(section);
      omittedPaths.push(paths.to);
    } else {
      kept.push(section);
    }
  }
  return {
    diff: kept.join(''),
    omittedPaths,
    secretPaths,
    omittedDiff: omitted.join(''),
  };
};

// `diff --git a/<경로> b/<경로>` 단위로 나누고, 같은 무리 안의 순서는 유지한다.
// 헤더 앞 머리말이 있으면 테스트가 아닌 쪽에 남아 맨 앞을 지킨다.
// 비ASCII 경로는 git 이 `"b/test/\355\225\234.spec.ts"` 처럼 따옴표로 감싸고 8진수로 이스케이프한다.
// 판정에 쓰는 표식(.spec·test/ 등)은 ASCII 라 이스케이프를 풀 필요 없이 따옴표만 벗긴다.
const moveTestFilesLast = (diff: string): string => {
  const sections = diff.split(/^(?=diff --git )/m);
  const isTest = (section: string): boolean => {
    const paths = diffSectionPaths(section);
    return paths !== undefined && TEST_FILE_PATH.test(paths.to);
  };
  return [
    ...sections.filter((section) => !isTest(section)),
    ...sections.filter(isTest),
  ].join('');
};
