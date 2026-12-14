import { match } from 'ts-pattern';

import { getKstDateOf, kstDayStartOf } from '../../common/util/kst-date.util';
import { escapeSlackMrkdwn } from '../../common/util/slack-mrkdwn-escape.util';
import {
  FirstLineType,
  InsightMetrics,
  InsightSnapshot,
  REEL_FEATURES_VERSION,
  ReelFeatures,
  SnapshotError,
  SnapshotWindow,
  TitleForm,
} from '../domain/instagram-insight.type';
import {
  InstagramPost,
  InstagramPostField,
} from '../domain/instagram-post.type';
import { lateMinutesOf } from '../domain/snapshot-window.policy';

export interface WeeklyReportInput {
  weekStartKst: string;
  weekEndKst: string;
  now: Date;
  // 누적 비교에 쓰므로 지난주 것만이 아니라 게시된 행 전부.
  posts: InstagramPost[];
  snapshots: InsightSnapshot[];
  // 「자동 실험: 동결 중(v4)」 같은 한 줄. 정책 파일이 없으면 빈 문자열.
  experimentLine: string;
}

interface Group {
  label: string;
  size: number;
  skipRates: number[];
  // Meta 가 reach 를 비워 준 편은 0 이 아니라 모르는 값이라 분모에서 뺀다.
  reachSamples: number;
  breakouts: number;
}

interface ReachRank {
  postId: string;
  day: string;
  title: string;
  reach: number;
  skipRate: number | null;
}

interface ComparableReel {
  features: ReelFeatures;
  metrics: InsightMetrics;
}

interface ComparisonAxis {
  name: string;
  keyOf: (reel: ComparableReel) => string;
  order: string[];
}

enum StoryStatus {
  COLLECTED = 'COLLECTED',
  NOT_ENOUGH_VIEWERS = 'NOT_ENOUGH_VIEWERS',
  MISSED = 'MISSED',
  NO_MEDIA = 'NO_MEDIA',
  WAITING = 'WAITING',
}

// 칸마다 이 수보다 적으면 숫자를 내지 않는다. 한두 편으로 묶은 중앙값은 우연에 가깝다.
const MIN_GROUP_SIZE = 3;
const STORY_EXPIRES_MINUTES = 1440;
// 새 릴스는 먼저 100명 남짓에게 시험 노출된다. 그 두 배를 넘으면 시험을 통과해 더 퍼진 것으로 본다
// (11월 26편 중 11-08 의 294 한 편).
const BREAKOUT_REACH = 200;
// 시험 노출조차 못 받은 편. 같은 날 연달아 올렸거나 노출이 막힌 날이었다(11-12·11-13·11-19·11-23, 4~38).
const LOW_EXPOSURE_REACH = 50;
// 12-28 점검 목표: 최근 12편 중 3편 이상이 도달 500 을 넘는다.
const GOAL_REACH = 500;
const GOAL_RECENT_REELS = 12;
const GOAL_REELS = 3;
const MINUTE_MS = 60_000;
// 요약에서 도달을 세는 창: 목표 대비(goalPhrase)와 도달 최고·최저(extremeLines) 둘 다 이 값만 쓴다.
const REACH_WINDOW = SnapshotWindow.AFTER_24_HOURS;
const REEL_WINDOW_ORDER = [
  SnapshotWindow.AFTER_24_HOURS,
  SnapshotWindow.AFTER_3_DAYS,
  SnapshotWindow.AFTER_7_DAYS,
];
const WINDOW_LABELS: Record<SnapshotWindow, string> = {
  [SnapshotWindow.AFTER_24_HOURS]: '24시간',
  [SnapshotWindow.AFTER_3_DAYS]: '3일',
  [SnapshotWindow.AFTER_7_DAYS]: '7일',
  [SnapshotWindow.STORY_BEFORE_EXPIRY]: '스토리',
};
const FIRST_LINE_LABELS: Record<FirstLineType, string> = {
  [FirstLineType.QUESTION]: '질문형',
  [FirstLineType.NUMBER]: '숫자형',
  [FirstLineType.STATEMENT]: '상황형',
};
const TITLE_LABELS: Record<TitleForm, string> = {
  [TitleForm.RESULT]: '결과형',
  [TitleForm.QUESTION]: '질문형',
  [TitleForm.STATEMENT]: '서술형',
};
// 대본의 손짓 이름(hermes-skill-reels.py GESTURES)을 사람이 읽는 말로.
const GESTURE_LABELS: Record<string, string> = {
  idle: '기본 자세',
  point: '가리키기',
  point_up: '위 가리키기',
  wave: '손 흔들기',
  think: '생각하기',
  explain: '설명하기',
  together: '두 손 모으기',
  laptop: '노트북',
};
const LENGTH_BUCKETS = ['<45초', '45~55초', '>55초'];
const COMPARISON_AXES: ComparisonAxis[] = [
  {
    name: '첫 줄',
    keyOf: (reel) => FIRST_LINE_LABELS[reel.features.firstLineType],
    order: Object.values(FIRST_LINE_LABELS),
  },
  {
    name: '제목',
    keyOf: (reel) => TITLE_LABELS[reel.features.titleForm],
    order: Object.values(TITLE_LABELS),
  },
  {
    name: '첫 포즈',
    keyOf: (reel) =>
      GESTURE_LABELS[reel.features.firstLine.gesture] ?? '기타 포즈',
    order: [],
  },
  {
    name: '길이',
    keyOf: (reel) => lengthBucket(reel.features.durationSec),
    order: LENGTH_BUCKETS,
  },
];

