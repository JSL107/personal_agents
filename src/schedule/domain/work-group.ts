import {
  WorkDispositionTurn,
  WorkOwnership,
} from '../../work-context/domain/work-disposition.type';
import { normalizeWorkTitle } from './same-work';

export enum WorkGroupKind {
  SINGLE = 'SINGLE',
  CONFIRMED = 'CONFIRMED',
  CANDIDATE = 'CANDIDATE',
}

export interface WorkGroupItem {
  id: string;
  repository: string;
  title: string;
  baseRef: string;
  body: string;
  explicitKeys: string[];
  ownership: WorkOwnership;
  turn: WorkDispositionTurn;
  completed: boolean;
}

export interface WorkGroup {
  kind: WorkGroupKind;
  items: WorkGroupItem[];
}

export interface WorkGroupCompletion {
  count: number;
  done: boolean;
}

const candidateKey = (item: WorkGroupItem): string | null => {
  if (item.explicitKeys.length || !item.repository) {
    return null;
  }
  if (!item.baseRef) {
    return null;
  }
  const title = normalizeWorkTitle(item.title);
  const body = item.body.replace(/\s+/g, ' ').trim();
  if (!title || body.length < 20) {
    return null;
  }
  return JSON.stringify([item.repository.toLowerCase(), title, body]);
};

export const groupWork = (items: WorkGroupItem[]): WorkGroup[] => {
  const ids = new Set(items.map((item) => item.id));
  if (ids.size !== items.length) {
    throw new Error('업무 원본 식별자가 중복됐습니다.');
  }
  const remaining = new Set(items.map((item) => item.id));
  const groups: WorkGroup[] = [];
  for (const first of items) {
    if (!remaining.has(first.id)) {
      continue;
    }
    const members = [first];
    const keys = new Set(first.explicitKeys);
    remaining.delete(first.id);
    for (const member of members) {
      member.explicitKeys.forEach((key) => keys.add(key));
      for (const item of items) {
        const hasSharedKey = item.explicitKeys.some((key) => keys.has(key));
        if (!remaining.has(item.id) || !hasSharedKey) {
          continue;
        }
        members.push(item);
        remaining.delete(item.id);
      }
    }
    if (members.length > 1) {
      groups.push({ kind: WorkGroupKind.CONFIRMED, items: members });
    } else {
      remaining.add(first.id);
    }
  }
  for (const first of items) {
    if (!remaining.has(first.id)) {
      continue;
    }
    const key = candidateKey(first);
    const matches = findCandidates({ key, items, remaining });
    const branches = new Set(matches.map((item) => item.baseRef.toLowerCase()));
    const isCandidate = matches.length > 1 && branches.size === matches.length;
    const members = isCandidate ? matches : [first];
    members.forEach((item) => remaining.delete(item.id));
    groups.push({
      kind: isCandidate ? WorkGroupKind.CANDIDATE : WorkGroupKind.SINGLE,
      items: members,
    });
  }
  const order = new Map(items.map((item, index) => [item.id, index]));
  const ordered = groups.sort(
    (left, right) =>
      (order.get(left.items[0].id) ?? 0) - (order.get(right.items[0].id) ?? 0),
  );
  return ordered;
};

interface FindCandidatesInput {
  key: string | null;
  items: WorkGroupItem[];
  remaining: Set<string>;
}
const findCandidates = ({
  key,
  items,
  remaining,
}: FindCandidatesInput): WorkGroupItem[] => {
  if (key === null) {
    return [];
  }
  const matches = items.filter(
    (item) => remaining.has(item.id) && candidateKey(item) === key,
  );
  return matches;
};

export const summarizeConfirmedWork = (
  group: WorkGroup,
): WorkGroupCompletion | null => {
  if (group.kind === WorkGroupKind.CANDIDATE) {
    return null;
  }
  const actionable = group.items.filter(
    (item) =>
      item.ownership === WorkOwnership.MINE &&
      item.turn === WorkDispositionTurn.MY_ACTION,
  );
  if (actionable.length === 0) {
    return null;
  }
  const done = actionable.every((item) => item.completed);
  return { count: 1, done };
};
