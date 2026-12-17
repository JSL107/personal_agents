import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuthorTurnReason } from '../../github/domain/author-pr-signals.type';
import {
  DailyTodoEntryInput,
  STALLED_TURN,
  WorkTurn,
} from '../domain/daily-todo.type';
import { displayTitle } from '../domain/display-title';
import { easeRank } from '../domain/next-action';
import {
  DAILY_TODO_REPOSITORY_PORT,
  DailyTodoRepositoryPort,
} from '../domain/port/daily-todo.repository.port';
import {
  SCHEDULE_REPOSITORY_PORT,
  ScheduleRepositoryPort,
} from '../domain/port/schedule.repository.port';
import {
  ScheduleItemRecord,
  ScheduleSource,
  ScheduleStatus,
} from '../domain/schedule.type';
import { countTrackedDays } from '../domain/tracked-day-count';
import { WorkGroupKind } from '../domain/work-group';
import {
  WorkGroupDecisionChoice,
  WorkGroupDecisionMember,
} from '../domain/work-group-decision';
import {
  ApplyWorkContextCorrectionsUsecase,
  CorrectedTurn,
} from './apply-work-context-corrections.usecase';
import { ApplyWorkContextRulesUsecase } from './apply-work-context-rules.usecase';
import {
  DailyWorkGroup,
  groupDailyWork,
  RankedDailyWork,
} from './group-daily-work';
import {
  ConfirmedWorkGroupMembers,
  ReadWorkGroupDecisionUsecase,
} from './read-work-group-decision.usecase';
import { ReconcilePullRequestsUsecase } from './reconcile-pull-requests.usecase';
import {
  ResolvedTurn,
  ResolveWorkTurnsUsecase,
} from './resolve-work-turns.usecase';

export interface MorningTodoLine {
  title: string;
  url: string | null;
  dayCount: number;
  detail: string | null;
  // 내 차례일 때의 PR 상태. 상태를 모르거나 내 차례가 아니면 null.
  reason: AuthorTurnReason | null;
  // 남 차례일 때 답을 기다리는 리뷰어. 모르면 빈 배열.
  waitingOn: string[];
  groupKind?: WorkGroupKind.CONFIRMED | WorkGroupKind.CANDIDATE;
  members?: MorningTodoGroupMember[];
  corrected?: true;
}
export interface MorningTodoGroupMember {
  title: string;
  url: string | null;
  turn: WorkTurn;
  reason: AuthorTurnReason | null;
  corrected?: true;
  workContextUnavailable?: boolean;
}
export interface MorningTodoSections {
  loadFailed: boolean;
  today: MorningTodoLine[];
  waiting: MorningTodoLine[];
  unknown?: MorningTodoLine[];
  // 오래 움직임 없는 내 PR. 닫지 않고 보이게만 둔다.
  stalled: MorningTodoLine[];
  // 노션 상태가 진행 중인 카드와 노션 외 항목. 상태를 아직 모르는 노션 카드도 숨기지 않고 여기 둔다.
  unstarted: MorningTodoLine[];
  // 노션 상태가 진행 중이 아닌(시작 전·보류 등) 카드 수. 제목 대신 건수만 싣는다.
  backlogCount: number;
}
interface BuildInput {
  ownerId: string | null;
  kstDate: string;
  now: Date;
  alreadyReconciled?: boolean;
  alreadyDelivered?: boolean;
}
interface ReconcileBeforeListingInput {
  ownerId: string | null;
  now: Date;
}
type RankedItem = RankedDailyWork;
interface CollectedTodos {
  sections: MorningTodoSections;
  entries: DailyTodoEntryInput[];
}
const failed = (): MorningTodoSections => ({
  loadFailed: true,
  today: [],
  waiting: [],
  unknown: [],
  stalled: [],
  unstarted: [],
  backlogCount: 0,
});
// shortcut: 세 DB 의 진행 중 값을 기본값으로 박았다 — 상태값 이름이 바뀌면 env 로 덮는다.
const DEFAULT_ACTIVE_VALUES = ['진행 중', '진행중', '테스트'];
const compare = (left: RankedItem, right: RankedItem): number =>
  right.dayCount - left.dayCount || left.item.id - right.item.id;