export interface WeeklyReelRow {
  day: string;
  title: string;
  // 형식 정책 버전(v3·v4). 배정 기록이 없는 예전 영상은 '-'.
  format: string;
  views: number | null;
  reach: number | null;
  skipRate: number | null;
  shares: number | null;
  saved: number | null;
  // 몇 시간·며칠 뒤 값인지. 값이 아직 없으면 '수집 전'.
  basis: string;
  // 도달 200+ 는 '퍼짐', 50 미만은 '노출 적음'.
  note: string;
  // 요약의 「도달 최고」와 같은 편(24시간 값 기준). 그림은 이 값으로만 강조한다 — 그림이 행의 최신 값으로
  // 다시 고르면 7일 값이 큰 편을 강조해 요약과 다른 편을 가리킨다(#1149 리뷰).
  topReach: boolean;
}

export interface WeeklyComparisonRow {
  axis: string;
  label: string;
  size: number;
  // 표본이 모자라면 null.
  skipMedian: number | null;
  breakout: string;
}

interface WeeklyComparison {
  title: string;
  rows: WeeklyComparisonRow[];
}

export interface WeeklyInsightTable {
  range: string;
  reels: WeeklyReelRow[];
  storyLine: string | null;
  comparisonTitle: string;
  comparison: WeeklyComparisonRow[];
}

export interface WeeklyInsightReport {
  // 메인 메시지: 결론 한 줄 + 5줄 이하.
  summaryText: string;
  // 그림을 못 만들 때 스레드에 대신 싣는 텍스트 표.
  detailText: string;
  table: WeeklyInsightTable;
}

