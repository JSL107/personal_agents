import { Inject, Injectable, Logger } from '@nestjs/common';

import { addDaysTo } from '../../common/util/kst-date.util';
import {
  DailyTodoEntryInput,
  DailyTodoHistoryRecord,
  STALLED_TURN,
} from '../domain/daily-todo.type';
import { displayTitle } from '../domain/display-title';
import { nextActionOf, WAIT_ACTION } from '../domain/next-action';
import { kstStartOfDay } from '../domain/parse-due-date';
import {
  DAILY_TODO_REPOSITORY_PORT,
  DailyTodoRepositoryPort,
} from '../domain/port/daily-todo.repository.port';
import {
  SCHEDULE_REPOSITORY_PORT,
  ScheduleRepositoryPort,
} from '../domain/port/schedule.repository.port';
import { keepOnePerWork, projectOf } from '../domain/same-work';
import {
  isAgentScheduleSource,
  ScheduleItemRecord,
  ScheduleSource,
  ScheduleStatus,
} from '../domain/schedule.type';
import { countTrackedDays } from '../domain/tracked-day-count';
import {
  ResolvedTurn,
  ResolveWorkTurnsUsecase,
} from './resolve-work-turns.usecase';

export interface EveningLine {
  scheduleItemId?: number;
  inMorningRatio?: boolean;
  title: string;
  url: string | null;
  detail: string | null;
  outsideMorningList: boolean;
  trackedDays?: number;
  turn?: ResolvedTurn['turn'];
  turnObserved?: boolean;
  consecutiveMorningListDays?: number;
  consecutiveMorningListAtLeast?: boolean;
  // 묶음 이름 — GitHub 항목은 저장소, 그 밖은 출처. 본문이 이것으로 일을 묶는다.
  project: string;
}

export interface EveningTodoSummary {
  loadFailed: boolean;
  hasMorningList: boolean;
  done: EveningLine[];
  extraMergedPrCount: number;
  notDone: EveningLine[];
  ratio: { done: number; total: number } | null;
  waiting: { count: number; atLeast: boolean; longest: string | null } | null;
  backlog: { myTurn: number; waiting: number; unknown: number } | null;
}

interface BuildEveningInput {
  ownerId: string | null;
  kstDate: string;
  now: Date;
  mergedPullRequestUrls: string[] | null;
  morningDelivered: boolean;
}

interface RankedItem {
  item: ScheduleItemRecord;
  resolved: ResolvedTurn;
  dayCount: number;
}

interface FromMorningInput {
  ownerId: string;
  kstDate: string;
  entries: DailyTodoEntryInput[];
  done: EveningLine[];
  extraMergedPrCount: number;
  from: Date;
  to: Date;
  now: Date;
}

interface RemainingCounts {
  waiting: EveningTodoSummary['waiting'];
  backlog: EveningTodoSummary['backlog'];
}

const unknown: ResolvedTurn = {
  turn: 'UNKNOWN',
  reason: null,
  observed: false,
  wait: null,
};

const empty = (loadFailed: boolean): EveningTodoSummary => ({
  loadFailed,
  hasMorningList: false,
  done: [],
  extraMergedPrCount: 0,
  notDone: [],
  ratio: null,
  waiting: null,
  backlog: null,
});

const line = ({
  item,
  outsideMorningList,
}: {
  item: ScheduleItemRecord;
  outsideMorningList: boolean;
}): EveningLine => ({
  scheduleItemId: item.id,
  title: displayTitle(item),
  url: item.sourceUrl ?? item.linkUrl,
  detail: null,
  outsideMorningList,
  project: projectOf(item),
});

const notDoneAction = (resolved: ResolvedTurn): string => {
  if (resolved.turn === 'WAITING_OTHERS') {
    return WAIT_ACTION;
  }
  return nextActionOf(resolved.reason);
};

