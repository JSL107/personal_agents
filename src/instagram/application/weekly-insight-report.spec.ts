import {
  FirstLineType,
  InsightMetrics,
  InsightSnapshot,
  ReelExperimentArm,
  ReelFeatures,
  SnapshotError,
  SnapshotWindow,
  TitleForm,
} from '../domain/instagram-insight.type';
import {
  InstagramPost,
  InstagramPostField,
} from '../domain/instagram-post.type';
import { buildWeeklyInsightHtml } from '../infrastructure/weekly-insight-report.html';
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

// 제때 찍은 24시간 값(요약의 도달 최고·최저가 비교하는 창).
const day1: Partial<InsightSnapshot> = {
  snapshotWindow: SnapshotWindow.AFTER_24_HOURS,
  capturedAt: new Date('2026-11-10T01:10:00Z'),
  ageMinutes: 1450,
};

const week = {
  weekStartKst: '2026-11-09',
  weekEndKst: '2026-11-15',
  now: NOW,
  experimentLine: '자동 실험: 동결 중(v4)',
};

const reportOf = (
  posts: InstagramPost[],
  snapshots: InsightSnapshot[],
  patch: Partial<typeof week> = {},
) => {
  const report = formatWeeklyInsightReport({
    ...week,
    ...patch,
    posts,
    snapshots,
  });
  if (!report) {
    throw new Error('report is null');
  }
  return report;
};