const easeOf = ({ resolved }: RankedItem): number => easeRank(resolved.reason);
const detailOf = (resolved: ResolvedTurn): string | null => {
  if (resolved.workContextUnavailable) {
    return '업무 노트 확인 실패';
  }
  if (resolved.turn === 'WAITING_OTHERS') {
    return resolved.wait?.label ?? '리뷰 대기';
  }
  if (resolved.turn === 'MY_TURN') {
    return resolved.reason;
  }
  return resolved.wait?.label ?? null;
};
const line = ({ item, resolved, dayCount }: RankedItem): MorningTodoLine => ({
  title: displayTitle(item),
  url: item.sourceUrl ?? item.linkUrl,
  dayCount,
  reason: resolved.turn === 'MY_TURN' ? resolved.reason : null,
  corrected: resolved.corrected,
  waitingOn: resolved.reviewers ?? [],
  detail: detailOf(resolved),
});
const stalledLine = (ranked: RankedItem): MorningTodoLine => ({
  ...line(ranked),
  detail:
    [ranked.resolved.reason, ranked.resolved.wait?.label]
      .filter(Boolean)
      .join(', ') || null,
});
const isStalled = ({ resolved }: RankedItem): boolean =>
  resolved.turn !== 'WAITING_OTHERS' && resolved.wait !== null;

const representative = (group: DailyWorkGroup): RankedItem => {
  const mine = group.members.find(
    (entry) => entry.resolved.turn === 'MY_TURN' && !isStalled(entry),
  );
  if (mine) {
    return mine;
  }
  const unknown = group.members.find(
    (entry) => entry.resolved.turn === 'UNKNOWN' && !isStalled(entry),
  );
  if (unknown) {
    return unknown;
  }
  const waiting = group.members.find(
    (entry) => entry.resolved.turn === 'WAITING_OTHERS',
  );
  return waiting ?? group.members[0];
};

const groupLine = (group: DailyWorkGroup): MorningTodoLine => {
  const selected = representative(group);
  const base = lineForGroupRepresentative(selected);
  if (group.kind === WorkGroupKind.SINGLE) {
    return base;
  }
  const members = group.members.map(({ item, resolved }) => ({
    title: displayTitle(item),
    url: item.sourceUrl ?? item.linkUrl,
    turn: resolved.turn,
    reason: resolved.reason,
    corrected: resolved.corrected,
    workContextUnavailable: resolved.workContextUnavailable,
  }));
  return { ...base, groupKind: group.kind, members };
};

const lineForGroupRepresentative = (item: RankedItem): MorningTodoLine => {
  if (isStalled(item)) {
    return stalledLine(item);
  }
  return line(item);
};

const combineConfirmedGroups = ({
  groups,
  confirmed,
}: {
  groups: DailyWorkGroup[];
  confirmed: ConfirmedWorkGroupMembers[];
}): DailyWorkGroup[] =>
  confirmed.reduce((current, saved) => {
    const ids = new Set(saved.scheduleItemIds);
    const selected = current.filter((group) =>
      group.members.some(({ item }) => ids.has(item.id)),
    );
    const members = selected.flatMap((group) => group.members);
    const exact =
      members.length === ids.size &&
      members.every(({ item }) => ids.has(item.id));
    if (!exact) {
      return current;
    }
    const selectedGroups = new Set(selected);
    const first = current.findIndex((group) => selectedGroups.has(group));
    const combined: DailyWorkGroup = {
      kind: WorkGroupKind.CONFIRMED,
      key: saved.groupKey,
      members,
    };
    const next = current.flatMap((group, index) => {
      if (index === first) {
        return [combined];
      }
      if (selectedGroups.has(group)) {
        return [];
      }
      return [group];
    });
    return next;
  }, groups);

const matchesSavedEntries = ({
  expected,
  actual,
}: {
  expected: DailyTodoEntryInput[];
  actual: DailyTodoEntryInput[];
}): boolean => {
  if (expected.length !== actual.length) {
    return false;
  }
  const byId = new Map(actual.map((entry) => [entry.scheduleItemId, entry]));
  const matches = expected.every((entry) => {
    const saved = byId.get(entry.scheduleItemId);
    const same =
      saved?.turn === entry.turn &&
      saved.groupKey === entry.groupKey &&
      saved.groupKind === entry.groupKind;
    return same;
  });
  return matches;
};