const turnRank = (resolved: ResolvedTurn): number => {
  switch (resolved.turn) {
    case 'MY_TURN':
      return 0;
    case 'UNKNOWN':
      return 1;
    case 'WAITING_OTHERS':
      return 2;
  }
};

const inRange = ({
  date,
  from,
  to,
}: {
  date: Date | null;
  from: Date;
  to: Date;
}): boolean => date !== null && date >= from && date < to;

const HISTORY_DAYS = 30;

interface MorningListStreak {
  days: number;
  atLeast: boolean;
}

const morningListStreak = ({
  scheduleItemId,
  kstDate,
  history,
}: {
  scheduleItemId: number;
  kstDate: string;
  history: Map<string, DailyTodoHistoryRecord>;
}): MorningListStreak => {
  const priorDates = Array.from({ length: HISTORY_DAYS - 1 }, (_, index) =>
    addDaysTo(kstDate, -index - 1),
  );
  const firstBreak = priorDates.findIndex((date) => {
    const list = history.get(date);
    if (!list || list.status === 'LOAD_FAILED') {
      return true;
    }
    if (list.status === 'EMPTY') {
      return true;
    }
    const hasItem = list.entries.some(
      (entry) => entry.scheduleItemId === scheduleItemId,
    );
    return !hasItem;
  });
  if (firstBreak === -1) {
    return { days: HISTORY_DAYS, atLeast: true };
  }
  const firstBrokenList = history.get(priorDates[firstBreak]);
  const atLeast = !firstBrokenList || firstBrokenList.status === 'LOAD_FAILED';
  const days = firstBreak + 1;
  return { days, atLeast };
};

@Injectable()
export class BuildEveningTodoSummaryUsecase {
  private readonly logger = new Logger(BuildEveningTodoSummaryUsecase.name);

  constructor(
    @Inject(SCHEDULE_REPOSITORY_PORT)
    private readonly repository: ScheduleRepositoryPort,
    @Inject(DAILY_TODO_REPOSITORY_PORT)
    private readonly dailyTodoRepository: DailyTodoRepositoryPort,
    private readonly resolve: ResolveWorkTurnsUsecase,
  ) {}