// 숫자만 보여 준다. "어느 쪽이 낫다" 같은 판단은 사람이 한다(스펙 §4.2). 도달 최고·최저는 숫자 순위다.
export const formatWeeklyInsightReport = (
  input: WeeklyReportInput,
): WeeklyInsightReport | null => {
  const inWeek = input.posts.filter((post) => isInWeek({ post, input }));
  if (inWeek.length === 0) {
    return null;
  }
  const byPost = groupSnapshots(input.snapshots);
  const reels = inWeek.filter(
    (post) => post.field !== InstagramPostField.STORY,
  );
  const stories = inWeek.filter(
    (post) => post.field === InstagramPostField.STORY,
  );
  const ranked = reachRanksOf({ reels, byPost }).sort(
    (left, right) => right.reach - left.reach,
  );
  const topPostId = ranked[0]?.postId;
  const rows = reels.map((reel) =>
    reelRow({
      post: reel,
      snapshots: byPost.get(reel.id) ?? [],
      topReach: reel.id === topPostId,
    }),
  );
  const comparison = comparisonOf({ posts: input.posts, byPost });
  const table: WeeklyInsightTable = {
    range: rangeOf(input),
    reels: rows,
    storyLine:
      stories.length > 0
        ? storyLine({ stories, byPost, now: input.now })
        : null,
    comparisonTitle: comparison.title,
    comparison: comparison.rows,
  };
  const summaryLines = [
    headerLine({ input, byPost }),
    ...extremeLines(ranked),
    firstLineComparison(comparison.rows),
    ...(input.experimentLine ? [`• ${input.experimentLine}`] : []),
  ];
  return {
    summaryText: summaryLines.join('\n'),
    detailText: detailTextOf(table),
    table,
  };
};

export const median = (values: number[]): number | null => {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[middle];
  }
  const average = (sorted[middle - 1] + sorted[middle]) / 2;
  return average;
};

const isInWeek = ({
  post,
  input,
}: {
  post: InstagramPost;
  input: WeeklyReportInput;
}): boolean => {
  if (!post.publishedAt) {
    return false;
  }
  const day = getKstDateOf(post.publishedAt);
  if (day < input.weekStartKst) {
    return false;
  }
  return day <= input.weekEndKst;
};

const groupSnapshots = (
  snapshots: InsightSnapshot[],
): Map<string, InsightSnapshot[]> => {
  const byPost = new Map<string, InsightSnapshot[]>();
  for (const snapshot of snapshots) {
    const saved = byPost.get(snapshot.postId) ?? [];
    byPost.set(snapshot.postId, [...saved, snapshot]);
  }
  return byPost;
};

const rangeOf = (input: WeeklyReportInput): string =>
  `${shortDate(input.weekStartKst)}~${shortDate(input.weekEndKst)}`;

// 첫 줄 = 이번 주 결론: 목표 대비와 팔로워 변화.
const headerLine = ({
  input,
  byPost,
}: {
  input: WeeklyReportInput;
  byPost: Map<string, InsightSnapshot[]>;
}): string => {
  const goal = goalPhrase({ posts: input.posts, byPost });
  return `📊 스킬쟁이 지난주(${rangeOf(input)}): ${goal} · ${followersPhrase(followerCounts(input))}`;
};

// 팔로워는 그 주 월요일 0시부터 지금까지 찍힌 스냅숏의 처음과 마지막 값이다.
const followerCounts = (input: WeeklyReportInput): number[] => {
  const from = kstDayStartOf(input.weekStartKst).getTime();
  const counts: number[] = [];
  const inRange = input.snapshots
    .filter(
      (snapshot) =>
        snapshot.capturedAt.getTime() >= from &&
        snapshot.capturedAt.getTime() <= input.now.getTime(),
    )
    .sort(
      (left, right) => left.capturedAt.getTime() - right.capturedAt.getTime(),
    );
  for (const snapshot of inRange) {
    if (snapshot.followersCount !== null) {
      counts.push(snapshot.followersCount);
    }
  }
  return counts;
};

const followersPhrase = (counts: number[]): string => {
  if (counts.length === 0) {
    return '팔로워 -';
  }
  const first = counts[0];
  const last = counts[counts.length - 1];
  return `팔로워 ${last}명 (${signed(last - first)})`;
};