describe('formatWeeklyInsightReport', () => {
  it('지난주 게시가 없으면 null', () => {
    const old = post({ publishedAt: new Date('2026-11-01T01:00:00Z') });
    expect(
      formatWeeklyInsightReport({ ...week, posts: [old], snapshots: [] }),
    ).toBeNull();
  });

  it('첫 줄에 기간·목표 대비·그 주 팔로워 증감을 적는다', () => {
    const reel = post();
    const { summaryText } = reportOf(
      [reel],
      [
        snapshot(reel, {
          snapshotWindow: SnapshotWindow.AFTER_3_DAYS,
          capturedAt: new Date('2026-11-08T14:00:00Z'),
          followersCount: 1,
        }), // 주 시작 전
        snapshot(reel, {
          ...day1,
          followersCount: 3,
          metrics: metrics({ reach: 520 }),
        }),
        snapshot(reel, {
          capturedAt: new Date('2026-11-16T00:20:00Z'),
          followersCount: 5,
          metrics: metrics({ reach: 300 }),
        }),
      ],
    );
    expect(summaryText.split('\n')[0]).toBe(
      '📊 스킬쟁이 지난주(11/9~11/15): 최근 1편 중 24시간 도달 500+ 1편 (목표 3편) · 팔로워 5명 (+2)',
    );
  });

  it('목표 대비는 7일 값이 아니라 제때 찍힌 24시간 값으로 센다', () => {
    const counted = post();
    const lateOnly = post();
    const { summaryText } = reportOf(
      [counted, lateOnly],
      [
        snapshot(counted, { ...day1, metrics: metrics({ reach: 120 }) }),
        snapshot(counted, { metrics: metrics({ reach: 600 }) }), // 7일 값은 세지 않는다
        snapshot(lateOnly, {
          ...day1,
          ageMinutes: 1440 + 300,
          metrics: metrics({ reach: 700 }),
        }), // 늦게 찍은 24시간 값은 편째로 뺀다
      ],
    );
    expect(summaryText.split('\n')[0]).toContain(
      '최근 1편 중 24시간 도달 500+ 0편 (목표 3편)',
    );
  });

  it('도달 최고·최저 편을 한 줄씩, 그 아래 첫 줄 비교와 실험 상태를 적는다 (본문 5줄 이하)', () => {
    const best = post({ title: '많이 본 편' });
    const worst = post({ title: '적게 본 편' });
    const middle = post();
    const { summaryText } = reportOf(
      [best, worst, middle],
      [
        snapshot(best),
        snapshot(best, { ...day1, metrics: metrics({ reach: 300 }) }),
        snapshot(worst),
        snapshot(worst, {
          ...day1,
          metrics: metrics({ reach: 12, skipRate: 90.2 }),
        }),
        snapshot(middle),
        snapshot(middle, day1),
      ],
    );
    const lines = summaryText.split('\n');
    expect(lines.slice(1)).toEqual([
      '• 도달 최고(24시간 값): 11/9 「많이 본 편」 300명 · 스킵 72%',
      '• 도달 최저(24시간 값): 11/9 「적게 본 편」 12명 · 스킵 90%',
      '• 첫 줄 스킵(7일 값): 질문형 3편 72% vs 상황형 0편',
      '• 자동 실험: 동결 중(v4)',
    ]);
  });

  it('도달 최고·최저는 편마다 가장 늦은 값이 아니라 같은 24시간 값끼리 비교한다', () => {
    // 12/7~12/13 리포트 실례: 앞쪽 편은 3일 값, 뒤쪽 편은 24시간 값만 있어 3일 9명과 24시간 107명이 한 순위에 섞였다.
    const older = post({ title: '오래된 편' });
    const newer = post({ title: '최근 편' });
    const { summaryText, table } = reportOf(
      [older, newer],
      [
        snapshot(older, { metrics: metrics({ reach: 400 }) }), // 7일 값은 순위에 쓰지 않는다
        snapshot(older, { ...day1, metrics: metrics({ reach: 10 }) }),
        snapshot(newer, { ...day1, metrics: metrics({ reach: 107 }) }),
      ],
    );
    expect(summaryText).toContain(
      '• 도달 최고(24시간 값): 11/9 「최근 편」 107명',
    );
    expect(summaryText).toContain(
      '• 도달 최저(24시간 값): 11/9 「오래된 편」 10명',
    );
    // 그림도 요약과 같은 편을 강조한다. 행의 최신 값(오래된 편 7일 400)으로 고르면 다른 편을 가리킨다.
    expect(
      table.reels.map((row) => [row.title, row.reach, row.topReach]),
    ).toEqual([
      ['오래된 편', 400, false],
      ['최근 편', 107, true],
    ]);
    const highlighted = buildWeeklyInsightHtml(table)
      .split('<tr')
      .filter((row) => row.startsWith(' class="hi"'));
    expect(highlighted).toHaveLength(1);
    expect(highlighted[0]).toContain('최근 편');
    expect(highlighted[0]).toContain('· 최고');
  });

  it('늦게 수집한 24시간 값은 24시간 값이 아니라 순위에서 뺀다', () => {
    const onTime = post({ title: '제때 찍은 편' });
    const late = post({ title: '늦게 찍은 편' });
    const { summaryText } = reportOf(
      [onTime, late],
      [
        snapshot(onTime, { ...day1, metrics: metrics({ reach: 50 }) }),
        snapshot(late, {
          ...day1,
          ageMinutes: 1440 + 300,
          metrics: metrics({ reach: 900 }),
        }),
      ],
    );
    expect(summaryText).toContain(
      '• 도달 최고(24시간 값): 11/9 「제때 찍은 편」 50명',
    );
    expect(summaryText).not.toContain('늦게 찍은 편');
    expect(summaryText).not.toContain('도달 최저');
  });

  it('도달 값이 한 편뿐이면 최저를 싣지 않고, 하나도 없으면 아직이라고 적는다', () => {
    const only = post();
    expect(reportOf([only], [snapshot(only, day1)]).summaryText).not.toContain(
      '도달 최저',
    );
    expect(reportOf([post()], []).summaryText).toContain(
      '• 도달 비교: 제때 찍힌 24시간 값이 아직 없어요',
    );
  });

  it('실험 상태가 비어 있으면 그 줄을 뺀다', () => {
    const reel = post();
    expect(
      reportOf([reel], [], { experimentLine: '' }).summaryText,
    ).not.toContain('자동 실험');
  });

  it('편별 표는 가장 늦은 창 값과 그 기준을 쓰고, 없는 지표는 비워 둔다', () => {
    const late = post();
    const fresh = post();
    const waiting = post();
    const { table, detailText } = reportOf(
      [late, fresh, waiting],
      [
        snapshot(late, {
          snapshotWindow: SnapshotWindow.AFTER_24_HOURS,
          ageMinutes: 1450,
          metrics: metrics({ views: 1 }),
        }),
        snapshot(late, {
          snapshotWindow: SnapshotWindow.AFTER_3_DAYS,
          ageMinutes: 4330,
          metrics: metrics({ views: 2, reach: 210 }),
        }),
        snapshot(fresh, {
          snapshotWindow: SnapshotWindow.AFTER_24_HOURS,
          ageMinutes: 1450,
          metrics: metrics({ reach: 49, skipRate: null, saved: null }),
        }),
      ],
    );
    expect(table.reels[0]).toMatchObject({
      views: 2,
      reach: 210,
      basis: '3일 뒤',
      note: '퍼짐',
    });
    expect(table.reels[1]).toMatchObject({
      reach: 49,
      skipRate: null,
      saved: null,
      basis: '24시간 뒤',
      note: '노출 적음',
    });
    expect(table.reels[2]).toMatchObject({
      views: null,
      basis: '수집 전',
      note: '',
    });
    expect(detailText).toContain(
      '조회 2 · 도달 210 · 스킵 72% · 공유 1 · 저장 0 (3일 뒤 · 퍼짐)',
    );
    expect(detailText).toContain(
      '스킵 - · 공유 1 · 저장 - (24시간 뒤 · 노출 적음)',
    );
  });

  it('편별 표에 형식 정책 버전을 싣고, 배정 기록이 없는 예전 영상은 - 로 둔다', () => {
    const assigned = post({
      features: features({
        experiment: {
          policyVersion: 4,
          source: 'file',
          experimentId: null,
          knob: null,
          arm: ReelExperimentArm.CHAMPION,
          values: {},
          realized: true,
          checks: {},
        },
      }),
    });
    const legacy = post();
    const { table, detailText } = reportOf([assigned, legacy], []);
    expect(table.reels.map((row) => row.format)).toEqual(['v4', '-']);
    expect(detailText).toContain('11/9 v4 「');
  });

  it('수집이 밀린 값은 창 이름 대신 실제 경과와 늦게 수집이라고 적고, 비교 제목에 그 편수를 센다', () => {
    const delayed = post();
    const onTime = post();
    const { table } = reportOf(
      [delayed, onTime],
      [
        snapshot(delayed, {
          snapshotWindow: SnapshotWindow.AFTER_24_HOURS,
          ageMinutes: 4320,
        }),
        snapshot(onTime, {
          snapshotWindow: SnapshotWindow.AFTER_24_HOURS,
          ageMinutes: 1450,
        }),
        snapshot(onTime, { ageMinutes: 10080 + 300 }),
      ],
    );
    expect(table.reels[0].basis).toBe('3일 뒤(늦게 수집)');
    expect(table.reels[1].basis).toBe('7일 뒤(늦게 수집)');
    expect(table.comparisonTitle).toBe(
      '형식별 비교 · 지금까지 7일 값이 쌓인 1편 (그중 1편은 늦게 수집)',
    );
  });

  it('스토리 상태를 0 인 칸 없이 한 줄로 센다', () => {
    const collected = post({ field: InstagramPostField.STORY });
    const tooFew = post({ field: InstagramPostField.STORY });
    const noMedia = post({ field: InstagramPostField.STORY, mediaId: null });
    const { table } = reportOf(
      [collected, tooFew, noMedia],
      [
        snapshot(collected, {
          snapshotWindow: SnapshotWindow.STORY_BEFORE_EXPIRY,
        }),
        snapshot(tooFew, {
          snapshotWindow: SnapshotWindow.STORY_BEFORE_EXPIRY,
          error: SnapshotError.NOT_ENOUGH_VIEWERS,
        }),
      ],
    );
    expect(table.storyLine).toBe(
      '스토리 3건: 숫자 받음 1 · 시청 5명 미만이라 숫자 없음 1 · 게시 기록 없음 1',
    );
  });

  it('형식 비교는 7일 값이 있는 version 1 릴스만 묶고 3편 미만·유효값 3개 미만은 표본 부족', () => {
    const question = [post(), post(), post()];
    const statement = post({
      features: features({
        firstLineType: FirstLineType.STATEMENT,
        firstLine: {
          subtitle: '',
          speech: '',
          gesture: 'think',
          react: 'none',
        },
      }),
    });
    const oldVersion = post({ features: features({ version: 0 as never }) });
    const noSevenDay = post();
    const { table } = reportOf(
      [...question, statement, oldVersion, noSevenDay],
      [
        snapshot(question[0], {
          metrics: metrics({ skipRate: 70, reach: null }),
        }),
        snapshot(question[1], {
          metrics: metrics({ skipRate: null, reach: 250 }),
        }),
        snapshot(question[2], {
          metrics: metrics({ skipRate: 80, reach: 90 }),
        }),
        snapshot(statement),
        snapshot(oldVersion),
        snapshot(noSevenDay, { snapshotWindow: SnapshotWindow.AFTER_3_DAYS }),
      ],
    );
    expect(table.comparisonTitle).toBe(
      '형식별 비교 · 지금까지 7일 값이 쌓인 4편',
    );
    expect(table.comparison.filter((row) => row.axis === '첫 줄')).toEqual([
      {
        axis: '첫 줄',
        label: '질문형',
        size: 3,
        skipMedian: null,
        breakout: '표본 부족',
      },
      {
        axis: '첫 줄',
        label: '상황형',
        size: 1,
        skipMedian: null,
        breakout: '표본 부족',
      },
    ]);
    expect(
      table.comparison.find((row) => row.label === '생각하기'),
    ).toMatchObject({ axis: '첫 포즈', size: 1 });
  });

  it('7일 값이 쌓인 영상이 없으면 비교 표가 비고 제목이 그 사실을 말한다', () => {
    const { table } = reportOf([post()], []);
    expect(table.comparison).toEqual([]);
    expect(table.comparisonTitle).toBe(
      '형식별 비교 · 7일 값이 쌓인 영상이 아직 없어요',
    );
  });

  it('내부 표기와 판단 문장을 쓰지 않는다', () => {
    const reels = [post(), post(), post()];
    const { summaryText, detailText } = reportOf(
      reels,
      reels.map((target) =>
        snapshot(target, { snapshotWindow: SnapshotWindow.AFTER_3_DAYS }),
      ),
    );
    const text = `${summaryText}\n${detailText}`;
    expect(text).not.toMatch(/wave|미수집|mediaId|n=|시험 통과|노출 이상/);
    expect(text).not.toMatch(/낫|좋|추천|권장/);
  });

  it('제목의 Slack 제어 문자를 요약·글 표에서 이스케이프하고 그림용 표에는 원문을 둔다', () => {
    const reel = post({ title: '<b>&' });
    const other = post();
    const report = reportOf(
      [reel, other],
      [
        snapshot(reel, day1),
        snapshot(other, { ...day1, metrics: metrics({ reach: 1 }) }),
      ],
    );
    expect(report.summaryText).toContain('「&lt;b&gt;&amp;」');
    expect(report.detailText).toContain('「&lt;b&gt;&amp;」');
    expect(report.table.reels[0].title).toBe('<b>&');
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