  async execute({
    ownerId,
    kstDate,
    now,
    mergedPullRequestUrls,
    morningDelivered,
  }: BuildEveningInput): Promise<EveningTodoSummary> {
    if (!ownerId) {
      this.logger.warn(
        '업무 소유자 설정이 없어 저녁 업무를 불러올 수 없습니다.',
      );
      return empty(true);
    }

    const [year, month, day] = kstDate.split('-').map(Number);
    const from = kstStartOfDay({ year, month, day });
    const to = new Date(from.getTime() + 24 * 60 * 60 * 1000);

    try {
      const completed = (
        await this.repository.findCompletedBetween({
          slackUserId: ownerId,
          from,
          to,
        })
      ).filter(
        (item) =>
          item.status === ScheduleStatus.DONE &&
          // 에이전트 예약 점검은 사람이 한 일이 아니다 — 「아침 목록 밖」에 🤖 줄로 섞였다(2026-12-10 피드백).
          !isAgentScheduleSource(item.source) &&
          inRange({ date: item.completedAt, from, to }),
      );
      const list = morningDelivered
        ? await this.dailyTodoRepository.findForDate({
            slackUserId: ownerId,
            kstDate,
          })
        : null;
      const hasMorningList = list?.status === 'LISTED';
      const entries = hasMorningList ? list.entries : [];
      const listedIds = new Set(entries.map((entry) => entry.scheduleItemId));
      const isOutside = (item: ScheduleItemRecord): boolean =>
        hasMorningList && !listedIds.has(item.id);
      // 브랜치별 PR 쌍은 한 줄로. 아침 목록 안에 든 쪽을 남겨 「아침 목록 밖」으로 잘못 분류되지 않게 한다.
      const done = keepOnePerWork({
        entries: completed,
        itemOf: (item) => item,
        prefers: ({ current, kept }) => isOutside(kept) && !isOutside(current),
      }).map((item) => line({ item, outsideMorningList: isOutside(item) }));
      const mergedForDoneItems =
        await this.repository.findMergedPullRequestUrls(
          completed.map((item) => item.id),
        );
      const completedPrKeys = new Set(
        completed
          .filter((item) => item.source === ScheduleSource.GITHUB_PR)
          .map((item) => item.sourceKey)
          .filter((key): key is string => key !== null),
      );
      // 수집 경로가 URL 을 소문자로 비교하므로(reconcile-pull-requests) 여기서도 대소문자를 무시한다.
      const countedUrls = new Set(
        [...completedPrKeys, ...mergedForDoneItems].map((url) =>
          url.toLowerCase(),
        ),
      );
      const extraMergedPrCount = [
        ...new Set(
          (mergedPullRequestUrls ?? []).map((url) => url.toLowerCase()),
        ),
      ].filter((url) => !countedUrls.has(url)).length;

      if (hasMorningList) {
        return await this.fromMorningList({
          ownerId,
          kstDate,
          entries,
          done,
          extraMergedPrCount,
          from,
          to,
          now,
        });
      }

      const undated = (await this.repository.findUndated(ownerId)).filter(
        (item) =>
          item.status === ScheduleStatus.IN_PROGRESS && item.dueDate === null,
      );
      const ranked = await this.rank({ items: undated, now });
      const counts = this.countRemaining(ranked);
      return {
        loadFailed: false,
        hasMorningList: false,
        done,
        extraMergedPrCount,
        notDone: [],
        ratio: null,
        waiting: counts.waiting,
        backlog: counts.backlog,
      };
    } catch (error) {
      this.logger.warn(`저녁 업무 조회 실패: ${String(error)}`);
      return empty(true);
    }
  }

  private async fromMorningList(
    input: FromMorningInput,
  ): Promise<EveningTodoSummary> {
    const found = await Promise.all(
      input.entries.map((entry) =>
        this.repository.findById(entry.scheduleItemId),
      ),
    );
    const records = new Map<number, ScheduleItemRecord>();
    for (const item of found) {
      if (item && item.slackUserId === input.ownerId) {
        records.set(item.id, item);
      }
    }
    const ratioEntries = input.entries.filter((entry) => {
      const item = records.get(entry.scheduleItemId);
      if (
        !item ||
        entry.turn === 'WAITING_OTHERS' ||
        // 멈춘 일은 오늘 할 일로 고른 게 아니라 보이게 둔 것이라 완료율을 깎지 않는다.
        entry.turn === STALLED_TURN ||
        item.status === ScheduleStatus.SKIPPED
      ) {
        return false;
      }
      return !(
        item.status === ScheduleStatus.DONE &&
        item.completedAt !== null &&
        item.completedAt < input.from
      );
    });
    const ratioIds = new Set(ratioEntries.map((entry) => entry.scheduleItemId));
    const ratio = ratioEntries.length
      ? {
          done: ratioEntries.filter((entry) => {
            const item = records.get(entry.scheduleItemId);
            return (
              item?.status === ScheduleStatus.DONE &&
              inRange({
                date: item.completedAt,
                from: input.from,
                to: input.to,
              })
            );
          }).length,
          total: ratioEntries.length,
        }
      : null;
    // 멈춘 일은 아침에 따로 보였으니 매일 저녁 「못 끝낸 일」로 다시 세지 않는다.
    const remaining = input.entries
      .filter((entry) => entry.turn !== STALLED_TURN)
      .map((entry) => records.get(entry.scheduleItemId))
      .filter(
        (item): item is ScheduleItemRecord =>
          item !== undefined &&
          [ScheduleStatus.OPEN, ScheduleStatus.IN_PROGRESS].includes(
            item.status,
          ),
      );
    const ranked = await this.rank({ items: remaining, now: input.now });
    const counts = this.countRemaining(ranked);
    const history = await this.loadMorningHistory({
      ownerId: input.ownerId,
      kstDate: input.kstDate,
      hasRemaining: ranked.length > 0,
    });
    const historyByDate = new Map(history.map((list) => [list.kstDate, list]));
    // 아침과 같은 다음 행동 문장. 「N일째」는 목록에 오른 날수라 마감으로 오독돼 싣지 않는다(2026-12-08 피드백).
    const notDone = ranked.map(({ item, resolved, dayCount }) => {
      const streak = morningListStreak({
        scheduleItemId: item.id,
        kstDate: input.kstDate,
        history: historyByDate,
      });
      return {
        ...line({ item, outsideMorningList: false }),
        inMorningRatio: ratioIds.has(item.id),
        trackedDays: dayCount,
        consecutiveMorningListDays: streak.days,
        consecutiveMorningListAtLeast: streak.atLeast,
        turn: resolved.turn,
        turnObserved: resolved.observed,
        detail: notDoneAction(resolved),
      };
    });
    return {
      loadFailed: false,
      hasMorningList: true,
      done: input.done.map((item) => ({
        ...item,
        inMorningRatio:
          item.scheduleItemId !== undefined &&
          ratioIds.has(item.scheduleItemId),
      })),
      extraMergedPrCount: input.extraMergedPrCount,
      notDone,
      ratio,
      waiting: counts.waiting,
      backlog: counts.backlog,
    };
  }