const reelRow = ({
  post,
  snapshots,
  topReach,
}: {
  post: InstagramPost;
  snapshots: InsightSnapshot[];
  topReach: boolean;
}): WeeklyReelRow => {
  const format = formatVersionOf(post);
  const day = dayLabelOf(post);
  const latest = latestReelSnapshot(snapshots);
  if (!latest) {
    return {
      day,
      title: post.title,
      format,
      views: null,
      reach: null,
      skipRate: null,
      shares: null,
      saved: null,
      basis: '수집 전',
      note: '',
      topReach,
    };
  }
  const { metrics } = latest;
  const skipRate = roundOrNull(metrics.skipRate);
  return {
    day,
    title: post.title,
    format,
    views: metrics.views,
    reach: metrics.reach,
    skipRate,
    shares: metrics.shares,
    saved: metrics.saved,
    basis: basisOf(latest),
    note: reachNote(metrics.reach),
    topReach,
  };
};

const formatVersionOf = (post: InstagramPost): string => {
  const version = post.features?.experiment?.policyVersion;
  if (version === undefined) {
    return '-';
  }
  return `v${version}`;
};

// 수집이 밀리면 지난 창에도 지금 값이 찍힌다(snapshot-window.policy). 그때는 창 이름 대신 실제 경과를 적는다.
const basisOf = (snapshot: InsightSnapshot): string => {
  if (lateMinutesOf(snapshot) === null) {
    return `${WINDOW_LABELS[snapshot.snapshotWindow]} 뒤`;
  }
  const hours = Math.round(snapshot.ageMinutes / 60);
  const elapsed = hours < 48 ? `${hours}시간` : `${Math.round(hours / 24)}일`;
  return `${elapsed} 뒤(늦게 수집)`;
};

const reachNote = (reach: number | null): string => {
  if (reach === null) {
    return '';
  }
  if (reach >= BREAKOUT_REACH) {
    return '퍼짐';
  }
  if (reach < LOW_EXPOSURE_REACH) {
    return '노출 적음';
  }
  return '';
};

const dayLabelOf = (post: InstagramPost): string => {
  if (!post.publishedAt) {
    return '-';
  }
  return shortDate(getKstDateOf(post.publishedAt));
};

// 도달 최고·최저 편. 같은 시점 값끼리 순위를 매긴다. 편마다 가장 늦은 값을 쓰면 7일 값과 24시간 값이
// 한 순위에 섞인다(12/7~12/13 리포트: 12/8 의 3일 값 9명과 12/13 의 24시간 값 107명을 나란히 비교). 월요일 리포트 때
// 지난주 편은 일요일 편까지 모두 24시간 값이 있어 그 창을 쓴다. 비교할 편이 둘 미만이면 최저는 싣지 않는다.
// ranked 는 도달 내림차순. 그림의 강조(WeeklyReelRow.topReach)도 같은 순위의 첫 편이다.
const extremeLines = (ranked: ReachRank[]): string[] => {
  if (ranked.length === 0) {
    // 수집이 늦어 24시간 값이 전부 빠진 주도 여기로 온다. 「숫자 없음」이 아니라 무엇이 없는지 적는다.
    return ['• 도달 비교: 제때 찍힌 24시간 값이 아직 없어요'];
  }
  const label = WINDOW_LABELS[REACH_WINDOW];
  const lines = [`• 도달 최고(${label} 값): ${rowPhrase(ranked[0])}`];
  if (ranked.length >= 2) {
    const lowest = ranked[ranked.length - 1];
    lines.push(`• 도달 최저(${label} 값): ${rowPhrase(lowest)}`);
  }
  return lines;
};

// 제때 찍은 REACH_WINDOW 값. 늦게 수집한 값(snapshot-window.policy 의 lateMinutesOf)은 그 창의 값이 아니라 뺀다.
const onTimeReachSnapshot = (
  snapshots: InsightSnapshot[],
): InsightSnapshot | null => {
  const found = snapshots.find(
    (snapshot) => snapshot.snapshotWindow === REACH_WINDOW,
  );
  if (!found || lateMinutesOf(found) !== null) {
    return null;
  }
  return found;
};

