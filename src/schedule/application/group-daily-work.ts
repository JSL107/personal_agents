import {
  WorkDispositionTurn,
  WorkOwnership,
} from '../../work-context/domain/work-disposition.type';
import {
  ScheduleItemRecord,
  ScheduleSource,
  ScheduleStatus,
} from '../domain/schedule.type';
import { groupWork, WorkGroupItem, WorkGroupKind } from '../domain/work-group';
import { ResolvedTurn } from './resolve-work-turns.usecase';

export interface RankedDailyWork {
  item: ScheduleItemRecord;
  resolved: ResolvedTurn;
  dayCount: number;
}

export interface DailyWorkGroup {
  kind: WorkGroupKind;
  key: string | null;
  members: RankedDailyWork[];
}

const refKey = ({
  repository,
  number,
}: {
  repository: string;
  number: number;
}): string => `${repository.toLowerCase()}#${number}`;

const turnOf = (resolved: ResolvedTurn): WorkDispositionTurn => {
  if (resolved.turn === 'MY_TURN') {
    return WorkDispositionTurn.MY_ACTION;
  }
  if (resolved.turn === 'WAITING_OTHERS') {
    return WorkDispositionTurn.WAITING_APPROVAL;
  }
  return WorkDispositionTurn.UNKNOWN;
};

export const groupDailyWork = (ranked: RankedDailyWork[]): DailyWorkGroup[] => {
  const linked = new Map<string, string[]>();
  for (const entry of ranked) {
    if (entry.item.source === ScheduleSource.GITHUB_PR) {
      continue;
    }
    for (const evidence of entry.resolved.groupEvidence ?? []) {
      const key = refKey({
        repository: evidence.ref.repo,
        number: evidence.ref.number,
      });
      linked.set(key, [
        ...(linked.get(key) ?? []),
        `schedule:${entry.item.id}`,
      ]);
    }
  }
  const records: WorkGroupItem[] = ranked.map(({ item, resolved }) => {
    const evidence = resolved.groupEvidence ?? [];
    const first = evidence.length === 1 ? evidence[0] : undefined;
    const hasOwnKey =
      item.source !== ScheduleSource.GITHUB_PR && evidence.length > 0;
    const ownKey = hasOwnKey ? [`schedule:${item.id}`] : [];
    const linkedKeys = evidence.flatMap(
      (source) =>
        linked.get(
          refKey({ repository: source.ref.repo, number: source.ref.number }),
        ) ?? [],
    );
    const record = {
      id: String(item.id),
      repository: first?.ref.repo ?? '',
      title: first?.title ?? item.title,
      baseRef: first?.baseRef ?? '',
      body: first?.body ?? '',
      explicitKeys: [...new Set([...ownKey, ...linkedKeys])],
      ownership: WorkOwnership.MINE,
      turn: turnOf(resolved),
      completed: item.status === ScheduleStatus.DONE,
    };
    return record;
  });
  const byId = new Map(ranked.map((entry) => [String(entry.item.id), entry]));
  const groups = groupWork(records).map((group) => {
    const members = group.items.flatMap((item) => {
      const found = byId.get(item.id);
      if (!found) {
        return [];
      }
      return [found];
    });
    const key =
      group.kind === WorkGroupKind.SINGLE
        ? null
        : `schedule:${members
            .map(({ item }) => item.id)
            .sort((a, b) => a - b)
            .join(',')}`;
    return { kind: group.kind, key, members };
  });
  return groups;
};
