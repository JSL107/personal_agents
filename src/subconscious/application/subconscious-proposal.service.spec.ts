import { ConfigService } from '@nestjs/config';

import {
  AgentRunRepositoryPort,
  LatestSweepReview,
} from '../../agent-run/domain/port/agent-run.repository.port';
import { DomainStatus } from '../../common/exception/domain-status.enum';
import { stubOf } from '../../common/testing/stub.helper';
import { AgentType } from '../../model-router/domain/model-router.type';
import { IdaeriRouterPort } from '../../router/domain/idaeri-router.port';
import { SlackService } from '../../slack/slack.service';
import {
  SubconsciousProposalRecord,
  SubconsciousProposalRepository,
} from '../domain/port/subconscious-proposal.repository.port';
import { GateDecision, StateChange } from '../domain/subconscious.type';
import {
  SubconsciousProposalException,
  SubconsciousProposalService,
} from './subconscious-proposal.service';

// ── 픽스처 헬퍼 ────────────────────────────────────────────────────────────

const NOW = new Date('2026-06-26T10:00:00.000Z');
const OWNER = 'U-owner';
const OTHER_USER = 'U-other';

const buildRecord = (
  overrides: Partial<SubconsciousProposalRecord> = {},
): SubconsciousProposalRecord => ({
  id: 1,
  ownerUserId: OWNER,
  sourceId: 'github:pr',
  changeKey: 'github:pr:owner/repo#1',
  suggestedAgentType: 'CODE_REVIEWER' as AgentType,
  proposalText: 'PR #1 리뷰 제안',
  contextJson: { change: buildChange() },
  status: 'PENDING',
  slackChannelId: null,
  slackMessageTs: null,
  createdAt: new Date('2026-06-26T09:00:00.000Z'),
  resolvedAt: null,
  ...overrides,
});

const buildChange = (): StateChange => ({
  sourceId: 'github:pr',
  kind: 'added',
  item: {
    key: 'github:pr:owner/repo#1',
    fingerprint: 'abc',
    summary: 'PR #1 opened',
  },
});

const buildDecision = (
  overrides: Partial<GateDecision> = {},
): GateDecision => ({
  changeKey: 'github:pr:owner/repo#1',
  promote: true,
  reason: 'new PR',
  suggestedAgentType: 'CODE_REVIEWER' as AgentType,
  proposalText: 'PR #1 리뷰 제안',
  ...overrides,
});

// ── 가짜 의존성 ────────────────────────────────────────────────────────────

const buildRepository = (
  record: SubconsciousProposalRecord | null = buildRecord(),
  transitionFromPendingResult: boolean = true,
): jest.Mocked<SubconsciousProposalRepository> => ({
  create: jest.fn().mockImplementation(() => Promise.resolve(buildRecord())),
  findById: jest.fn().mockResolvedValue(record),
  hasProposedSince: jest.fn().mockResolvedValue(false),
  countByOriginSince: jest.fn().mockResolvedValue(0),
  listPending: jest.fn().mockResolvedValue([]),
  expirePendingOlderThan: jest.fn().mockResolvedValue(0),
  markStatus: jest.fn().mockResolvedValue(undefined),
  transitionFromPending: jest
    .fn()
    .mockResolvedValue(transitionFromPendingResult),
  attachSlackMessage: jest.fn().mockResolvedValue(undefined),
});

// 서비스가 쓰는 것은 findLatestSweepReview 하나뿐이라 그 표면만 가짜로 만든다.
type SweepReviewLedger = jest.Mocked<
  Pick<AgentRunRepositoryPort, 'findLatestSweepReview'>
>;

const buildAgentRunRepository = (
  latest: LatestSweepReview | null = null,
): SweepReviewLedger => ({
  findLatestSweepReview: jest.fn().mockResolvedValue(latest),
});

