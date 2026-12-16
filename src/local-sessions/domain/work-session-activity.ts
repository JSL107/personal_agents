import { redactPii } from '../../common/util/pii-redaction.util';
import { WorkSessionDigest } from './work-session-digest';

interface ActivityInterval {
  readonly startMs: number;
  readonly endMs: number;
}

interface ActivitySession {
  readonly repo: string;
  readonly timesMs: number[];
}

interface RepositoryActivity {
  readonly repo: string;
  readonly seconds: number;
  readonly firstAtMs: number;
  readonly lastAtMs: number;
}

export interface WorkSessionActivityEstimate {
  readonly repositories: RepositoryActivity[];
  readonly unmeasuredSessionCount: number;
  readonly measuredSessionCount: number;
}

const MAX_OBSERVED_GAP_MS = 5 * 60 * 1000;
const KST_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Seoul',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

// 사람의 근무시간이 아니라, 로그에 남은 요청·응답 이벤트 사이의 짧은 간격만 센다.
export const estimateWorkSessionActivity = (
  sessions: WorkSessionDigest[],
): WorkSessionActivityEstimate => {
  const unique = new Map<string, ActivitySession>();
  const unmeasured = new Set<string>();
  for (const session of sessions) {
    const key = `${session.source}:${session.sessionId}`;
    if (
      session.activityEventTimesMs === undefined ||
      session.repo === '(unknown)'
    ) {
      unmeasured.add(key);
      unique.delete(key);
      continue;
    }
    if (unmeasured.has(key)) {
      continue;
    }
    const found = unique.get(key);
    if (found && found.repo !== session.repo) {
      unmeasured.add(key);
      unique.delete(key);
      continue;
    }
    if (found) {
      found.timesMs.push(...session.activityEventTimesMs);
      continue;
    }
    unique.set(key, {
      repo: session.repo,
      timesMs: [...session.activityEventTimesMs],
    });
  }

  const byRepository = new Map<
    string,
    { intervals: ActivityInterval[]; timesMs: number[] }
  >();
  for (const [key, session] of unique) {
    const timesMs = [...new Set(session.timesMs)]
      .filter(Number.isFinite)
      .sort((left, right) => left - right);
    const intervals = timesMs
      .slice(1)
      .map((endMs, index) => ({ startMs: timesMs[index], endMs }))
      .filter((interval) => {
        const gapMs = interval.endMs - interval.startMs;
        if (gapMs <= 0) {
          return false;
        }
        return gapMs <= MAX_OBSERVED_GAP_MS;
      });
    if (intervals.length === 0) {
      unique.delete(key);
      unmeasured.add(key);
      continue;
    }
    const found = byRepository.get(session.repo) ?? {
      intervals: [],
      timesMs: [],
    };
    found.timesMs.push(...timesMs);
    found.intervals.push(...intervals);
    byRepository.set(session.repo, found);
  }

  const repositories: RepositoryActivity[] = [];
  for (const [repo, activity] of byRepository) {
    const timesMs = activity.timesMs.sort((left, right) => left - right);
    if (timesMs.length === 0) {
      continue;
    }
    const intervals = activity.intervals.sort(
      (left, right) => left.startMs - right.startMs,
    );
    const merged = intervals.reduce(
      (total, interval) => {
        const uncoveredStartMs = Math.max(interval.startMs, total.endMs);
        const uncoveredMs = Math.max(0, interval.endMs - uncoveredStartMs);
        const durationMs = total.durationMs + uncoveredMs;
        const endMs = Math.max(total.endMs, interval.endMs);
        return {
          durationMs,
          endMs,
        };
      },
      { durationMs: 0, endMs: Number.NEGATIVE_INFINITY },
    );
    repositories.push({
      repo,
      seconds: Math.ceil(merged.durationMs / 1000),
      firstAtMs: timesMs[0],
      lastAtMs: timesMs[timesMs.length - 1],
    });
  }
  repositories.sort((left, right) => right.seconds - left.seconds);
  return {
    repositories,
    unmeasuredSessionCount: unmeasured.size,
    measuredSessionCount: unique.size,
  };
};

export const formatWorkSessionActivityEstimate = (
  sessions: WorkSessionDigest[],
): string | null => {
  if (sessions.length === 0) {
    return null;
  }
  const estimate = estimateWorkSessionActivity(sessions);
  const lines = estimate.repositories.map((activity) => {
    const duration = formatDuration(activity.seconds);
    const first = KST_TIME.format(new Date(activity.firstAtMs));
    const last = KST_TIME.format(new Date(activity.lastAtMs));
    return `- ${redactPii(activity.repo)}: 관측 이벤트 ${first}~${last} KST, 짧은 간격 합계 ${duration}`;
  });
  const coverage = `측정 가능 ${estimate.measuredSessionCount}개 세션, 미측정 ${estimate.unmeasuredSessionCount}개 세션`;
  const text = [
    '작업 폴더별 세션 로그 활동 시간 추정 (실제 사람 근무시간 아님):',
    ...lines,
    coverage,
    'Claude 사람 요청·assistant 중간/최종 기록, Codex 사람 요청·task_complete 기록의 연속 간격 중 5분 이하만 합산했다. 5분 초과 간격은 합산하지 않으며, 유효한 간격이 없는 세션은 미측정이다. 같은 작업 폴더의 동시 세션은 겹친 시간을 한 번만 센다. 같은 프로젝트라도 worktree 폴더가 다르면 나뉘며, 다른 폴더끼리는 같은 시간이 중복될 수 있다. 로그 미기록·대용량 파일의 잘린 이벤트·최대 90개 파일 조회 제한 때문에 총시간으로 해석하지 않는다.',
  ].join('\n');
  return text;
};

const formatDuration = (seconds: number): string => {
  if (seconds === 0) {
    return '합산할 짧은 간격 없음';
  }
  if (seconds < 60) {
    return '1분 미만';
  }
  const minutes = Math.floor(seconds / 60);
  return `${minutes}분`;
};
