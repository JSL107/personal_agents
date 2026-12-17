import { ConfigService } from '@nestjs/config';

import { stubOf } from '../../common/testing/stub.helper';
import { AuthorPullRequestSignals } from '../../github/domain/author-pr-signals.type';
import { GithubClientPort } from '../../github/domain/port/github-client.port';
import { ScheduleRepositoryPort } from '../domain/port/schedule.repository.port';
import { ScheduleSource } from '../domain/schedule.type';
import { buildScheduleItemRecord } from '../domain/schedule-item.fixture';
import { ResolveWorkTurnsUsecase } from './resolve-work-turns.usecase';

const url = (number: number): string => `https://github.com/a/b/pull/${number}`;
const signal = (
  number: number,
  overrides: Partial<AuthorPullRequestSignals> = {},
): AuthorPullRequestSignals => ({
  ref: { repo: 'a/b', number },
  open: true,
  draft: false,
  mergeableState: 'clean',
  isApproved: false,
  pendingReviewers: [],
  changesRequestedBy: [],
  observed: true,
  ...overrides,
});
const now = new Date('2026-11-04T03:00:00Z');

describe('ResolveWorkTurnsUsecase', () => {
  const repository = { findOpenLinkedPullRequestUrls: jest.fn() };
  const github = {
    fetchAuthorPullRequestSignals: jest.fn(),
    fetchReviewWaits: jest.fn(),
  };
  // 개인 레포 판별 설정. a/b 는 회사 저장소, me/* 는 소유자 규칙, org/side 는 PERSONAL_REPOS 예외로 개인이다.
  // resetAllMocks 가 지우지 않게 jest.fn 이 아닌 함수로 둔다.
  const settings: Record<string, string> = {
    IMPACT_REPORT_GITHUB_AUTHOR: 'me',
    PERSONAL_REPOS: 'org/side',
  };
  const usecase = new ResolveWorkTurnsUsecase(
    stubOf<ScheduleRepositoryPort>(repository),
    stubOf<GithubClientPort>(github),
    stubOf<ConfigService>({ get: (key: string) => settings[key] }),
  );
  const prItem = (repo: string, number: number) =>
    buildScheduleItemRecord({
      id: number,
      source: ScheduleSource.GITHUB_PR,
      sourceKey: `https://github.com/${repo}/pull/${number}`,
    });
  beforeEach(() => {
    jest.resetAllMocks();
    repository.findOpenLinkedPullRequestUrls.mockResolvedValue(new Map());
    github.fetchAuthorPullRequestSignals.mockResolvedValue([]);
    github.fetchReviewWaits.mockResolvedValue([]);
  });
  it('연결 PR이 없는 일정도 수집된 내용의 판본을 발급하고 내용이 바뀌면 갱신한다', async () => {
    const item = buildScheduleItemRecord({
      id: 19,
      title: '노션 업무',
      source: ScheduleSource.NOTION_TASK,
      sourceStatus: '진행 중',
    });
    const first = await usecase.execute({ items: [item], now });
    const second = await usecase.execute({
      items: [{ ...item, sourceStatus: '완료' }],
      now,
    });
    expect(first.get(19)).toMatchObject({
      turn: 'UNKNOWN',
      observed: true,
      signalRevision: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(second.get(19)?.signalRevision).not.toBe(
      first.get(19)?.signalRevision,
    );
  });
  it('PR 상세의 묶음 근거를 해당 일정과 원본 PR에 연결한다', async () => {
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, {
        groupEvidence: {
          title: '쿠폰(개발)',
          body: '변경 설명',
          baseRef: 'dev',
        },
      }),
    ]);
    const result = await usecase.execute({ items: [prItem('a/b', 1)], now });
    expect(result.get(1)?.groupEvidence).toEqual([
      {
        ref: { repo: 'a/b', number: 1 },
        title: '쿠폰(개발)',
        body: '변경 설명',
        baseRef: 'dev',
      },
    ]);
  });
  it('연결 PR 모두 관측된 경우에만 순서와 무관한 합성 신호 판본을 낸다', async () => {
    repository.findOpenLinkedPullRequestUrls.mockResolvedValue(
      new Map([[1, [url(1), url(2)]]]),
    );
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { signalRevision: 'a', pendingReviewers: ['kim'] }),
      signal(2, { signalRevision: 'b', draft: true }),
    ]);
    const first = await usecase.execute({
      items: [buildScheduleItemRecord()],
      now,
    });
    expect(first.get(1)?.signalRevision).toMatch(/^[a-f0-9]{64}$/);
    repository.findOpenLinkedPullRequestUrls.mockResolvedValue(
      new Map([[1, [url(2), url(1)]]]),
    );
    const reordered = await usecase.execute({
      items: [buildScheduleItemRecord()],
      now,
    });
    expect(reordered.get(1)?.signalRevision).toBe(first.get(1)?.signalRevision);
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { observed: false }),
      signal(2, { signalRevision: 'b', draft: true }),
    ]);
    const incomplete = await usecase.execute({
      items: [buildScheduleItemRecord()],
      now,
    });
    expect(incomplete.get(1)?.signalRevision).toBeUndefined();
  });
  it.each([
    ['소유자 = 작성자', 'me/tool'],
    ['PERSONAL_REPOS 예외', 'org/side'],
  ])(
    '개인 레포(%s)에서 리뷰어·승인 없이 열린 PR 은 내 차례 머지 대기다',
    async (_, repo) => {
      github.fetchAuthorPullRequestSignals.mockResolvedValue([
        signal(7, {
          ref: { repo, number: 7 },
          lastAuthorActivityAt: '2026-11-03T03:00:00Z',
        }),
      ]);
      const result = await usecase.execute({ items: [prItem(repo, 7)], now });
      expect(result.get(7)).toEqual({
        turn: 'MY_TURN',
        reason: '머지 대기',
        observed: true,
        wait: null,
      });
    },
  );
  it.each([
    ['behind', 'MY_TURN', '브랜치 갱신 필요'],
    ['blocked', 'UNKNOWN', null],
    ['unknown', 'UNKNOWN', null],
  ] as const)(
    '개인 레포라도 병합 상태가 %s 면 바로 머지할 수 없어 %s/%s 다',
    async (mergeableState, turn, reason) => {
      github.fetchAuthorPullRequestSignals.mockResolvedValue([
        signal(7, {
          ref: { repo: 'me/tool', number: 7 },
          mergeableState,
          lastAuthorActivityAt: '2026-11-03T03:00:00Z',
        }),
      ]);
      const result = await usecase.execute({
        items: [prItem('me/tool', 7)],
        now,
      });
      expect(result.get(7)).toEqual(expect.objectContaining({ turn, reason }));
    },
  );
  it('개인 레포여도 draft·리뷰어 지정은 그 사유를 따르고, 회사 레포는 근거가 없으면 보류한다', async () => {
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { ref: { repo: 'me/tool', number: 1 }, draft: true }),
      signal(2, {
        ref: { repo: 'me/tool', number: 2 },
        pendingReviewers: ['kim'],
      }),
      signal(3, { ref: { repo: 'a/b', number: 3 } }),
    ]);
    const result = await usecase.execute({
      items: [prItem('me/tool', 1), prItem('me/tool', 2), prItem('a/b', 3)],
      now,
    });
    expect(result.get(1)?.reason).toBe('드래프트');
    expect(result.get(2)).toEqual(
      expect.objectContaining({ turn: 'WAITING_OTHERS', reason: '리뷰 대기' }),
    );
    expect(result.get(3)).toEqual(
      expect.objectContaining({
        turn: 'UNKNOWN',
        reason: null,
      }),
    );
  });
  it('개인 레포 PR 이 14일 넘게 움직임이 없으면 머지 대기에 움직임 없음 라벨을 붙인다', async () => {
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(7, {
        ref: { repo: 'me/tool', number: 7 },
        lastAuthorActivityAt: '2026-10-21T03:00:00Z',
      }),
    ]);
    const result = await usecase.execute({
      items: [prItem('me/tool', 7)],
      now,
    });
    expect(result.get(7)).toEqual({
      turn: 'MY_TURN',
      reason: '머지 대기',
      observed: true,
      wait: { label: '14일째 움직임 없음', days: 14 },
    });
  });
  it('연결 PR 이 없는 업무는 UNKNOWN observed=true', async () => {
    const result = await usecase.execute({
      items: [buildScheduleItemRecord()],
      now,
    });
    expect(result.get(1)).toEqual({
      turn: 'UNKNOWN',
      reason: null,
      observed: true,
      wait: null,
      signalRevision: expect.any(String),
    });
  });
  it('연결 PR 중 하나라도 MY_TURN 이면 MY_TURN', async () => {
    repository.findOpenLinkedPullRequestUrls.mockResolvedValue(
      new Map([[1, [url(1), url(2)]]]),
    );
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { pendingReviewers: ['a'] }),
      signal(2, { draft: true }),
    ]);
    const result = await usecase.execute({
      items: [buildScheduleItemRecord()],
      now,
    });
    expect(result.get(1)).toEqual({
      turn: 'MY_TURN',
      reason: '드래프트',
      observed: true,
      wait: null,
    });
  });
  it('연결 PR 하나가 미관측이어도 관측된 MY_TURN 이 우선한다', async () => {
    repository.findOpenLinkedPullRequestUrls.mockResolvedValue(
      new Map([[1, [url(1), url(2)]]]),
    );
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { observed: false }),
      signal(2, { draft: true }),
    ]);
    const result = await usecase.execute({
      items: [buildScheduleItemRecord()],
      now,
    });
    expect(result.get(1)).toEqual({
      turn: 'MY_TURN',
      reason: '드래프트',
      observed: true,
      wait: null,
    });
  });
  it('닫힌 연결 PR은 빼고 열린 PR만 판정한다', async () => {
    repository.findOpenLinkedPullRequestUrls.mockResolvedValue(
      new Map([[1, [url(1), url(2)]]]),
    );
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { draft: true, open: false }),
      signal(2, { pendingReviewers: ['alice'] }),
    ]);
    const result = await usecase.execute({
      items: [buildScheduleItemRecord()],
      now,
    });
    expect(result.get(1)?.turn).toBe('WAITING_OTHERS');
  });
  it('연결 PR이 모두 닫혔으면 관측된 UNKNOWN이다', async () => {
    repository.findOpenLinkedPullRequestUrls.mockResolvedValue(
      new Map([[1, [url(1)]]]),
    );
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { open: false, signalRevision: 'closed-revision' }),
    ]);
    const result = await usecase.execute({
      items: [buildScheduleItemRecord()],
      now,
    });
    expect(result.get(1)).toEqual({
      turn: 'UNKNOWN',
      reason: null,
      observed: true,
      wait: null,
    });
  });
  it('연결 PR 이 모두 WAITING 이면 WAITING', async () => {
    repository.findOpenLinkedPullRequestUrls.mockResolvedValue(
      new Map([[1, [url(1), url(2)]]]),
    );
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { pendingReviewers: ['a'] }),
      signal(2, { pendingReviewers: ['b'] }),
    ]);
    github.fetchReviewWaits.mockResolvedValue([
      {
        ref: { repo: 'a/b', number: 1 },
        waits: [{ reviewer: 'a', requestedAt: '2026-11-01T00:00:00Z' }],
        complete: true,
      },
      { ref: { repo: 'a/b', number: 2 }, waits: [], complete: true },
    ]);
    const result = await usecase.execute({
      items: [buildScheduleItemRecord()],
      now,
    });
    expect(result.get(1)).toEqual({
      turn: 'WAITING_OTHERS',
      reason: '리뷰 대기',
      observed: true,
      wait: { label: '리뷰 요청 후 4일째 답 없음', days: 4 },
      reviewers: ['a', 'b'],
    });
  });
  it('모든 신호 조회가 실패하면 예외 없이 미관측 UNKNOWN', async () => {
    github.fetchAuthorPullRequestSignals.mockRejectedValue(
      new Error('failure'),
    );
    const result = await usecase.execute({
      items: [
        buildScheduleItemRecord({
          source: ScheduleSource.GITHUB_PR,
          sourceKey: url(1),
        }),
      ],
      now,
    });
    expect(result.get(1)).toEqual({
      turn: 'UNKNOWN',
      reason: null,
      observed: false,
      wait: null,
    });
  });
  it('WAITING 인 PR 에만 현재 pendingReviewers 를 전달한다', async () => {
    repository.findOpenLinkedPullRequestUrls.mockResolvedValue(
      new Map([[1, [url(1), url(2)]]]),
    );
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { pendingReviewers: ['alice'] }),
      signal(2, { draft: true }),
    ]);
    await usecase.execute({ items: [buildScheduleItemRecord()], now });
    expect(github.fetchReviewWaits).toHaveBeenCalledWith([
      { ref: { repo: 'a/b', number: 1 }, pendingReviewers: ['alice'] },
    ]);
  });
  it('PR 업무는 연결 목록 대신 자신의 sourceKey 를 사용한다', async () => {
    repository.findOpenLinkedPullRequestUrls.mockResolvedValue(
      new Map([[1, [url(2)]]]),
    );
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { draft: true }),
    ]);
    const result = await usecase.execute({
      items: [
        buildScheduleItemRecord({
          source: ScheduleSource.GITHUB_PR,
          sourceKey: url(1),
        }),
      ],
      now,
    });
    expect(github.fetchAuthorPullRequestSignals).toHaveBeenCalledWith([
      { repo: 'a/b', number: 1 },
    ]);
    expect(result.get(1)?.turn).toBe('MY_TURN');
  });
  it('차례를 모르는 PR 과 리뷰 대기 PR 이 섞이면 전체 차례를 보류한다', async () => {
    repository.findOpenLinkedPullRequestUrls.mockResolvedValue(
      new Map([[1, [url(1), url(2)]]]),
    );
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1),
      signal(2, { pendingReviewers: ['a'] }),
    ]);
    const result = await usecase.execute({
      items: [buildScheduleItemRecord()],
      now,
    });
    expect(result.get(1)).toEqual({
      turn: 'UNKNOWN',
      reason: null,
      observed: true,
      wait: null,
    });
  });
  it('리뷰어·승인 없이 열린 PR 은 차례를 보류하고 대기 이력은 묻지 않는다', async () => {
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { lastAuthorActivityAt: '2026-11-03T03:00:00Z' }),
    ]);
    const result = await usecase.execute({
      items: [
        buildScheduleItemRecord({
          source: ScheduleSource.GITHUB_PR,
          sourceKey: url(1),
        }),
      ],
      now,
    });
    expect(result.get(1)).toEqual({
      turn: 'UNKNOWN',
      reason: null,
      observed: true,
      wait: null,
    });
    expect(github.fetchReviewWaits).not.toHaveBeenCalled();
  });
  it('대기 이력 조회 예외여도 남 기다림은 유지하고 기간만 뺀다', async () => {
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { pendingReviewers: ['a'] }),
    ]);
    github.fetchReviewWaits.mockRejectedValue(new Error('failure'));
    const result = await usecase.execute({
      items: [
        buildScheduleItemRecord({
          source: ScheduleSource.GITHUB_PR,
          sourceKey: url(1),
        }),
      ],
      now,
    });
    expect(result.get(1)).toEqual({
      turn: 'WAITING_OTHERS',
      reason: '리뷰 대기',
      observed: true,
      wait: { label: '리뷰 대기', days: null },
      reviewers: ['a'],
    });
  });
  it('연결 조회 실패는 자체 PR 판정을 막지 않는다', async () => {
    repository.findOpenLinkedPullRequestUrls.mockRejectedValue(
      new Error('database'),
    );
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { draft: true }),
    ]);
    const result = await usecase.execute({
      items: [
        buildScheduleItemRecord({
          id: 1,
          source: ScheduleSource.GITHUB_PR,
          sourceKey: url(1),
        }),
        buildScheduleItemRecord({ id: 2 }),
      ],
      now,
    });
    expect(result.get(1)?.turn).toBe('MY_TURN');
    expect(result.get(2)).toEqual({
      turn: 'UNKNOWN',
      reason: null,
      observed: false,
      wait: null,
    });
  });
  // 차례는 신호만으로 정해진다. 기다린 기간(타임라인)을 못 읽어도 남 기다림은 그대로이고 기간만 뺀다(spec §5).
  it('리뷰 이력을 못 읽으면 남 기다림은 유지하고 기간만 뺀다', async () => {
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { pendingReviewers: ['a'] }),
    ]);
    github.fetchReviewWaits.mockResolvedValue([
      { ref: { repo: 'a/b', number: 1 }, waits: [], complete: false },
    ]);
    const result = await usecase.execute({
      items: [
        buildScheduleItemRecord({
          source: ScheduleSource.GITHUB_PR,
          sourceKey: url(1),
        }),
      ],
      now,
    });
    expect(result.get(1)).toEqual({
      turn: 'WAITING_OTHERS',
      reason: '리뷰 대기',
      observed: true,
      wait: { label: '리뷰 대기', days: null },
      reviewers: ['a'],
    });
  });
  it('리뷰어 없는 PR 이 14일 이상 움직임이 없으면 UNKNOWN 에 일수 라벨을 붙인다', async () => {
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { lastAuthorActivityAt: '2026-10-21T03:00:00Z' }),
    ]);
    const result = await usecase.execute({
      items: [
        buildScheduleItemRecord({
          source: ScheduleSource.GITHUB_PR,
          sourceKey: url(1),
        }),
      ],
      now,
    });
    expect(result.get(1)).toEqual({
      turn: 'UNKNOWN',
      reason: null,
      observed: true,
      wait: { label: '14일째 움직임 없음', days: 14 },
    });
  });
  it('14일 이상 움직임 없는 초안도 MY_TURN 에 일수 라벨을 붙인다', async () => {
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { draft: true, lastAuthorActivityAt: '2026-10-21T03:00:00Z' }),
    ]);
    const result = await usecase.execute({
      items: [
        buildScheduleItemRecord({
          source: ScheduleSource.GITHUB_PR,
          sourceKey: url(1),
        }),
      ],
      now,
    });
    expect(result.get(1)).toEqual({
      turn: 'MY_TURN',
      reason: '드래프트',
      observed: true,
      wait: { label: '14일째 움직임 없음', days: 14 },
    });
  });
  it('13일째이거나 활동 시각을 모르면 움직임 없음 라벨을 붙이지 않는다', async () => {
    repository.findOpenLinkedPullRequestUrls.mockResolvedValue(
      new Map([[2, [url(2), url(3)]]]),
    );
    github.fetchAuthorPullRequestSignals.mockResolvedValue([
      signal(1, { lastAuthorActivityAt: '2026-10-22T03:00:00Z' }),
      signal(2, { lastAuthorActivityAt: '2026-09-01T03:00:00Z' }),
      signal(3),
    ]);
    const result = await usecase.execute({
      items: [
        buildScheduleItemRecord({
          source: ScheduleSource.GITHUB_PR,
          sourceKey: url(1),
        }),
        buildScheduleItemRecord({ id: 2 }),
      ],
      now,
    });
    expect(result.get(1)?.wait).toBeNull();
    expect(result.get(2)?.wait).toBeNull();
  });
});
