import { Inject, Injectable } from '@nestjs/common';

import {
  GeneratePaperRecommendationResult,
  GeneratePaperRecommendationUsecase,
  PaperRecommendationFailure,
  PaperRecommendationOrderDetail,
  PaperRecommendationSuccess,
} from '../../../agent/paper-recommend/application/generate-paper-recommendation.usecase';
import {
  PaperRecommendationSkipReason,
  PaperRecommendationStrategy,
} from '../../../agent/paper-recommend/domain/paper-recommendation.type';
import { TriggerType } from '../../../agent-run/domain/agent-run.type';
import { utcMidnightOf } from '../../../common/util/kst-date.util';
import { escapeSlackMrkdwn } from '../../../common/util/slack-mrkdwn-escape.util';
import { isKrxTradingDay } from '../../../holiday/domain/business-calendar';
import {
  HOLIDAY_CALENDAR_PORT,
  HolidayCalendarPort,
} from '../../../holiday/domain/port/holiday-calendar.port';
import {
  AutopilotTask,
  AutopilotTaskContext,
  AutopilotTaskResult,
} from '../../domain/autopilot-task.port';
import {
  AUTOPILOT_TASK_TRACE_PORT,
  AutopilotTaskTracePort,
} from '../../domain/port/autopilot-task-trace.port';
import { PAPER_ACCOUNT_LABEL } from '../evening-digest.formatter';
import { formatMoney, formatTradeDay } from '../paper-number.formatter';

const STRATEGIES: PaperRecommendationStrategy[] = ['LONG_TERM', 'SWING'];
const STRATEGY_LABELS: Record<PaperRecommendationStrategy, string> =
  PAPER_ACCOUNT_LABEL;
const SKIP_REASON_LABELS: Record<PaperRecommendationSkipReason, string> = {
  ALREADY_HELD: '보유 중·중복',
  NOT_IN_CANDIDATES: '후보 이탈',
  ZERO_WEIGHT: '비중 0',
  INSUFFICIENT_CASH: '현금 부족',
  BUY_LIMIT_REACHED: '매수 상한 초과',
  NOT_HELD: '보유 없음',
  PENDING_ORDER_EXISTS: '주문 대기 중',
  MARKET_REGIME_GATE: '시장 국면 보류',
};

const formatResult = (
  result: GeneratePaperRecommendationResult,
): AutopilotTaskResult => {
  const completedByStrategy = new Map(
    result.completed.map((completed) => [completed.strategy, completed]),
  );
  const failedByStrategy = new Map(
    result.failed.map((failure) => [failure.strategy, failure]),
  );
  const presentStrategies = STRATEGIES.filter(
    (strategy) =>
      completedByStrategy.has(strategy) || failedByStrategy.has(strategy),
  );
  const headline = presentStrategies
    .map((strategy) => {
      const completed = completedByStrategy.get(strategy);
      return completed
        ? `${STRATEGY_LABELS[strategy]} ${completed.ordersCreated}건`
        : `${STRATEGY_LABELS[strategy]} 실패`;
    })
    .join(' · ');
  const summarySections = presentStrategies.map((strategy) => {
    const completed = completedByStrategy.get(strategy);
    if (completed) {
      return formatCompletedSummary(completed);
    }
    return formatFailureSummary(failedByStrategy.get(strategy)!);
  });
  // 스레드에는 요약에 없는 것만 남긴다 — 제외 종목 목록과 실패 전문. 둘 다 없으면 스레드를
  // 만들지 않는다. 예전에는 계좌·주문 줄을 상세에 한 번 더 적고 판단 근거는 상세에만 두어,
  // 추천 메시지만 보면 근거가 없고 스레드는 부모를 반복했다(2026-10-07 점검).
  const detailSections = presentStrategies.flatMap((strategy) => {
    const completed = completedByStrategy.get(strategy);
    if (completed) {
      const detail = formatCompletedDetail(completed);
      return detail === null ? [] : [detail];
    }
    return [formatFailureDetail(failedByStrategy.get(strategy)!)];
  });

  // 추천은 저녁에 나가고 주문은 **다음 거래일 시가**에 체결된다. 그 시차를 카드가 안 적으면
  // 추천이 도착한 시각을 매수 시각으로 읽게 되고, 다음날 아침 체결 카드와 이어지지 않는다.
  // 날짜는 주문에 박힌 목표 거래일을 그대로 쓴다 — 카드에서 다시 계산하면 자정을 넘긴
  // 재실행에서 원장의 주문과 다른 날짜를 적게 된다. 전략이 여럿이어도 한 회차는 같은
  // `decidedAt` 에서 목표일을 계산하므로(`generate-paper-recommendation.usecase.ts:140`)
  // 전략 간 날짜가 갈리지 않는다.
  //
  // "체결" 이 아니라 "체결 예정" 인 이유: 목표일은 공휴일 달력(`holiday-sync`)으로 정한
  // 값이라, 달력에 없는 임시 휴장이 생기면 그날 봉이 없어 주문이 PENDING 으로 남고 다음
  // 개장일에 체결된다. 확정처럼 적으면 그런 날 카드가 거짓이 된다.
  const targetTradeDate =
    result.completed.find((completed) => completed.targetTradeDate !== null)
      ?.targetTradeDate ?? null;
  const timing = targetTradeDate
    ? ` · ${formatTradeDay(targetTradeDate)} 시가 체결 예정`
    : '';
  return {
    skip: false,
    summaryText: [
      `*모의투자 추천*: ${headline}${timing}`,
      ...summarySections,
    ].join('\n'),
    ...(detailSections.length > 0
      ? { detailText: detailSections.join('\n\n') }
      : {}),
  };
};