const buildRouter = (): jest.Mocked<IdaeriRouterPort> => ({
  dispatch: jest.fn().mockResolvedValue({
    agentRunId: 42,
    workerType: 'CODE_REVIEWER' as AgentType,
    output: {},
    modelUsed: 'claude',
    formattedText: 'done',
  }),
});

const buildSlackService = (): jest.Mocked<
  Pick<SlackService, 'postProposalMessage' | 'closeProposalCard'>
> => ({
  postProposalMessage: jest
    .fn()
    .mockResolvedValue({ channelId: 'C-dm', messageTs: '1234.5678' }),
  closeProposalCard: jest.fn().mockResolvedValue(undefined),
});

const buildConfigService = (
  ttlMs?: number,
  env: Record<string, string> = {},
): jest.Mocked<ConfigService> =>
  stubOf<jest.Mocked<ConfigService>>({
    get: jest.fn().mockImplementation((key: string) => {
      if (key === 'SUBCONSCIOUS_PROPOSAL_TTL_MS') {
        return ttlMs !== undefined ? String(ttlMs) : undefined;
      }
      return env[key];
    }),
  });

const buildService = ({
  repository,
  router = buildRouter(),
  slack = buildSlackService(),
  ttlMs,
  transitionFromPendingResult,
  env,
  agentRunRepository,
}: {
  repository?: jest.Mocked<SubconsciousProposalRepository>;
  router?: jest.Mocked<IdaeriRouterPort>;
  slack?: jest.Mocked<
    Pick<SlackService, 'postProposalMessage' | 'closeProposalCard'>
  >;
  ttlMs?: number;
  transitionFromPendingResult?: boolean;
  env?: Record<string, string>;
  agentRunRepository?: SweepReviewLedger;
} = {}): {
  service: SubconsciousProposalService;
  repository: jest.Mocked<SubconsciousProposalRepository>;
  router: jest.Mocked<IdaeriRouterPort>;
  slack: jest.Mocked<
    Pick<SlackService, 'postProposalMessage' | 'closeProposalCard'>
  >;
  agentRunRepository: SweepReviewLedger;
} => {
  const resolvedRepository =
    repository ?? buildRepository(buildRecord(), transitionFromPendingResult);
  const configService = buildConfigService(ttlMs, env);
  const resolvedAgentRunRepository =
    agentRunRepository ?? buildAgentRunRepository();
  const service = new SubconsciousProposalService(
    resolvedRepository,
    router,
    stubOf<SlackService>(slack),
    configService,
    stubOf<AgentRunRepositoryPort>(resolvedAgentRunRepository),
  );
  return {
    service,
    repository: resolvedRepository,
    router,
    slack,
    agentRunRepository: resolvedAgentRunRepository,
  };
};

// ── shouldEmit ─────────────────────────────────────────────────────────────

