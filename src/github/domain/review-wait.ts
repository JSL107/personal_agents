import { countKstDaysBetween } from '../../common/util/kst-date.util';
import { PullRequestRef } from './port/github-client.port';

export interface ReviewWait {
  ref: PullRequestRef;
  waits: { reviewer: string; requestedAt: string }[];
  complete: boolean;
}

export interface ReviewWaitInput {
  ref: PullRequestRef;
  pendingReviewers: string[];
}

interface DescribeReviewWaitInput {
  wait: ReviewWait;
  now: Date;
}

export interface ReviewWaitDescription {
  label: string;
  days: number | null;
}

export const describeReviewWait = ({
  wait,
  now,
}: DescribeReviewWaitInput): ReviewWaitDescription => {
  if (!wait.complete || wait.waits.length === 0) {
    return { label: '리뷰 대기', days: null };
  }

  const earliestRequest = Math.min(
    ...wait.waits.map((entry) => new Date(entry.requestedAt).getTime()),
  );
  if (!Number.isFinite(earliestRequest)) {
    return { label: '리뷰 대기', days: null };
  }

  const days = countKstDaysBetween(new Date(earliestRequest), now) + 1;
  if (days < 2) {
    return { label: '리뷰 대기', days: null };
  }

  return { label: `리뷰 요청 후 ${days}일째 답 없음`, days };
};

interface DescribeQuietPullRequestInput {
  lastAuthorActivityAts: (string | undefined)[];
  minDays: number;
  now: Date;
}

// 여러 PR 이 묶인 항목은 가장 최근 활동 기준이다. 하나라도 시각을 모르면 짚지 않는다.
export const describeQuietPullRequest = ({
  lastAuthorActivityAts,
  minDays,
  now,
}: DescribeQuietPullRequestInput): ReviewWaitDescription | null => {
  const latest = Math.max(...lastAuthorActivityAts.map(toTimeOrNaN));
  if (!Number.isFinite(latest)) {
    return null;
  }
  const days = countKstDaysBetween(new Date(latest), now);
  if (days < minDays) {
    return null;
  }
  return { label: `${days}일째 움직임 없음`, days };
};

// 시각을 모르는 PR 은 NaN 으로 넣는다. Math.max 는 NaN 이 하나라도 있으면 NaN 이라 호출부에서 걸러진다(깨진 날짜도 같다).
const toTimeOrNaN = (activityAt: string | undefined): number => {
  if (!activityAt) {
    return Number.NaN;
  }
  return new Date(activityAt).getTime();
};