const reachRanksOf = ({
  reels,
  byPost,
}: {
  reels: InstagramPost[];
  byPost: Map<string, InsightSnapshot[]>;
}): ReachRank[] => {
  const ranks: ReachRank[] = [];
  for (const reel of reels) {
    const found = onTimeReachSnapshot(byPost.get(reel.id) ?? []);
    if (!found || found.metrics.reach === null) {
      continue;
    }
    ranks.push({
      postId: reel.id,
      day: dayLabelOf(reel),
      title: reel.title,
      reach: found.metrics.reach,
      skipRate: roundOrNull(found.metrics.skipRate),
    });
  }
  return ranks;
};

const rowPhrase = (row: ReachRank): string => {
  const skip = row.skipRate === null ? '' : ` · 스킵 ${row.skipRate}%`;
  return `${row.day} 「${escapeSlackMrkdwn(row.title)}」 ${row.reach}명${skip}`;
};

// 제때 찍힌 24시간 값이 있는 최근 편들의 그 값으로 센다. 편마다 가장 늦은 값을 쓰면 최근 편(24시간)과
// 1~2주 전 편(7일)이 한 기준선에 섞인다(사용자 결정, 2026-12-14).
const goalPhrase = ({
  posts,
  byPost,
}: {
  posts: InstagramPost[];
  byPost: Map<string, InsightSnapshot[]>;
}): string => {
  const reaches: number[] = [];
  const reels = posts
    .filter((post) => post.field !== InstagramPostField.STORY)
    .filter((post) => post.publishedAt !== null)
    .sort(
      (left, right) =>
        (right.publishedAt?.getTime() ?? 0) -
        (left.publishedAt?.getTime() ?? 0),
    );
  for (const reel of reels) {
    const reach = onTimeReachSnapshot(byPost.get(reel.id) ?? [])?.metrics.reach;
    if (reach !== null && reach !== undefined) {
      reaches.push(reach);
    }
    if (reaches.length === GOAL_RECENT_REELS) {
      break;
    }
  }
  const goals = reaches.filter((reach) => reach >= GOAL_REACH).length;
  const label = WINDOW_LABELS[REACH_WINDOW];
  return `최근 ${reaches.length}편 중 ${label} 도달 ${GOAL_REACH}+ ${goals}편 (목표 ${GOAL_REELS}편)`;
};

// 7일 값이 쌓인 편끼리 첫 줄 질문형·상황형의 스킵 중앙값을 나란히 놓는다.
const firstLineComparison = (rows: WeeklyComparisonRow[]): string => {
  const question = rows.find(
    (row) =>
      row.axis === '첫 줄' &&
      row.label === FIRST_LINE_LABELS[FirstLineType.QUESTION],
  );
  const statement = rows.find(
    (row) =>
      row.axis === '첫 줄' &&
      row.label === FIRST_LINE_LABELS[FirstLineType.STATEMENT],
  );
  const cell = (row: WeeklyComparisonRow | undefined): string => {
    if (!row) {
      return '0편';
    }
    if (row.skipMedian === null) {
      return `${row.size}편(표본 부족)`;
    }
    return `${row.size}편 ${row.skipMedian}%`;
  };
  return `• 첫 줄 스킵(7일 값): 질문형 ${cell(question)} vs 상황형 ${cell(statement)}`;
};

const detailTextOf = (table: WeeklyInsightTable): string => {
  const reelLines = table.reels.map(
    (row) =>
      `${row.day} ${row.format} 「${escapeSlackMrkdwn(row.title)}」 조회 ${orDash(row.views)} · 도달 ${orDash(row.reach)} · 스킵 ${row.skipRate === null ? '-' : `${row.skipRate}%`} · 공유 ${orDash(row.shares)} · 저장 ${orDash(row.saved)} (${row.basis}${row.note ? ` · ${row.note}` : ''})`,
  );
  const comparisonLines = table.comparison.map(
    (row) =>
      `${row.axis} ${row.label}: ${row.size}편 · 스킵 ${row.skipMedian === null ? '표본 부족' : `${row.skipMedian}%`} · 도달 ${BREAKOUT_REACH}+ ${row.breakout}`,
  );
  return [
    `[지난주 릴스 ${table.reels.length}편]`,
    ...reelLines,
    ...(table.storyLine ? [table.storyLine] : []),
    '',
    `[${table.comparisonTitle}]`,
    ...comparisonLines,
  ].join('\n');
};