describe('SubconsciousProposalService.shouldEmit', () => {
  const SUCCEEDED_PUBLISHED: LatestSweepReview = {
    status: 'SUCCEEDED',
    startedAt: new Date('2026-06-26T08:00:00.000Z'),
    dryRun: false,
    isDraft: false,
    errorCode: null,
  };

  it('스윕이 이미 리뷰·게시한 PR 이면 false', async () => {
    const { service, repository } = buildService({
      agentRunRepository: buildAgentRunRepository(SUCCEEDED_PUBLISHED),
    });

    const result = await service.shouldEmit({
      ownerUserId: OWNER,
      decision: buildDecision(),
    });

    expect(result).toBe(false);
    // 스윕 판정에서 걸렸으면 중복 조회까지 갈 필요가 없다.
    expect(repository.hasProposedSince).not.toHaveBeenCalled();
  });

  it('스윕이 연습 모드(dryRun)로 끝난 PR 이면 게시가 없었으므로 true', async () => {
    const { service } = buildService({
      agentRunRepository: buildAgentRunRepository({
        ...SUCCEEDED_PUBLISHED,
        dryRun: true,
      }),
    });

    const result = await service.shouldEmit({
      ownerUserId: OWNER,
      decision: buildDecision(),
    });

    expect(result).toBe(true);
  });

  it('스윕 리뷰가 실패로 끝났으면 true', async () => {
    const { service } = buildService({
      agentRunRepository: buildAgentRunRepository({
        ...SUCCEEDED_PUBLISHED,
        status: 'FAILED',
      }),
    });

    const result = await service.shouldEmit({
      ownerUserId: OWNER,
      decision: buildDecision(),
    });

    expect(result).toBe(true);
  });

  it('스윕이 리뷰한 적 없는 PR 이면 true (스윕 대상 밖 PR 의 리뷰 경로 보존)', async () => {
    const { service } = buildService({
      agentRunRepository: buildAgentRunRepository(null),
    });

    const result = await service.shouldEmit({
      ownerUserId: OWNER,
      decision: buildDecision(),
    });

    expect(result).toBe(true);
  });

  // 게이트 파서는 아무 AgentType 이나 통과시킨다 — 카드 담당 목록 밖이면 원장 조회 전에 끊는다.
  it.each(['PM', 'WORK_REVIEWER'])(
    '카드 대상이 아닌 워커(%s) 는 카드를 만들지 않는다',
    async (agentType) => {
      const agentRunRepository = buildAgentRunRepository(SUCCEEDED_PUBLISHED);
      const { service, repository } = buildService({ agentRunRepository });

      const result = await service.shouldEmit({
        ownerUserId: OWNER,
        decision: buildDecision({
          suggestedAgentType: agentType as AgentType,
          changeKey: 'notion:page:abc',
        }),
      });

      expect(result).toBe(false);
      expect(agentRunRepository.findLatestSweepReview).not.toHaveBeenCalled();
      expect(repository.hasProposedSince).not.toHaveBeenCalled();
    },
  );

  it('같은 대상을 금지 기간 안에 이미 제안했으면 false (응답 여부와 무관)', async () => {
    const repository = buildRepository();
    repository.hasProposedSince.mockResolvedValue(true);
    const { service } = buildService({ repository });

    const result = await service.shouldEmit({
      ownerUserId: OWNER,
      decision: buildDecision(),
    });

    expect(result).toBe(false);
  });

  // 이 테스트가 고정하는 것은 "판정 창이 카드 TTL 과 분리됐다" 는 사실이다.
  // TTL 안쪽 PENDING 만 세던 동안 카드가 만료·응답으로 PENDING 을 벗어나면 같은 대상이 다시
  // 통과했고, PR 한 건에 제안이 17회까지 갔다(2026-09-18 실측 #52). TTL 을 1시간으로 줘도
  // 판정 창은 재제안 금지 기간을 따라야 한다.
  it('중복 판정 창은 카드 TTL 이 아니라 재제안 금지 기간(30일)을 쓴다', async () => {
    const repository = buildRepository();
    const { service } = buildService({ repository, ttlMs: 3_600_000 });

    await service.shouldEmit({
      ownerUserId: OWNER,
      decision: buildDecision(),
    });

    const [, , createdAfter] = repository.hasProposedSince.mock.calls[0]!;
    const elapsedMs = Date.now() - (createdAfter as Date).getTime();
    const blockWindowMs = 30 * 24 * 60 * 60 * 1000;
    expect(elapsedMs).toBeGreaterThanOrEqual(blockWindowMs);
    expect(elapsedMs).toBeLessThan(blockWindowMs + 5_000);
  });
});

// ── emit ───────────────────────────────────────────────────────────────────