@Injectable()
export class BuildMorningTodosUsecase {
  private readonly logger = new Logger(BuildMorningTodosUsecase.name);
  constructor(
    private readonly reconcile: ReconcilePullRequestsUsecase,
    private readonly resolve: ResolveWorkTurnsUsecase,
    @Inject(SCHEDULE_REPOSITORY_PORT)
    private readonly repository: ScheduleRepositoryPort,
    @Inject(DAILY_TODO_REPOSITORY_PORT)
    private readonly dailyTodoRepository: DailyTodoRepositoryPort,
    private readonly config: ConfigService,
    @Optional()
    private readonly applyCorrections?: ApplyWorkContextCorrectionsUsecase,
    @Optional()
    private readonly applyRules?: ApplyWorkContextRulesUsecase,
    @Optional()
    private readonly readGroupDecision?: ReadWorkGroupDecisionUsecase,
  ) {}

  async reconcileBeforeListing({
    ownerId,
    now,
  }: ReconcileBeforeListingInput): Promise<void> {
    if (!ownerId) {
      return;
    }
    try {
      const result = await this.reconcile.execute({ ownerId, now });
      if (!result.ok) {
        this.logger.warn('PR 정합 실패, 기존 업무 목록으로 계속합니다.');
      }
    } catch (error) {
      this.logger.warn(
        `PR 정합 실패, 기존 업무 목록으로 계속합니다: ${String(error)}`,
      );
    }
  }

  async execute({
    ownerId,
    kstDate,
    now,
    alreadyReconciled = false,
    alreadyDelivered = false,
  }: BuildInput): Promise<MorningTodoSections> {
    if (!ownerId) {
      this.logger.warn(
        '업무 소유자 설정이 없어 오늘 할 일을 불러올 수 없습니다.',
      );
      return failed();
    }
    if (!alreadyReconciled) {
      await this.reconcileBeforeListing({ ownerId, now });
    }
    const collected = await this.collect({ ownerId, now });
    const sections = collected?.sections ?? failed();
    const entries = collected?.entries ?? [];
    try {
      if (alreadyDelivered) {
        const found = await this.dailyTodoRepository.findForDate({
          slackUserId: ownerId,
          kstDate,
        });
        if (found) {
          return sections;
        }
      }
      await this.dailyTodoRepository.replaceForDate({
        slackUserId: ownerId,
        kstDate,
        status: sections.loadFailed
          ? 'LOAD_FAILED'
          : entries.length
            ? 'LISTED'
            : 'EMPTY',
        entries,
      });
      const saved = await this.dailyTodoRepository.findForDate({
        slackUserId: ownerId,
        kstDate,
      });
      if (
        saved &&
        !matchesSavedEntries({ expected: entries, actual: saved.entries })
      ) {
        this.logger.warn(
          '목록 저장 중 정정이 바뀌어 최신 기준으로 다시 계산합니다.',
        );
        return await this.retryChangedList({ ownerId, kstDate, now });
      }
    } catch (error) {
      // 목록은 이미 만들었으니 아침에는 그대로 보여 준다. 저녁은 저장된 목록이 없으면 「아침 목록 없음」으로 다룬다.
      this.logger.warn(`오늘 할 일 저장 실패: ${String(error)}`);
    }
    return sections;
  }

  private async retryChangedList({
    ownerId,
    kstDate,
    now,
  }: {
    ownerId: string;
    kstDate: string;
    now: Date;
  }): Promise<MorningTodoSections> {
    const refreshed = await this.collect({ ownerId, now });
    if (!refreshed) {
      return failed();
    }
    try {
      await this.dailyTodoRepository.replaceForDate({
        slackUserId: ownerId,
        kstDate,
        status: refreshed.entries.length ? 'LISTED' : 'EMPTY',
        entries: refreshed.entries,
      });
      const saved = await this.dailyTodoRepository.findForDate({
        slackUserId: ownerId,
        kstDate,
      });
      if (
        !saved ||
        !matchesSavedEntries({
          expected: refreshed.entries,
          actual: saved.entries,
        })
      ) {
        this.logger.warn(
          '재계산 중 목록이 다시 바뀌어 이전 판정을 표시하지 않습니다.',
        );
        return failed();
      }
      return refreshed.sections;
    } catch {
      this.logger.warn('변경된 아침 목록을 다시 저장하지 못했습니다.');
      return failed();
    }
  }

