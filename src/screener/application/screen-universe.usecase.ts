import { Inject, Injectable } from '@nestjs/common';

import { utcMidnightOf } from '../../common/util/kst-date.util';
import {
  MARKET_DATA_REPOSITORY_PORT,
  MarketDataRepositoryPort,
} from '../../market-data/domain/port/market-data.repository.port';
import {
  calculateIndicators,
  StockIndicators,
} from '../../market-data/domain/stock-indicator';
import {
  SaveScreeningRunOutcome,
  SCREENING_HISTORY_REPOSITORY_PORT,
  ScreeningHistoryRepositoryPort,
} from '../domain/port/screening-history.repository.port';
import {
  ScreenCandidate,
  ScreenedStock,
  SCREENER_RULE_VERSION,
  screenStocks,
  ScreenStrategy,
} from '../domain/screener-rule';

const TICKER_READ_CHUNK_SIZE = 200;
const INDICATOR_BAR_LIMIT = 200;
const DEFAULT_SCREEN_LIMIT = 20;

export interface ScreenUniverseOptions {
  strategy: ScreenStrategy;
  limit?: number;
  includeTickerIds?: number[];
  // 지정하면 이 회차를 원장에 남긴다. 기본은 남기지 않는다 — 상한을 바꿔가며 확인하는
  // 임의 실행이 같은 기준일 회차를 덮어쓰면 원장이 "그날 무엇을 보여줬나" 대신 마지막
  // 실행 흔적이 된다. `agentRunId` 는 이 회차를 만든 추천 실행이고, CLI 실행은 null 이다
  // — 이 값이 운영 회차와 확인용 실행을 가르는 유일한 축이다.
  record?: { agentRunId: number | null };
  // 거래대금 60일 하한. 지정하지 않으면 `screenStocks` 의 코드 상수가 쓰인다.
  // 호출부가 `ResolveStrategyParametersUsecase` 로 해소한 값을 넘긴다 — 이 usecase 가
  // 직접 조회하지 않는 이유는 같은 회차가 비중 때문에 어차피 한 번 해소하기 때문이다.
  minimumTurnover60?: number;
}

export interface IncludedStockIndicators {
  tickerId: number;
  code: string;
  name: string;
  // 보유 종목의 업종. 후보에만 붙이면 모델은 "무엇을 들고 있는지" 를 업종 없이 보게 되어
  // 분산 판단의 한쪽 축이 비고, 결국 보유분은 이름으로 추측하게 된다.
  sector: string | null;
  indicators: StockIndicators;
}

export interface ScreenUniverseResult {
  strategy: ScreenStrategy;
  ruleVersion: number;
  universeCount: number;
  evaluatedCount: number;
  staleCount: number;
  passedCount: number;
  // 고가가 없어 조정 종가로 대신한 봉이 섞인 종목 수. 대신 쓴 종가는 분모를 낮춰
  // `high200Position` 을 부풀리므로(활성 종목 실측 평균 7.26%) 순위에 이득을 준다.
  //
  // 모집단은 `evaluatedCount`(=봉이 있는 종목)가 아니라 **순위에 실제로 오른 후보**다.
  // 기준일이 다른 종목은 `staleCount` 로 빠져 `screenStocks` 에 들어가지 않으므로, 그것까지
  // 세면 순위에 영향을 주지 않은 종목이 편향 지표에 섞인다.
  //
  // 운영 유니버스는 폐지 종목을 보지 않아 이 값이 보통 0 이다 — 0 이 아니면 5년 재적재 밖
  // 구간이나 봉을 못 받는 종목이 섞였다는 신호다.
  highFallbackCount: number;
  stocks: ScreenedStock[];
  includedIndicators: IncludedStockIndicators[];
  asOf: string | null;
  // 원장 기록 결과. null 이면 애초에 남기지 않는 실행이다 — record 를 지정하지 않았거나
  // 기준일이 없어(시세 0건) 남길 회차 자체가 없다. 남기려 했으나 운영 회차를 덮어쓰지 않기
  // 위해 건너뛴 경우는 `saved: false` 와 이유로 돌아온다.
  recordOutcome: SaveScreeningRunOutcome | null;
}

interface DatedScreenCandidate {
  candidate: ScreenCandidate;
  latestTradeDate: Date;
}

@Injectable()
export class ScreenUniverseUsecase {
  constructor(
    @Inject(MARKET_DATA_REPOSITORY_PORT)
    private readonly repository: MarketDataRepositoryPort,
    @Inject(SCREENING_HISTORY_REPOSITORY_PORT)
    private readonly historyRepository: ScreeningHistoryRepositoryPort,
  ) {}