const latestReelSnapshot = (
  snapshots: InsightSnapshot[],
): InsightSnapshot | null => {
  for (const window of [...REEL_WINDOW_ORDER].reverse()) {
    const found = snapshots.find(
      (snapshot) => snapshot.snapshotWindow === window,
    );
    if (found) {
      return found;
    }
  }
  return null;
};

const storyLine = ({
  stories,
  byPost,
  now,
}: {
  stories: InstagramPost[];
  byPost: Map<string, InsightSnapshot[]>;
  now: Date;
}): string => {
  const counts: Record<StoryStatus, number> = {
    [StoryStatus.COLLECTED]: 0,
    [StoryStatus.NOT_ENOUGH_VIEWERS]: 0,
    [StoryStatus.MISSED]: 0,
    [StoryStatus.NO_MEDIA]: 0,
    [StoryStatus.WAITING]: 0,
  };
  for (const story of stories) {
    const snapshot = (byPost.get(story.id) ?? []).find(
      (saved) => saved.snapshotWindow === SnapshotWindow.STORY_BEFORE_EXPIRY,
    );
    const status = storyStatusOf({ story, snapshot, now });
    counts[status] += 1;
  }
  // 0 인 칸은 뺀다. 「게시 기록 없음」은 게시 결과에 미디어 번호가 안 남은 경우다.
  const parts = [
    ['숫자 받음', counts[StoryStatus.COLLECTED]],
    ['시청 5명 미만이라 숫자 없음', counts[StoryStatus.NOT_ENOUGH_VIEWERS]],
    ['수집 놓침', counts[StoryStatus.MISSED]],
    ['게시 기록 없음', counts[StoryStatus.NO_MEDIA]],
    ['수집 대기', counts[StoryStatus.WAITING]],
  ]
    .filter(([, count]) => count !== 0)
    .map(([label, count]) => `${label} ${count}`);
  return `스토리 ${stories.length}건: ${parts.join(' · ')}`;
};

// mediaId·스냅숏·오류·만료 여부의 조합으로 스토리 하나의 상태를 고른다(위에서부터 먼저 맞는 것).
const storyStatusOf = ({
  story,
  snapshot,
  now,
}: {
  story: InstagramPost;
  snapshot: InsightSnapshot | undefined;
  now: Date;
}): StoryStatus => {
  const ageMinutes = story.publishedAt
    ? (now.getTime() - story.publishedAt.getTime()) / MINUTE_MS
    : Infinity;
  const status = match({
    hasMedia: Boolean(story.mediaId),
    hasSnapshot: Boolean(snapshot),
    snapshotError: snapshot?.error ?? null,
    expired: ageMinutes >= STORY_EXPIRES_MINUTES,
  })
    .with({ hasMedia: false }, () => StoryStatus.NO_MEDIA)
    .with(
      { snapshotError: SnapshotError.NOT_ENOUGH_VIEWERS },
      () => StoryStatus.NOT_ENOUGH_VIEWERS,
    )
    .with({ hasSnapshot: true }, () => StoryStatus.COLLECTED)
    .with({ expired: false }, () => StoryStatus.WAITING)
    .otherwise(() => StoryStatus.MISSED);
  return status;
};

