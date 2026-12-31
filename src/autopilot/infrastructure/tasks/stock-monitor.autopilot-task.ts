import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';

import { SyncHoldingsUsecase } from '../../../agent/stock/application/sync-holdings.usecase';
import { DEFAULT_HORIZON_DAYS } from '../../../agent/stock/domain/alert-outcome';
import { HoldingChange } from '../../../agent/stock/domain/holding-change';
import { calculatePortfolioExposure } from '../../../agent/stock/domain/portfolio-exposure';
import {
  detectAvgPriceBreach,
  detectDailyChange,
  inspectAvgPriceStatus,
  isAvgPriceBandBreached,
  isMarketClosed,
  measureAlertMargin,
} from '../../../agent/stock/domain/stock-anomaly';
import {
  AlertMargin,
  AvgPriceStatus,
  HoldingSnapshot,
  StockAnomaly,
  StockMarketCountry,
  StoredStockAlert,
  USD_KRW_PAIR,
} from '../../../agent/stock/domain/stock-monitor.type';
import {
  formatAvgPriceRecoveries,
  formatAvgPriceStatuses,
  formatHoldingChanges,
  formatPortfolioExposure,
  formatStockMonitorSummary,
  StockBaseDate,
  StockPriceDisplay,
} from '../../../agent/stock/infrastructure/stock-monitor.formatter';
import {
  StockMonitorPrismaRepository,
  UnscoredAlertTicker,
} from '../../../agent/stock/infrastructure/stock-monitor.prisma.repository';
import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import { TriggerType } from '../../../agent-run/domain/agent-run.type';
import { utcMidnightOf } from '../../../common/util/kst-date.util';
import { DailyBar } from '../../../market-data/domain/market-data.type';
import { MarketDataPort } from '../../../market-data/domain/port/market-data.port';
import { AgentType } from '../../../model-router/domain/model-router.type';
import {
  AutopilotTask,
  AutopilotTaskContext,
  AutopilotTaskResult,
} from '../../domain/autopilot-task.port';
import {
  formatMissedUsMonitor,
  isUsMonitorTooLate,
  US_MONITOR_TASK_ID,
} from '../../domain/us-monitor-window';

// 판정에 필요한 최소 봉 수(당일 + 전일). 여유를 두고 5거래일을 받는다.
const REQUIRED_BARS = 5;
// 전량 매도한 종목의 "팔기 전 마지막 종가" 를 찾는 범위. 보유 중에는 매 거래일 저장되므로
// 연휴를 넉넉히 덮는 2주면 된다.
const SOLD_PRICE_LOOKBACK_MS = 14 * 24 * 60 * 60 * 1000;

// 원장(`agent_run.output`)에 남길 실행 요약. 화면에 보내는 summaryText 와 달리
// **일이 없었던 실행도** 남긴다 — holdingCount=0 이 기록되지 않으면 "감시는 켜져 있는데
// 대상이 한 종목도 없다"는 상태가 시스템 어디에도 나타나지 않는다. 실제로 그 상태로
// 방치되어 있었고, 그 사실이 관측되지 않은 것이 이 타입을 만든 이유다.
// 감시 판정에서 나온 값. 잔고 동기화 결과·시장 국가는 createAudit 이 덧붙인다.
interface StockMonitorOutcome {
  holdingCount: number;
  checkedCount: number;
  anomalyCount: number;
  failureCount: number;
  lastTradeDate: string | null;
  marketClosed: boolean;
  // 평단 대비 임계 밖 종목 수. anomalyCount(발화)와 다르다 — 발화는 최초 진입 때만 1회지만
  // 이 값은 회복할 때까지 계속 1 이상이라, 0 이 아닌 날이 이어지면 손실이 지속된다는 뜻이다.
  avgPriceBreachCount: number;
}

interface StockMonitorAudit extends StockMonitorOutcome {
  marketCountry: StockMarketCountry;
  syncedHoldings: number | null;
  zeroedHoldings: number | null;
  // 감지한 매매 건수. 0 은 "변화가 없었다", null 은 "동기화가 실패해 판정 자체를 못 했다" —
  // 둘 다 화면에는 아무 줄도 남기지 않으므로, 여기서 구분하지 않으면 감지가 죽어도 조용하다.
  // 사건의 상세는 holding_change 표에 있고 여기에는 건수만 둔다.
  holdingChangeCount: number | null;
  syncError: string | null;
}

interface StockMonitorRunResult {
  taskResult: AutopilotTaskResult;
  audit: StockMonitorAudit;
}

interface HoldingsSyncResult {
  synced: number | null;
  zeroed: number | null;
  changes: HoldingChange[];
  error: string | null;
}

export interface StockMonitorAutopilotTaskOptions {
  id: 'stock-monitor' | 'stock-monitor-us';
  targetMarketCountry: StockMarketCountry;
  now?: () => Date;
}

