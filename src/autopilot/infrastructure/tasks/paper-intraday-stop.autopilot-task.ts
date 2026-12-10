import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import { TriggerType } from '../../../agent-run/domain/agent-run.type';
import { utcMidnightOf } from '../../../common/util/kst-date.util';
import { escapeSlackMrkdwn } from '../../../common/util/slack-mrkdwn-escape.util';
import { isKrxTradingDay } from '../../../holiday/domain/business-calendar';
import {
  HOLIDAY_CALENDAR_PORT,
  HolidayCalendarPort,
} from '../../../holiday/domain/port/holiday-calendar.port';
import { AgentType } from '../../../model-router/domain/model-router.type';
import {
  ApplyIntradayStopResult,
  ApplyIntradayStopUsecase,
  IntradayStopFill,
} from '../../../paper-trading/application/apply-intraday-stop.usecase';
import { getKstClock } from '../../../paper-trading/domain/trade-calendar';
import {
  AutopilotTask,
  AutopilotTaskContext,
  AutopilotTaskResult,
} from '../../domain/autopilot-task.port';
import { PAPER_ACCOUNT_LABEL } from '../evening-digest.formatter';
import {
  formatKstTime,
  formatQuantity,
  formatTradeDay,
  formatWon,
} from '../paper-number.formatter';

interface PaperIntradayStopAudit {
  inspectedCount: number;
  priceErrorCount: number;
  priceErrors: string[];
  notTradedCount: number;
  corporateActionCount: number;
  corporateActions: string[];
  decidedCount: number;
  filledCount: number;
  fillFailureCount: number;
  skippedByPendingSell: number;
  skippedByNoPosition: number;
  accountFailureCount: number;
  accountFailures: ApplyIntradayStopResult['accountFailures'];
}

const buildAudit = (
  result: ApplyIntradayStopResult,
): PaperIntradayStopAudit => ({
  inspectedCount: result.inspectedCount,
  priceErrorCount: result.priceErrorCount,
  // 카드는 앞 몇 건만 보이지만 원장에는 같은 줄이 그대로 남아야 뒤늦게도 되짚을 수 있다.
  priceErrors: result.priceErrors,
  notTradedCount: result.notTradedCount,
  corporateActionCount: result.corporateActionCount,
  corporateActions: result.corporateActions,
  decidedCount: result.decidedCount,
  filledCount: result.filledCount,
  fillFailureCount: result.fillFailureCount,
  skippedByPendingSell: result.skippedByPendingSell,
  skippedByNoPosition: result.skippedByNoPosition,
  accountFailureCount: result.accountFailureCount,
  // 건수만 남기면 Slack 이 "원장을 보라" 고 안내해도 원장에 숫자밖에 없다.
  accountFailures: result.accountFailures,
});

