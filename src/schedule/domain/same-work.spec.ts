import { keepOnePerWork, projectOf } from './same-work';
import { ScheduleSource } from './schedule.type';

interface Line {
  project: string;
  title: string;
  inside: boolean;
}

const line = (project: string, title: string, inside = true): Line => ({
  project,
  title,
  inside,
});

describe('keepOnePerWork', () => {
  it('저장소가 같고 브랜치 표기를 뗀 제목이 같으면 첫 줄만 남긴다', () => {
    const kept = keepOnePerWork({
      entries: [
        line('api', '쿠폰 적용(개발)'),
        line('api', '쿠폰 적용'),
        line('api', '쿠폰 적용 (dev)'),
        line('web', '쿠폰 적용'),
        line('api', '쿠폰 적용 개선'),
      ],
      labelOf: (entry) => entry,
    });

    expect(kept).toEqual([
      line('api', '쿠폰 적용(개발)'),
      line('web', '쿠폰 적용'),
      line('api', '쿠폰 적용 개선'),
    ]);
  });

  it('prefers 가 참이면 나중 것으로 바꾸되 자리는 처음 자리를 지킨다', () => {
    const kept = keepOnePerWork({
      entries: [
        line('api', '쿠폰', false),
        line('web', '배너'),
        line('api', '쿠폰', true),
      ],
      labelOf: (entry) => entry,
      prefers: ({ current, kept }) => current.inside && !kept.inside,
    });

    expect(kept).toEqual([line('api', '쿠폰', true), line('web', '배너')]);
  });

  it('제목 가운데 괄호는 브랜치 표기로 보지 않는다', () => {
    const kept = keepOnePerWork({
      entries: [line('api', '(개발) 쿠폰'), line('api', '쿠폰')],
      labelOf: (entry) => entry,
    });

    expect(kept).toHaveLength(2);
  });
});

describe('projectOf', () => {
  it('GitHub 주소면 저장소, 노션이면 노션, 그 밖은 그 밖의 일', () => {
    expect(
      projectOf({
        sourceKey: 'https://github.com/acme/api/pull/1',
        sourceUrl: null,
        source: ScheduleSource.GITHUB_PR,
      }),
    ).toBe('api');
    expect(
      projectOf({
        sourceKey: null,
        sourceUrl: 'https://github.com/acme/web/issues/2',
        source: ScheduleSource.GITHUB_ISSUE,
      }),
    ).toBe('web');
    expect(
      projectOf({
        sourceKey: 'abc',
        sourceUrl: null,
        source: ScheduleSource.NOTION_TASK,
      }),
    ).toBe('노션');
    expect(
      projectOf({
        sourceKey: null,
        sourceUrl: null,
        source: ScheduleSource.MANUAL,
      }),
    ).toBe('그 밖의 일');
  });
});
