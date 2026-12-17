import { WorkCorrectionChoice } from '../../work-context/domain/work-context.type';
import { ScheduleSource, ScheduleStatus } from '../domain/schedule.type';
import { buildScheduleItemRecord } from '../domain/schedule-item.fixture';
import { ApplyWorkContextCorrectionsUsecase } from './apply-work-context-corrections.usecase';
import { BuildMorningTodosUsecase } from './build-morning-todos.usecase';

const now = new Date('2026-11-09T00:00:00Z');
const input = { ownerId: 'U1', kstDate: '2026-11-09', now };

const createDeps = () => {
  const reconcile = { execute: jest.fn().mockResolvedValue({ ok: true }) };
  const resolve = { execute: jest.fn().mockResolvedValue(new Map()) };
  const repository = { findUndated: jest.fn().mockResolvedValue([]) };
  const dailyTodoRepository = {
    replaceForDate: jest.fn().mockResolvedValue(undefined),
    findForDate: jest.fn().mockResolvedValue(null),
  };
  const config = { get: jest.fn().mockReturnValue(undefined) };
  const groupDecision = {
    execute: jest.fn().mockResolvedValue(null),
    listConfirmed: jest.fn().mockResolvedValue([]),
  };
  const usecase = new BuildMorningTodosUsecase(
    reconcile as never,
    resolve as never,
    repository as never,
    dailyTodoRepository as never,
    config as never,
    undefined,
    undefined,
    groupDecision as never,
  );
  return {
    usecase,
    reconcile,
    resolve,
    repository,
    dailyTodoRepository,
    config,
    groupDecision,
  };
};

