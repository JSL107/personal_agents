import { formatKstDateTime } from '../../common/util/kst-date.util';

export const US_MONITOR_TASK_ID = 'stock-monitor-us';

// 미국장 감시는 장 마감 직후(뉴욕 16:30) 돌아 조금 늦어도 같은 종가를 본다. 다만 토스는 뉴욕 20시부터
// 다음 거래일의 봉을 내려준다(2026-12-30 21:21 실측: 거래량 5,248주짜리 12-31 봉). 그 뒤에 돌면 그 봉을
// 하루치로 저장하고 정작 놓친 날은 건너뛰므로, 30분 여유를 두고 예정 시각 뒤 3시간까지만 돌린다.
const US_MONITOR_WINDOW_MS = 3 * 60 * 60 * 1000;

interface UsMonitorWindowInput {
  scheduledAt: number;
  now: number;
}

export const isUsMonitorTooLate = ({
  scheduledAt,
  now,
}: UsMonitorWindowInput): boolean => now - scheduledAt > US_MONITOR_WINDOW_MS;

export const formatMissedUsMonitor = (scheduledAt: number): string =>
  `${formatKstDateTime(new Date(scheduledAt))} 회차를 놓쳤습니다. 늦게 돌리면 다음 거래일 시세가 섞여 건너뜁니다.`;
