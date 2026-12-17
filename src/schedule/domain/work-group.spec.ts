import {
  WorkDispositionTurn,
  WorkOwnership,
} from '../../work-context/domain/work-disposition.type';
import {
  groupWork,
  summarizeConfirmedWork,
  WorkGroupItem,
  WorkGroupKind,
} from './work-group';

const item = (overrides: Partial<WorkGroupItem>): WorkGroupItem => ({
  id: 'a',
  repository: 'school/repo',
  title: '쿠폰 적용',
  baseRef: 'master',
  body: '동시 신청 시 방과후 쿠폰을 방과후 구매에 적용합니다.',
  explicitKeys: [],
  ownership: WorkOwnership.MINE,
  turn: WorkDispositionTurn.MY_ACTION,
  completed: false,
  ...overrides,
});

describe('같은 일의 원본 보존', () => {
  it('개발·운영 PR 쌍은 원본 둘을 보존한 확인 후보로 만든다', () => {
    const groups = groupWork([
      item({ id: '1603' }),
      item({ id: '1604', title: '쿠폰 적용(개발)', baseRef: 'dev' }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].kind).toBe(WorkGroupKind.CANDIDATE);
    expect(groups[0].items.map((entry) => entry.id)).toEqual(['1603', '1604']);
    expect(summarizeConfirmedWork(groups[0])).toBeNull();
  });

  it('제목만 같거나 서로 다른 명시 연결이면 합치지 않는다', () => {
    const groups = groupWork([
      item({ id: 'a', explicitKeys: ['task-a'] }),
      item({ id: 'b', baseRef: 'dev', explicitKeys: ['task-b'] }),
    ]);
    expect(groups.map((group) => group.kind)).toEqual([
      WorkGroupKind.SINGLE,
      WorkGroupKind.SINGLE,
    ]);
    expect(
      groupWork([
        item({ id: 'a' }),
        item({ id: 'b', baseRef: 'dev', body: '전혀 다른 변경' }),
      ]),
    ).toHaveLength(2);
  });

  it('명시 연결된 그룹은 내 행동이 필요한 PR 중 하나라도 미완료면 미완료다', () => {
    const groups = groupWork([
      item({ id: 'a', explicitKeys: ['task-1'], completed: true }),
      item({
        id: 'b',
        baseRef: 'dev',
        explicitKeys: ['task-1'],
        completed: false,
      }),
      item({
        id: 'c',
        explicitKeys: ['task-1'],
        turn: WorkDispositionTurn.WAITING_APPROVAL,
      }),
    ]);
    expect(groups[0].kind).toBe(WorkGroupKind.CONFIRMED);
    expect(summarizeConfirmedWork(groups[0])).toEqual({
      done: false,
      count: 1,
    });
  });
});
