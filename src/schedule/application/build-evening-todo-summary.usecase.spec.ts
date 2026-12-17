import { ScheduleSource, ScheduleStatus } from '../domain/schedule.type';
import { buildScheduleItemRecord } from '../domain/schedule-item.fixture';
import { WorkGroupKind } from '../domain/work-group';
import { BuildEveningTodoSummaryUsecase } from './build-evening-todo-summary.usecase';
import { ResolvedTurn } from './resolve-work-turns.usecase';

const now = new Date('2026-11-05T10:40:00Z');
const input = {
  ownerId: 'U1',
  kstDate: '2026-11-05',
  now,
  mergedPullRequestUrls: [],
  morningDelivered: true,
};

const item = (
  id: number,
  title: string,
  status: ScheduleStatus,
  overrides: Parameters<typeof buildScheduleItemRecord>[0] = {},
) => buildScheduleItemRecord({ id, title, status, ...overrides });

const createDeps = () => {
  const repository = {
    findCompletedBetween: jest.fn().mockResolvedValue([]),
    findById: jest.fn().mockResolvedValue(null),
    findUndated: jest.fn().mockResolvedValue([]),
    findMergedPullRequestUrls: jest.fn().mockResolvedValue(new Set()),
  };
  const dailyTodoRepository = {
    findForDate: jest.fn().mockResolvedValue(null),
    findBetweenDates: jest.fn().mockResolvedValue([]),
  };
  const resolve = { execute: jest.fn().mockResolvedValue(new Map()) };
  const usecase = new BuildEveningTodoSummaryUsecase(
    repository as never,
    dailyTodoRepository as never,
    resolve as never,
  );
  return { usecase, repository, dailyTodoRepository, resolve };
};

const pendingGroup = (
  morningTurns: Array<'MY_TURN' | 'WAITING_OTHERS' | 'UNKNOWN'>,
) => {
  const deps = createDeps();
  const records = [
    item(1, '개발 PR', ScheduleStatus.IN_PROGRESS),
    item(2, '운영 PR', ScheduleStatus.IN_PROGRESS),
  ];
  deps.repository.findById.mockImplementation(async (id: number) =>
    records.find((record) => record.id === id),
  );
  deps.dailyTodoRepository.findForDate.mockResolvedValue({
    status: 'LISTED',
    entries: records.map((record, position) => ({
      scheduleItemId: record.id,
      turn: morningTurns[position],
      observed: true,
      position,
      groupKey: 'schedule:1,2',
      groupKind: WorkGroupKind.CONFIRMED,
    })),
  });
  return deps;
};

