import { TriggerType } from '../../../agent-run/domain/agent-run.type';
import {
  PullRequestDetail,
  PullRequestDiff,
} from '../../../github/domain/github.type';
import { ConversationContext } from '../../../router/domain/conversation-context.type';

// 'unknown' 은 판단 보류(approvalRecommendation 'undetermined') 전용이다 — 파서가 둘을 짝으로 강제한다.
// 보류 값이 없던 동안 잘린 diff 를 본 리뷰가 스스로 "판단 보류" 라고 쓰고도 medium/comment 로
// 채워졌다(run 1421·1970·5320·5331·5478·5515·5599).
export type RiskLevel = 'low' | 'medium' | 'high' | 'unknown';

export type ApprovalRecommendation =
  | 'approve'
  | 'request_changes'
  | 'comment'
  | 'undetermined';

export interface ReviewCommentDraft {
  file?: string;
  line?: number;
  body: string;
}

// 지적 분류 — 시스템 프롬프트의 우선순위 6단을 펼친 것 (1단 = CORRECTNESS + SECURITY 로 분리).
// Phase 3 의 카테고리별 채택률 집계와 억제 면제 판정이 이 값에 의존한다.
export type FindingCategory =
  | 'CORRECTNESS' // 정확성·회귀·데이터 유실
  | 'SECURITY'
  | 'RELIABILITY' // 동시성·트랜잭션·에러 처리·외부 API graceful
  | 'TEST' // 커버리지 누락
  | 'ARCHITECTURE' // DDD / Port-Adapter 위반, 의존 방향
  | 'READABILITY' // 네이밍·가독성·중복
  | 'STYLE' // 포맷·주석·lint 영역
  | 'UNCLASSIFIED'; // 구버전 응답 호환 / 라벨 강등

export type FindingSeverity = 'MUST_FIX' | 'NICE_TO_HAVE' | 'MISSING_TEST';

export interface ReviewFinding {
  category: FindingCategory;
  severity: FindingSeverity;
  file?: string;
  line?: number;
  body: string;
}

// findings 를 뺀 판정 본체. 구버전 모델 응답은 이 모양만 오고, 파서가 검증한 뒤 findings 를 채워 PullRequestReview 로 만든다.
export interface PullRequestReviewCore {
  summary: string;
  riskLevel: RiskLevel;
  mustFix: string[];
  niceToHave: string[];
  missingTests: string[];
  reviewCommentDrafts: ReviewCommentDraft[];
  approvalRecommendation: ApprovalRecommendation;
  // approvalRecommendation === 'undetermined' 일 때만 있다 — 무엇을 못 봐서 판단할 수 없었는지 한 문장.
  undeterminedReason?: string;
}

export interface PullRequestReview extends PullRequestReviewCore {
  // 지적 낱개 목록 — 카드(PrReviewFinding)의 원본. 파서가 항상 채운다.
  // 구버전 모델 응답(findings 없음)은 mustFix/niceToHave/missingTests 에서 변환된다.
  findings: ReviewFinding[];
  // 머지 필수 지적 반박 검증을 돌린 회차만 있다. 뺀 지적과 근거는 원장(output)에만 남는다.
  mustFixVerification?: MustFixVerification;
}

export enum MustFixVerdict {
  CONFIRMED = 'CONFIRMED',
  REFUTED = 'REFUTED',
  UNCERTAIN = 'UNCERTAIN',
}

export interface RefutedMustFix {
  finding: ReviewFinding;
  evidence: string;
}

// APPLIED: 판정을 받아 반영했다(뺀 것이 없어도). FAILED: 검증 호출·해석이 실패해 원래 리뷰를 그대로 썼다.
export type MustFixVerification =
  | {
      status: 'APPLIED';
      checked: number;
      refuted: RefutedMustFix[];
      // 쓸 만한 판정을 하나도 못 받은 지적 수 — 형태가 틀려 버린 판정·빠뜨린 번호. 그 지적은 남는다.
      unjudged: number;
    }
  | { status: 'FAILED'; checked: number; reason: string };

// 리뷰와 게시가 함께 보는 PR 스냅샷. 상세와 diff 는 같은 커밋 기준이어야 한다.
export interface PullRequestReviewSnapshot {
  detail: PullRequestDetail;
  diff: PullRequestDiff;
}