  async execute(options: ScreenUniverseOptions): Promise<ScreenUniverseResult> {
    const universe = await this.repository.findUniverseTickers();
    const datedCandidates: DatedScreenCandidate[] = [];
    let latestTradeDate: Date | null = null;

    for (
      let offset = 0;
      offset < universe.length;
      offset += TICKER_READ_CHUNK_SIZE
    ) {
      const tickerChunk = universe.slice(
        offset,
        offset + TICKER_READ_CHUNK_SIZE,
      );
      const barsByTicker = await this.repository.findBarsForTickers(
        tickerChunk.map((ticker) => ticker.id),
        INDICATOR_BAR_LIMIT,
      );
      for (const ticker of tickerChunk) {
        const bars = barsByTicker.get(ticker.id) ?? [];
        const indicators = calculateIndicators(bars);
        if (indicators === null) {
          continue;
        }
        const tickerLatestTradeDate = bars[bars.length - 1].tradeDate;
        if (
          latestTradeDate === null ||
          tickerLatestTradeDate > latestTradeDate
        ) {
          latestTradeDate = tickerLatestTradeDate;
        }
        datedCandidates.push({
          latestTradeDate: tickerLatestTradeDate,
          candidate: {
            tickerId: ticker.id,
            code: ticker.code,
            name: ticker.name,
            krxMarket: ticker.krxMarket,
            sector: ticker.sector,
            indicators,
          },
        });
      }
    }

    // 횡단면 순위는 같은 종가 기준일끼리만 비교해야 지연된 가격이 오늘 후보로 섞이지 않는다.
    const asOf = latestTradeDate?.toISOString().slice(0, 10) ?? null;
    const candidates =
      asOf === null
        ? []
        : datedCandidates
            .filter(
              (item) =>
                item.latestTradeDate.toISOString().slice(0, 10) === asOf,
            )
            .map((item) => item.candidate);
    const staleCount = datedCandidates.length - candidates.length;
    // 점수는 limit 밖 통과 후보까지 포함한 전체 순위로 계산해야 실행마다 의미가 같다.
    const passed = screenStocks(
      candidates,
      options.strategy,
      candidates.length,
      options.minimumTurnover60,
    );
    const includedTickerIds = new Set(options.includeTickerIds ?? []);
    const includedIndicators = candidates
      .filter((candidate) => includedTickerIds.has(candidate.tickerId))
      .map((candidate) => ({
        tickerId: candidate.tickerId,
        code: candidate.code,
        name: candidate.name,
        sector: candidate.sector,
        indicators: candidate.indicators,
      }));
    const limit = options.limit ?? DEFAULT_SCREEN_LIMIT;
    const stocks = passed.slice(0, Math.max(0, limit));
    const result: ScreenUniverseResult = {
      strategy: options.strategy,
      ruleVersion: SCREENER_RULE_VERSION,
      universeCount: universe.length,
      evaluatedCount: datedCandidates.length,
      staleCount,
      passedCount: passed.length,
      highFallbackCount: candidates.filter(
        (candidate) => candidate.indicators.highFallbackBarCount > 0,
      ).length,
      stocks,
      includedIndicators,
      asOf,
      recordOutcome: null,
    };
    if (options.record === undefined || asOf === null) {
      return result;
    }
    // 남기는 것은 통과 **전체**다. limit 안에 든 것만 남기면 "안 산 것" 대조군이 매일
    // 20종목으로 묶여, 상위 절단이 나머지 통과분보다 나았는지를 운영 원장으로는 영영 물을 수
    // 없다. 대신 역할을 `presented` 로 갈라 남긴다 — 프롬프트에 실린 것만이 "보고도 안 샀다"
    // 의 모집단이고, 상한 밖 종목은 모델이 본 적이 없어 그 판정에 섞이면 안 된다.
    const recordOutcome = await this.historyRepository.saveScreeningRun({
      strategy: options.strategy,
      asOf: utcMidnightOf(asOf),
      ruleVersion: SCREENER_RULE_VERSION,
      agentRunId: options.record.agentRunId,
      universeCount: universe.length,
      evaluatedCount: datedCandidates.length,
      staleCount,
      passedCount: passed.length,
      items: passed.map((stock, index) => ({
        tickerId: stock.tickerId,
        rank: index + 1,
        score: stock.score,
        // 순위가 아니라 실제로 실은 목록으로 가른다. 상한이 0 이거나 통과가 상한보다
        // 적은 회차에서도 `stocks` 와 이 값이 어긋나지 않는다.
        presented: index < stocks.length,
        indicatorSnapshot: stock.indicators,
      })),
    });
    return { ...result, recordOutcome };
  }
}
