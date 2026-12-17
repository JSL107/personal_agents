import { stubOf } from '../../common/testing/stub.helper';
import { PrismaService } from '../../prisma/prisma.service';
import { DailyTodoPrismaRepository } from './daily-todo.prisma.repository';

describe('DailyTodoPrismaRepository', () => {
  const setup = () => {
    const lists = new Map<
      string,
      {
        id: number;
        status: string;
        entries: {
          scheduleItemId: number;
          turn: string;
          observed: boolean;
          position: number;
          signalRevision?: string;
        }[];
      }
    >();
    const key = (slackUserId: string, kstDate: string) =>
      `${slackUserId}:${kstDate}`;
    const client = {
      dailyTodoList: {
        updateMany: jest.fn(async () => ({ count: 1 })),
        upsert: jest.fn(async ({ where, create, update }) => {
          const name = key(
            where.slackUserId_kstDate.slackUserId,
            where.slackUserId_kstDate.kstDate,
          );
          const list = lists.get(name) ?? {
            id: lists.size + 1,
            status: create.status,
            entries: [],
          };
          list.status = update.status;
          lists.set(name, list);
          return list;
        }),
        findUnique: jest.fn(
          async ({ where }) =>
            lists.get(
              key(
                where.slackUserId_kstDate.slackUserId,
                where.slackUserId_kstDate.kstDate,
              ),
            ) ?? null,
        ),
        findMany: jest.fn(async ({ where, orderBy }) => {
          const found = [...lists.entries()]
            .filter(([name]) => {
              const prefix = `${where.slackUserId}:`;
              if (!name.startsWith(prefix)) {
                return false;
              }
              const date = name.slice(prefix.length);
              if (!where.kstDate) {
                return true;
              }
              return date >= where.kstDate.gte && date <= where.kstDate.lte;
            })
            .map(([name, list]) => ({
              kstDate: name.slice(`${where.slackUserId}:`.length),
              ...list,
            }));
          found.sort((left, right) => {
            if (orderBy.id) {
              return left.id - right.id;
            }
            const direction = orderBy.kstDate === 'desc' ? -1 : 1;
            return left.kstDate.localeCompare(right.kstDate) * direction;
          });
          return found;
        }),
      },
      dailyTodoEntry: {
        deleteMany: jest.fn(async ({ where }) => {
          for (const list of lists.values()) {
            if (list.id === where.listId) {
              list.entries = [];
            }
          }
        }),
        createMany: jest.fn(async ({ data }) => {
          for (const entry of data) {
            for (const list of lists.values()) {
              if (list.id === entry.listId) {
                list.entries.push({
                  scheduleItemId: entry.scheduleItemId,
                  turn: entry.turn,
                  observed: entry.observed,
                  position: entry.position,
                  ...(entry.signalRevision
                    ? { signalRevision: entry.signalRevision }
                    : {}),
                });
              }
            }
          }
        }),
      },
      workContextCorrectionHead: {
        updateMany: jest.fn(async () => ({ count: 0 })),
      },
      workContextCorrection: {
        findMany: jest.fn(async () => []),
      },
      workGroupDecision: {
        findMany: jest.fn(async () => []),
      },
      $transaction: async (
        callback: (transaction: unknown) => Promise<unknown>,
      ) => callback(client),
    };
    return new DailyTodoPrismaRepository(stubOf<PrismaService>(client));
  };
  const entry = {
    scheduleItemId: 1,
    turn: 'MY_TURN' as const,
    observed: true,
    position: 0,
  };
  it('replaceForDate replaces entries', async () => {
    const repository = setup();
    await repository.replaceForDate({
      slackUserId: 'U1',
      kstDate: '2026-11-05',
      status: 'LISTED',
      entries: [entry],
    });
    await repository.replaceForDate({
      slackUserId: 'U1',
      kstDate: '2026-11-05',
      status: 'LISTED',
      entries: [{ ...entry, scheduleItemId: 2 }],
    });
    expect(
      await repository.findForDate({
        slackUserId: 'U1',
        kstDate: '2026-11-05',
      }),
    ).toEqual({ status: 'LISTED', entries: [{ ...entry, scheduleItemId: 2 }] });
  });
  it('판정 당시 GitHub 신호 판본을 원본 항목에 보존한다', async () => {
    const repository = setup();
    const revised = { ...entry, signalRevision: 'github-revision-1' };
    await repository.replaceForDate({
      slackUserId: 'U1',
      kstDate: '2026-11-05',
      status: 'LISTED',
      entries: [revised],
    });
    const found = await repository.findForDate({
      slackUserId: 'U1',
      kstDate: '2026-11-05',
    });
    expect(found?.entries).toEqual([revised]);
  });
  it('EMPTY 헤더는 항목 없이 저장된다', async () => {
    const repository = setup();
    await repository.replaceForDate({
      slackUserId: 'U1',
      kstDate: '2026-11-05',
      status: 'EMPTY',
      entries: [],
    });
    expect(
      await repository.findForDate({
        slackUserId: 'U1',
        kstDate: '2026-11-05',
      }),
    ).toEqual({ status: 'EMPTY', entries: [] });
  });
  it('다른 날짜는 건드리지 않는다', async () => {
    const repository = setup();
    await repository.replaceForDate({
      slackUserId: 'U1',
      kstDate: '2026-11-04',
      status: 'LISTED',
      entries: [entry],
    });
    await repository.replaceForDate({
      slackUserId: 'U1',
      kstDate: '2026-11-05',
      status: 'EMPTY',
      entries: [],
    });
    expect(
      await repository.findForDate({
        slackUserId: 'U1',
        kstDate: '2026-11-04',
      }),
    ).toEqual({ status: 'LISTED', entries: [entry] });
  });
  it('지정한 소유자와 날짜 범위의 LISTED/EMPTY/LOAD_FAILED 이력을 가져온다', async () => {
    const repository = setup();
    await repository.replaceForDate({
      slackUserId: 'U1',
      kstDate: '2026-11-03',
      status: 'LISTED',
      entries: [entry],
    });
    await repository.replaceForDate({
      slackUserId: 'U1',
      kstDate: '2026-11-04',
      status: 'EMPTY',
      entries: [],
    });
    await repository.replaceForDate({
      slackUserId: 'U1',
      kstDate: '2026-11-05',
      status: 'LOAD_FAILED',
      entries: [],
    });
    await repository.replaceForDate({
      slackUserId: 'U2',
      kstDate: '2026-11-04',
      status: 'LISTED',
      entries: [entry],
    });

    expect(
      await repository.findBetweenDates({
        slackUserId: 'U1',
        fromKstDate: '2026-11-04',
        throughKstDate: '2026-11-05',
      }),
    ).toEqual([
      { kstDate: '2026-11-05', status: 'LOAD_FAILED', entries: [] },
      { kstDate: '2026-11-04', status: 'EMPTY', entries: [] },
    ]);
  });
});