const formatCompletedSummary = (
  completed: PaperRecommendationSuccess,
): string => {
  const buyCount = completed.orders.filter(
    (order) => order.side === 'BUY',
  ).length;
  const sellCount = completed.orders.length - buyCount;
  const accountText = formatAccount(completed);
  const header = completed.orders.length
    ? `*${STRATEGY_LABELS[completed.strategy]}* 매수 ${buyCount} · ` +
      `매도 ${sellCount} | ${accountText}`
    : `*${STRATEGY_LABELS[completed.strategy]}* 주문 없음 | ${accountText}`;
  const lines = [header];
  for (const order of completed.orders) {
    lines.push(
      formatOrderLine(order),
      `   판단: ${escapeSlackMrkdwn(order.reason)}`,
    );
  }
  if (completed.skipped.length > 0) {
    lines.push(formatSkipSummary(completed));
  }
  // 시세 부재는 제외 사유와 별개의 원인이다 — 제외 항목이 있어도 함께 알린다.
  if (completed.orders.length === 0) {
    lines.push(emptyReasonLine(completed));
  }
  return lines.join('\n');
};

// 제외 종목은 요약에 사유별 건수만 있으므로 종목별 목록만 상세로 보낸다.
const formatCompletedDetail = (
  completed: PaperRecommendationSuccess,
): string | null => {
  if (completed.skipped.length === 0) {
    return null;
  }
  return [
    `*${STRATEGY_LABELS[completed.strategy]} 제외 상세*`,
    ...completed.skipped.map(
      (skip) =>
        ` • 제외 ${sideLabel(skip.side)} ${escapeSlackMrkdwn(skip.name)}(${skip.code}): ` +
        SKIP_REASON_LABELS[skip.reason],
    ),
  ].join('\n');
};

// 새 실행은 저장된 판정을 표시하고, 이전 실행은 기존 필드에서 추론한다.
const emptyReasonLine = (completed: PaperRecommendationSuccess): string => {
  if (completed.emptyReason) {
    switch (completed.emptyReason.code) {
      case 'NO_MARKET_DATA':
        return ' • 시세 데이터 없음: 주문 생성 안 됨';
      case 'NO_CANDIDATES':
        return ' • 조건을 통과한 후보 종목 없음';
      case 'ALL_FILTERED':
        return ' • 추천이 모두 제외돼 주문 없음';
      case 'MODEL_HELD':
        return completed.emptyReason.detail
          ? ` • 보유 유지 판단: ${escapeSlackMrkdwn(completed.emptyReason.detail)}`
          : ' • 보유 유지 판단 (사유 미기재)';
    }
  }
  if (completed.dataAsOf === null) {
    return ' • 시세 데이터 없음: 주문 생성 안 됨';
  }
  if (completed.skipped.length > 0) {
    return ' • 추천이 모두 제외돼 주문 없음';
  }
  return ' • 매수·매도 추천 없음';
};

const formatAccount = (completed: PaperRecommendationSuccess): string =>
  `현금 ${formatMoney(completed.account.cashBalance)} · ` +
  `보유 ${completed.account.positionCount}종목 · ` +
  `평가 ${formatMoney(completed.account.totalValue)}` +
  formatReturnRate(completed.account.returnRate);