  private async loadMorningHistory({
    ownerId,
    kstDate,
    hasRemaining,
  }: {
    ownerId: string;
    kstDate: string;
    hasRemaining: boolean;
  }): Promise<DailyTodoHistoryRecord[]> {
    if (!hasRemaining) {
      return [];
    }
    try {
      const history = await this.dailyTodoRepository.findBetweenDates({
        slackUserId: ownerId,
        fromKstDate: addDaysTo(kstDate, 1 - HISTORY_DAYS),
        throughKstDate: addDaysTo(kstDate, -1),
      });
      return history;
    } catch (error) {
      this.logger.warn(`아침 목록 이력 조회 실패: ${String(error)}`);
      return [];
    }
  }

  private async rank({
    items,
    now,
  }: {
    items: ScheduleItemRecord[];
    now: Date;
  }): Promise<RankedItem[]> {
    const turns = await this.resolve.execute({ items, now });
    return items
      .map((item) => ({
        item,
        resolved: turns.get(item.id) ?? unknown,
        dayCount: countTrackedDays({ item, now }),
      }))
      .sort(
        (left, right) =>
          turnRank(left.resolved) - turnRank(right.resolved) ||
          right.dayCount - left.dayCount ||
          left.item.id - right.item.id,
      );
  }

  private countRemaining(ranked: RankedItem[]): RemainingCounts {
    if (ranked.length === 0) {
      return { waiting: null, backlog: null };
    }
    const waiting = ranked.filter(
      ({ resolved }) => resolved.turn === 'WAITING_OTHERS',
    );
    const longest = waiting
      .map(({ resolved }) => resolved.wait)
      .filter((wait) => wait?.days !== null && wait?.days !== undefined)
      .sort((left, right) => (right?.days ?? 0) - (left?.days ?? 0))[0];
    const waitingSummary =
      waiting.length > 0
        ? {
            count: waiting.length,
            atLeast: ranked.some(({ resolved }) => !resolved.observed),
            longest: longest?.label ?? null,
          }
        : null;
    return {
      waiting: waitingSummary,
      backlog: {
        myTurn: ranked.filter(({ resolved }) => resolved.turn === 'MY_TURN')
          .length,
        waiting: waiting.length,
        unknown: ranked.filter(({ resolved }) => resolved.turn === 'UNKNOWN')
          .length,
      },
    };
  }
}