export interface ReviewPullRequestInput {
  prRef: string; // URL 또는 "owner/repo#number"
  slackUserId: string;
  // 자동 트리거 (예: GitHub webhook pull_request.opened) 와 사용자 트리거를 구분하기 위한 옵션.
  // 미지정 시 SLACK_COMMAND_REVIEW_PR 로 기록.
  triggerType?: TriggerType;
  // 자연어 진입 시 router 가 전달하는 대화 맥락 — userInstruction(직전 대화 기반 사용자 지시)을
  // prompt [사용자 지시] 섹션으로 반영. 슬래시 /review-pr 진입은 미주입 (기존 동작).
  conversationContext?: ConversationContext;
  // PR 리뷰 스윕 전용 — 호출자가 이미 조회한 PR 스냅샷. 주입되면 usecase 는 재조회하지 않는다.
  // 스윕은 게시(인라인 앵커)에 detail.headSha 와 diff 를 쓰므로, 리뷰가 본 스냅샷과 게시가 쓰는
  // 스냅샷이 갈리면 앵커가 어긋난다 — 같은 조회 결과를 공유해 그 틈을 없앤다.
  snapshot?: PullRequestReviewSnapshot;
  // 리뷰 재생 평가(`pnpm review:replay --holdout`) 전용 — 이 카드들의 기각 사유를 학습 규약에서 뺀다.
  // 재생 대상의 정답이 프롬프트에 섞이면 오탐 억제 성능이 부풀려진다. 운영 경로는 넘기지 않는다.
  excludeConventionFindingIds?: number[];
  // 리뷰 재생 전용 — codex 실패 시 Claude 로 넘어가지 않고 실패를 그대로 올린다. 기준선은 한 모델로만
  // 채워야 해서, 폴백된 회차가 섞이면 실행 전체가 무효가 된다. 운영 경로는 넘기지 않는다(폴백 유지).
  noFallback?: boolean;
  // PR 리뷰 스윕 전용 — 이 리뷰가 연습 모드(게시 없음)로 돌았는지. inputSnapshot 에 남아
  // "연습 모드로 끝난 리뷰"를 실게시 전환 후 다시 리뷰할지 판정하는 근거가 된다.
  dryRun?: boolean;
  // PR 리뷰 스윕 전용 — 리뷰 시점에 그 PR 이 draft 였는지. dryRun 과 같은 자리에 같은 이유로
  // 남는다: draft 때 본 것은 미완성 코드라, ready 로 바뀌면 완성본을 한 번 더 리뷰해야 한다.
  isDraft?: boolean;
  // 사용자 온디맨드 진입점만 true로 명시한다. 미지정/false면 리뷰 결과만 반환한다.
  publish?: boolean;
  // headSha 시점 레포 사본을 모델에 읽기 전용으로 연다. 재생(`pnpm review:replay --repo-read`)만 직접 넘기고,
  // 운영 경로는 이 값 대신 configuredRepoRead 를 넘긴다.
  repoRead?: boolean;
  // 사본을 넘긴 호출이 실패하면 사본 없이 한 번 더 리뷰한다(FELL_BACK). 운영 경로만 켠다 — 재생은 사본 유무가
  // 비교 변수라 실패를 그대로 드러내야 하고, 읽기 잠금 실패 때 실행을 멈추는 계약도 지켜야 한다.
  repoReadFallback?: boolean;
  // 사본으로 리뷰한 회차의 머지 필수 지적을 사본으로 한 번 더 반박 검증한다(`must-fix-verification.ts`).
  verifyMustFix?: boolean;
  // 운영 진입점(스윕·/review-pr·멘션·콘솔·webhook·재실행)만 true 로 넘긴다. `PR_REVIEW_REPO_READ_REPOS` 에 든
  // 레포면 위 세 값을 모두 켠다. 수동 리뷰만 사본 없이 돌아 diff 밖 전처리를 못 보고 오탐을 냈다
  // (run 14461, spinoff#6935). 재생은 넘기지 않는다 — 위 값을 직접 정해 비교 변수를 고정한다.
  configuredRepoRead?: boolean;
  // 리뷰 대상 레포의 규칙 문서(AGENTS.md 의 리뷰·컨벤션 절)를 싣는가. 미지정이면 싣는다.
  // 리뷰 재생(`pnpm review:replay --no-target-rules`)이 싣기 전과 후를 비교할 때만 false 를 넘긴다.
  targetRepoRules?: boolean;
}

// repoRead 를 켠 회차에서 사본이 실제로 열렸는가. USED 가 아닌 회차는 사본 없이 종전대로 돌았다 —
// 재생 비교에서 빼야 실험군이 섞이지 않는다.
export enum RepoReadStatus {
  USED = 'USED',
  SKIPPED_TOO_LARGE = 'SKIPPED_TOO_LARGE',
  FAILED = 'FAILED',
  // 사본을 넘긴 호출이 실패해 사본 없이 다시 리뷰했다(호출자가 repoReadFallback 을 켠 회차만).
  FELL_BACK = 'FELL_BACK',
}

// 사본 호출이 왜 실패했나. 예외 타입으로 가른다 — 문구 매칭은 생산자 문구가 바뀌면 조용히 어긋난다.
export enum RepoReadFallbackReason {
  TIMEOUT = 'TIMEOUT',
  // 읽기 잠금 점검 실패 — 일시 장애가 아니라 환경 문제(프로필 무시·CLI 변경)다.
  READ_LOCK = 'READ_LOCK',
  QUOTA = 'QUOTA',
  OTHER = 'OTHER',
}

// 리뷰 모델에게 읽기 전용으로 열어 줄 PR 시점 레포 사본. 만드는 쪽은 infrastructure/repo-snapshot.ts.
export interface RepoSnapshot {
  root: string;
  dispose(): Promise<void>;
}

export interface RepoSnapshotOpened {
  status: RepoReadStatus.USED;
  snapshot: RepoSnapshot;
}

export interface RepoSnapshotSkipped {
  status: RepoReadStatus.SKIPPED_TOO_LARGE | RepoReadStatus.FAILED;
}

// 사본을 열려고 한 결과. USED 일 때만 사본이 있다 — 타입이 그 짝을 강제한다.
export type RepoSnapshotAttempt = RepoSnapshotOpened | RepoSnapshotSkipped;

export interface ThreatModelUsage {
  path: string;
  touchedSurfaceIds: string[];
  parsed: boolean;
  truncated: boolean;
}