const RETURN_RATE_FORMATTER = new Intl.NumberFormat('en-US', {
  signDisplay: 'always',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const formatReturnRate = (returnRatePercent: number): string =>
  `${RETURN_RATE_FORMATTER.format(returnRatePercent)}%`;

const formatFill = (fill: IntradayStopFill): string =>
  ` • [${PAPER_ACCOUNT_LABEL[fill.accountName] ?? escapeSlackMrkdwn(fill.accountName)}] ${fill.tickerCode} ` +
  `${escapeSlackMrkdwn(fill.tickerName)} ${formatQuantity(fill.quantity)}주 ` +
  `@ ${formatWon(fill.price)} (${formatReturnRate(fill.returnRatePercent)})`;

const formatUnfilled = (result: ApplyIntradayStopResult): string | null => {
  const unfilledCount = Math.max(result.decidedCount - result.filledCount, 0);
  if (unfilledCount === 0) {
    return null;
  }
  const unexplainedCount = Math.max(
    unfilledCount - result.skippedByPendingSell - result.skippedByNoPosition,
    0,
  );
  const reasons = [
    `기존 매도 주문 대기 ${result.skippedByPendingSell}건`,
    `보유 수량 없음 ${result.skippedByNoPosition}건`,
  ];
  if (unexplainedCount > 0) {
    reasons.push(`기타 체결 미완료 ${unexplainedCount}건`);
  }
  return ` • 손절 판정 후 미체결 ${unfilledCount}건: ${reasons.join(' · ')}`;
};

const formatResult = (result: ApplyIntradayStopResult): AutopilotTaskResult => {
  if (result.window === 'BEFORE_OPEN') {
    return {
      skip: true,
      summaryText: '장중 손절 시간 창 이전: 주문 미처리',
    };
  }
  if (result.window === 'AFTER_CLOSE') {
    return {
      skip: true,
      summaryText: '장중 손절 시간 창 종료: 주문 미처리',
    };
  }
  // 장중 5분 주기라 "손절 0건" 을 매번 보내면 하루 70장이다. 알릴 것이 있을 때만 카드를 낸다.
  //
  // 조용히 넘기는 것은 **휴장뿐**이다. 휴장이면 어느 종목도 오늘 봉을 주지 않아 전 종목이
  // `notTraded` 로 잡히는데, 그 회차를 알리면 휴장일마다 같은 카드가 70장 나간다.
  // 반면 시세 조회가 예외로 끊긴 것(`priceError`)은 공급자 장애 신호이고, 그때는 손절
  // 보호가 통째로 멈춘 상태다 — 조용히 넘기면 그 사실이 아무에게도 안 알려진다.
  // 계좌 실패와 체결 실패도 같은 이유로 알린다.
  const holidayLike =
    result.priceErrorCount === 0 &&
    result.inspectedCount === 0 &&
    result.corporateActionCount === 0;
  if (
    result.filledCount === 0 &&
    result.decidedCount === 0 &&
    result.accountFailureCount === 0 &&
    result.fillFailureCount === 0 &&
    result.corporateActionCount === 0 &&
    (holidayLike ||
      (result.priceErrorCount === 0 && result.notTradedCount === 0))
  ) {
    return { skip: true };
  }

  const clock = getKstClock(result.asOf);
  // 손절은 판정 그 순간의 현재가로 청산한다. 같은 종목의 시가 매수 카드와 몇 분 차이로 붙어
  // 나오는 일이 있어(매수 2분 뒤 손절), 시각이 없으면 둘의 선후가 읽히지 않는다.
  // 청산이 0건인 회차는 장애를 알리는 카드라 팔 가격이 없다 — "현재가" 를 붙이지 않는다.
  const asOfText =
    `${formatTradeDay(clock.tradeDate)} ${formatKstTime(clock.minutes)}` +
    (result.filledCount > 0 ? ' 현재가' : '');
  const lines = [
    `*장중 손절*: ${asOfText} · ${result.filledCount}건 청산`,
    ...result.fills.map(formatFill),
  ];
  if (result.priceErrorCount > 0) {
    lines.push(
      ` • 시세 조회 실패 ${result.priceErrorCount}건: 시세 공급자 쪽 문제일 수 있습니다. 그 종목은 이번 회차에 손절 판정을 받지 못했습니다`,
      // 종목과 사유가 없으면 한도 초과·타임아웃·공급 중단이 같은 문장으로 보이고, 그러면
      // 이 카드를 받아도 무엇을 확인해야 하는지 알 수 없다.
      ...result.priceErrors.map(
        (description) =>
          `   - ${escapeSlackMrkdwn(description).replace(/\s*—\s*/g, ': ')}`,
      ),
    );
  }
  if (result.notTradedCount > 0 && result.inspectedCount > 0) {
    lines.push(
      ` • 오늘 거래가 없는 종목 ${result.notTradedCount}건: 거래정지 여부를 확인해 주세요`,
    );
  }
  if (result.corporateActions.length > 0) {
    lines.push(
      ` • 기업행동 의심으로 손절 판정 보류 ${result.corporateActionCount}건: ` +
        `그 종목은 이번 회차에 청산되지 않았습니다. 배당락이면 받을 배당금이, ` +
        `분할이면 늘어난 수량이 장부에 아직 없으니 확인이 필요합니다`,
      ...result.corporateActions.map(
        (description) =>
          `   - ${escapeSlackMrkdwn(description).replace(/\s*—\s*/g, ': ')}`,
      ),
    );
  }
  if (result.fillFailureCount > 0) {
    lines.push(
      ` • 손절 주문을 만들었으나 체결하지 못해 되돌림 ${result.fillFailureCount}건: 다음 회차가 새 현재가로 다시 판정합니다`,
    );
  }
  const unfilledLine = formatUnfilled(result);
  if (unfilledLine) {
    lines.push(unfilledLine);
  }
  if (result.accountFailures.length > 0) {
    lines.push(
      ` • 계좌 ${result.accountFailureCount}개는 처리 중 오류로 건너뛰었습니다: ${result.accountFailures
        .map(
          (failure) =>
            `${PAPER_ACCOUNT_LABEL[failure.accountName] ?? escapeSlackMrkdwn(failure.accountName)}: ${escapeSlackMrkdwn(failure.reason)}`,
        )
        .join(' / ')}`,
    );
  }
  return { skip: false, summaryText: lines.join('\n') };
};

@Injectable()
export class PaperIntradayStopAutopilotTask implements AutopilotTask {
  readonly id = 'paper-intraday-stop';

  constructor(
    private readonly applyIntradayStop: ApplyIntradayStopUsecase,
    private readonly configService: ConfigService,
    private readonly agentRunService: AgentRunService,
    @Inject(HOLIDAY_CALENDAR_PORT)
    private readonly holidayCalendar: HolidayCalendarPort,
  ) {}

  async run(context: AutopilotTaskContext): Promise<AutopilotTaskResult> {
    const enabled = this.configService.get<string>('PAPER_TRADING_ENABLED');
    if (enabled !== 'true') {
      return { skip: true };
    }
    // 달력상 휴장일이면 시세를 조회하기 전에 끝낸다. 5분 주기라 그대로 두면 휴장일 하루에
    // 전 종목 시세 조회가 70회 헛돈다. 아래 `holidayLike` 는 지우지 않는다 — 달력에 없는
    // 임시 휴장·거래정지·공급자 무응답처럼 달력이 모르는 경우의 카드 억제용이다.
    const calendar = await this.holidayCalendar.load();
    if (!isKrxTradingDay(utcMidnightOf(context.firedAtKst), calendar)) {
      return { skip: true };
    }

    const outcome = await this.agentRunService.execute<AutopilotTaskResult>({
      agentType: AgentType.PAPER_TRADE,
      triggerType: TriggerType.AUTOPILOT_PAPER_INTRADAY_STOP_CRON,
      inputSnapshot: {
        taskId: this.id,
        firedAtKst: context.firedAtKst,
      },
      run: async ({ agentRunId }) => {
        const result = await this.applyIntradayStop.execute({
          executedAt: new Date(),
          agentRunId,
        });
        return {
          result: formatResult(result),
          modelUsed: 'deterministic',
          output: buildAudit(result),
        };
      },
    });
    return outcome.result;
  }
}
