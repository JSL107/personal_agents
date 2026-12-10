import { Inject, Injectable } from '@nestjs/common';

import { utcMidnightOf } from '../../../common/util/kst-date.util';
import { escapeSlackMrkdwn } from '../../../common/util/slack-mrkdwn-escape.util';
import { isKrxTradingDay } from '../../../holiday/domain/business-calendar';
import {
  HOLIDAY_CALENDAR_PORT,
  HolidayCalendarPort,
} from '../../../holiday/domain/port/holiday-calendar.port';
import {
  FillPendingOrdersResult,
  FillPendingOrdersUsecase,
  PaperOrderFillDetail,
} from '../../../paper-trading/application/fill-pending-orders.usecase';
import { TradeSide } from '../../../paper-trading/domain/paper-account.type';
import { getKstClock } from '../../../paper-trading/domain/trade-calendar';
import {
  AutopilotTask,
  AutopilotTaskContext,
  AutopilotTaskResult,
} from '../../domain/autopilot-task.port';
import { PAPER_ACCOUNT_LABEL } from '../evening-digest.formatter';
import {
  formatMoney,
  formatQuantity,
  formatTradeDay,
  formatWon,
} from '../paper-number.formatter';

const formatResult = (result: FillPendingOrdersResult): AutopilotTaskResult => {
  if (result.window === 'BEFORE_OPEN') {
    return {
      skip: true,
      summaryText: '모의투자 체결 시간 창 이전: 주문 미처리',
    };
  }
  const filled = result.details.filter((detail) => detail.outcome === 'FILLED');
  const unfilled = result.details.filter(
    (detail) => detail.outcome !== 'FILLED',
  );
  // 헤더가 매수·매도 순으로 요약하므로 목록도 같은 순서로 묶어 읽는 눈이 되돌아가지 않게 한다.
  const buyFirst = [
    ...filled.filter((detail) => detail.side === 'BUY'),
    ...filled.filter((detail) => detail.side === 'SELL'),
  ];
  const lines = [
    `*모의투자 체결*: ${formatHeadline(result, filled)}`,
    ...buyFirst.map(formatFilledLine),
    ...unfilled.map(formatUnfilledLine),
  ];
  if (result.bulkExpired > 0) {
    lines.push(
      ` • 장 마감까지 체결가를 못 받아 만료 ${result.bulkExpired}건: 주문은 사라지고 다음 추천을 기다립니다`,
    );
  }
  // 이미 처리된 주문(겹친 실행·수동 fill)은 어느 집계에도 안 잡혀 상세에서 조용히 빠진다.
  // 체결이 섞인 회차에서도 빠지므로 줄 수가 아니라 시도 건수와 상세 수의 차로 판별한다.
  const unaccounted = result.attempted - result.details.length;
  if (unaccounted > 0) {
    lines.push(
      ` • 대기 주문 ${unaccounted}건은 이미 다른 회차에서 처리돼 이번 회차엔 바뀐 것이 없습니다`,
    );
  }
  return { skip: false, summaryText: lines.join('\n') };
};

// 헤더는 "언제 얼마어치 사고팔았나" 를 먼저 알린다. 체결가는 그날 **시가**라 카드가 도착한
// 장중 시각과 30분 이상 벌어진다 — 날짜와 "시가" 를 안 적으면 발송 시각이 체결 시점으로
// 읽힌다. 체결이 없으면 적을 가격 자체가 없으므로 그 이유를 대신 적는다.
const formatHeadline = (
  result: FillPendingOrdersResult,
  filled: PaperOrderFillDetail[],
): string => {
  if (filled.length === 0) {
    if (result.attempted === 0) {
      return '대기 중인 주문이 없어 체결 0건';
    }
    return `체결 0건, 대기 주문 ${result.attempted}건은 아래 사유로 처리 못 함`;
  }
  const buy = filled.filter((detail) => detail.side === 'BUY');
  const sell = filled.filter((detail) => detail.side === 'SELL');
  const tradeDay = formatTradeDay(getKstClock(result.asOf).tradeDate);
  return `${tradeDay} 시가 · ${[buy, sell]
    .filter((group) => group.length > 0)
    .map(
      (group) =>
        `${sideLabel(group[0].side)} ${group.length}건 ${formatMoney(totalAmount(group))}`,
    )
    .join(' · ')}`;
};

const formatFilledLine = (detail: PaperOrderFillDetail): string =>
  ` • ${describeOrder(detail)} ${formatQuantity(detail.quantity)}주 ` +
  `@${formatWon(detail.price ?? '0')} = ${formatMoney(amountOf(detail))}`;

const formatUnfilledLine = (detail: PaperOrderFillDetail): string =>
  ` • 미체결 ${describeOrder(detail)} ${formatQuantity(detail.quantity)}주: ` +
  unfilledReason(detail);

const unfilledReason = (detail: PaperOrderFillDetail): string => {
  if (detail.outcome === 'EXPIRED') {
    return `${detail.reason ?? '사유 미상'}(주문 취소됨)`;
  }
  if (detail.outcome === 'LOOKUP_FAILURE') {
    return '시세를 못 받음(다음 회차 재시도)';
  }
  return '당일 거래 기록이 아직 없음(다음 회차 재시도)';
};

const describeOrder = (detail: PaperOrderFillDetail): string =>
  `[${accountLabel(detail.accountName)}] ${sideLabel(detail.side)} ` +
  `*${escapeSlackMrkdwn(detail.tickerName)}*(${detail.tickerCode})`;

const accountLabel = (accountName: string): string =>
  PAPER_ACCOUNT_LABEL[accountName] ?? escapeSlackMrkdwn(accountName);

const sideLabel = (side: TradeSide): string =>
  side === 'BUY' ? '매수' : '매도';

const amountOf = (detail: PaperOrderFillDetail): number =>
  Number(detail.quantity) * Number(detail.price ?? 0);

const totalAmount = (details: PaperOrderFillDetail[]): number =>
  details.reduce((sum, detail) => sum + amountOf(detail), 0);

@Injectable()
export class PaperOrderFillAutopilotTask implements AutopilotTask {
  readonly id = 'paper-order-fill';

  constructor(
    private readonly fillPendingOrders: FillPendingOrdersUsecase,
    @Inject(HOLIDAY_CALENDAR_PORT)
    private readonly holidayCalendar: HolidayCalendarPort,
  ) {}

  async run(context: AutopilotTaskContext): Promise<AutopilotTaskResult> {
    // 달력상 휴장일이면 아무것도 하지 않는다 — 시세가 없어 대기 주문은 다음 개장일에 그대로
    // 체결되고(2026-09-24·25 추석 실측: 주문 127~129 가 09-28 에 체결), 돌리면 "체결 0건·처리
    // 못 함" 카드만 채널에 남는다. paper-intraday-stop 과 같은 판정이다.
    const calendar = await this.holidayCalendar.load();
    if (!isKrxTradingDay(utcMidnightOf(context.firedAtKst), calendar)) {
      return { skip: true };
    }
    const result = await this.fillPendingOrders.execute();
    return formatResult(result);
  }
}
