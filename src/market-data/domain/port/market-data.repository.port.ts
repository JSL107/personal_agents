import {
  InvestorFlowPriceTarget,
  InvestorFlowRow,
} from '../investor-flow.type';
import { KrxDelisting, KrxListing } from '../krx.type';
import { IndicatorBar } from '../stock-indicator';

export const MARKET_DATA_REPOSITORY_PORT = Symbol(
  'MARKET_DATA_REPOSITORY_PORT',
);

export interface DailyPriceWriteInput {
  tickerId: number;
  tradeDate: Date;
  // 토스 응답에 시가가 없는 캔들이 섞일 수 있어 optional 이다.
  open?: string;
  // 고가·저가도 같은 이유로 optional 이다. 셋은 같은 캔들에서 함께 오지만,
  // 하나가 빠진 응답에서 나머지까지 버리면 그 종목의 그날이 통째로 사라진다.
  high?: string;
  low?: string;
  close: string;
  adjClose: string;
  volume: bigint;
}

export interface DailyPriceWriteResult {
  written: number;
  // 장중 차단을 조용한 0건과 구분해야 호출자가 운영 로그로 원인을 남길 수 있다.
  blockedIntraday: number;
}

export interface InvestorFlowBackfillTicker {
  id: number;
  code: string;
}

export interface UniverseTicker {
  id: number;
  code: string;
  name: string;
  tossSymbol: string;
  krxMarket: string | null;
  // KRX 상장법인 목록의 업종. 순위 계산에는 쓰이지 않고 추천 프롬프트까지 실려 가
  // 모델이 업종 분산을 판단하는 재료가 된다. 미분류(null)는 그대로 넘긴다 —
  // 임의로 채우면 없는 업종이 분산 근거로 쓰인다.
  sector: string | null;
}

export interface StoredBarStat {
  barCount: number;
  latestTradeDate: string;
  oldestTradeDate: string;
}

// 종목 유니버스·일봉·수급의 저장과 조회. 장중 차단·축소 방어 같은 저장 규칙은 구현이 지킨다.
export interface MarketDataRepositoryPort {
  findBarsForTickers(
    tickerIds: number[],
    limit: number,
  ): Promise<Map<number, IndicatorBar[]>>;
  updateInvestorFlow(
    tickerId: number,
    rows: InvestorFlowRow[],
  ): Promise<number>;
  findOldestPriceFlowTargets(
    startDate: Date,
  ): Promise<Map<number, InvestorFlowPriceTarget>>;
  insertDailyPrices(
    rows: DailyPriceWriteInput[],
    now?: Date,
  ): Promise<DailyPriceWriteResult>;
  upsertDailyPrices(
    rows: DailyPriceWriteInput[],
    now?: Date,
  ): Promise<DailyPriceWriteResult>;
  findStoredCloses(
    tickerId: number,
    tradeDates: Date[],
  ): Promise<Map<string, string>>;
  upsertUniverseTickers(listings: KrxListing[]): Promise<number>;
  markDelistedExcept(activeCodes: string[], asOf: Date): Promise<number>;
  applyDelistingHistory(delistings: KrxDelisting[]): Promise<number>;
  findInvestorFlowBackfillTickers(): Promise<InvestorFlowBackfillTicker[]>;
  findUniverseTickers(): Promise<UniverseTicker[]>;
  findStoredBarStats(): Promise<Map<number, StoredBarStat>>;
}
