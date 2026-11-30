import {
  FirstLineType,
  InsightMetrics,
  InsightSnapshot,
  ReelFeatures,
  SnapshotError,
  SnapshotWindow,
  TitleForm,
} from '../domain/instagram-insight.type';
import {
  InstagramPost,
  InstagramPostField,
} from '../domain/instagram-post.type';
import { formatWeeklyInsightReport, median } from './weekly-insight-report';

const NOW = new Date('2026-11-16T00:30:00Z');

const features = (patch: Partial<ReelFeatures> = {}): ReelFeatures => ({
  version: 1,
  durationSec: 52,
  segmentFields: ['ai', 'dev'],
  headlines: ['이제 비교할 수 있어요', '버그를 먼저 찾아 줘요'],
  titleForm: TitleForm.RESULT,
  firstLine: { subtitle: '?', speech: '', gesture: 'wave', react: 'none' },
  firstLineType: FirstLineType.QUESTION,
  lineCount: 12,
  speechChars: 300,
  pointCards: 3,
  reacts: [],
  gestureCounts: { wave: 1 },
  engine: null,
  ...patch,
});

let sequence = 0;
const post = (patch: Partial<InstagramPost> = {}): InstagramPost =>
  ({
    id: `post-${++sequence}`,
    reelKey: '2026-11-09/daily',
    field: InstagramPostField.DAILY,
    title: '이제 비교할 수 있어요 · 버그를 먼저 찾아 줘요',
    mediaId: 'media',
    publishedAt: new Date('2026-11-09T01:00:00Z'),
    features: features(),
    ...patch,
  }) as InstagramPost;

const metrics = (patch: Partial<InsightMetrics> = {}): InsightMetrics => ({
  views: 210,
  reach: 180,
  likes: 3,
  comments: 0,
  shares: 1,
  saved: 0,
  totalInteractions: 4,
  reposts: 0,
  replies: null,
  avgWatchMs: 4432,
  totalWatchMs: null,
  skipRate: 72.4,
  ...patch,
});

const snapshot = (
  target: InstagramPost,
  patch: Partial<InsightSnapshot> = {},
): InsightSnapshot => ({
  id: `snap-${++sequence}`,
  postId: target.id,
  snapshotWindow: SnapshotWindow.AFTER_7_DAYS,
  capturedAt: new Date('2026-11-16T00:20:00Z'),
  ageMinutes: 10100,
  metrics: metrics(),
  followersCount: 5,
  error: null,
  raw: [],
  ...patch,
});

const week = { weekStartKst: '2026-11-09', weekEndKst: '2026-11-15', now: NOW };