describe('SubconsciousProposalService.emit', () => {
  it('PENDING proposal 생성 후 Slack DM 발송 → channelId/ts 저장', async () => {
    const { service, repository, slack } = buildService();
    await service.emit({
      ownerUserId: OWNER,
      change: buildChange(),
      decision: buildDecision(),
    });

    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerUserId: OWNER,
        suggestedAgentType: 'CODE_REVIEWER',
      }),
    );
    expect(slack.postProposalMessage).toHaveBeenCalledWith(
      expect.objectContaining({ target: OWNER, proposalId: 1 }),
    );
    expect(repository.attachSlackMessage).toHaveBeenCalledWith(
      1,
      'C-dm',
      '1234.5678',
    );
  });

  it('Slack 발송 실패해도 proposal DB row 는 살아남는다 (graceful)', async () => {
    const repository = buildRepository();
    const slack = buildSlackService();
    slack.postProposalMessage.mockRejectedValueOnce(
      new Error('Slack 봇 비활성'),
    );
    const { service } = buildService({ repository, slack });

    await expect(
      service.emit({
        ownerUserId: OWNER,
        change: buildChange(),
        decision: buildDecision(),
      }),
    ).resolves.toBeUndefined();

    expect(repository.create).toHaveBeenCalled();
    expect(repository.attachSlackMessage).not.toHaveBeenCalled();
  });

  it('origin 을 지정하지 않으면 GATE, 표본이면 DROP_SAMPLE 로 저장한다', async () => {
    const { service, repository } = buildService();
    await service.emit({
      ownerUserId: OWNER,
      change: buildChange(),
      decision: buildDecision(),
    });
    await service.emit({
      ownerUserId: OWNER,
      change: buildChange(),
      decision: buildDecision(),
      origin: 'DROP_SAMPLE',
    });

    expect(repository.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ origin: 'GATE' }),
    );
    expect(repository.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ origin: 'DROP_SAMPLE' }),
    );
  });

  it('countDropSamplesSince 는 DROP_SAMPLE origin 만 센다', async () => {
    const repository = buildRepository();
    repository.countByOriginSince.mockResolvedValue(2);
    const { service } = buildService({ repository });
    const since = new Date('2026-10-01T15:00:00Z');

    await expect(service.countDropSamplesSince(OWNER, since)).resolves.toBe(2);
    expect(repository.countByOriginSince).toHaveBeenCalledWith(
      OWNER,
      'DROP_SAMPLE',
      since,
    );
  });
});

// ── apply ──────────────────────────────────────────────────────────────────