const comparisonOf = ({
  posts,
  byPost,
}: {
  posts: InstagramPost[];
  byPost: Map<string, InsightSnapshot[]>;
}): WeeklyComparison => {
  const comparable: ComparableReel[] = [];
  let lateCount = 0;
  for (const post of posts) {
    const sevenDaySnapshot = (byPost.get(post.id) ?? []).find(
      (snapshot) => snapshot.snapshotWindow === SnapshotWindow.AFTER_7_DAYS,
    );
    if (
      post.field !== InstagramPostField.STORY &&
      post.features?.version === REEL_FEATURES_VERSION &&
      sevenDaySnapshot
    ) {
      comparable.push({
        features: post.features,
        metrics: sevenDaySnapshot.metrics,
      });
      if (lateMinutesOf(sevenDaySnapshot) !== null) {
        lateCount += 1;
      }
    }
  }
  if (comparable.length === 0) {
    return {
      title: '형식별 비교 · 7일 값이 쌓인 영상이 아직 없어요',
      rows: [],
    };
  }
  const rows = COMPARISON_AXES.flatMap(({ name, keyOf, order }) =>
    groupBy({ reels: comparable, keyOf, order }).map((group) =>
      comparisonRow({ axis: name, group }),
    ),
  );
  return {
    title: `형식별 비교 · 지금까지 7일 값이 쌓인 ${comparable.length}편${lateCount > 0 ? ` (그중 ${lateCount}편은 늦게 수집)` : ''}`,
    rows,
  };
};

const comparisonRow = ({
  axis,
  group,
}: {
  axis: string;
  group: Group;
}): WeeklyComparisonRow => {
  if (group.size < MIN_GROUP_SIZE) {
    return {
      axis,
      label: group.label,
      size: group.size,
      skipMedian: null,
      breakout: '표본 부족',
    };
  }
  const skipMedian =
    group.skipRates.length < MIN_GROUP_SIZE
      ? null
      : roundOrNull(median(group.skipRates));
  const breakout =
    group.reachSamples < MIN_GROUP_SIZE
      ? '표본 부족'
      : `${group.breakouts}/${group.reachSamples}편`;
  return { axis, label: group.label, size: group.size, skipMedian, breakout };
};

// order 에 있는 이름은 그 순서로, 없는 이름(포즈)은 편수 많은 순으로 뒤에 붙인다.
const groupBy = ({
  reels,
  keyOf,
  order,
}: {
  reels: ComparableReel[];
  keyOf: (reel: ComparableReel) => string;
  order: string[];
}): Group[] => {
  const groups = new Map<string, Group>();
  for (const reel of reels) {
    const label = keyOf(reel);
    const group = groups.get(label) ?? {
      label,
      size: 0,
      skipRates: [],
      reachSamples: 0,
      breakouts: 0,
    };
    group.size += 1;
    const { skipRate, reach } = reel.metrics;
    if (skipRate !== null) {
      group.skipRates.push(skipRate);
    }
    if (reach !== null) {
      group.reachSamples += 1;
      if (reach >= BREAKOUT_REACH) {
        group.breakouts += 1;
      }
    }
    groups.set(label, group);
  }
  const ranked = [...groups.values()].sort((left, right) => {
    const leftRank = rankIn({ order, label: left.label });
    const rightRank = rankIn({ order, label: right.label });
    if (leftRank === rightRank) {
      return right.size - left.size;
    }
    return leftRank - rightRank;
  });
  return ranked;
};

// order 에 없는 이름은 맨 뒤(Infinity). 둘 다 없으면 같은 순위라 편수로 가른다.
const rankIn = ({
  order,
  label,
}: {
  order: string[];
  label: string;
}): number => {
  const index = order.indexOf(label);
  if (index === -1) {
    return Infinity;
  }
  return index;
};

const lengthBucket = (seconds: number): string => {
  if (seconds < 45) {
    return LENGTH_BUCKETS[0];
  }
  if (seconds <= 55) {
    return LENGTH_BUCKETS[1];
  }
  return LENGTH_BUCKETS[2];
};

const shortDate = (day: string): string =>
  `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;

const roundOrNull = (value: number | null): number | null =>
  value === null ? null : Math.round(value);

const orDash = (value: number | null): string =>
  value === null ? '-' : String(value);

const signed = (value: number): string =>
  value >= 0 ? `+${value}` : String(value);
