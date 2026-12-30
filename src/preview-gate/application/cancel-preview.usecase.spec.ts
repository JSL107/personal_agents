import { stubOf } from '../../common/testing/stub.helper';
import { ConsoleEventBus } from '../../console/application/console-event-bus.service';
import { PreviewActionRepositoryPort } from '../domain/port/preview-action.repository.port';
import {
  PREVIEW_CANCEL_REASON,
  PreviewCanceller,
} from '../domain/port/preview-canceller.port';
import { PreviewCardPort } from '../domain/port/preview-card.port';
import {
  PREVIEW_KIND,
  PREVIEW_STATUS,
  PreviewAction,
} from '../domain/preview-action.type';
import { PreviewActionErrorCode } from '../domain/preview-action-error-code.enum';
import { CancelPreviewUsecase } from './cancel-preview.usecase';

const buildPreview = (
  overrides: Partial<PreviewAction> = {},
): PreviewAction => ({
  id: 'p-1',
  slackUserId: 'U1',
  kind: PREVIEW_KIND.PM_WRITE_BACK,
  payload: {},
  status: PREVIEW_STATUS.PENDING,
  previewText: 'preview',
  expiresAt: new Date('2026-04-27T13:00:00.000Z'),
  createdAt: new Date('2026-04-27T11:00:00.000Z'),
  appliedAt: null,
  cancelledAt: null,
  slackChannelId: null,
  slackMessageTs: null,
  slackThreadTs: null,
  lastFailedAt: null,
  lastFailureReason: null,
  applyProgress: null,
  ...overrides,
});

const buildRepo = (
  preview: PreviewAction | null,
): jest.Mocked<PreviewActionRepositoryPort> => ({
  create: jest.fn(),
  findById: jest.fn().mockResolvedValue(preview),
  findLatestPendingForUser: jest.fn().mockResolvedValue(null),
  findPendingAnswerCandidates: jest.fn().mockResolvedValue([]),
  updatePayload: jest.fn(),
  clearContent: jest.fn().mockResolvedValue(undefined),
  findByPayloadValue: jest.fn().mockResolvedValue([]),
  countOutcomesByKind: jest.fn().mockResolvedValue([]),
  countByPayloadValue: jest.fn().mockResolvedValue(0),
  transition: jest.fn().mockImplementation(({ id, status }) =>
    // 실제 Prisma repo 는 업데이트된 전체 row 를 반환(kind/payload 보존). mock 도 동일하게.
    Promise.resolve(buildPreview({ ...(preview ?? {}), id, status })),
  ),
  transitionIfStatus: jest
    .fn()
    .mockImplementation(({ id, to }) =>
      Promise.resolve(buildPreview({ ...(preview ?? {}), id, status: to })),
    ),
  attachSlackMessage: jest.fn().mockResolvedValue(undefined),
  attachSlackThread: jest.fn().mockResolvedValue(undefined),
  recordApplyFailure: jest.fn().mockResolvedValue(undefined),
  beginApply: jest.fn().mockResolvedValue({
    pid: process.pid,
    startedAt: new Date().toISOString(),
    attempts: 1,
    done: [],
  }),
  recordApplyStep: jest.fn().mockResolvedValue(undefined),
  clearApplyProgress: jest.fn().mockResolvedValue(undefined),
  endApply: jest.fn().mockResolvedValue(undefined),
  cancelIfProgressUnchanged: jest
    .fn()
    .mockImplementation(() =>
      Promise.resolve(
        preview === null
          ? null
          : { ...preview, status: PREVIEW_STATUS.CANCELLED },
      ),
    ),
  findApplyInterrupted: jest.fn().mockResolvedValue([]),
  findExpiredPending: jest.fn().mockResolvedValue([]),
  findAllOpen: jest.fn().mockResolvedValue([]),
  findAllDayOutcomes: jest.fn().mockResolvedValue([]),
  findRecentAppliedByKind: jest.fn().mockResolvedValue([]),
  findRecentCancelledByKind: jest.fn().mockResolvedValue([]),
});

const buildCard = (): jest.Mocked<PreviewCardPort> => ({
  update: jest.fn().mockResolvedValue(undefined),
});

