import { ScheduleSource } from '../../schedule/domain/schedule.type';

export interface ScheduleCollectionWatch {
  source: ScheduleSource;
  taskId: string;
  label: string;
}

interface ScheduleCollectionStaleInput {
  lastSucceededAt: Date | null;
  lastFireBeforeToday: Date | null;
}

// 업무 수집은 실패해도 경고 로그만 남기고 정상 회차로 끝난다(일시 장애는 다음 회차가 메운다).
// 토큰 만료처럼 계속되는 장애는 마지막 성공 시각으로만 알 수 있어 아침 브리핑이 본다.
// GitHub PR 은 이슈와 같은 회차에서 함께 갱신되므로 이슈 하나만 본다.
export const SCHEDULE_COLLECTION_WATCHES: readonly ScheduleCollectionWatch[] = [
  {
    source: ScheduleSource.NOTION_TASK,
    taskId: 'schedule-collect-notion',
    label: 'Notion 업무 수집',
  },
  {
    source: ScheduleSource.SLACK_MENTION,
    taskId: 'schedule-collect-slack',
    label: 'Slack 업무 수집',
  },
  {
    source: ScheduleSource.GITHUB_ISSUE,
    taskId: 'schedule-collect-github',
    label: 'GitHub 업무 수집',
  },
];

// 30분 주기로 6회 연속 실패한 폭. 한두 번의 일시 장애로는 울리지 않는다.
const STALE_BEFORE_LAST_FIRE_MS = 3 * 60 * 60 * 1000;

// 지금이 아니라 직전 회차와 비교한다 — 수집은 평일 낮에만 돌아서 지금과 비교하면 매일 아침과
// 월요일이 늘 낡아 보인다. 성공한 적이 없으면 설정하지 않은 출처일 수 있어 알리지 않는다.
export const isScheduleCollectionStale = ({
  lastSucceededAt,
  lastFireBeforeToday,
}: ScheduleCollectionStaleInput): boolean => {
  if (lastSucceededAt === null || lastFireBeforeToday === null) {
    return false;
  }
  const gapMs = lastFireBeforeToday.getTime() - lastSucceededAt.getTime();
  return gapMs > STALE_BEFORE_LAST_FIRE_MS;
};
