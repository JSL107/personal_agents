import { keepOnePerWork, projectOf } from './same-work';
import { ScheduleSource } from './schedule.type';

interface Work {
  id: number;
  title: string;
  shortTitle?: string | null;
  shortTitleBasis?: string | null;
  sourceKey?: string | null;
  sourceUrl?: string | null;
  source?: ScheduleSource;
  inside?: boolean;
}

const pullRequest = (
  id: number,
  title: string,
  repo = 'acme/api',
  overrides: Partial<Work> = {},
): Work => ({
  id,
  title,
  source: ScheduleSource.GITHUB_PR,
  sourceKey: `https://github.com/${repo}/pull/${id}`,
  ...overrides,
});

const ids = (works: Work[]): number[] => works.map((work) => work.id);

const keep = (entries: Work[]): Work[] =>
  keepOnePerWork({ entries, itemOf: (entry) => entry });

describe('keepOnePerWork', () => {
  it('저장소가 같고 끝의 브랜치 표기를 뗀 제목이 같으면 처음 것만 남긴다', () => {
    const kept = keep([
      pullRequest(1, '쿠폰 적용(개발)'),
      pullRequest(2, '쿠폰 적용'),
      pullRequest(3, '쿠폰 적용 (dev)'),
      pullRequest(4, '쿠폰 적용', 'acme/web'),
      pullRequest(5, '쿠폰 적용 개선'),
    ]);

    expect(ids(kept)).toEqual([1, 4, 5]);
  });

  it('원 제목 끝의 대괄호 브랜치 표기도 떼고, shortTitle 이 서로 달라도 원 제목이 같으면 묶는다', () => {
    const kept = keep([
      pullRequest(1, '[api] feat(sms): 외부 링크를 막는다 [dev]', 'acme/api', {
        shortTitle: '개발 환경 사용자 문자 외부 링크 차단',
        shortTitleBasis: '[api] feat(sms): 외부 링크를 막는다 [dev]',
      }),
      pullRequest(2, '[api] feat(sms): 외부 링크를 막는다', 'acme/api', {
        shortTitle: '사용자 문자 외부 링크 차단',
        shortTitleBasis: '[api] feat(sms): 외부 링크를 막는다',
      }),
    ]);

    expect(ids(kept)).toEqual([1]);
  });

  it.each([
    [1, 2, 3],
    [2, 1, 3],
  ])(
    '셋 이상이 키를 일부씩만 나눠도 입력 순서와 무관하게 하나로 묶는다 (%i·%i·%i)',
    (...order) => {
      const works: Record<number, Work> = {
        1: pullRequest(1, '쿠폰 변경 [dev]', 'acme/api', {
          shortTitle: '개발 쿠폰 적용',
          shortTitleBasis: '쿠폰 변경 [dev]',
        }),
        2: pullRequest(2, '쿠폰 변경', 'acme/api', {
          shortTitle: '쿠폰 적용',
          shortTitleBasis: '쿠폰 변경',
        }),
        3: pullRequest(3, '쿠폰 변경 #3', 'acme/api', {
          shortTitle: '쿠폰 적용',
          shortTitleBasis: '쿠폰 변경 #3',
        }),
      };

      expect(keep(order.map((id) => works[id]))).toHaveLength(1);
    },
  );

  // 같은 저장소에서 원 제목까지 같으면 짧은 제목이 달라도 같은 일로 본다(의도). 12/10 원장에서 원 제목이 같은
  // PR 15묶음 중 14묶음이 연속 번호의 dev·운영 짝이었고(예: sbe-api-v5 #1595·#1596 은 짧은 제목이 달라 두 줄로
  // 찍혔다), 나머지 1묶음은 짧은 제목이 없어 종전에도 합쳐졌다.
  it('원 제목이 같으면 짧은 제목이 서로 달라도 하나로 묶는다', () => {
    const kept = keep([
      pullRequest(1595, '쿠폰 체험 기간 적용', 'acme/api', {
        shortTitle: '쿠폰 체험 기간 적용(개발)',
        shortTitleBasis: '쿠폰 체험 기간 적용',
      }),
      pullRequest(1596, '쿠폰 체험 기간 적용', 'acme/api', {
        shortTitle: '쿠폰으로 체험 기간 주기',
        shortTitleBasis: '쿠폰 체험 기간 적용',
      }),
    ]);

    expect(ids(kept)).toEqual([1595]);
  });

  it('검증된 shortTitle 이 있으면 그것으로 비교한다', () => {
    const kept = keep([
      pullRequest(1, '[api] fix: 쿠폰 1604', 'acme/api', {
        shortTitle: '쿠폰 적용(개발)',
        shortTitleBasis: '[api] fix: 쿠폰 1604',
      }),
      pullRequest(2, '[api] fix: 쿠폰 1603', 'acme/api', {
        shortTitle: '쿠폰 적용',
        shortTitleBasis: '[api] fix: 쿠폰 1603',
      }),
    ]);

    expect(ids(kept)).toEqual([1]);
  });

  it('앞 40자가 같아도 원 제목이 다르면 둘 다 남긴다', () => {
    const prefix =
      '[bot] fix: 스레드 이전 메시지를 planner 맥락으로 읽을 때도 앱 표시 문구를 ';
    const kept = keep([
      pullRequest(1, `${prefix}본문으로 바꾼다`),
      pullRequest(2, `${prefix}지우지 않는다`),
    ]);

    expect(ids(kept)).toEqual([1, 2]);
  });

  it('소유자가 다른 동명 저장소의 같은 제목은 둘 다 남긴다', () => {
    const kept = keep([
      pullRequest(1, '쿠폰 적용', 'acme/api'),
      pullRequest(2, '쿠폰 적용', 'other/api'),
    ]);

    expect(ids(kept)).toEqual([1, 2]);
  });

  it('노션 카드와 수동 일정은 제목이 같아도 묶지 않는다', () => {
    const kept = keep([
      { id: 1, title: '주간 회의 준비', source: ScheduleSource.NOTION_TASK },
      { id: 2, title: '주간 회의 준비', source: ScheduleSource.NOTION_TASK },
      { id: 3, title: '주간 회의 준비', source: ScheduleSource.MANUAL },
      { id: 4, title: '주간 회의 준비', source: ScheduleSource.MANUAL },
    ]);

    expect(ids(kept)).toEqual([1, 2, 3, 4]);
  });

  it('prefers 가 참이면 나중 것으로 바꾸되 자리는 처음 자리를 지킨다', () => {
    const kept = keepOnePerWork({
      entries: [
        pullRequest(1, '쿠폰', 'acme/api', { inside: false }),
        { id: 2, title: '배너', source: ScheduleSource.MANUAL },
        pullRequest(3, '쿠폰', 'acme/api', { inside: true }),
      ],
      itemOf: (entry) => entry,
      prefers: ({ current, kept: found }) =>
        Boolean(current.inside) && !found.inside,
    });

    expect(ids(kept)).toEqual([3, 2]);
  });

  it('제목 가운데 괄호는 브랜치 표기로 보지 않는다', () => {
    const kept = keep([pullRequest(1, '(개발) 쿠폰'), pullRequest(2, '쿠폰')]);

    expect(ids(kept)).toEqual([1, 2]);
  });
});

describe('projectOf', () => {
  it('GitHub 주소면 저장소, 노션이면 노션, 그 밖은 그 밖의 일', () => {
    expect(projectOf(pullRequest(1, '제목'))).toBe('api');
    expect(
      projectOf({
        title: '제목',
        sourceUrl: 'https://github.com/acme/web/issues/2',
        source: ScheduleSource.GITHUB_ISSUE,
      }),
    ).toBe('web');
    expect(
      projectOf({
        title: '제목',
        sourceKey: 'abc',
        source: ScheduleSource.NOTION_TASK,
      }),
    ).toBe('노션');
    expect(projectOf({ title: '제목', source: ScheduleSource.MANUAL })).toBe(
      '그 밖의 일',
    );
  });
});
