import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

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
import { projectOf } from '../domain/same-work';
import {
  isAgentScheduleSource,
  ScheduleItemRecord,
  ScheduleSource,
  ScheduleStatus,
} from '../domain/schedule.type';
import { countTrackedDays } from '../domain/tracked-day-count';
import { WorkGroupKind } from '../domain/work-group';
import { ApplyWorkContextCorrectionsUsecase } from './apply-work-context-corrections.usecase';
import { ApplyWorkContextRulesUsecase } from './apply-work-context-rules.usecase';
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
  groupKind?: WorkGroupKind.CONFIRMED | WorkGroupKind.CANDIDATE;
  members?: EveningGroupMember[];
}

export interface EveningGroupMember {
  title: string;
  url: string | null;
  completed: boolean;
  turn: DailyTodoEntryInput['turn'];
}

export interface EveningTodoSummary {
  loadFailed: boolean;
  hasMorningList: boolean;
  done: EveningLine[];
  extraMergedPrCount: number;
  notDone: EveningLine[];
  ratio: { done: number; total: number } | null;
  hasUnconfirmedGroups?: boolean;
  waitingGroups?: EveningLine[];
  unknownGroups?: EveningLine[];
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
  completed: ScheduleItemRecord[];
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
      (entry) =>
        entry.scheduleItemId === scheduleItemId && entry.turn !== 'NOT_MINE',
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

const groupEntries = (
  entries: DailyTodoEntryInput[],
): DailyTodoEntryInput[][] => {
  const groups = new Map<string, DailyTodoEntryInput[]>();
  for (const entry of entries) {
    if (!entry.groupKey || !entry.groupKind) {
      continue;
    }
    const members = groups.get(entry.groupKey) ?? [];
    members.push(entry);
    groups.set(entry.groupKey, members);
  }
  const grouped = [...groups.values()].filter(
    (members) =>
      members.length > 1 &&
      members.every((member) => member.groupKind === members[0].groupKind),
  );
  return grouped;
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
    @Optional()
    private readonly applyCorrections?: ApplyWorkContextCorrectionsUsecase,
    @Optional()
    private readonly applyRules?: ApplyWorkContextRulesUsecase,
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
      const done = completed.map((item) =>
        line({ item, outsideMorningList: isOutside(item) }),
      );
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
          completed,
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
      const ranked = await this.rank({ items: undated, now, ownerId });
      const counts = this.countRemaining(
        ranked.filter(({ resolved }) => !resolved.notMine),
      );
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
    const notMineIds = new Set(
      input.entries
        .filter((entry) => entry.turn === 'NOT_MINE')
        .map((entry) => entry.scheduleItemId),
    );
    const currentItems = input.entries
      .filter(
        (entry) => entry.turn !== STALLED_TURN && entry.turn !== 'NOT_MINE',
      )
      .flatMap((entry) => {
        const item = records.get(entry.scheduleItemId);
        if (!item || item.status === ScheduleStatus.SKIPPED) {
          return [];
        }
        return [item];
      });
    const allRanked = await this.rank({
      items: currentItems,
      now: input.now,
      ownerId: input.ownerId,
    });
    const currentNotMineIds = new Set(
      allRanked
        .filter(({ resolved }) => resolved.notMine)
        .map(({ item }) => item.id),
    );
    // 완료 항목도 현재 승인 규칙을 판정해 내 일 아님이면 제외하되, 남은 일 집계에는 넣지 않는다.
    const pendingRanked = allRanked.filter(({ item }) =>
      [ScheduleStatus.OPEN, ScheduleStatus.IN_PROGRESS].includes(item.status),
    );
    const ratioEntries = input.entries.filter((entry) => {
      const item = records.get(entry.scheduleItemId);
      if (
        !item ||
        currentNotMineIds.has(entry.scheduleItemId) ||
        entry.groupKind === WorkGroupKind.CANDIDATE ||
        entry.turn === 'WAITING_OTHERS' ||
        entry.turn === 'UNKNOWN' ||
        entry.turn === 'NOT_MINE' ||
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
    const ratioGroups = new Map<string, DailyTodoEntryInput[]>();
    for (const entry of ratioEntries) {
      const groupKey =
        entry.groupKind === WorkGroupKind.CONFIRMED && entry.groupKey
          ? `group:${entry.groupKey}`
          : `item:${entry.scheduleItemId}`;
      const group = ratioGroups.get(groupKey) ?? [];
      group.push(entry);
      ratioGroups.set(groupKey, group);
    }
    const completedGroups = Array.from(ratioGroups.values()).filter((group) =>
      group.every((entry) => {
        const item = records.get(entry.scheduleItemId);
        if (item?.status !== ScheduleStatus.DONE) {
          return false;
        }
        const completedToday = inRange({
          date: item.completedAt,
          from: input.from,
          to: input.to,
        });
        return completedToday;
      }),
    );
    const ratio = ratioGroups.size
      ? { done: completedGroups.length, total: ratioGroups.size }
      : null;
    const visibleEntries = input.entries.filter(
      (entry) =>
        entry.turn !== 'NOT_MINE' &&
        !currentNotMineIds.has(entry.scheduleItemId),
    );
    const groups = groupEntries(visibleEntries).filter((group) =>
      group.every((entry) => records.has(entry.scheduleItemId)),
    );
    const groupedIds = new Set(
      groups.flatMap((group) => group.map((entry) => entry.scheduleItemId)),
    );
    const pendingById = new Map(
      pendingRanked.map((rankedItem) => [rankedItem.item.id, rankedItem]),
    );
    const completedIds = new Set(input.completed.map((item) => item.id));
    const groupedDone: EveningLine[] = [];
    const groupedNotDone: EveningLine[] = [];
    const groupedWaiting: EveningLine[] = [];
    const groupedUnknown: EveningLine[] = [];
    for (const group of groups) {
      const items = group.flatMap((entry) => {
        const found = records.get(entry.scheduleItemId);
        if (!found) {
          return [];
        }
        return [found];
      });
      const first = group[0];
      const members = items.map((item, index): EveningGroupMember => {
        const completed = completedIds.has(item.id);
        const currentTurn = pendingById.get(item.id)?.resolved.turn;
        const turn = completed ? group[index].turn : (currentTurn ?? 'UNKNOWN');
        return {
          title: displayTitle(item),
          url: item.sourceUrl ?? item.linkUrl,
          completed,
          turn,
        };
      });
      const grouped: EveningLine = {
        ...line({ item: items[0], outsideMorningList: false }),
        groupKind: first.groupKind,
        members,
      };
      const allCompleted = members.every((member) => member.completed);
      const hasPendingMyTurn = members.some(
        (member) => !member.completed && member.turn === 'MY_TURN',
      );
      const hasPendingUnknown = members.some(
        (member) => !member.completed && member.turn === 'UNKNOWN',
      );
      const anyCompleted = members.some((member) => member.completed);
      if (allCompleted) {
        groupedDone.push(grouped);
      } else if (hasPendingMyTurn) {
        groupedNotDone.push(grouped);
      } else if (hasPendingUnknown) {
        groupedUnknown.push(grouped);
      } else if (anyCompleted) {
        groupedDone.push(grouped);
      } else {
        groupedWaiting.push(grouped);
      }
    }
    const listedIds = new Set(
      input.entries.map((entry) => entry.scheduleItemId),
    );
    const done = [
      ...input.completed
        .filter(
          (item) =>
            !groupedIds.has(item.id) &&
            !notMineIds.has(item.id) &&
            !currentNotMineIds.has(item.id),
        )
        .map((item) =>
          line({ item, outsideMorningList: !listedIds.has(item.id) }),
        ),
      ...groupedDone,
    ];
    const ranked = pendingRanked.filter(
      ({ item, resolved }) => !groupedIds.has(item.id) && !resolved.notMine,
    );
    const groupRepresentatives = groups.flatMap((group) => {
      const ids = new Set(group.map((entry) => entry.scheduleItemId));
      const representative = pendingRanked.find(
        ({ item, resolved }) => ids.has(item.id) && !resolved.notMine,
      );
      if (!representative) {
        return [];
      }
      return [representative];
    });
    const counts = this.countRemaining([...ranked, ...groupRepresentatives]);
    const history = await this.loadMorningHistory({
      ownerId: input.ownerId,
      kstDate: input.kstDate,
      hasRemaining: ranked.some(({ resolved }) => resolved.turn === 'MY_TURN'),
    });
    const historyByDate = new Map(history.map((list) => [list.kstDate, list]));
    const withRank = ({
      eveningLine,
      rankedItem,
    }: {
      eveningLine: EveningLine;
      rankedItem: RankedItem;
    }): EveningLine => {
      const { item, resolved, dayCount } = rankedItem;
      const streak = morningListStreak({
        scheduleItemId: item.id,
        kstDate: input.kstDate,
        history: historyByDate,
      });
      return {
        ...eveningLine,
        trackedDays: dayCount,
        consecutiveMorningListDays: streak.days,
        consecutiveMorningListAtLeast: streak.atLeast,
        turn: resolved.turn,
        turnObserved: resolved.observed,
        detail: notDoneAction(resolved),
      };
    };
    // 아침과 같은 다음 행동 문장. 「N일째」는 목록에 오른 날수라 마감으로 오독돼 싣지 않는다(2026-12-08 피드백).
    const individualNotDone = ranked
      .filter(({ resolved }) => resolved.turn === 'MY_TURN')
      .map((rankedItem) =>
        withRank({
          eveningLine: {
            ...line({ item: rankedItem.item, outsideMorningList: false }),
            inMorningRatio: ratioIds.has(rankedItem.item.id),
          },
          rankedItem,
        }),
      );
    const groupNotDone = groupedNotDone.map((groupedLine) => {
      const group = groups.find((members) =>
        members.some(
          (member) => member.scheduleItemId === groupedLine.scheduleItemId,
        ),
      );
      const inMorningRatio = group?.some((member) =>
        ratioIds.has(member.scheduleItemId),
      );
      return { ...groupedLine, inMorningRatio: inMorningRatio ?? false };
    });
    const notDone = [...individualNotDone, ...groupNotDone];
    const hasUnconfirmedGroups = visibleEntries.some(
      (entry) => entry.groupKind === WorkGroupKind.CANDIDATE,
    );
    const doneWithRatio = done.map((item) => {
      if (item.members) {
        const inMorningRatio = groups.some(
          (group) =>
            group.some(
              (entry) => entry.scheduleItemId === item.scheduleItemId,
            ) && group.some((entry) => ratioIds.has(entry.scheduleItemId)),
        );
        return { ...item, inMorningRatio };
      }
      const inMorningRatio =
        item.scheduleItemId !== undefined && ratioIds.has(item.scheduleItemId);
      return { ...item, inMorningRatio };
    });
    return {
      loadFailed: false,
      hasMorningList: true,
      done: doneWithRatio,
      extraMergedPrCount: input.extraMergedPrCount,
      notDone,
      ratio,
      hasUnconfirmedGroups,
      waitingGroups: groupedWaiting,
      unknownGroups: groupedUnknown,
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
    ownerId,
  }: {
    items: ScheduleItemRecord[];
    now: Date;
    ownerId: string;
  }): Promise<RankedItem[]> {
    const turns = await this.resolveCurrentTurns({ items, now, ownerId });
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

  private async resolveCurrentTurns({
    items,
    now,
    ownerId,
  }: {
    items: ScheduleItemRecord[];
    now: Date;
    ownerId: string;
  }): Promise<Map<number, ResolvedTurn>> {
    try {
      const signals = await this.resolve.execute({ items, now });
      const corrected = this.applyCorrections
        ? await this.applyCorrections.execute({ ownerId, turns: signals })
        : signals;
      const turns = this.applyRules
        ? await this.applyRules.execute({
            ownerId,
            items,
            signals: corrected,
            now,
          })
        : corrected;
      return turns;
    } catch (error) {
      this.logger.warn(`저녁 차례 판정 실패: ${String(error)}`);
      return new Map();
    }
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