describe('formatWeeklyInsightReport', () => {
  it('지난주 게시가 없으면 null', () => {
    const old = post({ publishedAt: new Date('2026-11-01T01:00:00Z') });
    expect(
      formatWeeklyInsightReport({ ...week, posts: [old], snapshots: [] }),
    ).toBeNull();
  });

  it('머리줄에 기간과 그 주 팔로워 증감을 적는다', () => {
    const reel = post();
    const text = formatWeeklyInsightReport({
      ...week,
      posts: [reel],
      snapshots: [
        snapshot(reel, {
          snapshotWindow: SnapshotWindow.AFTER_24_HOURS,
          capturedAt: new Date('2026-11-10T01:20:00Z'),
          followersCount: 2,
        }),
        snapshot(reel),
      ],
    });
    expect(text?.split('\n')[0]).toBe(
      '📊 스킬쟁이 주간 리포트 (11/09~11/15) · 팔로워 2 → 5 (+3)',
    );
  });

  it('영상 줄은 가장 늦은 창 값을 쓰고 없는 지표는 - 로 적는다', () => {
    const reel = post();
    const text = formatWeeklyInsightReport({
      ...week,
      posts: [reel],
      snapshots: [snapshot(reel, { metrics: metrics({ shares: null }) })],
    });
    expect(text).toContain(
      '11/09 「이제 비교할 수 있어요 · 버그를 먼저 찾아 줘요」 52초 2꼭지 질문형/결과형 wave',
    );
    expect(text).toContain(
      '  7일 조회 210 · 도달 180 · 스킵 72% · 평균 4.4초 · 공유 - · 저장 0',
    );
  });

  it('7일 값이 아직 없으면 그 창을 쓰고 미수집이라고 적는다', () => {
    const reel = post({ publishedAt: new Date('2026-11-15T01:00:00Z') });
    const text = formatWeeklyInsightReport({
      ...week,
      posts: [reel],
      snapshots: [
        snapshot(reel, {
          snapshotWindow: SnapshotWindow.AFTER_24_HOURS,
          ageMinutes: 1480,
        }),
      ],
    });
    expect(text).toContain('  24시간 조회 210');
    expect(text).toContain('(7일 값 미수집)');
    expect(text).not.toContain('늦게 수집');
  });

  // 수집은 매시 20분에 돈다. 창이 열린 뒤 첫 회차까지는 1시간 안이라 그만큼은 늦음이 아니다.
  it('창이 열린 지 2시간 넘어 찍힌 값은 몇 시간 늦었는지 적는다', () => {
    const reel = post();
    const text = formatWeeklyInsightReport({
      ...week,
      posts: [reel],
      snapshots: [snapshot(reel, { ageMinutes: 10080 + 300 })],
    });
    expect(text).toContain('저장 0 (5시간 늦게 수집)');
  });

  it('누적 비교 머리줄에 늦게 찍힌 7일 값의 편수를 적는다', () => {
    const reels = [post(), post(), post()];
    const text = formatWeeklyInsightReport({
      ...week,
      posts: reels,
      snapshots: reels.map((target, index) =>
        snapshot(target, { ageMinutes: index === 0 ? 10080 + 600 : 10100 }),
      ),
    });
    expect(text).toContain('[누적 비교 · 7일 값 기준 · 3편 · 늦게 수집 1편]');
  });

  it('스토리 상태를 한 줄로 센다', () => {
    const stories = [
      post({ field: InstagramPostField.STORY, reelKey: '2026-11-09/story' }),
      post({ field: InstagramPostField.STORY, reelKey: '2026-11-10/story' }),
      post({ field: InstagramPostField.STORY, mediaId: null }),
      post({ field: InstagramPostField.STORY }),
      post({
        field: InstagramPostField.STORY,
        publishedAt: new Date('2026-11-15T10:00:00Z'),
      }),
    ];
    const text = formatWeeklyInsightReport({
      ...week,
      posts: [post(), ...stories],
      snapshots: [
        snapshot(stories[0], {
          snapshotWindow: SnapshotWindow.STORY_BEFORE_EXPIRY,
        }),
        snapshot(stories[1], {
          snapshotWindow: SnapshotWindow.STORY_BEFORE_EXPIRY,
          error: SnapshotError.NOT_ENOUGH_VIEWERS,
        }),
      ],
    });
    expect(text).toContain(
      '스토리 5건: 수집 1 · 조회 5 미만 1 · 놓침 1 · mediaId 없음 1 · 수집 대기 1',
    );
  });

  it('누적 비교는 7일 값이 있는 version 1 릴스만 묶고 3편 미만은 표본 부족', () => {
    const question = [post(), post(), post()];
    const number = post({
      features: features({ firstLineType: FirstLineType.NUMBER }),
    });
    const withoutSevenDay = post();
    const oldVersion = post({ features: null });
    const skips = [60, 70, 90];
    const text = formatWeeklyInsightReport({
      ...week,
      posts: [...question, number, withoutSevenDay, oldVersion],
      snapshots: [
        ...question.map((target, index) =>
          snapshot(target, {
            metrics: metrics({
              skipRate: skips[index],
              shares: index,
              reach: index === 2 ? 250 : 100,
            }),
          }),
        ),
        snapshot(number),
        snapshot(withoutSevenDay, {
          snapshotWindow: SnapshotWindow.AFTER_24_HOURS,
        }),
        snapshot(oldVersion),
      ],
    });
    expect(text).toContain('[누적 비교 · 7일 값 기준 · 4편]');
    expect(text).toContain(
      '첫 줄  질문형 n=3 스킵 70% · 도달 200+ 1/3편 | 숫자형 n=1 (표본 부족)',
    );
    expect(text).toContain('길이  45~55초 n=4 스킵 71%');
    expect(text).toContain('첫 포즈  wave n=4');
  });

  it('편수가 3이어도 지표 유효값이 3개 미만이면 그 지표만 표본 부족', () => {
    const reels = [post(), post(), post()];
    const text = formatWeeklyInsightReport({
      ...week,
      posts: reels,
      snapshots: reels.map((target, index) =>
        snapshot(target, {
          metrics: metrics({ skipRate: index === 0 ? 70 : null }),
        }),
      ),
    });
    expect(text).toContain(
      '첫 줄  질문형 n=3 스킵 (표본 부족) · 도달 200+ 0/3편',
    );
  });

  it('누적 비교에서 도달이 비어 있는 편은 200+ 분모에서 빼고 3편 미만이면 표본 부족', () => {
    const reels = [post(), post(), post()];
    const text = formatWeeklyInsightReport({
      ...week,
      posts: reels,
      snapshots: reels.map((target, index) =>
        snapshot(target, {
          metrics: metrics({ reach: index === 0 ? 250 : null }),
        }),
      ),
    });
    expect(text).toContain(
      '첫 줄  질문형 n=3 스킵 72% · 도달 200+ (표본 부족)',
    );
  });

  it('머리줄 아래에 최근 12편 기준 목표 진척을 적는다', () => {
    const reels = Array.from({ length: 14 }, (_, index) =>
      post({ publishedAt: new Date(Date.UTC(2026, 10, 1 + index, 1)) }),
    );
    // 가장 오래된 두 편(12편 밖)은 세지 않는다.
    const reaches = [900, 900, 600, 250, 40, 4, ...Array(8).fill(100)];
    const text = formatWeeklyInsightReport({
      ...week,
      posts: reels,
      snapshots: reels.map((target, index) =>
        snapshot(target, { metrics: metrics({ reach: reaches[index] }) }),
      ),
    });
    expect(text?.split('\n')[1]).toBe(
      '목표 진척 · 최근 12편 중 도달 500+ 1편 (목표 3편) · 200+ 2편 · 50 미만 2편',
    );
  });

  it('영상 줄에 시험 통과·노출 이상을 표시한다', () => {
    const passed = post();
    const blocked = post();
    const text = formatWeeklyInsightReport({
      ...week,
      posts: [passed, blocked],
      snapshots: [
        snapshot(passed, { metrics: metrics({ reach: 200 }) }),
        snapshot(blocked, { metrics: metrics({ reach: 49 }) }),
      ],
    });
    expect(text).toContain(
      '도달 200 · 스킵 72% · 평균 4.4초 · 공유 1 · 저장 0 · 시험 통과',
    );
    expect(text).toContain(
      '도달 49 · 스킵 72% · 평균 4.4초 · 공유 1 · 저장 0 · 노출 이상',
    );
  });

  it('판단 문장을 쓰지 않는다', () => {
    const reels = [post(), post(), post()];
    const text = formatWeeklyInsightReport({
      ...week,
      posts: reels,
      snapshots: reels.map((target) => snapshot(target)),
    });
    expect(text).not.toMatch(/낫|좋|추천|권장/);
  });

  it('제목의 Slack 제어 문자를 이스케이프한다', () => {
    const reel = post({ title: '<b>&' });
    const text = formatWeeklyInsightReport({
      ...week,
      posts: [reel],
      snapshots: [],
    });
    expect(text).toContain('「&lt;b&gt;&amp;」');
    expect(text).toContain('  아직 수집 전');
  });
});

describe('median', () => {
  it.each([
    [[1, 100, 3], 3],
    [[1, 2, 3, 4], 2.5],
    [[], null],
  ])('%j → %p', (values, expected) => {
    expect(median(values)).toBe(expected);
  });
});