interface CollectedHolding {
  holding: HoldingSnapshot & { tickerId: number };
  today: DailyBar;
  yesterday: DailyBar | null;
  previousStoredDate: Date | null;
}

const restoreStockAnomaly = (
  holding: HoldingSnapshot,
  alert: StoredStockAlert,
): StockAnomaly | null => {
  if (alert.ruleId === 'daily-change') {
    const direction = alert.triggeredValue > 0 ? '급등' : '급락';
    return {
      tickerName: holding.tickerName,
      symbol: holding.symbol,
      kind: 'DAILY_CHANGE',
      ...alert,
      detail: `전일 대비 ${alert.triggeredValue.toFixed(1)}% ${direction}`,
    };
  }
  if (alert.ruleId === 'avg-price-breach') {
    const label = alert.triggeredValue < 0 ? '손실' : '수익';
    return {
      tickerName: holding.tickerName,
      symbol: holding.symbol,
      kind: 'AVG_PRICE_BREACH',
      ...alert,
      detail: `평균 매입가 대비 ${alert.triggeredValue.toFixed(1)}% ${label} 구간 진입`,
    };
  }
  return null;
};

const resolveExpectedTradeDate = (
  firedAtKst: string,
  targetMarketCountry: StockMarketCountry,
  now: Date,
): string => {
  if (targetMarketCountry === 'KR') {
    return firedAtKst;
  }
  const dateParts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const year = dateParts.find((part) => part.type === 'year')?.value;
  const month = dateParts.find((part) => part.type === 'month')?.value;
  const day = dateParts.find((part) => part.type === 'day')?.value;
  return `${year}-${month}-${day}`;
};

// 카드에는 가장 아슬아슬한 종목 하나만 싣는다. 전 종목을 나열하면 보유가 늘수록 줄이 늘어
// "경보 없음" 한 줄을 읽으러 스크롤해야 한다.
const pickNearestMargin = (margins: AlertMargin[]): AlertMargin | null =>
  margins.reduce<AlertMargin | null>(
    (closest, candidate) =>
      closest === null || candidate.marginPoint < closest.marginPoint
        ? candidate
        : closest,
    null,
  );

const normalizePositiveDecimal = (value: string): string | null => {
  try {
    const decimal = new Prisma.Decimal(value);
    if (!decimal.isFinite() || decimal.lte(0)) {
      return null;
    }
    return decimal.toString();
  } catch {
    return null;
  }
};

export class StockMonitorAutopilotTask implements AutopilotTask {
  readonly id: string;
  private readonly logger = new Logger(StockMonitorAutopilotTask.name);
  private readonly targetMarketCountry: StockMarketCountry;
  private readonly now: () => Date;

  constructor(
    options: StockMonitorAutopilotTaskOptions,
    private readonly marketData: MarketDataPort,
    private readonly repository: StockMonitorPrismaRepository,
    private readonly configService: ConfigService,
    private readonly agentRunService: AgentRunService,
    private readonly syncHoldings: SyncHoldingsUsecase,
  ) {
    this.id = options.id;
    this.targetMarketCountry = options.targetMarketCountry;
    this.now = options.now ?? (() => new Date());
  }