describe('BuildEveningTodoSummaryUsecase', () => {
  it('오늘 완료한 원본도 승인 노트에서 내 일 아님으로 확정되면 완료와 비율에서 제외한다', async () => {
    const { repository, dailyTodoRepository, resolve } = createDeps();
    const completed = item(1, '다른 사람 완료 PR', ScheduleStatus.DONE, {
      completedAt: now,
    });
    repository.findCompletedBetween.mockResolvedValue([completed]);
    repository.findById.mockResolvedValue(completed);
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [
        { scheduleItemId: 1, turn: 'MY_TURN', observed: true, position: 0 },
      ],
    });
    const signal: ResolvedTurn = {
      turn: 'UNKNOWN',
      reason: null,
      observed: false,
      wait: null,
    };
    resolve.execute.mockResolvedValue(new Map([[1, signal]]));
    const applyRules = {
      execute: jest
        .fn()
        .mockResolvedValue(new Map([[1, { ...signal, notMine: true }]])),
    };
    const usecase = new BuildEveningTodoSummaryUsecase(
      repository as never,
      dailyTodoRepository as never,
      resolve as never,
      undefined,
      applyRules as never,
    );

    const result = await usecase.execute(input);

    expect(applyRules.execute).toHaveBeenCalledTimes(1);
    expect(result.done).toEqual([]);
    expect(result.ratio).toBeNull();
  });

  it('아침 내 차례가 승인된 내 일 아님 정정으로 바뀌면 완료율에서 제외한다', async () => {
    const { repository, dailyTodoRepository, resolve } = createDeps();
    repository.findById.mockResolvedValue(
      item(1, '다른 사람 PR', ScheduleStatus.IN_PROGRESS),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [
        { scheduleItemId: 1, turn: 'MY_TURN', observed: true, position: 0 },
      ],
    });
    const signal: ResolvedTurn = {
      turn: 'MY_TURN',
      reason: null,
      observed: true,
      wait: null,
    };
    resolve.execute.mockResolvedValue(new Map([[1, signal]]));
    const applyCorrections = {
      execute: jest
        .fn()
        .mockResolvedValue(
          new Map([[1, { ...signal, notMine: true, corrected: true }]]),
        ),
    };
    const usecase = new BuildEveningTodoSummaryUsecase(
      repository as never,
      dailyTodoRepository as never,
      resolve as never,
      applyCorrections as never,
    );

    const result = await usecase.execute(input);

    expect(applyCorrections.execute).toHaveBeenCalledTimes(1);
    expect(result.ratio).toBeNull();
    expect(result.notDone).toEqual([]);
    expect(result.backlog).toBeNull();
  });

  it('묶음 한 원본이 내 일 아님으로 정정되면 그 원본만 분모와 목록에서 제외한다', async () => {
    const { repository, dailyTodoRepository, resolve } = pendingGroup([
      'MY_TURN',
      'MY_TURN',
    ]);
    const signal: ResolvedTurn = {
      turn: 'MY_TURN',
      reason: null,
      observed: true,
      wait: null,
    };
    resolve.execute.mockResolvedValue(
      new Map([
        [1, signal],
        [2, signal],
      ]),
    );
    const applyCorrections = {
      execute: jest.fn().mockResolvedValue(
        new Map<number, ResolvedTurn>([
          [1, { ...signal, notMine: true, corrected: true }],
          [2, signal],
        ]),
      ),
    };
    const usecase = new BuildEveningTodoSummaryUsecase(
      repository as never,
      dailyTodoRepository as never,
      resolve as never,
      applyCorrections as never,
    );

    const result = await usecase.execute(input);

    expect(result.ratio).toEqual({ done: 0, total: 1 });
    expect(result.notDone.map((entry) => entry.title)).toEqual(['운영 PR']);
    expect(result.notDone[0].inMorningRatio).toBe(true);
    expect(result.notDone[0].members).toBeUndefined();
  });

  it('아침 내 차례에서 저녁 승인 대기로 바뀐 그룹은 대기 링크로 남긴다', async () => {
    const { usecase, resolve } = pendingGroup(['MY_TURN', 'MY_TURN']);
    resolve.execute.mockResolvedValue(
      new Map(
        [1, 2].map((id) => [
          id,
          {
            turn: 'WAITING_OTHERS',
            reason: '리뷰 대기',
            observed: true,
            wait: null,
          },
        ]),
      ),
    );

    const result = await usecase.execute(input);

    expect(result.ratio).toEqual({ done: 0, total: 1 });
    expect(result.notDone).toEqual([]);
    expect(result.waiting).toEqual({ count: 1, atLeast: false, longest: null });
    expect(
      result.waitingGroups?.[0].members?.map((member) => member.turn),
    ).toEqual(['WAITING_OTHERS', 'WAITING_OTHERS']);
    expect(resolve.execute).toHaveBeenCalledTimes(1);
  });

  it('내 차례와 미확인을 함께 보존하고 내 할 일을 우선 표시한다', async () => {
    const { usecase, resolve } = pendingGroup(['MY_TURN', 'MY_TURN']);
    resolve.execute.mockResolvedValue(
      new Map([
        [1, { turn: 'MY_TURN', reason: null, observed: true, wait: null }],
        [2, { turn: 'UNKNOWN', reason: null, observed: false, wait: null }],
      ]),
    );

    const result = await usecase.execute(input);

    expect(result.notDone).toHaveLength(1);
    expect(result.notDone[0].members?.map((member) => member.turn)).toEqual([
      'MY_TURN',
      'UNKNOWN',
    ]);
    expect(result.backlog).toEqual({ myTurn: 1, waiting: 0, unknown: 0 });
    expect(result.unknownGroups).toEqual([]);
    expect(resolve.execute).toHaveBeenCalledTimes(1);
  });

  it('아침에 모름이었던 그룹도 저녁 미관측이면 확인 필요 링크로 남긴다', async () => {
    const { usecase, resolve } = pendingGroup(['UNKNOWN', 'UNKNOWN']);
    resolve.execute.mockResolvedValue(new Map());

    const result = await usecase.execute(input);

    expect(result.ratio).toBeNull();
    expect(result.notDone).toEqual([]);
    expect(
      result.unknownGroups?.[0].members?.map((member) => member.turn),
    ).toEqual(['UNKNOWN', 'UNKNOWN']);
    expect(result.backlog).toEqual({ myTurn: 0, waiting: 0, unknown: 1 });
    expect(resolve.execute).toHaveBeenCalledTimes(1);
  });

  it('저녁 차례 판정 실패 시 아침 차례를 현재 판정으로 쓰지 않는다', async () => {
    const { usecase, resolve } = pendingGroup(['MY_TURN', 'WAITING_OTHERS']);
    resolve.execute.mockRejectedValue(new Error('GitHub offline'));

    const result = await usecase.execute(input);

    expect(result.loadFailed).toBe(false);
    expect(result.ratio).toEqual({ done: 0, total: 1 });
    expect(result.notDone).toEqual([]);
    expect(
      result.unknownGroups?.[0].members?.map((member) => member.turn),
    ).toEqual(['UNKNOWN', 'UNKNOWN']);
    expect(result.backlog).toEqual({ myTurn: 0, waiting: 0, unknown: 1 });
  });
  it('같은 ID가 연속 아침 목록에 있으면 날짜 경계를 넘어 일수를 센다', async () => {
    const { usecase, repository, dailyTodoRepository, resolve } = createDeps();
    resolve.execute.mockResolvedValue(
      new Map([
        [1, { turn: 'MY_TURN', reason: null, observed: true, wait: null }],
      ]),
    );
    repository.findById.mockResolvedValue(
      item(1, '학교 게시판 이미지 오류', ScheduleStatus.IN_PROGRESS),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [
        { scheduleItemId: 1, turn: 'MY_TURN', observed: true, position: 0 },
      ],
    });
    dailyTodoRepository.findBetweenDates.mockResolvedValue([
      {
        kstDate: '2026-01-01',
        status: 'LISTED',
        entries: [
          { scheduleItemId: 1, turn: 'MY_TURN', observed: true, position: 0 },
        ],
      },
      {
        kstDate: '2025-12-31',
        status: 'LISTED',
        entries: [
          { scheduleItemId: 1, turn: 'MY_TURN', observed: true, position: 0 },
        ],
      },
      { kstDate: '2025-12-30', status: 'EMPTY', entries: [] },
    ]);

    const result = await usecase.execute({ ...input, kstDate: '2026-01-02' });

    expect(result.notDone[0].consecutiveMorningListDays).toBe(3);
    expect(result.notDone[0].consecutiveMorningListAtLeast).toBe(false);
    expect(dailyTodoRepository.findBetweenDates).toHaveBeenCalledWith({
      slackUserId: 'U1',
      fromKstDate: '2025-12-04',
      throughKstDate: '2026-01-01',
    });
  });

  it.each(['LOAD_FAILED', null])(
    '전날 기록이 %s이면 확인한 오늘 하루만 최소치로 남긴다',
    async (status) => {
      const { usecase, repository, dailyTodoRepository, resolve } =
        createDeps();
      resolve.execute.mockResolvedValue(
        new Map([
          [1, { turn: 'MY_TURN', reason: null, observed: true, wait: null }],
        ]),
      );
      repository.findById.mockResolvedValue(
        item(1, '학교 게시판 이미지 오류', ScheduleStatus.IN_PROGRESS),
      );
      dailyTodoRepository.findForDate.mockResolvedValue({
        status: 'LISTED',
        entries: [
          { scheduleItemId: 1, turn: 'MY_TURN', observed: true, position: 0 },
        ],
      });
      if (status) {
        dailyTodoRepository.findBetweenDates.mockResolvedValue([
          { kstDate: '2026-11-04', status, entries: [] },
        ]);
      }

      const result = await usecase.execute(input);

      expect(result.notDone[0].consecutiveMorningListDays).toBe(1);
      expect(result.notDone[0].consecutiveMorningListAtLeast).toBe(true);
    },
  );

  it('전날 LISTED 목록에 해당 ID가 없으면 연속 기록이 오늘에서 끝난다', async () => {
    const { usecase, repository, dailyTodoRepository, resolve } = createDeps();
    resolve.execute.mockResolvedValue(
      new Map([
        [1, { turn: 'MY_TURN', reason: null, observed: true, wait: null }],
      ]),
    );
    repository.findById.mockResolvedValue(
      item(1, '학교 게시판 이미지 오류', ScheduleStatus.IN_PROGRESS),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [
        { scheduleItemId: 1, turn: 'MY_TURN', observed: true, position: 0 },
      ],
    });
    dailyTodoRepository.findBetweenDates.mockResolvedValue([
      {
        kstDate: '2026-11-04',
        status: 'LISTED',
        entries: [
          { scheduleItemId: 2, turn: 'MY_TURN', observed: true, position: 0 },
        ],
      },
    ]);

    const result = await usecase.execute(input);

    expect(result.notDone[0].consecutiveMorningListDays).toBe(1);
    expect(result.notDone[0].consecutiveMorningListAtLeast).toBe(false);
  });

  it('전날 같은 ID가 내 일 아님으로 남아 있어도 연속 목록 일수는 오늘부터 센다', async () => {
    const { usecase, repository, dailyTodoRepository, resolve } = createDeps();
    repository.findById.mockResolvedValue(
      item(1, '학교 게시판 이미지 오류', ScheduleStatus.IN_PROGRESS),
    );
    resolve.execute.mockResolvedValue(
      new Map([
        [1, { turn: 'MY_TURN', reason: null, observed: true, wait: null }],
      ]),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [
        { scheduleItemId: 1, turn: 'MY_TURN', observed: true, position: 0 },
      ],
    });
    dailyTodoRepository.findBetweenDates.mockResolvedValue([
      {
        kstDate: '2026-11-04',
        status: 'LISTED',
        entries: [
          { scheduleItemId: 1, turn: 'NOT_MINE', observed: true, position: 0 },
        ],
      },
    ]);

    const result = await usecase.execute(input);

    expect(result.notDone[0].consecutiveMorningListDays).toBe(1);
    expect(result.notDone[0].consecutiveMorningListAtLeast).toBe(false);
  });

  it('30일 조회 창 끝까지 포함됐으면 30일 이상으로 표시한다', async () => {
    const { usecase, repository, dailyTodoRepository, resolve } = createDeps();
    resolve.execute.mockResolvedValue(
      new Map([
        [1, { turn: 'MY_TURN', reason: null, observed: true, wait: null }],
      ]),
    );
    repository.findById.mockResolvedValue(
      item(1, '학교 게시판 이미지 오류', ScheduleStatus.IN_PROGRESS),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [
        { scheduleItemId: 1, turn: 'MY_TURN', observed: true, position: 0 },
      ],
    });
    dailyTodoRepository.findBetweenDates.mockResolvedValue(
      Array.from({ length: 29 }, (_, offset) => {
        const date = new Date(Date.UTC(2026, 10, 4 - offset));
        return {
          kstDate: date.toISOString().slice(0, 10),
          status: 'LISTED',
          entries: [
            { scheduleItemId: 1, turn: 'MY_TURN', observed: true, position: 0 },
          ],
        };
      }),
    );

    const result = await usecase.execute(input);

    expect(result.notDone[0].consecutiveMorningListDays).toBe(30);
    expect(result.notDone[0].consecutiveMorningListAtLeast).toBe(true);
  });

  it('이력 조회가 실패해도 저녁 목록은 남기고 연속 일수는 최소치로 표시한다', async () => {
    const { usecase, repository, dailyTodoRepository, resolve } = createDeps();
    resolve.execute.mockResolvedValue(
      new Map([
        [1, { turn: 'MY_TURN', reason: null, observed: true, wait: null }],
      ]),
    );
    repository.findById.mockResolvedValue(
      item(1, '학교 게시판 이미지 오류', ScheduleStatus.IN_PROGRESS),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [
        { scheduleItemId: 1, turn: 'MY_TURN', observed: true, position: 0 },
      ],
    });
    dailyTodoRepository.findBetweenDates.mockRejectedValue(
      new Error('offline'),
    );

    const result = await usecase.execute(input);

    expect(result.loadFailed).toBe(false);
    expect(result.notDone[0].consecutiveMorningListDays).toBe(1);
    expect(result.notDone[0].consecutiveMorningListAtLeast).toBe(true);
  });
  it('승인 대기만 있는 확정 그룹도 한 건의 대기로 남긴다', async () => {
    const { usecase, repository, dailyTodoRepository, resolve } = createDeps();
    const records = [
      item(1, '운영 PR', ScheduleStatus.IN_PROGRESS),
      item(2, '개발 PR', ScheduleStatus.IN_PROGRESS),
    ];
    repository.findById.mockImplementation(async (id: number) =>
      records.find((record) => record.id === id),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: records.map((record, position) => ({
        scheduleItemId: record.id,
        turn: 'WAITING_OTHERS',
        observed: true,
        position,
        groupKey: 'schedule:1,2',
        groupKind: WorkGroupKind.CONFIRMED,
      })),
    });
    resolve.execute.mockResolvedValue(
      new Map(
        records.map((record) => [
          record.id,
          {
            turn: 'WAITING_OTHERS',
            reason: '리뷰 대기',
            observed: true,
            wait: null,
          },
        ]),
      ),
    );
    const result = await usecase.execute(input);
    expect(result.waiting?.count).toBe(1);
    expect(result.backlog?.waiting).toBe(1);
    expect(result.notDone).toEqual([]);
    expect(result.waitingGroups).toEqual([
      expect.objectContaining({
        groupKind: WorkGroupKind.CONFIRMED,
        members: [
          expect.objectContaining({
            title: '운영 PR',
            completed: false,
            turn: 'WAITING_OTHERS',
          }),
          expect.objectContaining({
            title: '개발 PR',
            completed: false,
            turn: 'WAITING_OTHERS',
          }),
        ],
      }),
    ]);
  });
  it('내 일이 아니라고 정정한 항목은 완료 목록과 완료율에서 제외한다', async () => {
    const { usecase, repository, dailyTodoRepository } = createDeps();
    const done = item(1, '다른 사람 일', ScheduleStatus.DONE, {
      completedAt: now,
    });
    repository.findCompletedBetween.mockResolvedValue([done]);
    repository.findById.mockResolvedValue(done);
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [
        { scheduleItemId: 1, turn: 'NOT_MINE', observed: true, position: 0 },
      ],
    });
    const result = await usecase.execute(input);
    expect(result.done).toEqual([]);
    expect(result.notDone).toEqual([]);
    expect(result.ratio).toBeNull();
  });

  it('spec 예시: 3개 중 2개 끝냄 (67%), 남을 기다린 일 2개, 밀린 일 3개 내 차례 1 남 기다림 2 확인 못 함 0', async () => {
    const { usecase, repository, dailyTodoRepository, resolve } = createDeps();
    const records = [
      item(1, '알림 설정 화면 고치기', ScheduleStatus.IN_PROGRESS, {
        createdAt: new Date('2026-11-04T00:00:00Z'),
      }),
      item(2, '학교 관리자 화면', ScheduleStatus.DONE, { completedAt: now }),
      item(3, '작업 현황 정리', ScheduleStatus.DONE, { completedAt: now }),
      item(4, '공지 첨부파일 저장 오류', ScheduleStatus.IN_PROGRESS, {
        createdAt: new Date('2026-10-29T00:00:00Z'),
      }),
      item(5, '상벌점 입장 링크', ScheduleStatus.IN_PROGRESS, {
        createdAt: new Date('2026-10-31T00:00:00Z'),
      }),
    ];
    repository.findCompletedBetween.mockResolvedValue(records.slice(1, 3));
    repository.findById.mockImplementation(async (id: number) =>
      records.find((record) => record.id === id),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: records.map((record, position) => ({
        scheduleItemId: record.id,
        turn: position < 3 ? 'MY_TURN' : 'WAITING_OTHERS',
        observed: true,
        position,
      })),
    });
    resolve.execute.mockResolvedValue(
      new Map([
        [
          1,
          { turn: 'MY_TURN', reason: '충돌 있음', observed: true, wait: null },
        ],
        [
          4,
          {
            turn: 'WAITING_OTHERS',
            reason: '리뷰 대기',
            observed: true,
            wait: { label: '리뷰 요청 후 3일째 답 없음', days: 3 },
          },
        ],
        [
          5,
          {
            turn: 'WAITING_OTHERS',
            reason: '리뷰 대기',
            observed: true,
            wait: { label: '리뷰 요청 후 2일째 답 없음', days: 2 },
          },
        ],
      ]),
    );

    const result = await usecase.execute(input);

    expect(result.ratio).toEqual({ done: 2, total: 3 });
    expect(result.done.map((line) => line.inMorningRatio)).toEqual([
      true,
      true,
    ]);
    expect(result.notDone.map((line) => line.inMorningRatio)).toEqual([true]);
    expect(result.waiting).toEqual({
      count: 2,
      atLeast: false,
      longest: '리뷰 요청 후 3일째 답 없음',
    });
    expect(result.backlog).toEqual({ myTurn: 1, waiting: 2, unknown: 0 });
    expect(result.done.map((line) => line.title)).toEqual([
      '학교 관리자 화면',
      '작업 현황 정리',
    ]);
    expect(result.notDone.map((line) => line.title)).toEqual([
      '알림 설정 화면 고치기',
    ]);
    expect(result.notDone.map((line) => line.turn)).toEqual(['MY_TURN']);
    expect(result.notDone.map((line) => line.detail)).toEqual(['충돌 풀기']);
  });

  it('에이전트 예약 점검(🤖)은 한 일로 세지 않는다', async () => {
    const { usecase, repository } = createDeps();
    const human = item(1, '오늘 끝난 일', ScheduleStatus.DONE, {
      completedAt: now,
    });
    const agent = item(2, '[예약: dry-run 재시도]', ScheduleStatus.DONE, {
      completedAt: now,
      source: ScheduleSource.CLAUDE_SESSION,
    });
    const cloud = item(3, '[스케줄러] 안내 줄 확인', ScheduleStatus.DONE, {
      completedAt: now,
      source: ScheduleSource.CLAUDE_CLOUD,
    });
    repository.findCompletedBetween.mockResolvedValue([human, agent, cloud]);

    const result = await usecase.execute({ ...input, morningDelivered: false });

    expect(result.done.map((line) => line.title)).toEqual(['오늘 끝난 일']);
  });

  it('ignores list when morning not delivered', async () => {
    const { usecase, repository, dailyTodoRepository, resolve } = createDeps();
    const done = item(1, '오늘 끝난 일', ScheduleStatus.DONE, {
      completedAt: now,
    });
    const waiting = item(2, '진행 중인 일', ScheduleStatus.IN_PROGRESS);
    repository.findCompletedBetween.mockResolvedValue([done]);
    repository.findUndated.mockResolvedValue([waiting]);
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [
        { scheduleItemId: 1, turn: 'MY_TURN', observed: true, position: 0 },
      ],
    });
    resolve.execute.mockResolvedValue(
      new Map([
        [
          2,
          { turn: 'WAITING_OTHERS', reason: null, observed: true, wait: null },
        ],
      ]),
    );

    const result = await usecase.execute({ ...input, morningDelivered: false });

    expect(result.hasMorningList).toBe(false);
    expect(result.ratio).toBeNull();
    expect(result.done[0].outsideMorningList).toBe(false);
    expect(result.notDone).toEqual([]);
    expect(result.waiting?.count).toBe(1);
    expect(result.backlog).toEqual({ myTurn: 0, waiting: 1, unknown: 0 });
    expect(dailyTodoRepository.findForDate).not.toHaveBeenCalled();
  });

  it('SKIPPED 와 저장소에서 사라진 업무는 분모에서 빠진다', async () => {
    const { usecase, repository, dailyTodoRepository } = createDeps();
    repository.findById.mockImplementation(async (id: number) =>
      id === 1 ? item(1, '그만둔 일', ScheduleStatus.SKIPPED) : null,
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [1, 2].map((scheduleItemId, position) => ({
        scheduleItemId,
        turn: 'MY_TURN',
        observed: true,
        position,
      })),
    });

    const result = await usecase.execute(input);

    expect(result.ratio).toBeNull();
    expect(result.notDone).toEqual([]);
  });

  it('차례를 확인하지 못한 일은 완료율과 못 끝낸 일에서 제외한다', async () => {
    const { usecase, repository, dailyTodoRepository, resolve } = createDeps();
    const uncertain = item(1, '확인 필요', ScheduleStatus.IN_PROGRESS);
    repository.findById.mockResolvedValue(uncertain);
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [
        { scheduleItemId: 1, turn: 'UNKNOWN', observed: false, position: 0 },
      ],
    });
    resolve.execute.mockResolvedValue(
      new Map([
        [1, { turn: 'UNKNOWN', reason: null, observed: false, wait: null }],
      ]),
    );
    const result = await usecase.execute(input);
    expect(result.ratio).toBeNull();
    expect(result.notDone).toEqual([]);
  });

  it('멈춘 일(STALLED)은 분모와 못 끝낸 일에서 빠지고, 그날 끝나면 아침 목록 안 완료로 남는다', async () => {
    const { usecase, repository, dailyTodoRepository, resolve } = createDeps();
    const records = [
      item(1, '오늘 할 일', ScheduleStatus.DONE, { completedAt: now }),
      item(2, '남은 일', ScheduleStatus.IN_PROGRESS),
      item(3, '멈췄다 머지된 초안', ScheduleStatus.DONE, { completedAt: now }),
      item(4, '여전히 멈춘 초안', ScheduleStatus.IN_PROGRESS),
    ];
    repository.findCompletedBetween.mockResolvedValue([records[0], records[2]]);
    repository.findById.mockImplementation(async (id: number) =>
      records.find((record) => record.id === id),
    );
    resolve.execute.mockResolvedValue(
      new Map([
        [2, { turn: 'MY_TURN', reason: null, observed: true, wait: null }],
      ]),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: records.map((record, position) => ({
        scheduleItemId: record.id,
        turn: position < 2 ? 'MY_TURN' : 'STALLED',
        observed: true,
        position,
      })),
    });

    const result = await usecase.execute(input);

    expect(result.ratio).toEqual({ done: 1, total: 2 });
    expect(result.notDone.map((line) => line.title)).toEqual(['남은 일']);
    expect(
      result.done.map((line) => [line.title, line.outsideMorningList]),
    ).toEqual([
      ['오늘 할 일', false],
      ['멈췄다 머지된 초안', false],
    ]);
  });

  it('waiting line uses 이상 when unobserved', async () => {
    const { usecase, repository, dailyTodoRepository, resolve } = createDeps();
    repository.findById.mockResolvedValue(
      item(1, '대기', ScheduleStatus.IN_PROGRESS),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [
        {
          scheduleItemId: 1,
          turn: 'WAITING_OTHERS',
          observed: true,
          position: 0,
        },
      ],
    });
    resolve.execute.mockResolvedValue(
      new Map([
        [
          1,
          { turn: 'WAITING_OTHERS', reason: null, observed: false, wait: null },
        ],
      ]),
    );

    const result = await usecase.execute(input);

    expect(result.waiting).toEqual({ count: 1, atLeast: true, longest: null });
  });

  it('오늘 끝냈다 다시 연 일은 분자에 들지 않는다', async () => {
    const { usecase, repository, dailyTodoRepository, resolve } = createDeps();
    resolve.execute.mockResolvedValue(
      new Map([
        [1, { turn: 'MY_TURN', reason: null, observed: true, wait: null }],
      ]),
    );
    repository.findById.mockResolvedValue(
      item(1, '다시 연 일', ScheduleStatus.IN_PROGRESS, { completedAt: now }),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [
        { scheduleItemId: 1, turn: 'MY_TURN', observed: true, position: 0 },
      ],
    });

    const result = await usecase.execute(input);

    expect(result.ratio).toEqual({ done: 0, total: 1 });
    expect(result.notDone[0].inMorningRatio).toBe(true);
  });

  it('같은 일 후보는 완료율에 넣지 않는다', async () => {
    const { usecase, repository, dailyTodoRepository } = createDeps();
    const records = [
      item(1, '쿠폰 적용(개발)', ScheduleStatus.DONE, { completedAt: now }),
      item(2, '쿠폰 적용', ScheduleStatus.IN_PROGRESS),
    ];
    repository.findCompletedBetween.mockResolvedValue([records[0]]);
    repository.findById.mockImplementation(async (id: number) =>
      records.find((record) => record.id === id),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: records.map((record, position) => ({
        scheduleItemId: record.id,
        turn: 'MY_TURN',
        observed: true,
        position,
        groupKey: 'schedule:1,2',
        groupKind: WorkGroupKind.CANDIDATE,
      })),
    });

    const result = await usecase.execute(input);

    expect(result.ratio).toBeNull();
    expect(result.hasUnconfirmedGroups).toBe(true);
  });

  it('확정된 같은 일은 한 건으로 세고 내 차례인 원본을 모두 끝내야 완료다', async () => {
    const { usecase, repository, dailyTodoRepository, resolve } = createDeps();
    resolve.execute.mockResolvedValue(
      new Map([
        [2, { turn: 'MY_TURN', reason: null, observed: true, wait: null }],
      ]),
    );
    const first = item(1, '쿠폰 적용(개발)', ScheduleStatus.DONE, {
      completedAt: now,
    });
    const second = item(2, '쿠폰 적용', ScheduleStatus.IN_PROGRESS);
    const other = item(3, '별개 일', ScheduleStatus.DONE, {
      completedAt: now,
    });
    const records = [first, second, other];
    repository.findCompletedBetween.mockResolvedValue([first, other]);
    repository.findById.mockImplementation(async (id: number) =>
      records.find((record) => record.id === id),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: records.map((record, position) => ({
        scheduleItemId: record.id,
        turn: 'MY_TURN',
        observed: true,
        position,
        ...(position < 2
          ? { groupKey: 'schedule:1,2', groupKind: WorkGroupKind.CONFIRMED }
          : {}),
      })),
    });

    const partial = await usecase.execute(input);
    expect(partial.ratio).toEqual({ done: 1, total: 2 });
    expect(partial.notDone[0]).toEqual(
      expect.objectContaining({
        inMorningRatio: true,
        groupKind: WorkGroupKind.CONFIRMED,
      }),
    );
    expect(partial.notDone[0].consecutiveMorningListDays).toBeUndefined();

    second.status = ScheduleStatus.DONE;
    second.completedAt = now;
    repository.findCompletedBetween.mockResolvedValue(records);
    const complete = await usecase.execute(input);
    expect(complete.ratio).toEqual({ done: 2, total: 2 });
  });

  it('내 차례 원본은 끝났고 승인 대기 원본만 남은 그룹을 못 한 일로 세지 않는다', async () => {
    const { usecase, repository, dailyTodoRepository, resolve } = createDeps();
    resolve.execute.mockResolvedValue(
      new Map([
        [
          2,
          {
            turn: 'WAITING_OTHERS',
            reason: '리뷰 대기',
            observed: true,
            wait: null,
          },
        ],
      ]),
    );
    const done = item(1, '쿠폰 적용(개발)', ScheduleStatus.DONE, {
      completedAt: now,
    });
    const waiting = item(2, '쿠폰 적용', ScheduleStatus.IN_PROGRESS);
    repository.findCompletedBetween.mockResolvedValue([done]);
    repository.findById.mockImplementation(async (id: number) =>
      [done, waiting].find((record) => record.id === id),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [done, waiting].map((record, position) => ({
        scheduleItemId: record.id,
        turn: position === 0 ? 'MY_TURN' : 'WAITING_OTHERS',
        observed: true,
        position,
        groupKey: 'schedule:1,2',
        groupKind: WorkGroupKind.CONFIRMED,
      })),
    });

    const result = await usecase.execute(input);

    expect(result.notDone).toEqual([]);
    expect(result.done[0].members).toEqual([
      expect.objectContaining({ completed: true, turn: 'MY_TURN' }),
      expect.objectContaining({ completed: false, turn: 'WAITING_OTHERS' }),
    ]);
    expect(result.ratio).toEqual({ done: 1, total: 1 });
  });

  it('오늘 완료한 PR과 linked PR 머지는 별도 머지 건수에서 중복하지 않는다', async () => {
    const { usecase, repository } = createDeps();
    repository.findCompletedBetween.mockResolvedValue([
      item(1, 'PR 완료', ScheduleStatus.DONE, {
        source: ScheduleSource.GITHUB_PR,
        sourceKey: 'https://github.com/acme/app/pull/1',
        completedAt: now,
      }),
      item(2, '연결된 이슈 완료', ScheduleStatus.DONE, {
        source: ScheduleSource.GITHUB_ISSUE,
        completedAt: now,
      }),
    ]);
    repository.findMergedPullRequestUrls.mockResolvedValue(
      new Set(['https://github.com/acme/app/pull/2']),
    );

    const result = await usecase.execute({
      ...input,
      mergedPullRequestUrls: [
        'https://github.com/acme/app/pull/1',
        'https://github.com/acme/app/pull/2',
        'https://github.com/acme/app/pull/3',
      ],
    });

    expect(result.extraMergedPrCount).toBe(1);
    expect(repository.findMergedPullRequestUrls).toHaveBeenCalledWith([1, 2]);
  });

  it('남은 일 하나라도 미관측이면 대기 수를 이상으로 표시한다', async () => {
    const { usecase, repository, dailyTodoRepository, resolve } = createDeps();
    repository.findById.mockImplementation(async (id: number) =>
      item(id, `업무 ${id}`, ScheduleStatus.IN_PROGRESS),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [1, 2].map((scheduleItemId, position) => ({
        scheduleItemId,
        turn: 'MY_TURN',
        observed: true,
        position,
      })),
    });
    resolve.execute.mockResolvedValue(
      new Map([
        [
          1,
          { turn: 'WAITING_OTHERS', reason: null, observed: true, wait: null },
        ],
        [2, { turn: 'UNKNOWN', reason: null, observed: false, wait: null }],
      ]),
    );

    const result = await usecase.execute(input);

    expect(result.waiting).toEqual({ count: 1, atLeast: true, longest: null });
  });

  it('아침 목록이 없어도 기한 없는 진행 업무의 미관측을 대기 수에 반영한다', async () => {
    const { usecase, repository, resolve } = createDeps();
    repository.findUndated.mockResolvedValue([
      item(1, '대기', ScheduleStatus.IN_PROGRESS),
      item(2, '확인 실패', ScheduleStatus.IN_PROGRESS),
    ]);
    resolve.execute.mockResolvedValue(
      new Map([
        [
          1,
          { turn: 'WAITING_OTHERS', reason: null, observed: true, wait: null },
        ],
        [2, { turn: 'UNKNOWN', reason: null, observed: false, wait: null }],
      ]),
    );

    const result = await usecase.execute({ ...input, morningDelivered: false });

    expect(result.waiting).toEqual({ count: 1, atLeast: true, longest: null });
  });

  it('오늘 이전에 끝난 아침 항목은 비율 분모에서 제외한다', async () => {
    const { usecase, repository, dailyTodoRepository } = createDeps();
    repository.findById.mockImplementation(async (id: number) =>
      item(
        id,
        `업무 ${id}`,
        id === 1 ? ScheduleStatus.DONE : ScheduleStatus.IN_PROGRESS,
        {
          completedAt: id === 1 ? new Date('2026-11-04T10:00:00Z') : null,
        },
      ),
    );
    dailyTodoRepository.findForDate.mockResolvedValue({
      status: 'LISTED',
      entries: [1, 2].map((scheduleItemId, position) => ({
        scheduleItemId,
        turn: 'MY_TURN',
        observed: true,
        position,
      })),
    });

    const result = await usecase.execute(input);

    expect(result.ratio).toEqual({ done: 0, total: 1 });
  });

  it('저장소 조회 실패 시 loadFailed', async () => {
    const { usecase, repository } = createDeps();
    repository.findCompletedBetween.mockRejectedValue(new Error('DB 장애'));

    const result = await usecase.execute(input);

    expect(result.loadFailed).toBe(true);
    expect(result.done).toEqual([]);
  });

  it('23:59 KST 완료는 오늘, 00:01 KST 는 내일', async () => {
    const { usecase, repository } = createDeps();
    const beforeMidnight = item(1, '자정 전', ScheduleStatus.DONE, {
      completedAt: new Date('2026-11-05T14:59:00Z'),
    });
    const afterMidnight = item(2, '자정 후', ScheduleStatus.DONE, {
      completedAt: new Date('2026-11-05T15:01:00Z'),
    });
    repository.findCompletedBetween.mockImplementation(
      async ({ from, to }: { from: Date; to: Date }) =>
        [beforeMidnight, afterMidnight].filter(
          (record) =>
            record.completedAt &&
            record.completedAt >= from &&
            record.completedAt < to,
        ),
    );

    const first = await usecase.execute({ ...input, kstDate: '2026-11-05' });
    const second = await usecase.execute({ ...input, kstDate: '2026-11-06' });

    expect(first.done.map((line) => line.title)).toEqual(['자정 전']);
    expect(second.done.map((line) => line.title)).toEqual(['자정 후']);
  });

  describe('같은 변경을 base 브랜치마다 낸 PR', () => {
    const pullRequest = (
      id: number,
      number: number,
      title = '재시작 준비 중 작업 유지',
    ) =>
      item(id, title, ScheduleStatus.DONE, {
        completedAt: now,
        source: ScheduleSource.GITHUB_PR,
        sourceKey: `https://github.com/acme/api/pull/${number}`,
        sourceUrl: `https://github.com/acme/api/pull/${number}`,
      });

    const listWith = (
      dailyTodoRepository: ReturnType<typeof createDeps>['dailyTodoRepository'],
      ids: number[],
    ) =>
      dailyTodoRepository.findForDate.mockResolvedValue({
        status: 'LISTED',
        entries: ids.map((scheduleItemId, position) => ({
          scheduleItemId,
          turn: 'MY_TURN',
          observed: true,
          position,
        })),
      });

    it('제목만 같은 두 PR은 합치지 않고 두 링크를 보존한다', async () => {
      const { usecase, repository, dailyTodoRepository } = createDeps();
      // 목록 밖(1563)이 먼저 와도 목록 안(1562)으로 바뀌어야 한다.
      const records = [pullRequest(2, 1563), pullRequest(1, 1562)];
      repository.findCompletedBetween.mockResolvedValue(records);
      repository.findById.mockImplementation(async (id: number) =>
        records.find((record) => record.id === id),
      );
      listWith(dailyTodoRepository, [1]);

      const result = await usecase.execute(input);

      expect(
        result.done.map((line) => [line.url, line.outsideMorningList]),
      ).toEqual([
        ['https://github.com/acme/api/pull/1563', true],
        ['https://github.com/acme/api/pull/1562', false],
      ]);
    });

    it('명시적 연결이 없는 두 PR은 완료율도 두 건으로 센다', async () => {
      const { usecase, repository, dailyTodoRepository } = createDeps();
      const records = [pullRequest(1, 1562), pullRequest(2, 1563)];
      repository.findCompletedBetween.mockResolvedValue(records);
      repository.findById.mockImplementation(async (id: number) =>
        records.find((record) => record.id === id),
      );
      listWith(dailyTodoRepository, [1, 2]);

      const result = await usecase.execute(input);

      expect(result.done).toHaveLength(2);
      expect(result.ratio).toEqual({ done: 2, total: 2 });
    });

    it('확정 그룹은 두 원본 링크를 한 건에 보존한다', async () => {
      const { usecase, repository, dailyTodoRepository } = createDeps();
      const records = [pullRequest(1, 1562), pullRequest(2, 1563)];
      repository.findCompletedBetween.mockResolvedValue(records);
      repository.findById.mockImplementation(async (id: number) =>
        records.find((record) => record.id === id),
      );
      dailyTodoRepository.findForDate.mockResolvedValue({
        status: 'LISTED',
        entries: records.map((record, position) => ({
          scheduleItemId: record.id,
          turn: 'MY_TURN',
          observed: true,
          position,
          groupKey: 'schedule:1,2',
          groupKind: WorkGroupKind.CONFIRMED,
        })),
      });

      const result = await usecase.execute(input);

      expect(result.done).toHaveLength(1);
      expect(result.done[0].members?.map((member) => member.url)).toEqual([
        'https://github.com/acme/api/pull/1562',
        'https://github.com/acme/api/pull/1563',
      ]);
      expect(result.ratio).toEqual({ done: 1, total: 1 });
    });

    it('후보 그룹의 일부만 끝나도 두 PR의 상태와 링크가 함께 남는다', async () => {
      const { usecase, repository, dailyTodoRepository, resolve } =
        createDeps();
      const done = pullRequest(1, 1562);
      const pending = item(
        2,
        '재시작 준비 중 작업 유지',
        ScheduleStatus.IN_PROGRESS,
        {
          source: ScheduleSource.GITHUB_PR,
          sourceKey: 'https://github.com/acme/api/pull/1563',
          sourceUrl: 'https://github.com/acme/api/pull/1563',
        },
      );
      repository.findCompletedBetween.mockResolvedValue([done]);
      repository.findById.mockImplementation(async (id: number) =>
        [done, pending].find((record) => record.id === id),
      );
      dailyTodoRepository.findForDate.mockResolvedValue({
        status: 'LISTED',
        entries: [done, pending].map((record, position) => ({
          scheduleItemId: record.id,
          turn: 'MY_TURN',
          observed: true,
          position,
          groupKey: 'schedule:1,2',
          groupKind: WorkGroupKind.CANDIDATE,
        })),
      });
      resolve.execute.mockResolvedValue(
        new Map([
          [
            2,
            {
              turn: 'MY_TURN',
              reason: 'CI 실패',
              observed: true,
              wait: null,
            },
          ],
        ]),
      );

      const result = await usecase.execute(input);

      expect(result.done).toEqual([]);
      expect(result.notDone[0].groupKind).toBe(WorkGroupKind.CANDIDATE);
      expect(result.notDone[0].inMorningRatio).toBe(false);
      expect(result.notDone[0].consecutiveMorningListDays).toBeUndefined();
      expect(result.notDone[0].members).toEqual([
        expect.objectContaining({ url: done.sourceUrl, completed: true }),
        expect.objectContaining({ url: pending.sourceUrl, completed: false }),
      ]);
      expect(result.ratio).toBeNull();
    });

    it('저장소나 제목이 다르면 합치지 않고, 출처로 묶음 이름을 정한다', async () => {
      const { usecase, repository } = createDeps();
      repository.findCompletedBetween.mockResolvedValue([
        pullRequest(1, 1),
        pullRequest(2, 2, '다른 일'),
        item(3, '재시작 준비 중 작업 유지', ScheduleStatus.DONE, {
          completedAt: now,
          source: ScheduleSource.NOTION_TASK,
        }),
        item(4, '손으로 적은 일', ScheduleStatus.DONE, {
          completedAt: now,
          source: ScheduleSource.MANUAL,
        }),
      ]);

      const result = await usecase.execute(input);

      expect(result.done.map((line) => line.project)).toEqual([
        'api',
        'api',
        '노션',
        '그 밖의 일',
      ]);
    });
  });
});