describe('SubconsciousProposalService.apply', () => {
  it('owner + PENDING + TTL 통과 → DISPATCHED 전이 + router.dispatch 호출', async () => {
    const repository = buildRepository(buildRecord(), true);
    const router = buildRouter();
    const { service } = buildService({ repository, router });

    const result = await service.apply(1, OWNER, NOW);

    expect(repository.transitionFromPending).toHaveBeenCalledWith(
      1,
      'DISPATCHED',
      expect.any(Date),
    );
    expect(router.dispatch).toHaveBeenCalledTimes(1);
    // 반환값은 워커 산출물(formattedText)이다 — publish:false 로 GitHub 게시를 끊은 뒤
    // 사용자가 리뷰 내용을 보는 유일한 경로라 요약 문구로 덮어쓰지 않는다.
    expect(result).toBe('done');
  });

  it('CODE_REVIEWER + github:pr key → dispatch text 는 key 에서 복원한 PR 참조(owner/repo#num)', async () => {
    const repository = buildRepository(buildRecord(), true);
    const router = buildRouter();
    const { service } = buildService({ repository, router });

    await service.apply(1, OWNER, NOW);

    // review-pr 은 text 에서 PR 참조를 파싱한다 — 사람용 요약('PR #1 opened')이 아니라
    // 안정 키에서 'github:pr:' 접두어를 벗긴 'owner/repo#1' 을 넘겨야 파싱된다.
    expect(router.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'owner/repo#1' }),
    );
  });

  it('워커가 빈 formattedText 를 주면 종전 요약 문구로 떨어진다 (응답이 통째로 비는 것 방지)', async () => {
    const repository = buildRepository(buildRecord(), true);
    const router = buildRouter();
    router.dispatch.mockResolvedValue({
      agentRunId: 42,
      workerType: 'CODE_REVIEWER' as AgentType,
      output: {},
      modelUsed: 'claude',
      formattedText: '   ',
    });

    const { service } = buildService({ repository, router });

    const result = await service.apply(
      1,
      OWNER,
      new Date('2026-06-26T09:30:00.000Z'),
    );

    expect(result).toContain('CODE_REVIEWER');
  });

  it('카드 경로는 publish:false 로 dispatch 한다 (협의되지 않은 봇 코멘트 차단)', async () => {
    const repository = buildRepository(buildRecord(), true);
    const router = buildRouter();
    const { service } = buildService({ repository, router });

    await service.apply(1, OWNER, new Date('2026-06-26T09:30:00.000Z'));

    expect(router.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ publish: false }),
    );
  });

  // 목록을 좁히기 전에 만든 카드를 눌러도 Notion 체크인·회고가 써지지 않아야 한다.
  it.each(['PM', 'WORK_REVIEWER'])(
    '카드 대상이 아닌 워커(%s) 카드 → PRECONDITION_FAILED, 상태 전이·dispatch 없음',
    async (agentType) => {
      const repository = buildRepository(
        buildRecord({ suggestedAgentType: agentType as AgentType }),
        true,
      );
      const router = buildRouter();
      const { service } = buildService({ repository, router });

      await expect(service.apply(1, OWNER, NOW)).rejects.toMatchObject({
        status: DomainStatus.PRECONDITION_FAILED,
      });
      expect(repository.transitionFromPending).not.toHaveBeenCalled();
      expect(router.dispatch).not.toHaveBeenCalled();
    },
  );

  it('CODE_REVIEWER + 비 github:pr key(notion) → PR 참조 대신 요약을 전달', async () => {
    const notionChange: StateChange = {
      sourceId: 'notion',
      kind: 'added',
      item: {
        key: 'notion:page-abc',
        fingerprint: 'def',
        summary: '스프린트 회고 준비',
      },
    };
    const repository = buildRepository(
      buildRecord({
        suggestedAgentType: AgentType.CODE_REVIEWER,
        changeKey: 'notion:page-abc',
        contextJson: { change: notionChange },
      }),
      true,
    );
    const router = buildRouter();
    const { service } = buildService({ repository, router });

    await service.apply(1, OWNER, NOW);

    expect(router.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ text: '스프린트 회고 준비' }),
    );
    expect(router.dispatch.mock.calls[0][0]).not.toHaveProperty(
      'prReferenceHint',
    );
  });

  it('다른 사용자가 apply → FORBIDDEN 예외, status 변경 없음, dispatch 없음', async () => {
    const repository = buildRepository(buildRecord({ ownerUserId: OWNER }));
    const router = buildRouter();
    const { service } = buildService({ repository, router });

    await expect(service.apply(1, OTHER_USER, NOW)).rejects.toMatchObject({
      status: DomainStatus.FORBIDDEN,
    });
    expect(repository.markStatus).not.toHaveBeenCalled();
    expect(router.dispatch).not.toHaveBeenCalled();
  });

  it('이미 DISPATCHED 인 proposal → PRECONDITION_FAILED, dispatch 없음', async () => {
    const repository = buildRepository(buildRecord({ status: 'DISPATCHED' }));
    const router = buildRouter();
    const { service } = buildService({ repository, router });

    await expect(service.apply(1, OWNER, NOW)).rejects.toMatchObject({
      status: DomainStatus.PRECONDITION_FAILED,
    });
    expect(router.dispatch).not.toHaveBeenCalled();
  });

  it('owner + PENDING + TTL 통과이나 transitionFromPending 이 false (경쟁 조건) → PRECONDITION_FAILED, dispatch 없음', async () => {
    const repository = buildRepository(buildRecord(), false);
    const router = buildRouter();
    const { service } = buildService({ repository, router });

    await expect(service.apply(1, OWNER, NOW)).rejects.toMatchObject({
      status: DomainStatus.PRECONDITION_FAILED,
    });
    expect(router.dispatch).not.toHaveBeenCalled();
  });

  it('TTL 초과 → PRECONDITION_FAILED, dispatch 없음', async () => {
    // createdAt NOW-2h, ttlMs 1h → 만료
    const createdAt = new Date(NOW.getTime() - 2 * 3_600_000);
    const repository = buildRepository(buildRecord({ createdAt }));
    const router = buildRouter();
    const { service } = buildService({ repository, router, ttlMs: 3_600_000 });

    await expect(service.apply(1, OWNER, NOW)).rejects.toMatchObject({
      status: DomainStatus.PRECONDITION_FAILED,
    });
    expect(router.dispatch).not.toHaveBeenCalled();
    expect(repository.markStatus).not.toHaveBeenCalled();
  });

  it('proposal 미존재 → NOT_FOUND', async () => {
    const repository = buildRepository(null);
    const { service } = buildService({ repository });

    await expect(service.apply(999, OWNER, NOW)).rejects.toMatchObject({
      status: DomainStatus.NOT_FOUND,
    });
  });

  it('apply 예외는 SubconsciousProposalException 인스턴스', async () => {
    const repository = buildRepository(null);
    const { service } = buildService({ repository });

    const error = await service.apply(999, OWNER, NOW).catch((e) => e);
    expect(error).toBeInstanceOf(SubconsciousProposalException);
  });
});