  private async collect({
    ownerId,
    now,
  }: {
    ownerId: string;
    now: Date;
  }): Promise<CollectedTodos | null> {
    try {
      const items = (await this.repository.findUndated(ownerId)).filter(
        (item) => item.dueDate === null && !item.isHoliday,
      );
      const active = items.filter(
        (item) => item.status === ScheduleStatus.IN_PROGRESS,
      );
      const signals = await this.resolve.execute({ items: active, now });
      const corrected: Map<number, CorrectedTurn> = this.applyCorrections
        ? await this.applyCorrections.execute({ ownerId, turns: signals })
        : signals;
      const resolved = this.applyRules
        ? await this.applyRules.execute({
            ownerId,
            items: active,
            signals: corrected,
            now,
          })
        : corrected;
      const excluded = active.filter((item) => resolved.get(item.id)?.notMine);
      const ranked = active
        .filter((item) => !resolved.get(item.id)?.notMine)
        .map(
          (item): RankedItem => ({
            item,
            resolved: resolved.get(item.id) ?? {
              turn: 'UNKNOWN',
              reason: null,
              observed: false,
              wait: null,
            },
            dayCount: countTrackedDays({ item, now }),
          }),
        );
      const groups = await this.resolveGroupDecisions({
        ownerId,
        groups: groupDailyWork(ranked),
      });
      const groupByItem = new Map(
        groups.flatMap((group) =>
          group.members.map(({ item }) => [item.id, group] as const),
        ),
      );
      const stalled = ranked.filter(isStalled).sort(compare);
      const moving = ranked.filter((entry) => !isStalled(entry));
      const mine = moving
        .filter((entry) => entry.resolved.turn === 'MY_TURN')
        // 내 차례 일은 끝내기 쉬운 순으로 세운다 — 아침 첫 줄이 "가장 빨리 닫을 수 있는 일" 이 되게.
        .sort(
          (left, right) => easeOf(left) - easeOf(right) || compare(left, right),
        );
      const unknown = moving
        .filter((entry) => entry.resolved.turn === 'UNKNOWN')
        .sort(compare);
      const waiting = moving
        .filter((entry) => entry.resolved.turn === 'WAITING_OTHERS')
        .sort(compare);
      // 저녁 회고가 이 순서·turn 으로 완료율을 센다 — 멈춘 일은 STALLED 로 남겨 분모에서 뺀다.
      const entries = [
        ...[...mine, ...unknown, ...waiting].map(({ item, resolved }) => ({
          scheduleItemId: item.id,
          turn: resolved.turn,
          observed: resolved.observed,
          ...(resolved.signalRevision
            ? { signalRevision: resolved.signalRevision }
            : {}),
        })),
        ...stalled.map(({ item, resolved }) => ({
          scheduleItemId: item.id,
          turn: STALLED_TURN,
          observed: resolved.observed,
          ...(resolved.signalRevision
            ? { signalRevision: resolved.signalRevision }
            : {}),
        })),
        ...excluded.map((item) => ({
          scheduleItemId: item.id,
          turn: 'NOT_MINE' as const,
          observed: resolved.get(item.id)?.observed ?? false,
          signalRevision: resolved.get(item.id)?.signalRevision ?? null,
        })),
      ].map((entry, position) => {
        const group = groupByItem.get(entry.scheduleItemId);
        if (!group?.key || group.kind === WorkGroupKind.SINGLE) {
          return { ...entry, position };
        }
        return {
          ...entry,
          position,
          groupKey: group.key,
          groupKind: group.kind,
        };
      });
      const mineGroups = groups
        .filter(
          (group) =>
            representative(group).resolved.turn === 'MY_TURN' &&
            !isStalled(representative(group)),
        )
        .sort(
          (left, right) =>
            easeOf(representative(left)) - easeOf(representative(right)) ||
            compare(representative(left), representative(right)),
        );
      const unknownGroups = groups
        .filter(
          (group) =>
            representative(group).resolved.turn === 'UNKNOWN' &&
            !isStalled(representative(group)),
        )
        .sort((left, right) =>
          compare(representative(left), representative(right)),
        );
      const waitingGroups = groups
        .filter(
          (group) => representative(group).resolved.turn === 'WAITING_OTHERS',
        )
        .sort((left, right) =>
          compare(representative(left), representative(right)),
        );
      const stalledGroups = groups
        .filter((group) => isStalled(representative(group)))
        .sort((left, right) =>
          compare(representative(left), representative(right)),
        );
      const activeValues = this.readActiveValues();
      const opened = items.filter(
        (item) => item.status === ScheduleStatus.OPEN,
      );
      const isBacklog = (item: ScheduleItemRecord): boolean =>
        item.source === ScheduleSource.NOTION_TASK &&
        typeof item.sourceStatus === 'string' &&
        !activeValues.includes(item.sourceStatus);
      const sections: MorningTodoSections = {
        loadFailed: false,
        today: mineGroups.map(groupLine),
        unknown: unknownGroups.map(groupLine),
        waiting: waitingGroups.map(groupLine),
        stalled: stalledGroups.map(groupLine),
        unstarted: opened
          .filter((item) => !isBacklog(item))
          .map((item) => ({
            title: displayTitle(item),
            url: item.sourceUrl ?? item.linkUrl,
            dayCount: countTrackedDays({ item, now }),
            detail: null,
            reason: null,
            waitingOn: [],
          })),
        backlogCount: opened.filter(isBacklog).length,
      };
      return { sections, entries };
    } catch (error) {
      this.logger.warn(`오늘 할 일 조회 실패: ${String(error)}`);
      return null;
    }
  }