  async run(context: AutopilotTaskContext): Promise<AutopilotTaskResult> {
    const enabled = this.configService.get<string>('STOCK_MONITOR_ENABLED');
    // 게이트는 원장 **밖**에 둔다. 꺼둔 것은 의도된 상태이므로 매일 "안 했다"를 남기면
    // 원장이 의미 없는 행으로 채워진다. 켠 뒤부터가 관측 대상이다.
    if (enabled !== 'true') {
      return { skip: true };
    }

    this.assertWithinWindow(context.scheduledAt);

    // 동기화 결과를 execute 밖에서 잡아둔다. 감시가 실패해 예외로 빠져나가도 이미 감지된 매매를
    // 알릴 수 있어야 하기 때문이다(아래 catch).
    let detectedChanges: HoldingChange[] = [];
    try {
      const outcome = await this.agentRunService.execute<StockMonitorRunResult>(
        {
          agentType: AgentType.INVEST,
          triggerType: TriggerType.AUTOPILOT_INVEST_CRON,
          inputSnapshot: {
            taskId: this.id,
            marketCountry: this.targetMarketCountry,
            firedAtKst: context.firedAtKst,
          },
          run: async () => {
            const sync = await this.syncCurrentHoldings();
            detectedChanges = sync.changes;
            const runResult = await this.monitor(context, sync);
            // 판정은 순수 계산이라 LLM 을 거치지 않는다(VACATION 선례).
            return {
              result: runResult,
              modelUsed: 'deterministic',
              output: runResult.audit,
            };
          },
        },
      );
      return outcome.result.taskResult;
    } catch (error) {
      // 감시 판정이 실패했지만 매매는 이미 감지·적재됐다. 여기서 그대로 던지면 그 알림이
      // 영구히 사라진다 — 스냅샷은 이미 새 잔고라서 다음 실행은 "변화 없음"으로 판정하고,
      // orchestrator 가 남기는 실패 한 줄에는 매매 내용이 없다.
      //
      // 원장은 이미 FAILED 로 기록됐다(예외가 execute 안에서 났으므로) — /retry-run 대상에서
      // 빠지지 않는다. 알릴 매매가 없으면 그대로 던져 기존 실패 처리에 맡긴다.
      const changeText = formatHoldingChanges(detectedChanges);
      if (!changeText) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `주식 모니터링 실패: 감지된 매매 ${detectedChanges.length}건은 그대로 알린다: ${message}`,
      );
      return {
        skip: false,
        summaryText: `_⚠️ 주식 모니터링 실패: ${message.slice(0, 200)}. 다음 슬롯에 재시도됩니다._\n\n${changeText}`,
      };
    }
  }

  // 부팅 때 시간을 확인하고 넣은 보충 회차도 큐에서 더 밀릴 수 있고, 정규 회차도 맥이 잠들면 늦게 돈다.
  // 두 경로가 모두 지나는 실행 직전에 막는다. 던져야 실패 사건으로 알려진다.
  private assertWithinWindow(scheduledAt?: number): void {
    if (this.id !== US_MONITOR_TASK_ID || scheduledAt === undefined) {
      return;
    }
    if (isUsMonitorTooLate({ scheduledAt, now: this.now().getTime() })) {
      throw new Error(formatMissedUsMonitor(scheduledAt));
    }
  }

  private async monitor(
    context: AutopilotTaskContext,
    sync: HoldingsSyncResult,
  ): Promise<StockMonitorRunResult> {
    const holdings = await this.repository.findCurrentHoldings({
      marketCountry: this.targetMarketCountry,
    });
    if (holdings.length === 0) {
      // 보유가 0이어도 채점을 기다리는 알림은 남아 있을 수 있다 — 알림이 울린 종목을
      // 포함해 전량 매도한 경우가 바로 그것이고, 이 보강이 겨냥하는 핵심 시나리오다.
      // 여기서 건너뛰면 시세가 그대로 끊겨 영구 미채점이 재현된다.
      const backfillFailures: string[] = [];
      await this.backfillUnscoredAlertPrices(new Set(), backfillFailures);
      // 화면에는 보내지 않되(빈 알림 방지) 원장에는 남긴다.
      return {
        taskResult: this.withSyncWarning(
          this.withHoldingChanges({ skip: true }, sync.changes),
          sync.error,
        ),
        audit: this.createAudit(sync, {
          holdingCount: 0,
          checkedCount: 0,
          anomalyCount: 0,
          failureCount: backfillFailures.length,
          lastTradeDate: null,
          marketClosed: false,
          avgPriceBreachCount: 0,
        }),
      };
    }

    const anomalies: StockAnomaly[] = [];
    const failures: string[] = [];
    const collectedHoldings: CollectedHolding[] = [];
    let lastTradeDate = '';

    for (const holding of holdings) {
      let bars: DailyBar[] = [];
      try {
        bars = await this.marketData.fetchDailyBars(
          holding.symbol,
          REQUIRED_BARS,
        );
      } catch (error) {
        failures.push(`${holding.symbol}: ${(error as Error).message}`);
        continue;
      }

      const today = bars.at(-1);
      const yesterday = bars.at(-2) ?? null;
      if (!today) {
        failures.push(`${holding.symbol}: 봉 없음`);
        continue;
      }

      const tradeDate = today.tradeDate.toISOString().slice(0, 10);
      if (tradeDate > lastTradeDate) {
        lastTradeDate = tradeDate;
      }

      const previousStoredDate =
        await this.repository.findLatestStoredTradeDate(holding.tickerId);
      collectedHoldings.push({
        holding,
        today,
        yesterday,
        previousStoredDate,
      });
    }

    const expectedTradeDate = resolveExpectedTradeDate(
      context.firedAtKst,
      this.targetMarketCountry,
      this.now(),
    );
    const hasCurrentDateCheckpoint = collectedHoldings.some(
      ({ today, previousStoredDate }) =>
        isMarketClosed(today.tradeDate, previousStoredDate) &&
        today.tradeDate.toISOString().slice(0, 10) === expectedTradeDate,
    );
    const marketClosed =
      collectedHoldings.length > 0 &&
      !hasCurrentDateCheckpoint &&
      collectedHoldings.every(({ today, previousStoredDate }) =>
        isMarketClosed(today.tradeDate, previousStoredDate),
      );
    if (marketClosed) {
      // 전 종목이 같은 이유로 새 봉이 없는 날이다. 임계 밖이라는 사실은 휴장이라고 사라지지
      // 않으므로 판정을 건너뛰는 이 경로에서도 상태는 그대로 보여준다.
      const closedDayStatuses = collectedHoldings
        .map(({ holding, today }) => inspectAvgPriceStatus(holding, today))
        .filter((status): status is AvgPriceStatus => status !== null);
      this.logger.log(
        `주식 모니터링: 휴장(추정), 마지막 거래일 ${lastTradeDate}`,
      );
      const rateDate = lastTradeDate ? utcMidnightOf(lastTradeDate) : null;
      const usdKrwRate = rateDate
        ? await this.resolveUsdKrwRate(rateDate)
        : null;
      const summaryText = formatStockMonitorSummary([], {
        checkedCount: collectedHoldings.length,
        lastTradeDate,
        failures,
        marketClosed: true,
        marketCountry: this.targetMarketCountry,
        // 휴장 경로에서도 종목별 기준일은 갈릴 수 있다. 판정은 건너뛰지만 평단 상태 줄은
        // 각 종목의 마지막 봉 가격으로 계산되므로, 그 날짜가 헤더와 다르면 밝혀야 한다.
        olderBaseDates: collectedHoldings
          .map(({ holding, today }) => ({
            symbol: holding.symbol,
            tradeDate: today.tradeDate.toISOString().slice(0, 10),
          }))
          .filter((baseDate) => baseDate.tradeDate !== lastTradeDate),
      });
      const resultWithExposure = await this.withPortfolioExposure(
        this.withAvgPriceStatuses(
          { skip: false, summaryText },
          closedDayStatuses,
          [],
        ),
        usdKrwRate,
        failures,
        sync.error,
      );
      const composedResult = this.withSyncWarning(
        this.withHoldingChanges(resultWithExposure, sync.changes),
        sync.error,
      );
      // 휴장일은 새 봉이 없어 시세로는 이탈 종목 집합이 바뀌지 않는다 — 상태 줄은 원장에만 남긴다.
      // 매매로 빠진 종목만 센다.
      const taskResult = this.suppressQuietRun(composedResult, {
        failures,
        syncError: sync.error,
        breachChangeCount: await this.countSoldBreaches(sync.changes),
      });
      return {
        taskResult,
        audit: this.createAudit(sync, {
          holdingCount: holdings.length,
          checkedCount: collectedHoldings.length,
          anomalyCount: 0,
          failureCount: failures.length,
          lastTradeDate: lastTradeDate || null,
          marketClosed: true,
          avgPriceBreachCount: closedDayStatuses.length,
        }),
      };
    }

    const rateDate = lastTradeDate ? utcMidnightOf(lastTradeDate) : null;
    const usdKrwRate = rateDate ? await this.resolveUsdKrwRate(rateDate) : null;
    const priceDisplays = this.createPriceDisplays(
      collectedHoldings,
      usdKrwRate,
    );

    let checkedCount = 0;
    // 점검에 성공한 종목만 담는다. `collectedHoldings` 전체를 훑으면 오늘 봉을 못 받아
    // "신규 거래일 봉 없음" 으로 실패 처리될 종목(거래정지·종목별 지연)까지 **전날 가격으로**
    // 섞여 들어와, 최신 거래일 아래에 지금 상태인 것처럼 표시되고 건수도 부풀려진다.
    const avgPriceStatuses: AvgPriceStatus[] = [];
    // 점검한 종목의 기준일과 경보선 여유. 둘 다 "판정에 실제로 쓰인 봉" 을 근거로 해야 하므로
    // 실패로 빠진 종목이 섞이지 않는 이 자리에서 함께 모은다.
    const checkedBaseDates: StockBaseDate[] = [];
    const alertMargins: AlertMargin[] = [];
    // 어제 봉으로는 경보선 밖이었는데 오늘 봉으로 안에 들어온 종목. 경보선을 새로 넘는 쪽은
    // detectAvgPriceBreach 가 같은 임계로 경보를 내므로, 이탈 집합의 변화 중 비는 쪽은 이것뿐이다.
    const recoveredNames: string[] = [];
    // 경보 판정(detectAvgPriceBreach)은 **오늘 평단** 하나로 어제·오늘 봉을 잰다. 오늘 매매로 평단이
    // 바뀌었으면 어제 상태는 바뀌기 전 평단으로 재야 한다 — 아니면 평단 변경만으로 생긴 이탈·복귀가
    // 경보에도 복귀 목록에도 안 잡히고, 매매 변동만 붙은 회차로 묻힌다.
    const previousAvgPriceByTicker = new Map(
      sync.changes
        .filter((change) => change.previousAvgPrice !== null)
        .map((change) => [
          change.tickerId,
          new Prisma.Decimal(change.previousAvgPrice as string),
        ]),
    );
    let enteredCount = 0;
    const collectStatus = (
      entry: HoldingSnapshot & { tickerId: number },
      bar: DailyBar,
      previousBar: DailyBar | null,
    ): void => {
      const status = inspectAvgPriceStatus(entry, bar);
      const wasBreached =
        previousBar !== null &&
        isAvgPriceBandBreached(
          previousBar.adjClose,
          previousAvgPriceByTicker.get(entry.tickerId) ?? entry.avgPrice,
        );
      if (status) {
        avgPriceStatuses.push(status);
        if (!wasBreached) {
          enteredCount += 1;
        }
      } else if (wasBreached) {
        recoveredNames.push(entry.tickerName);
      }
      checkedBaseDates.push({
        symbol: entry.symbol,
        tradeDate: bar.tradeDate.toISOString().slice(0, 10),
      });
      const margin = measureAlertMargin(entry, bar, previousBar);
      if (margin) {
        alertMargins.push(margin);
      }
    };
    for (const {
      holding,
      today,
      yesterday,
      previousStoredDate,
    } of collectedHoldings) {
      if (isMarketClosed(today.tradeDate, previousStoredDate)) {
        const tradeDate = today.tradeDate.toISOString().slice(0, 10);
        if (tradeDate === expectedTradeDate) {
          try {
            const storedAlerts = await this.repository.findAlertsByTradeDate(
              holding.tickerId,
              today.tradeDate,
            );
            for (const storedAlert of storedAlerts) {
              const restored = restoreStockAnomaly(holding, storedAlert);
              if (restored) {
                anomalies.push(restored);
              }
            }
            checkedCount += 1;
            collectStatus(holding, today, yesterday);
          } catch (error) {
            failures.push(
              `${holding.symbol}: 알림 복구 실패: ${(error as Error).message}`,
            );
          }
          continue;
        }
        failures.push(`${holding.symbol}: 신규 거래일 봉 없음`);
        continue;
      }

      const holdingAnomalies: StockAnomaly[] = [];
      try {
        for (const detect of [detectDailyChange, detectAvgPriceBreach]) {
          const anomaly = detect(holding, today, yesterday);
          if (!anomaly) {
            continue;
          }
          holdingAnomalies.push(anomaly);
          await this.repository.recordAlert({
            tickerId: holding.tickerId,
            tradeDate: today.tradeDate,
            ruleId: anomaly.ruleId,
            ruleVersion: anomaly.ruleVersion,
            triggeredValue: anomaly.triggeredValue.toFixed(4),
            threshold: anomaly.threshold.toFixed(4),
          });
        }

        // 가격 저장을 종목별 완료 checkpoint로 사용한다. 알림 기록보다 먼저 저장하면
        // 부분 실패 재시도에서 같은 날짜를 휴장으로 오판해 남은 알림을 복구하지 못한다.
        await this.repository.upsertDailyPrice({
          tickerId: holding.tickerId,
          tradeDate: today.tradeDate,
          open: today.open?.toString(),
          high: today.high?.toString(),
          low: today.low?.toString(),
          close: today.close.toString(),
          adjClose: today.adjClose.toString(),
          volume: today.volume,
        });
      } catch (error) {
        failures.push(
          `${holding.symbol}: 저장 실패: ${(error as Error).message}`,
        );
        continue;
      }

      anomalies.push(...holdingAnomalies);
      checkedCount += 1;
      collectStatus(holding, today, yesterday);
    }

    const backfilledCount = await this.backfillUnscoredAlertPrices(
      new Set(holdings.map((holding) => holding.tickerId)),
      failures,
    );

    this.logger.log(
      `주식 모니터링: ${holdings.length}종목, 발화 ${anomalies.length}건, 실패 ${failures.length}건, 채점용 시세 보강 ${backfilledCount}종목`,
    );

    // 한 종목도 점검하지 못했는데 실패만 쌓였다면 그 실행은 실패다. 여기서 정상 반환하면
    // 원장에 SUCCEEDED 로 남아 "감시가 돌았다"로 집계되고 /retry-run 대상에서도 빠진다
    // — 실패를 보이게 하려고 원장에 편입한 것이므로 그 자체가 자기모순이다.
    //
    // 부분 실패(checkedCount > 0)는 던지지 않는다. 한 종목이 막혀도 나머지를 처리하도록
    // 만든 설계를 유지해야 하고, 그 경우 실패 목록은 요약에 담겨 화면으로 나간다.
    //
    // 던진 예외는 AgentRunService 가 FAILED 로 기록하고 콘솔에 FAILED 상태를 발행한 뒤
    // 다시 던지며, orchestrator 가 그것을 잡아 그룹을 계속 돌리면서 owner 요약에
    // "⚠️ … 자동 생성 실패" 한 줄을 남긴다. 알림이 사라지지 않는다.
    if (checkedCount === 0 && failures.length > 0) {
      throw new Error(
        `보유 ${holdings.length}종목을 한 건도 점검하지 못했습니다: ${failures.slice(0, 3).join(' / ')}`,
      );
    }

    const summaryText = formatStockMonitorSummary(anomalies, {
      checkedCount,
      lastTradeDate: lastTradeDate || '알 수 없음',
      failures,
      marketClosed: false,
      marketCountry: this.targetMarketCountry,
      priceDisplays,
      olderBaseDates: checkedBaseDates.filter(
        (baseDate) => baseDate.tradeDate !== lastTradeDate,
      ),
      nearestMargin: pickNearestMargin(alertMargins),
    });
    const resultWithExposure = await this.withPortfolioExposure(
      this.withAvgPriceStatuses(
        { skip: false, summaryText },
        avgPriceStatuses,
        recoveredNames,
      ),
      usdKrwRate,
      failures,
      sync.error,
    );
    const composedResult = this.withSyncWarning(
      this.withHoldingChanges(resultWithExposure, sync.changes),
      sync.error,
    );
    const taskResult =
      anomalies.length === 0
        ? this.suppressQuietRun(composedResult, {
            failures,
            syncError: sync.error,
            breachChangeCount:
              recoveredNames.length +
              enteredCount +
              (await this.countSoldBreaches(sync.changes)),
          })
        : composedResult;

    return {
      taskResult,
      audit: this.createAudit(sync, {
        holdingCount: holdings.length,
        checkedCount,
        anomalyCount: anomalies.length,
        failureCount: failures.length,
        lastTradeDate: lastTradeDate || null,
        marketClosed: false,
        avgPriceBreachCount: avgPriceStatuses.length,
      }),
    };
  }

  /**
   * 채점을 기다리는 알림이 달렸는데 지금은 보유하지 않는 종목의 시세를 이어서 저장한다.
   *
   * 시세를 적재하는 곳은 위 판정 루프 하나뿐이고 그 대상은 보유 종목이므로, 알림이 울린 뒤
   * 5거래일 안에 전량 매도하면 봉이 그날로 끊긴다. 채점은 저장된 시세만 읽고 봉이 모자라면
   * 조용히 건너뛰기 때문에 그 알림은 영구히 채점되지 않는다. 크게 움직여 매도까지 이어진
   * 알림이 성적표에서만 빠지면 남는 평균은 이미 편향된 숫자다.
   *
   * 판정과 분리해 뒤에 둔다 — 여기서 무엇이 실패해도 그날 감시 자체는 이미 끝나 있다.
   * 실패는 요약의 실패 목록에 담아 조용히 사라지지 않게 한다.
   */
  private async backfillUnscoredAlertPrices(
    monitoredTickerIds: Set<number>,
    failures: string[],
  ): Promise<number> {
    let targets: UnscoredAlertTicker[];
    try {
      targets = await this.repository.findTickersWithUnscoredAlerts({
        marketCountry: this.targetMarketCountry,
        horizonDays: DEFAULT_HORIZON_DAYS,
      });
    } catch (error) {
      failures.push(`채점용 시세 보강 조회 실패: ${(error as Error).message}`);
      return 0;
    }

    let backfilledCount = 0;
    for (const target of targets) {
      if (monitoredTickerIds.has(target.tickerId)) {
        // 보유 중이라 판정 루프가 이미 오늘 봉을 저장했다. 다시 부르면 호출만 낭비한다.
        continue;
      }
      try {
        const bars = await this.marketData.fetchDailyBars(
          target.symbol,
          REQUIRED_BARS,
        );
        const today = bars.at(-1);
        if (!today) {
          failures.push(`${target.symbol}: 채점용 시세 보강: 봉 없음`);
          continue;
        }
        await this.repository.upsertDailyPrice({
          tickerId: target.tickerId,
          tradeDate: today.tradeDate,
          open: today.open?.toString(),
          high: today.high?.toString(),
          low: today.low?.toString(),
          close: today.close.toString(),
          adjClose: today.adjClose.toString(),
          volume: today.volume,
        });
        backfilledCount += 1;
      } catch (error) {
        failures.push(
          `${target.symbol}: 채점용 시세 보강 실패: ${(error as Error).message}`,
        );
      }
    }
    return backfilledCount;
  }

  // 전량 매도로 이탈 집합에서 빠진 종목 수. 팔린 종목은 findCurrentHoldings 에 없어 판정 루프가 못 본다.
  // 직전 상태는 보유 중에 저장된 마지막 종가와 매도 전 평단으로 잰다. 시세를 못 읽으면 판단할 수 없으므로
  // 변화로 센다 — 이탈 종목의 매도가 묻히는 것보다 한 번 더 나가는 쪽이 낫다.
  private async countSoldBreaches(changes: HoldingChange[]): Promise<number> {
    const since = new Date(this.now().getTime() - SOLD_PRICE_LOOKBACK_MS);
    let count = 0;
    for (const change of changes) {
      if (change.kind !== 'SOLD_ALL' || change.previousAvgPrice === null) {
        continue;
      }
      try {
        const prices = await this.repository.findDailyPricesSince(
          change.tickerId,
          since,
        );
        const lastPrice = prices.at(-1);
        if (
          !lastPrice ||
          isAvgPriceBandBreached(
            lastPrice.adjClose,
            new Prisma.Decimal(change.previousAvgPrice),
          )
        ) {
          count += 1;
        }
      } catch (error) {
        this.logger.warn(
          `${change.symbol} 매도 전 시세 조회 실패: 이탈 변화로 본다: ${(error as Error).message}`,
        );
        count += 1;
      }
    }
    return count;
  }

  // 평단 대비 임계 밖 상태를 요약 뒤에 붙인다. 발화가 최초 진입 때만이라 이 줄이 없으면
  // 이미 손실 구간인 종목이 "이상 없음" 뒤에 영구히 가려진다.
  private withAvgPriceStatuses(
    result: AutopilotTaskResult,
    statuses: AvgPriceStatus[],
    recoveredNames: string[],
  ): AutopilotTaskResult {
    const statusText = [
      formatAvgPriceStatuses(statuses),
      formatAvgPriceRecoveries(recoveredNames),
    ]
      .filter(Boolean)
      .join('\n\n');
    if (!statusText) {
      return result;
    }
    const summaryText = result.summaryText
      ? `${result.summaryText}\n\n${statusText}`
      : statusText;
    return { ...result, skip: false, summaryText };
  }

  // 본문을 모두 합친 뒤에만 조용한 회차를 판정한다. 채널로 보내는 것은 사람이 볼 사건이 있을 때뿐이다 —
  // 새 경보(호출부가 anomalies 0 일 때만 부른다)·평단 경보선 이탈 집합의 변화·점검 실패·잔고 동기화 오류.
  // 노출·매매 변동만 붙은 회차는 매일 비슷한 상태 보고라 원장(SUPPRESSED/EMPTY)에 전문을 남긴다
  // (docs/superpowers/plans/2026-10-08-daily-message-direction.md §3-3 "새 경보 없음은 보내지 않는다").
  //
  // 이탈 "상태" 만으로는 보내지 않는다(2026-10-14). 계속 이탈해 있는 종목 하나가 매 거래일 "새 경보 없음"
  // 을 내보냈다(KODEX 인버스 -41%, 10-07~10-13 거래일 전부 SENT). 새로 넘은 종목은 경보(anomaly)로
  // 이미 나가므로, 여기서 세는 변화는 경보선 안으로 돌아온 종목 수다. 직전 상태는 저장소가 아니라
  // 같은 종목의 어제 봉으로 판정한다 — 회차가 빠진 날이 있어도 기준이 어긋나지 않는다.
  private suppressQuietRun(
    result: AutopilotTaskResult,
    {
      failures,
      syncError,
      breachChangeCount,
    }: { failures: string[]; syncError: unknown; breachChangeCount: number },
  ): AutopilotTaskResult {
    if (failures.length > 0 || syncError || breachChangeCount > 0) {
      return result;
    }
    return {
      skip: true,
      emptyReason: [result.summaryText, result.detailText]
        .filter((part): part is string => Boolean(part))
        .join('\n\n'),
    };
  }

  private createAudit(
    sync: HoldingsSyncResult,
    monitored: StockMonitorOutcome,
  ): StockMonitorAudit {
    return {
      marketCountry: this.targetMarketCountry,
      ...monitored,
      syncedHoldings: sync.synced,
      zeroedHoldings: sync.zeroed,
      holdingChangeCount: sync.error ? null : sync.changes.length,
      syncError: sync.error,
    };
  }

  private async syncCurrentHoldings(): Promise<HoldingsSyncResult> {
    try {
      const result = await this.syncHoldings.execute();
      return {
        synced: result.synced,
        zeroed: result.zeroed,
        changes: result.changes,
        error: null,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const cappedMessage = message.slice(0, 200);
      this.logger.warn(`잔고 동기화 실패: ${cappedMessage}`);
      return {
        synced: null,
        zeroed: null,
        changes: [],
        error: cappedMessage,
      };
    }
  }

  // 매매 사건은 감시 판정과 독립이다. 보유 종목이 없어 판정을 건너뛰는 실행에도(전량 매도 직후가
  // 그렇다) 사건은 알려야 하므로 skip 을 풀고 블록을 덧붙인다.
  private withHoldingChanges(
    result: AutopilotTaskResult,
    changes: HoldingChange[],
  ): AutopilotTaskResult {
    const changeText = formatHoldingChanges(changes);
    if (!changeText) {
      return result;
    }
    const summaryText = result.summaryText
      ? `${result.summaryText}\n\n${changeText}`
      : changeText;
    return { ...result, skip: false, summaryText };
  }

  private withSyncWarning(
    result: AutopilotTaskResult,
    syncError: string | null,
  ): AutopilotTaskResult {
    if (!syncError) {
      return result;
    }
    // 문구가 "이전 잔고 기준" 이면 사실과 다르다. SyncHoldingsUsecase 는 종목별로 개별
    // 커밋하므로(트랜잭션 없음), 중간 실패 시 앞 종목만 갱신된 혼합 상태가 된다.
    // 종목 간 참조 무결성이 없어 각 종목은 옛 값 아니면 새 값 — 어느 쪽도 유효했던 값이라
    // 데이터 문제는 아니지만, 무엇이 갱신됐는지 단정할 수 없다는 사실은 그대로 알려야 한다.
    const warning = `⚠️ 잔고 동기화 실패: ${syncError}. 일부 종목의 평단·보유수량이 갱신되지 않았을 수 있습니다.`;
    const summaryText = result.summaryText
      ? `${warning}\n\n${result.summaryText}`
      : warning;
    return { ...result, skip: false, summaryText };
  }

  private async withPortfolioExposure(
    result: AutopilotTaskResult,
    usdKrwRate: string | null,
    failures: string[],
    syncError: string | null,
  ): Promise<AutopilotTaskResult> {
    if (!result.summaryText) {
      return result;
    }

    // 수집·저장 실패 종목은 오늘 시세가 없어 직전 거래일 값이 섞일 수 있다. 잔고 동기화는
    // 종목별로 반영되므로 실패하면 수량·평단이 일부만 갱신된 상태다. 어느 쪽이든 부분 계산보다
    // 노출 줄을 생략한다. 시장별 감시 간 가격 시점 차이는 정상 상태이므로 여기서 비교하지 않는다.
    if (failures.length > 0 || syncError) {
      const reasons = [
        failures.length > 0 ? `종목 처리 실패 ${failures.length}건` : null,
        syncError ? '잔고 동기화 실패' : null,
      ].filter((reason): reason is string => reason !== null);
      this.logger.log(`포트폴리오 노출 생략: ${reasons.join(', ')}`);
      return result;
    }

    // ponytail: 장식 한 줄이 관제 본체를 죽이면 안 된다.
    try {
      const positions = await this.repository.findPortfolioPositions();
      const rate = usdKrwRate ? new Prisma.Decimal(usdKrwRate) : null;
      const exposure = calculatePortfolioExposure(positions, rate);
      const exposureText = formatPortfolioExposure(exposure);
      if (!exposureText) {
        return result;
      }
      // 노출은 이제 비중 줄 + 설명 줄 두 줄짜리 블록이라, 한 줄만 띄우면 앞 블록에 달라붙어 읽힌다.
      const summaryText = `${result.summaryText}\n\n${exposureText}`;
      return { ...result, summaryText };
    } catch (error) {
      this.logger.warn(
        `포트폴리오 노출 계산 실패: ${(error as Error).message}`,
      );
      return result;
    }
  }

  private async resolveUsdKrwRate(rateDate: Date): Promise<string | null> {
    let fetchedRate: string | null = null;
    try {
      fetchedRate = await this.marketData.fetchUsdKrwRate();
    } catch (error) {
      this.logger.warn(`환율 조회 실패: ${(error as Error).message}`);
    }

    const normalizedFetchedRate = fetchedRate
      ? normalizePositiveDecimal(fetchedRate)
      : null;
    if (normalizedFetchedRate) {
      try {
        await this.repository.upsertFxRate({
          pair: USD_KRW_PAIR,
          rateDate,
          rate: normalizedFetchedRate,
        });
      } catch (error) {
        this.logger.warn(`환율 저장 실패: ${(error as Error).message}`);
      }
      return normalizedFetchedRate;
    }

    try {
      const storedRate = await this.repository.findFxRate({
        pair: USD_KRW_PAIR,
        rateDate,
      });
      return storedRate ? normalizePositiveDecimal(storedRate) : null;
    } catch (error) {
      this.logger.warn(`환율 재조회 실패: ${(error as Error).message}`);
      return null;
    }
  }

  private createPriceDisplays(
    collectedHoldings: CollectedHolding[],
    usdKrwRate: string | null,
  ): StockPriceDisplay[] {
    if (this.targetMarketCountry !== 'US') {
      return [];
    }
    return collectedHoldings.map(({ holding, today }) => {
      const currentPrice = today.adjClose.toString();
      let convertedKrw: string | undefined;
      try {
        convertedKrw = usdKrwRate
          ? new Prisma.Decimal(currentPrice)
              .mul(usdKrwRate)
              .toDecimalPlaces(0)
              .toFixed(0)
          : undefined;
      } catch (error) {
        this.logger.warn(`환율 환산 실패: ${(error as Error).message}`);
      }
      return {
        symbol: holding.symbol,
        currency: today.currency,
        currentPrice,
        convertedKrw,
      };
    });
  }
}