// ── dismiss ────────────────────────────────────────────────────────────────

describe('SubconsciousProposalService.dismiss', () => {
  it('owner + PENDING → DISMISSED 전이', async () => {
    const repository = buildRepository(buildRecord(), true);
    const { service } = buildService({ repository });

    await service.dismiss(1, OWNER);

    expect(repository.transitionFromPending).toHaveBeenCalledWith(
      1,
      'DISMISSED',
      expect.any(Date),
    );
  });

  it('다른 사용자가 dismiss → FORBIDDEN, status 변경 없음', async () => {
    const repository = buildRepository(buildRecord({ ownerUserId: OWNER }));
    const { service } = buildService({ repository });

    await expect(service.dismiss(1, OTHER_USER)).rejects.toMatchObject({
      status: DomainStatus.FORBIDDEN,
    });
    expect(repository.markStatus).not.toHaveBeenCalled();
  });

  it('이미 DISMISSED 인 proposal → PRECONDITION_FAILED', async () => {
    const repository = buildRepository(buildRecord({ status: 'DISMISSED' }));
    const { service } = buildService({ repository });

    await expect(service.dismiss(1, OWNER)).rejects.toMatchObject({
      status: DomainStatus.PRECONDITION_FAILED,
    });
    expect(repository.markStatus).not.toHaveBeenCalled();
  });

  // 버튼을 누른 사람에게 그대로 보이는 문구다. 코드값(EXPIRED 등)이 찍히면 왜 안 눌리는지 알 수 없다.
  it.each([
    ['DISPATCHED', '이미 실행한 제안'],
    ['DISMISSED', '무시한 제안'],
    ['EXPIRED', '만료된 제안'],
    ['SUPERSEDED', 'PR 리뷰 스윕이 이미 처리한 제안'],
  ] as const)(
    '이미 %s 인 proposal 은 실행·무시 모두 상태별 한국어 안내를 낸다',
    async (status, label) => {
      const repository = buildRepository(buildRecord({ status }));
      const { service } = buildService({ repository });
      const expected = {
        status: DomainStatus.PRECONDITION_FAILED,
        message: `Proposal 이 이미 처리됐습니다 (${label}).`,
      };

      await expect(service.dismiss(1, OWNER)).rejects.toMatchObject(expected);
      await expect(service.apply(1, OWNER, NOW)).rejects.toMatchObject(
        expected,
      );
    },
  );

  it('proposal 미존재 → NOT_FOUND', async () => {
    const repository = buildRepository(null);
    const { service } = buildService({ repository });

    await expect(service.dismiss(999, OWNER)).rejects.toMatchObject({
      status: DomainStatus.NOT_FOUND,
    });
  });
});