  private async resolveGroupDecisions({
    ownerId,
    groups,
  }: {
    ownerId: string;
    groups: DailyWorkGroup[];
  }): Promise<DailyWorkGroup[]> {
    if (!this.readGroupDecision) {
      return groups;
    }
    const result: DailyWorkGroup[] = [];
    for (const group of groups) {
      if (group.kind !== WorkGroupKind.CANDIDATE || !group.key) {
        result.push(group);
        continue;
      }
      const members: WorkGroupDecisionMember[] = group.members.flatMap(
        ({ item, resolved }) => {
          if (!resolved.signalRevision) {
            return [];
          }
          return [
            {
              scheduleItemId: item.id,
              signalRevision: resolved.signalRevision,
            },
          ];
        },
      );
      if (members.length !== group.members.length) {
        result.push(group);
        continue;
      }
      try {
        const saved = await this.readGroupDecision.execute({
          ownerUserId: ownerId,
          candidate: { kind: WorkGroupKind.CANDIDATE, key: group.key, members },
        });
        if (saved?.choice === WorkGroupDecisionChoice.CONFIRMED) {
          result.push({ ...group, kind: WorkGroupKind.CONFIRMED });
        } else if (saved?.choice === WorkGroupDecisionChoice.SEPARATE) {
          result.push(
            ...group.members.map((member) => ({
              kind: WorkGroupKind.SINGLE,
              key: null,
              members: [member],
            })),
          );
        } else {
          result.push(group);
        }
      } catch {
        result.push(group);
      }
    }
    try {
      const currentItemIds = new Set(
        result.flatMap((group) => group.members.map(({ item }) => item.id)),
      );
      const confirmed = await this.readGroupDecision.listConfirmed({
        ownerUserId: ownerId,
        currentItemIds,
      });
      return combineConfirmedGroups({ groups: result, confirmed });
    } catch {
      return result;
    }
  }

  private readActiveValues(): string[] {
    const values = (
      this.config.get<string>('SCHEDULE_NOTION_ACTIVE_VALUES') ?? ''
    )
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    return values.length > 0 ? values : DEFAULT_ACTIVE_VALUES;
  }
}