describe('BuildMorningTodosUsecase', () => {
  it('저장 중 정정이 바뀌면 최신 판정으로 한 번 다시 만들어 표시한다', async () => {
    const { usecase, repository, resolve, dailyTodoRepository } = createDeps();
    repository.findUndated.mockResolvedValue([
      buildScheduleItemRecord({
        id: 1,
        title: '업무',
        status: ScheduleStatus.IN_PROGRESS,
      }),
    ]);
    resolve.execute
      .mockResolvedValueOnce(
        new Map([
          [
            1,
            { turn: 'MY_TURN', reason: 'CI 실패', observed: true, wait: null },
          ],
        ]),
      )
      .mockResolvedValueOnce(
        new Map([
          [1, { turn: 'UNKNOWN', reason: null, observed: false, wait: null }],
        ]),
      );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [
        { scheduleItemId: 1, turn: 'UNKNOWN', observed: false, position: 0 },
      ],
    });
    const result = await usecase.execute(input);
    expect(result.loadFailed).toBe(false);
    expect(result.today).toEqual([]);
    expect(result.unknown?.map((entry) => entry.title)).toEqual(['업무']);
    expect(dailyTodoRepository.replaceForDate).toHaveBeenCalledTimes(2);
  });
  it('저장 중 정정이 바뀌어 기록된 차례가 다르면 오래된 아침 판정을 표시하지 않는다', async () => {
    const { usecase, repository, resolve, dailyTodoRepository } = createDeps();
    repository.findUndated.mockResolvedValue([
      buildScheduleItemRecord({
        id: 1,
        title: '업무',
        status: ScheduleStatus.IN_PROGRESS,
      }),
    ]);
    resolve.execute.mockResolvedValue(
      new Map([
        [1, { turn: 'MY_TURN', reason: 'CI 실패', observed: true, wait: null }],
      ]),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [
        { scheduleItemId: 1, turn: 'UNKNOWN', observed: true, position: 0 },
      ],
    });
    const result = await usecase.execute(input);
    expect(result.loadFailed).toBe(true);
    expect(result.today).toEqual([]);
  });
  it('저장된 정정을 아침에 적용하고 내 일이 아닌 항목은 스냅샷에도 제외 상태로 남긴다', async () => {
    const reconcile = { execute: jest.fn().mockResolvedValue({ ok: true }) };
    const resolve = {
      execute: jest.fn().mockResolvedValue(
        new Map([
          [
            1,
            {
              turn: 'UNKNOWN',
              reason: null,
              observed: true,
              wait: null,
              signalRevision: 'v1',
            },
          ],
          [
            2,
            {
              turn: 'MY_TURN',
              reason: 'CI 실패',
              observed: true,
              wait: null,
              signalRevision: 'v2',
            },
          ],
        ]),
      ),
    };
    const repository = {
      findUndated: jest.fn().mockResolvedValue([
        buildScheduleItemRecord({
          id: 1,
          title: '내 일',
          status: ScheduleStatus.IN_PROGRESS,
        }),
        buildScheduleItemRecord({
          id: 2,
          title: '남의 일',
          status: ScheduleStatus.IN_PROGRESS,
        }),
      ]),
    };
    const daily = {
      replaceForDate: jest.fn().mockResolvedValue(undefined),
      findForDate: jest.fn().mockResolvedValue(null),
    };
    const corrections = new ApplyWorkContextCorrectionsUsecase({
      findLatestCorrection: jest
        .fn()
        .mockImplementation(async ({ itemId }: { itemId: string }) => ({
          ownerUserId: 'U1',
          itemId,
          signalRevision: itemId === 'schedule:1' ? 'v1' : 'v2',
          choice:
            itemId === 'schedule:1'
              ? WorkCorrectionChoice.MY_TURN
              : WorkCorrectionChoice.NOT_MINE,
        })),
    } as never);
    const usecase = new BuildMorningTodosUsecase(
      reconcile as never,
      resolve as never,
      repository as never,
      daily as never,
      { get: jest.fn() } as never,
      corrections,
    );
    const result = await usecase.execute(input);
    expect(result.today.map((entry) => entry.title)).toEqual(['내 일']);
    expect(result.today[0].corrected).toBe(true);
    expect(daily.replaceForDate.mock.calls[0][0].entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scheduleItemId: 2,
          turn: 'NOT_MINE',
          signalRevision: 'v2',
        }),
      ]),
    );
  });

  it('개발·운영 PR 후보는 원본 둘의 차례를 보존해 한 칸에 표시하고 후보로 기록한다', async () => {
    const { usecase, repository, resolve, dailyTodoRepository, groupDecision } =
      createDeps();
    const body = '동시 신청 시 방과후 쿠폰을 방과후 구매에 적용합니다.';
    repository.findUndated.mockResolvedValue([
      buildScheduleItemRecord({
        id: 1,
        title: '쿠폰 적용',
        source: ScheduleSource.GITHUB_PR,
        sourceKey: 'https://github.com/a/b/pull/1603',
        sourceUrl: 'https://github.com/a/b/pull/1603',
        status: ScheduleStatus.IN_PROGRESS,
      }),
      buildScheduleItemRecord({
        id: 2,
        title: '쿠폰 적용(개발)',
        source: ScheduleSource.GITHUB_PR,
        sourceKey: 'https://github.com/a/b/pull/1604',
        sourceUrl: 'https://github.com/a/b/pull/1604',
        status: ScheduleStatus.IN_PROGRESS,
      }),
    ]);
    resolve.execute.mockResolvedValue(
      new Map([
        [
          1,
          {
            turn: 'MY_TURN',
            reason: 'CI 실패',
            observed: true,
            wait: null,
            signalRevision: 'a'.repeat(64),
            groupEvidence: [
              {
                ref: { repo: 'a/b', number: 1603 },
                title: '쿠폰 적용',
                body,
                baseRef: 'master',
              },
            ],
          },
        ],
        [
          2,
          {
            turn: 'WAITING_OTHERS',
            reason: '리뷰 대기',
            observed: true,
            wait: null,
            signalRevision: 'b'.repeat(64),
            groupEvidence: [
              {
                ref: { repo: 'a/b', number: 1604 },
                title: '쿠폰 적용(개발)',
                body,
                baseRef: 'dev',
              },
            ],
          },
        ],
      ]),
    );
    const result = await usecase.execute(input);
    expect(result.today).toHaveLength(1);
    expect(result.today[0].groupKind).toBe('CANDIDATE');
    expect(result.today[0].members?.map((member) => member.url)).toEqual([
      'https://github.com/a/b/pull/1603',
      'https://github.com/a/b/pull/1604',
    ]);
    expect(result.today[0].members?.map((member) => member.turn)).toEqual([
      'MY_TURN',
      'WAITING_OTHERS',
    ]);
    const stored = dailyTodoRepository.replaceForDate.mock.calls[0][0].entries;
    expect(stored).toHaveLength(2);
    expect(
      stored.every(
        (entry: { groupKind?: string }) => entry.groupKind === 'CANDIDATE',
      ),
    ).toBe(true);
    groupDecision.execute.mockResolvedValue({
      choice: 'CONFIRMED',
      version: 1,
    });
    const confirmed = await usecase.execute(input);
    expect(confirmed.today[0].groupKind).toBe('CONFIRMED');
    const confirmedEntries =
      dailyTodoRepository.replaceForDate.mock.calls[1][0].entries;
    expect(
      confirmedEntries.map((entry: { groupKind: string }) => entry.groupKind),
    ).toEqual(['CONFIRMED', 'CONFIRMED']);
    groupDecision.execute.mockResolvedValue({ choice: 'SEPARATE', version: 2 });
    const separate = await usecase.execute(input);
    expect(separate.today).toHaveLength(1);
    expect(separate.waiting).toHaveLength(1);
    expect(separate.today[0].members).toBeUndefined();
    groupDecision.execute.mockResolvedValue(null);
    groupDecision.listConfirmed.mockResolvedValue([
      { groupKey: 'schedule:1,2', scheduleItemIds: [1, 2], version: 1 },
    ]);
    const signals = await resolve.execute();
    signals.get(2).groupEvidence[0].title = '제목이 바뀐 PR';
    const stillConfirmed = await usecase.execute(input);
    expect(stillConfirmed.today[0].groupKind).toBe('CONFIRMED');
    expect(stillConfirmed.today[0].members).toHaveLength(2);
  });
  it('이미 발송한 날의 목록이 있으면 재실행이 목록을 덮어쓰지 않는다', async () => {
    const { usecase, dailyTodoRepository } = createDeps();
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [
        { scheduleItemId: 7, turn: 'MY_TURN', observed: true, position: 0 },
      ],
    });

    await usecase.execute({ ...input, alreadyDelivered: true });

    expect(dailyTodoRepository.findForDate).toHaveBeenCalledWith({
      slackUserId: 'U1',
      kstDate: '2026-11-09',
    });
    expect(dailyTodoRepository.replaceForDate).not.toHaveBeenCalled();
  });

  it('reconciles merged PRs before listing', async () => {
    const { usecase, reconcile, repository } = createDeps();
    const merged = buildScheduleItemRecord({
      id: 7,
      title: '금요일 밤 머지한 PR',
      source: ScheduleSource.GITHUB_PR,
      status: ScheduleStatus.IN_PROGRESS,
    });
    reconcile.execute.mockImplementation(async () => {
      merged.status = ScheduleStatus.DONE;
      return { ok: true };
    });
    repository.findUndated.mockImplementation(async () =>
      merged.status === ScheduleStatus.DONE ? [] : [merged],
    );

    const result = await usecase.execute(input);

    expect(reconcile.execute).toHaveBeenCalledWith({ ownerId: 'U1', now });
    expect(repository.findUndated).toHaveBeenCalledWith('U1');
    expect(result.today).toEqual([]);
    expect(result.waiting).toEqual([]);
  });

  it('정합 실패여도 조회를 이어가고 진행 중만 목록에 넣으며 OPEN은 unstarted로 둔다', async () => {
    const { usecase, reconcile, repository, resolve } = createDeps();
    reconcile.execute.mockRejectedValue(new Error('GitHub 장애'));
    repository.findUndated.mockResolvedValue([
      buildScheduleItemRecord({
        id: 1,
        title: '진행 중',
        status: ScheduleStatus.IN_PROGRESS,
      }),
      buildScheduleItemRecord({
        id: 2,
        title: '시작 전',
        status: ScheduleStatus.OPEN,
      }),
      buildScheduleItemRecord({ id: 3, status: ScheduleStatus.CANDIDATE }),
      buildScheduleItemRecord({
        id: 4,
        status: ScheduleStatus.IN_PROGRESS,
        isHoliday: true,
      }),
      buildScheduleItemRecord({ id: 5, status: ScheduleStatus.DONE }),
      buildScheduleItemRecord({
        id: 6,
        status: ScheduleStatus.IN_PROGRESS,
        dueDate: new Date('2026-11-09'),
      }),
    ]);
    resolve.execute.mockResolvedValue(
      new Map([
        [1, { turn: 'UNKNOWN', reason: null, observed: false, wait: null }],
      ]),
    );

    const result = await usecase.execute(input);

    expect(result.today).toEqual([]);
    expect(result.unknown?.map((line) => line.title)).toEqual(['진행 중']);
    expect(result.unstarted.map((line) => line.title)).toEqual(['시작 전']);
    expect(result.waiting).toEqual([]);
  });

  it('MY_TURN 먼저, 각 차례 안에서 일수 내림차순과 id 오름차순으로 정렬하고 움직임 없는 일은 멈춘 일로 뺀다', async () => {
    const { usecase, repository, resolve } = createDeps();
    repository.findUndated.mockResolvedValue([
      buildScheduleItemRecord({
        id: 4,
        title: '확인 못 한 오래된 일',
        status: ScheduleStatus.IN_PROGRESS,
        createdAt: new Date('2026-11-04T00:00:00Z'),
      }),
      buildScheduleItemRecord({
        id: 3,
        title: '내 차례 늦은 번호',
        status: ScheduleStatus.IN_PROGRESS,
        createdAt: new Date('2026-11-05T00:00:00Z'),
      }),
      buildScheduleItemRecord({
        id: 2,
        title: '내 차례 빠른 번호',
        status: ScheduleStatus.IN_PROGRESS,
        createdAt: new Date('2026-11-05T00:00:00Z'),
      }),
      buildScheduleItemRecord({
        id: 1,
        title: '내 차례 최근 일',
        status: ScheduleStatus.IN_PROGRESS,
        createdAt: new Date('2026-11-09T00:00:00Z'),
      }),
    ]);
    resolve.execute.mockResolvedValue(
      new Map([
        [
          4,
          {
            turn: 'UNKNOWN',
            reason: null,
            observed: true,
            wait: { label: '20일째 움직임 없음', days: 20 },
          },
        ],
        [3, { turn: 'MY_TURN', reason: '승인됨', observed: true, wait: null }],
        [2, { turn: 'MY_TURN', reason: '승인됨', observed: true, wait: null }],
        [1, { turn: 'MY_TURN', reason: null, observed: true, wait: null }],
      ]),
    );

    const result = await usecase.execute(input);

    // 같은 사유끼리는 일수 내림차순·id 오름차순, 사유를 모르면 맨 뒤.
    expect(result.today.map((line) => line.title)).toEqual([
      '내 차례 빠른 번호',
      '내 차례 늦은 번호',
      '내 차례 최근 일',
    ]);
    expect(result.today.map((line) => line.dayCount)).toEqual([5, 5, 1]);
    expect(result.today.map((line) => line.detail)).toEqual([
      '승인됨',
      '승인됨',
      null,
    ]);
    expect(result.stalled).toEqual([
      {
        title: '확인 못 한 오래된 일',
        url: null,
        dayCount: 6,
        detail: '20일째 움직임 없음',
        reason: null,
        waitingOn: [],
      },
    ]);
  });

  it('ownerId가 null이면 loadFailed이며 조회와 저장을 하지 않는다', async () => {
    const { usecase, reconcile, repository, dailyTodoRepository } =
      createDeps();

    const result = await usecase.execute({ ...input, ownerId: null });

    expect(result.loadFailed).toBe(true);
    expect(repository.findUndated).not.toHaveBeenCalled();
    expect(reconcile.execute).not.toHaveBeenCalled();
    expect(dailyTodoRepository.replaceForDate).not.toHaveBeenCalled();
  });

  it('저장소 조회에 실패하면 LOAD_FAILED 헤더를 저장한다', async () => {
    const { usecase, repository, dailyTodoRepository } = createDeps();
    repository.findUndated.mockRejectedValue(new Error('저장소 장애'));

    const result = await usecase.execute(input);

    expect(result.loadFailed).toBe(true);
    expect(dailyTodoRepository.replaceForDate).toHaveBeenCalledWith({
      slackUserId: 'U1',
      kstDate: '2026-11-09',
      status: 'LOAD_FAILED',
      entries: [],
    });
  });

  it('조회 성공 0건이면 EMPTY 헤더를 저장한다', async () => {
    const { usecase, dailyTodoRepository } = createDeps();

    const result = await usecase.execute(input);

    expect(result.loadFailed).toBe(false);
    expect(result.today).toEqual([]);
    expect(dailyTodoRepository.replaceForDate).toHaveBeenCalledWith({
      slackUserId: 'U1',
      kstDate: '2026-11-09',
      status: 'EMPTY',
      entries: [],
    });
  });

  it('waiting을 포함한 IN_PROGRESS 전부 저장하고 unstarted는 저장하지 않는다', async () => {
    const { usecase, repository, resolve, dailyTodoRepository } = createDeps();
    repository.findUndated.mockResolvedValue([
      buildScheduleItemRecord({
        id: 1,
        title: '내 차례',
        status: ScheduleStatus.IN_PROGRESS,
      }),
      buildScheduleItemRecord({
        id: 2,
        title: '남 기다림',
        status: ScheduleStatus.IN_PROGRESS,
      }),
      buildScheduleItemRecord({
        id: 3,
        title: '확인 못 함',
        status: ScheduleStatus.IN_PROGRESS,
      }),
      buildScheduleItemRecord({
        id: 4,
        title: '시작 전',
        status: ScheduleStatus.OPEN,
      }),
    ]);
    resolve.execute.mockResolvedValue(
      new Map([
        [1, { turn: 'MY_TURN', reason: null, observed: true, wait: null }],
        [
          2,
          {
            turn: 'WAITING_OTHERS',
            reason: '리뷰 대기',
            observed: true,
            wait: { label: '리뷰 대기', days: null },
          },
        ],
        [3, { turn: 'UNKNOWN', reason: null, observed: false, wait: null }],
      ]),
    );

    const result = await usecase.execute(input);

    expect(result.today).toHaveLength(1);
    expect(result.unknown?.map((line) => line.title)).toEqual(['확인 못 함']);
    expect(result.waiting).toHaveLength(1);
    expect(result.unstarted).toHaveLength(1);
    expect(dailyTodoRepository.replaceForDate).toHaveBeenCalledWith({
      slackUserId: 'U1',
      kstDate: '2026-11-09',
      status: 'LISTED',
      entries: [
        { scheduleItemId: 1, turn: 'MY_TURN', observed: true, position: 0 },
        { scheduleItemId: 3, turn: 'UNKNOWN', observed: false, position: 1 },
        {
          scheduleItemId: 2,
          turn: 'WAITING_OTHERS',
          observed: true,
          position: 2,
        },
      ],
    });
  });

  // 몇 달째 손대지 않은 초안이 오늘 할 일을 채웠다 — 닫지 않고 멈춘 일로 보이게 두고, 저녁 완료율은 STALLED 로 뺀다.
  it('움직임 없는 내 차례 PR 은 멈춘 일로 옮기고 STALLED 로 맨 뒤에 저장한다', async () => {
    const { usecase, repository, resolve, dailyTodoRepository } = createDeps();
    repository.findUndated.mockResolvedValue([
      buildScheduleItemRecord({
        id: 1,
        title: '오래된 초안',
        status: ScheduleStatus.IN_PROGRESS,
      }),
      buildScheduleItemRecord({
        id: 2,
        title: '오늘 할 일',
        status: ScheduleStatus.IN_PROGRESS,
      }),
      buildScheduleItemRecord({
        id: 3,
        title: '오래 기다린 리뷰',
        status: ScheduleStatus.IN_PROGRESS,
      }),
    ]);
    resolve.execute.mockResolvedValue(
      new Map([
        [
          1,
          {
            turn: 'MY_TURN',
            reason: '드래프트',
            observed: true,
            wait: { label: '155일째 움직임 없음', days: 155 },
          },
        ],
        [2, { turn: 'MY_TURN', reason: null, observed: true, wait: null }],
        [
          3,
          {
            turn: 'WAITING_OTHERS',
            reason: '리뷰 대기',
            observed: true,
            wait: { label: '리뷰 30일째', days: 30 },
          },
        ],
      ]),
    );

    const result = await usecase.execute(input);

    expect(result.today.map((line) => line.title)).toEqual(['오늘 할 일']);
    expect(result.waiting.map((line) => line.title)).toEqual([
      '오래 기다린 리뷰',
    ]);
    expect(result.stalled.map((line) => [line.title, line.detail])).toEqual([
      ['오래된 초안', '드래프트, 155일째 움직임 없음'],
    ]);
    expect(dailyTodoRepository.replaceForDate).toHaveBeenCalledWith(
      expect.objectContaining({
        entries: [
          { scheduleItemId: 2, turn: 'MY_TURN', observed: true, position: 0 },
          {
            scheduleItemId: 3,
            turn: 'WAITING_OTHERS',
            observed: true,
            position: 1,
          },
          { scheduleItemId: 1, turn: 'STALLED', observed: true, position: 2 },
        ],
      }),
    );
  });

  it('노션 상태가 진행 중이 아닌 OPEN 카드는 건수로만 세고, 상태를 모르거나 노션이 아니면 펼친다', async () => {
    const { usecase, repository, config } = createDeps();
    const notion = (id: number, sourceStatus: string | null) =>
      buildScheduleItemRecord({
        id,
        title: `노션 ${id}`,
        status: ScheduleStatus.OPEN,
        source: ScheduleSource.NOTION_TASK,
        sourceStatus,
      });
    repository.findUndated.mockResolvedValue([
      notion(1, '진행 중'),
      notion(2, '테스트'),
      notion(3, '시작 전'),
      notion(4, '보류'),
      notion(5, null),
      buildScheduleItemRecord({
        id: 6,
        title: '직접 등록',
        status: ScheduleStatus.OPEN,
      }),
    ]);

    const result = await usecase.execute(input);

    expect(result.unstarted.map((line) => line.title)).toEqual([
      '노션 1',
      '노션 2',
      '노션 5',
      '직접 등록',
    ]);
    expect(result.backlogCount).toBe(2);

    config.get.mockImplementation((key: string) =>
      key === 'SCHEDULE_NOTION_ACTIVE_VALUES' ? '시작 전' : undefined,
    );
    const overridden = await usecase.execute(input);
    expect(overridden.unstarted.map((line) => line.title)).toEqual([
      '노션 3',
      '노션 5',
      '직접 등록',
    ]);
    expect(overridden.backlogCount).toBe(3);
  });

  it('waiting은 일수 내림차순과 id 오름차순으로 정렬한다', async () => {
    const { usecase, repository, resolve } = createDeps();
    repository.findUndated.mockResolvedValue([
      buildScheduleItemRecord({
        id: 3,
        title: '최근',
        status: ScheduleStatus.IN_PROGRESS,
        createdAt: new Date('2026-11-09T00:00:00Z'),
      }),
      buildScheduleItemRecord({
        id: 2,
        title: '오래된 뒤 번호',
        status: ScheduleStatus.IN_PROGRESS,
        createdAt: new Date('2026-11-05T00:00:00Z'),
      }),
      buildScheduleItemRecord({
        id: 1,
        title: '오래된 앞 번호',
        status: ScheduleStatus.IN_PROGRESS,
        createdAt: new Date('2026-11-05T00:00:00Z'),
      }),
    ]);
    resolve.execute.mockResolvedValue(
      new Map(
        [1, 2, 3].map((id) => [
          id,
          {
            turn: 'WAITING_OTHERS',
            reason: '리뷰 대기',
            observed: true,
            wait: { label: '리뷰 대기', days: null },
          },
        ]),
      ),
    );

    const result = await usecase.execute(input);

    expect(result.waiting.map((line) => line.title)).toEqual([
      '오래된 앞 번호',
      '오래된 뒤 번호',
      '최근',
    ]);
  });

  // 저장 실패는 저녁만 「아침 목록 없음」으로 다루고, 아침에는 만든 목록을 그대로 보여 준다.
  it('목록 저장이 실패해도 만든 목록은 그대로 돌려준다', async () => {
    const { usecase, dailyTodoRepository } = createDeps();
    dailyTodoRepository.replaceForDate.mockRejectedValue(
      new Error('저장 실패'),
    );

    const result = await usecase.execute(input);

    expect(result.loadFailed).toBe(false);
  });

  it('내 차례는 끝내기 쉬운 순으로 세우되 저장하는 turn 은 그대로 둔다', async () => {
    const { usecase, repository, resolve, dailyTodoRepository } = createDeps();
    const inProgress = (id: number, title: string) =>
      buildScheduleItemRecord({
        id,
        title,
        status: ScheduleStatus.IN_PROGRESS,
      });
    repository.findUndated.mockResolvedValue([
      inProgress(1, 'CI 실패 PR'),
      inProgress(2, '승인된 PR'),
      inProgress(3, '드래프트 PR'),
      inProgress(4, '리뷰 기다리는 PR'),
      inProgress(5, '멈춘 PR'),
    ]);
    resolve.execute.mockResolvedValue(
      new Map([
        [1, { turn: 'MY_TURN', reason: 'CI 실패', observed: true, wait: null }],
        [2, { turn: 'MY_TURN', reason: '승인됨', observed: true, wait: null }],
        [
          3,
          { turn: 'MY_TURN', reason: '드래프트', observed: true, wait: null },
        ],
        [
          4,
          {
            turn: 'WAITING_OTHERS',
            reason: null,
            observed: true,
            wait: null,
            reviewers: ['kim'],
          },
        ],
        [
          5,
          {
            turn: 'MY_TURN',
            reason: '충돌 있음',
            observed: true,
            wait: { label: '20일째 움직임 없음', days: 20 },
          },
        ],
      ]),
    );

    const result = await usecase.execute(input);

    expect(result.today.map((line) => line.title)).toEqual([
      '승인된 PR',
      '드래프트 PR',
      'CI 실패 PR',
    ]);
    expect(result.today.map((line) => line.reason)).toEqual([
      '승인됨',
      '드래프트',
      'CI 실패',
    ]);
    expect(result.waiting[0].waitingOn).toEqual(['kim']);
    const saved = dailyTodoRepository.replaceForDate.mock.calls[0][0].entries;
    expect(
      saved.map(
        (entry: { scheduleItemId: number; turn: string; position: number }) => [
          entry.scheduleItemId,
          entry.turn,
          entry.position,
        ],
      ),
    ).toEqual([
      [2, 'MY_TURN', 0],
      [3, 'MY_TURN', 1],
      [1, 'MY_TURN', 2],
      [4, 'WAITING_OTHERS', 3],
      [5, 'STALLED', 4],
    ]);
  });

  it('제목만 비슷하고 추가 근거가 없으면 두 PR을 따로 표시한다', async () => {
    const { usecase, repository, resolve, dailyTodoRepository } = createDeps();
    const pullRequest = (id: number, number: number, shortTitle: string) =>
      buildScheduleItemRecord({
        id,
        title: `[api] fix: 쿠폰 적용 ${number}`,
        shortTitle,
        shortTitleBasis: `[api] fix: 쿠폰 적용 ${number}`,
        status: ScheduleStatus.IN_PROGRESS,
        source: ScheduleSource.GITHUB_PR,
        sourceKey: `https://github.com/acme/api/pull/${number}`,
      });
    repository.findUndated.mockResolvedValue([
      pullRequest(1, 1604, '방과후 쿠폰 적용(개발)'),
      pullRequest(2, 1603, '방과후 쿠폰 적용'),
    ]);
    resolve.execute.mockResolvedValue(
      new Map([
        [1, { turn: 'MY_TURN', reason: '승인됨', observed: true, wait: null }],
        [2, { turn: 'MY_TURN', reason: '승인됨', observed: true, wait: null }],
      ]),
    );

    const result = await usecase.execute(input);

    expect(result.today.map((line) => line.title)).toEqual([
      '방과후 쿠폰 적용(개발)',
      '방과후 쿠폰 적용',
    ]);
    const saved = dailyTodoRepository.replaceForDate.mock.calls[0][0].entries;
    expect(
      saved.map((entry: { scheduleItemId: number }) => entry.scheduleItemId),
    ).toEqual([1, 2]);
  });
});