// 카드는 생성 시점엔 중복이 아니었다가 스윕이 같은 PR 을 리뷰하면서 무의미해진다
// (실측 2026-09-09 PR #149: 15초 차). 생성 시점 판정으로는 못 막는 창을 사후로 닫는지 본다.
describe('SubconsciousProposalService.dismissSweptPending', () => {
  const SUCCEEDED_PUBLISHED: LatestSweepReview = {
    status: 'SUCCEEDED',
    startedAt: new Date('2026-06-26T08:00:00.000Z'),
    dryRun: false,
    isDraft: false,
    errorCode: null,
  };

  it('스윕이 리뷰·게시한 PR 의 미응답 카드를 SUPERSEDED 로 닫고 닫은 수를 돌려준다 — 사용자 거절(DISMISSED)과 구분한다', async () => {
    const repository = buildRepository();
    repository.listPending.mockResolvedValue([buildRecord()]);

    const { service } = buildService({
      repository,
      agentRunRepository: buildAgentRunRepository(SUCCEEDED_PUBLISHED),
    });

    const dismissed = await service.dismissSweptPending(OWNER);

    expect(dismissed).toBe(1);
    expect(repository.transitionFromPending).toHaveBeenCalledWith(
      1,
      'SUPERSEDED',
      expect.any(Date),
    );
  });

  it('스윕 기록이 없는 PR 의 카드는 건드리지 않는다 (스윕이 조회하지 않는 PR 의 리뷰 경로 보존)', async () => {
    const repository = buildRepository();
    repository.listPending.mockResolvedValue([buildRecord()]);

    const { service } = buildService({
      repository,
      agentRunRepository: buildAgentRunRepository(null),
    });

    const dismissed = await service.dismissSweptPending(OWNER);

    expect(dismissed).toBe(0);
    expect(repository.transitionFromPending).not.toHaveBeenCalled();
  });

  it('연습 모드(dryRun)로 끝난 리뷰는 게시가 없었으므로 카드를 유지한다', async () => {
    const repository = buildRepository();
    repository.listPending.mockResolvedValue([buildRecord()]);

    const { service } = buildService({
      repository,
      agentRunRepository: buildAgentRunRepository({
        ...SUCCEEDED_PUBLISHED,
        dryRun: true,
      }),
    });

    expect(await service.dismissSweptPending(OWNER)).toBe(0);
    expect(repository.transitionFromPending).not.toHaveBeenCalled();
  });

  it('CODE_REVIEWER 가 아닌 제안은 스윕 대상이 아니므로 원장을 조회하지 않는다', async () => {
    const repository = buildRepository();
    repository.listPending.mockResolvedValue([
      buildRecord({ suggestedAgentType: 'WORK_REVIEWER' as AgentType }),
    ]);

    const { service, agentRunRepository } = buildService({
      repository,
      agentRunRepository: buildAgentRunRepository(SUCCEEDED_PUBLISHED),
    });

    expect(await service.dismissSweptPending(OWNER)).toBe(0);
    expect(agentRunRepository.findLatestSweepReview).not.toHaveBeenCalled();
    expect(repository.transitionFromPending).not.toHaveBeenCalled();
  });

  it('스윕 처리로 닫은 카드는 Slack 카드도 버튼을 걷어 닫는다 (활성 버튼 잔존 방지)', async () => {
    const repository = buildRepository();
    repository.listPending.mockResolvedValue([
      buildRecord({ slackChannelId: 'C-dm', slackMessageTs: '1234.5678' }),
    ]);
    const slack = buildSlackService();

    const { service } = buildService({
      repository,
      slack,
      agentRunRepository: buildAgentRunRepository(SUCCEEDED_PUBLISHED),
    });

    await service.dismissSweptPending(OWNER);

    expect(slack.closeProposalCard).toHaveBeenCalledWith({
      channelId: 'C-dm',
      messageTs: '1234.5678',
      text: expect.stringContaining('닫혔습니다'),
    });
  });

  it('Slack 좌표가 없는 카드(발송 실패로 미기록)는 갱신을 시도하지 않는다', async () => {
    const repository = buildRepository();
    repository.listPending.mockResolvedValue([
      buildRecord({ slackChannelId: null, slackMessageTs: null }),
    ]);
    const slack = buildSlackService();

    const { service } = buildService({
      repository,
      slack,
      agentRunRepository: buildAgentRunRepository(SUCCEEDED_PUBLISHED),
    });

    expect(await service.dismissSweptPending(OWNER)).toBe(1);
    expect(slack.closeProposalCard).not.toHaveBeenCalled();
  });

  it('만료 카드를 판정 전에 일괄 종료한다 — 선두 점유로 뒤쪽이 영구히 안 닫히는 것 방지', async () => {
    const repository = buildRepository();
    // 만료분은 updateMany 로 이미 닫혔으므로 listPending 은 TTL 안쪽 카드만 돌려준다.
    repository.expirePendingOlderThan.mockResolvedValue(22);
    repository.listPending.mockResolvedValue([buildRecord()]);

    const { service } = buildService({
      repository,
      ttlMs: 86_400_000,
      agentRunRepository: buildAgentRunRepository(SUCCEEDED_PUBLISHED),
    });

    const closed = await service.dismissSweptPending(OWNER);

    // 만료 22 + 스윕 처리 1. 만료 종료가 상한(50)을 먹지 않으므로 같은 회차에 둘 다 닫힌다.
    expect(closed).toBe(23);
    expect(repository.expirePendingOlderThan).toHaveBeenCalledWith(
      OWNER,
      expect.any(Date),
    );
    expect(repository.transitionFromPending).toHaveBeenCalledTimes(1);
  });

  it('만료 종료는 listPending 조회보다 먼저 일어난다 (선두 점유 제거가 판정에 반영되도록)', async () => {
    const repository = buildRepository();
    const order: string[] = [];
    repository.expirePendingOlderThan.mockImplementation(() => {
      order.push('expire');
      return Promise.resolve(3);
    });
    repository.listPending.mockImplementation(() => {
      order.push('list');
      return Promise.resolve([]);
    });

    const { service } = buildService({ repository });

    await service.dismissSweptPending(OWNER);

    expect(order).toEqual(['expire', 'list']);
  });

  it('한 회차 판정 상한(50건)을 넘는 카드는 다음 회차로 넘긴다 (tick 이 늘어져 stalled 되는 것 방지)', async () => {
    const repository = buildRepository();
    repository.listPending.mockResolvedValue(
      Array.from({ length: 60 }, (_, index) => buildRecord({ id: index + 1 })),
    );

    const { service, agentRunRepository } = buildService({
      repository,
      agentRunRepository: buildAgentRunRepository(SUCCEEDED_PUBLISHED),
    });

    expect(await service.dismissSweptPending(OWNER)).toBe(50);
    expect(agentRunRepository.findLatestSweepReview).toHaveBeenCalledTimes(50);
  });

  it('사용자가 방금 눌러 PENDING 을 벗어난 카드는 되돌리지 않는다 (전이 실패는 세지 않는다)', async () => {
    const repository = buildRepository(buildRecord(), false);
    repository.listPending.mockResolvedValue([buildRecord()]);

    const { service } = buildService({
      repository,
      agentRunRepository: buildAgentRunRepository(SUCCEEDED_PUBLISHED),
    });

    expect(await service.dismissSweptPending(OWNER)).toBe(0);
    expect(repository.transitionFromPending).toHaveBeenCalledTimes(1);
  });
});