// 평가 스냅샷이 없으면(첫 회차) 수익률 자리를 비운다.
const formatReturnRate = (returnRate: number | null): string => {
  if (typeof returnRate !== 'number' || !Number.isFinite(returnRate)) {
    return '';
  }
  const sign = returnRate >= 0 ? '+' : '';
  return `(${sign}${returnRate.toFixed(2)}%)`;
};

const formatFailureSummary = (failure: PaperRecommendationFailure): string =>
  `*${STRATEGY_LABELS[failure.strategy]}* 실패: ` +
  escapeSlackMrkdwn(firstLineOf(failure.message));

const formatFailureDetail = (failure: PaperRecommendationFailure): string =>
  `*${STRATEGY_LABELS[failure.strategy]} 실패 상세*\n` +
  escapeSlackMrkdwn(failure.message);

const formatOrderLine = (order: PaperRecommendationOrderDetail): string =>
  ` • ${sideLabel(order.side)} ${escapeSlackMrkdwn(order.name)}(${order.code}) ` +
  `${order.quantity}주 ${formatEstimatedAmount(order.estimatedAmount)}`;

// 종가를 못 구한 매도를 0 원으로 보이게 두면 실제 가치가 있는 주문이 없는 것처럼 읽힌다.
const formatEstimatedAmount = (estimatedAmount: number | null): string => {
  if (estimatedAmount === null) {
    return '(금액 미상)';
  }
  return `≈ ${formatMoney(estimatedAmount)}`;
};

const formatSkipSummary = (completed: PaperRecommendationSuccess): string => {
  const counts = new Map<PaperRecommendationSkipReason, number>();
  for (const skip of completed.skipped) {
    counts.set(skip.reason, (counts.get(skip.reason) ?? 0) + 1);
  }
  const reasonText = [...counts.entries()]
    .map(([reason, count]) => `${SKIP_REASON_LABELS[reason]} ${count}`)
    .join(', ');
  return ` • 제외 ${completed.skipped.length}건: ${reasonText}`;
};

const sideLabel = (side: 'BUY' | 'SELL'): string =>
  side === 'BUY' ? '매수' : '매도';

const firstLineOf = (message: string): string => message.split(/\r?\n/, 1)[0];

@Injectable()
export class PaperRecommendAutopilotTask implements AutopilotTask {
  readonly id = 'paper-recommend';

  constructor(
    private readonly generateRecommendation: GeneratePaperRecommendationUsecase,
    @Inject(HOLIDAY_CALENDAR_PORT)
    private readonly holidayCalendar: HolidayCalendarPort,
    @Inject(AUTOPILOT_TASK_TRACE_PORT)
    private readonly trace: AutopilotTaskTracePort,
  ) {}

  async run(context: AutopilotTaskContext): Promise<AutopilotTaskResult> {
    // 휴장일에는 새 시세가 없다. 그대로 돌면 직전 거래일 저녁 회차와 같은 데이터로 한 번 더
    // 판단해 주문을 또 만든다(2026-09-24 추석 회차 — dataAsOf=09-23 으로 주문 2건).
    // 수동 재실행(`/retry-run`)은 사람이 고른 것이라 막지 않는다.
    // 건너뛴 사실은 발화 흔적(`autopilot_task_trace`)에 남긴다 — 그냥 skip 하면 agent_run 도
    // 로그도 없어, 가드가 막은 날과 서버가 꺼진 날이 구분되지 않는다(10-05·10-09).
    // `emptyReason` 은 쓰지 않는다. 실행 전 조건의 skip 이라 계약에 어긋나고, orchestrator 가
    // 그것을 복구 신호로 읽어 직전 실패로 열린 장애를 휴장일에 닫아 버린다.
    const calendar = await this.holidayCalendar.load();
    if (!isKrxTradingDay(utcMidnightOf(context.firedAtKst), calendar)) {
      await this.trace.record({
        taskId: this.id,
        firedAtKst: context.firedAtKst,
        gateEnabled: true,
        candidateCount: null,
        llmCalled: false,
        detail: '휴장일: 추천 판단 건너뜀',
      });
      return {
        skip: true,
        summaryText: `휴장일(${context.firedAtKst}): 모의투자 추천 판단 건너뜀`,
      };
    }
    const result = await this.generateRecommendation.execute({
      decidedAt: new Date(`${context.firedAtKst}T19:30:00+09:00`),
      triggerType: TriggerType.AUTOPILOT_PAPER_RECOMMEND_CRON,
      requireFreshMarketData: true,
    });
    return formatResult(result);
  }
}