describe('CancelPreviewUsecase', () => {
  it('PENDING + 소유자 일치하면 CANCELLED 전이', async () => {
    const repo = buildRepo(buildPreview());
    const usecase = new CancelPreviewUsecase(repo, [], buildCard());

    await usecase.execute({ previewId: 'p-1', slackUserId: 'U1' });

    // 읽은 흔적이 그대로일 때만 전이한다 — 검사와 쓰기가 한 조건 안에 있어야 그 사이
    // `beginApply` 가 끼어들어도 거절이 돌고 있는 반영을 덮지 않는다.
    expect(repo.cancelIfProgressUnchanged).toHaveBeenCalledWith({
      id: 'p-1',
      expectedStartedAt: null,
    });
  });

  it('cancel 성공 시 approval.resolved 이벤트를 발행한다', async () => {
    const repo = buildRepo(buildPreview());
    const bus = stubOf<ConsoleEventBus>({
      publish: jest.fn(),
      stream: jest.fn(),
    });
    const usecase = new CancelPreviewUsecase(repo, [], buildCard(), bus);

    await usecase.execute({ previewId: 'p-1', slackUserId: 'U1' });

    expect(bus.publish).toHaveBeenCalledWith({
      type: 'approval.resolved',
      approval: {
        id: 'p-1',
        agentType: 'PM',
        title: 'preview',
        createdAt: '2026-04-27T11:00:00.000Z',
        expiresAt: '2026-04-27T13:00:00.000Z',
      },
    });
  });

  it('미존재 previewId 는 NOT_FOUND', async () => {
    const repo = buildRepo(null);
    const usecase = new CancelPreviewUsecase(repo, [], buildCard());

    await expect(
      usecase.execute({ previewId: 'missing', slackUserId: 'U1' }),
    ).rejects.toMatchObject({
      previewActionErrorCode: PreviewActionErrorCode.NOT_FOUND,
    });
  });

  it('owner 매칭 실패 시 WRONG_OWNER', async () => {
    const repo = buildRepo(buildPreview({ slackUserId: 'U-other' }));
    const usecase = new CancelPreviewUsecase(repo, [], buildCard());

    await expect(
      usecase.execute({ previewId: 'p-1', slackUserId: 'U1' }),
    ).rejects.toMatchObject({
      previewActionErrorCode: PreviewActionErrorCode.WRONG_OWNER,
    });
  });

  it('이미 APPLIED 인 preview 는 ALREADY_RESOLVED', async () => {
    const repo = buildRepo(buildPreview({ status: PREVIEW_STATUS.APPLIED }));
    const usecase = new CancelPreviewUsecase(repo, [], buildCard());

    await expect(
      usecase.execute({ previewId: 'p-1', slackUserId: 'U1' }),
    ).rejects.toMatchObject({
      previewActionErrorCode: PreviewActionErrorCode.ALREADY_RESOLVED,
    });
  });

  it('kind 일치 canceller 의 onCancel 을 CANCELLED 전이 후 호출', async () => {
    const repo = buildRepo(
      buildPreview({ kind: PREVIEW_KIND.PREFERENCE_PROFILE }),
    );
    const canceller: jest.Mocked<PreviewCanceller> = {
      kind: PREVIEW_KIND.PREFERENCE_PROFILE,
      onCancel: jest.fn().mockResolvedValue(undefined),
    };
    const usecase = new CancelPreviewUsecase(repo, [canceller], buildCard());

    await usecase.execute({ previewId: 'p-1', slackUserId: 'U1' });

    // 읽은 흔적이 그대로일 때만 전이한다 — 검사와 쓰기가 한 조건 안에 있어야 그 사이
    // `beginApply` 가 끼어들어도 거절이 돌고 있는 반영을 덮지 않는다.
    expect(repo.cancelIfProgressUnchanged).toHaveBeenCalledWith({
      id: 'p-1',
      expectedStartedAt: null,
    });
    expect(canceller.onCancel).toHaveBeenCalledTimes(1);
    expect(canceller.onCancel.mock.calls[0][0].kind).toBe(
      PREVIEW_KIND.PREFERENCE_PROFILE,
    );
    // ❌ 클릭은 명시적 거부 — 무응답 만료(EXPIRED)와 사유가 구분돼 전달돼야 한다.
    expect(canceller.onCancel.mock.calls[0][1]).toBe(
      PREVIEW_CANCEL_REASON.CANCELLED,
    );
  });

  it('kind 불일치 canceller 는 호출 안 함', async () => {
    const repo = buildRepo(buildPreview({ kind: PREVIEW_KIND.PM_WRITE_BACK }));
    const canceller: jest.Mocked<PreviewCanceller> = {
      kind: PREVIEW_KIND.PREFERENCE_PROFILE,
      onCancel: jest.fn(),
    };
    const usecase = new CancelPreviewUsecase(repo, [canceller], buildCard());

    await usecase.execute({ previewId: 'p-1', slackUserId: 'U1' });

    expect(canceller.onCancel).not.toHaveBeenCalled();
  });

  it('onCancel 이 throw 해도 cancel 자체는 성공(best-effort)', async () => {
    const repo = buildRepo(
      buildPreview({ kind: PREVIEW_KIND.PREFERENCE_PROFILE }),
    );
    const canceller: jest.Mocked<PreviewCanceller> = {
      kind: PREVIEW_KIND.PREFERENCE_PROFILE,
      onCancel: jest.fn().mockRejectedValue(new Error('boom')),
    };
    const usecase = new CancelPreviewUsecase(repo, [canceller], buildCard());

    const result = await usecase.execute({
      previewId: 'p-1',
      slackUserId: 'U1',
    });

    expect(result.status).toBe(PREVIEW_STATUS.CANCELLED);
  });

  it('cancel 성공 시 카드를 CANCELLED 로 갱신한다', async () => {
    const repo = buildRepo(buildPreview());
    const card = buildCard();
    const usecase = new CancelPreviewUsecase(repo, [], card);

    await usecase.execute({ previewId: 'p-1', slackUserId: 'U1' });

    expect(card.update).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'CANCELLED' }),
    );
  });

  it('카드 갱신이 throw 해도 cancel 자체는 성공(best-effort)', async () => {
    const repo = buildRepo(buildPreview());
    const card = buildCard();
    card.update.mockRejectedValue(new Error('slack down'));
    const usecase = new CancelPreviewUsecase(repo, [], card);

    const result = await usecase.execute({
      previewId: 'p-1',
      slackUserId: 'U1',
    });

    expect(result.status).toBe(PREVIEW_STATUS.CANCELLED);
  });

  it('반영이 돌고 있는 카드는 거절할 수 없다 — CANCELLED 로 바꿔도 applier 는 멈추지 않는다', async () => {
    // applier 가 외부 부작용을 끝내고 `transition(APPLIED)` 로 덮어쓰면, 거절 후처리는 이미
    // 돌았는데 상태만 APPLIED 로 돌아가 둘이 어긋난 채 남는다.
    const repo = buildRepo(
      buildPreview({
        applyProgress: {
          pid: 4242,
          startedAt: '2026-09-23T09:50:00.000Z',
          attempts: 1,
          done: [],
        },
      }),
    );
    const usecase = new CancelPreviewUsecase(repo, [], buildCard());

    await expect(
      usecase.execute({ previewId: 'p-1', slackUserId: 'U1' }),
    ).rejects.toThrow('이미 반영이 시작돼');

    expect(repo.cancelIfProgressUnchanged).not.toHaveBeenCalled();
  });

  it('끝났다고 표시된 흔적이면 거절할 수 있다 — 실패로 닫힌 카드는 사용자가 접을 수 있어야 한다', async () => {
    const repo = buildRepo(
      buildPreview({
        applyProgress: {
          pid: 4242,
          startedAt: '2026-09-23T09:50:00.000Z',
          attempts: 1,
          done: ['0:owner/repo#1'],
          endedAt: '2026-09-23T09:55:00.000Z',
        },
      }),
    );
    const usecase = new CancelPreviewUsecase(repo, [], buildCard());

    const result = await usecase.execute({
      previewId: 'p-1',
      slackUserId: 'U1',
    });

    expect(result.status).toBe(PREVIEW_STATUS.CANCELLED);
  });

  it('검사를 통과한 뒤 반영이 시작되면 전이를 얻지 못하고 거절이 실패한다 (TOCTOU)', async () => {
    // 검사와 쓰기가 따로면 그 사이 `beginApply` 가 끼어든다. 조건부 전이가 0행을 돌려주는
    // 것이 그 상황이고, 여기서 멈추지 않으면 canceller 만 돌고 상태는 나중에 APPLIED 가 된다.
    const repo = buildRepo(buildPreview());
    repo.cancelIfProgressUnchanged.mockResolvedValue(null);
    const canceller = {
      kind: PREVIEW_KIND.PREFERENCE_PROFILE,
      onCancel: jest.fn(),
    };
    const usecase = new CancelPreviewUsecase(repo, [canceller], buildCard());

    await expect(
      usecase.execute({ previewId: 'p-1', slackUserId: 'U1' }),
    ).rejects.toThrow('방금 반영이 시작돼');

    expect(canceller.onCancel).not.toHaveBeenCalled();
  });
});
