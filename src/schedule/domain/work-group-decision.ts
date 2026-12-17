import { createHash } from 'node:crypto';

import { WorkGroupKind } from './work-group';

export enum WorkGroupDecisionChoice {
  CONFIRMED = 'CONFIRMED',
  SEPARATE = 'SEPARATE',
}

export interface WorkGroupDecisionMember {
  scheduleItemId: number;
  signalRevision: string;
}

// 서버가 현재 조회 결과로 구성해야 한다. 클라이언트의 groupKey·판본을 그대로 신뢰하지 않는다.
export interface CurrentWorkGroupCandidate {
  kind: WorkGroupKind.CANDIDATE;
  key: string;
  members: WorkGroupDecisionMember[];
}

export interface WorkGroupCandidateSnapshot {
  groupKey: string;
  memberDigest: string;
  snapshotDigest: string;
}

export interface ParsedWorkGroupMembers {
  groupKey: string;
  memberIds: number[];
  memberDigest: string;
}

export const parseWorkGroupMembers = (
  groupKey: string,
): ParsedWorkGroupMembers | null => {
  if (!/^schedule:[1-9][0-9]*(,[1-9][0-9]*)+$/.test(groupKey)) {
    return null;
  }
  const memberIds = groupKey.slice('schedule:'.length).split(',').map(Number);
  const validCount = memberIds.length >= 2 && memberIds.length <= 30;
  const safeIds = memberIds.every(Number.isSafeInteger);
  const canonical = memberIds.every(
    (id, index) => index === 0 || memberIds[index - 1] < id,
  );
  const validShape = validCount && safeIds && canonical;
  if (!validShape) {
    return null;
  }
  const memberContent = JSON.stringify({ groupKey, ids: memberIds });
  const memberDigest = createHash('sha256').update(memberContent).digest('hex');
  return { groupKey, memberIds, memberDigest };
};

export const snapshotWorkGroupCandidate = (
  candidate: CurrentWorkGroupCandidate,
): WorkGroupCandidateSnapshot | null => {
  if (candidate.kind !== WorkGroupKind.CANDIDATE) {
    return null;
  }
  const members = [...candidate.members].sort(
    (left, right) => left.scheduleItemId - right.scheduleItemId,
  );
  if (members.length < 2 || members.length > 30) {
    return null;
  }
  const ids = members.map((member) => member.scheduleItemId);
  const uniqueIds = new Set(ids);
  if (uniqueIds.size !== ids.length) {
    return null;
  }
  const validMembers = members.every(
    (member) =>
      Number.isSafeInteger(member.scheduleItemId) &&
      member.scheduleItemId > 0 &&
      /^[a-f0-9]{64}$/.test(member.signalRevision),
  );
  if (!validMembers) {
    return null;
  }
  const groupKey = `schedule:${ids.join(',')}`;
  if (candidate.key !== groupKey) {
    return null;
  }
  const content = JSON.stringify({ groupKey, members });
  const parsed = parseWorkGroupMembers(groupKey);
  if (!parsed) {
    return null;
  }
  const memberDigest = parsed.memberDigest;
  const snapshotDigest = createHash('sha256').update(content).digest('hex');
  return { groupKey, memberDigest, snapshotDigest };
};
