import { WorkGroupKind } from './work-group';
import {
  CurrentWorkGroupCandidate,
  parseWorkGroupMembers,
  snapshotWorkGroupCandidate,
} from './work-group-decision';

const candidate: CurrentWorkGroupCandidate = {
  kind: WorkGroupKind.CANDIDATE,
  key: 'schedule:1,2',
  members: [
    { scheduleItemId: 1, signalRevision: 'a'.repeat(64) },
    { scheduleItemId: 2, signalRevision: 'b'.repeat(64) },
  ],
};

describe('snapshotWorkGroupCandidate', () => {
  it('원본 순서와 무관하게 같은 후보의 판본을 만든다', () => {
    const first = snapshotWorkGroupCandidate(candidate);
    const reordered = snapshotWorkGroupCandidate({
      ...candidate,
      members: [...candidate.members].reverse(),
    });
    expect(first).toEqual(reordered);
    expect(first?.snapshotDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it('한 원본의 신호가 바뀌면 결정 판본도 바뀐다', () => {
    const first = snapshotWorkGroupCandidate(candidate);
    const changed = snapshotWorkGroupCandidate({
      ...candidate,
      members: [
        candidate.members[0],
        { scheduleItemId: 2, signalRevision: 'c'.repeat(64) },
      ],
    });
    expect(changed?.snapshotDigest).not.toBe(first?.snapshotDigest);
    expect(changed?.memberDigest).toBe(first?.memberDigest);
  });

  it('원본 누락, 중복, 잘못된 키, 판본 미관측을 거절한다', () => {
    expect(
      snapshotWorkGroupCandidate({
        ...candidate,
        members: [candidate.members[0]],
      }),
    ).toBeNull();
    expect(
      snapshotWorkGroupCandidate({ ...candidate, key: 'schedule:2,1' }),
    ).toBeNull();
    expect(
      snapshotWorkGroupCandidate({
        ...candidate,
        members: [candidate.members[0], candidate.members[0]],
      }),
    ).toBeNull();
    expect(
      snapshotWorkGroupCandidate({
        ...candidate,
        members: [
          { ...candidate.members[0], signalRevision: '' },
          candidate.members[1],
        ],
      }),
    ).toBeNull();
  });

  it('저장된 원본 키는 정렬·고유·안전한 ID일 때만 복원한다', () => {
    expect(parseWorkGroupMembers('schedule:1,2')?.memberIds).toEqual([1, 2]);
    expect(parseWorkGroupMembers('schedule:2,1')).toBeNull();
    expect(parseWorkGroupMembers('schedule:1,1')).toBeNull();
    expect(parseWorkGroupMembers('schedule:01,2')).toBeNull();
    expect(parseWorkGroupMembers('schedule:1,9007199254740992')).toBeNull();
  });
});
