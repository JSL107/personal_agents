import { MoneyValue } from '../../../market-data/domain/market-data.type';
import {
  HoldingCorporateActionInput,
  HoldingTradeInput,
} from '../corporate-action-guard';
import { ExitBandSellOrderRecord, ExitBandThreshold } from '../exit-band';
import { PaperMarket, TradeSide, TradeStrategy } from '../paper-account.type';
import {
  RecommendationCashEventInput,
  RecommendationOrderInput,
  RecommendationScoreSummary,
  RecommendationTradeInput,
} from '../recommendation-score';
import { ShadowedRecommendationInput } from '../unexecuted-recommendation';
import {
  ApplyTradeMutation,
  PaperAccountRecord,
  PaperPositionRecord,
} from './paper-order-ledger.port';

export const PAPER_TRADING_REPOSITORY_PORT = Symbol(
  'PAPER_TRADING_REPOSITORY_PORT',
);

// 전체 훑기(findAllAccounts)는 어느 계좌인지 밝혀야 하므로 이름을 함께 싣는다.
export interface PaperAccountNamedRecord extends PaperAccountRecord {
  name: string;
}

export interface CreateAccountInput {
  name: string;
  currency: string;
  seedAmount: MoneyValue;
  openedAt: Date;
}

export interface PaperPositionWithTicker extends PaperPositionRecord {
  ticker: {
    code: string;
    name: string;
    tossSymbol: string;
  };
}

export interface FindDelistedPositionsInput {
  accountId: number;
  onOrBefore: Date;
}

export interface ExpirePendingOrdersForTickersInput {
  accountId: number;
  tickerIds: number[];
  statusReason: string;
}

export interface DelistedLiquidationTradeRecord {
  accountName: string;
  tickerCode: string;
  tickerName: string;
  quantity: string;
  price: string;
}

// 상장폐지된 종목의 보유분. 폐지 뒤에는 시세 공급자가 봉을 주지 않으므로 청산가의 근거는
// 우리가 마지막으로 적재한 종가뿐이다 — 그것도 없으면 lastClose 가 null 이다.
export interface DelistedPositionRecord {
  tickerId: number;
  tickerCode: string;
  tickerName: string;
  krxMarket: string | null;
  quantity: MoneyValue;
  delistedAt: Date;
  lastClose: MoneyValue | null;
  lastCloseDate: Date | null;
}

export interface ApplyTradeInput {
  accountId: number;
  tickerId: number;
  orderId?: number;
  side: TradeSide;
  strategy: TradeStrategy;
  reason?: string;
  quantity: string;
  price: string;
  tradeDate: Date;
  calculateMutation: (state: {
    account: PaperAccountRecord;
    position: PaperPositionRecord | null;
  }) => ApplyTradeMutation;
}

export interface ApplyTradeResult extends ApplyTradeMutation {
  tradeId: number;
}

export interface InvariantTradeRow {
  side: TradeSide;
  quantity: MoneyValue;
  price: MoneyValue;
  fee: MoneyValue;
  tax: MoneyValue;
  tickerId: number;
  settlementDate: Date | null;
}

// DB 컬럼(corporate_action.kind)은 문자열이고 리터럴로 쓰는 곳이 spec·CLI 포함 7개 파일에 있다. enum 전환은 이 이동 PR 범위 밖이다.
export type CorporateActionKind =
  // eslint-disable-next-line no-restricted-syntax -- 기존 리터럴 타입을 위치만 옮겼다(위 사유).
  'DIVIDEND' | 'SPLIT' | 'MERGE' | 'BONUS_ISSUE';

export interface InvariantCorporateActionRow {
  kind: CorporateActionKind;
  tickerId: number;
  cashDelta: MoneyValue;
  quantityDelta: MoneyValue;
  // 지급일. cashDelta 는 권리락일에 곧바로 cashBalance 에 반영되므로, 이 날이 오기 전까지
  // 그 금액은 잔고에 있어도 쓸 수 없는 돈이다. 매수 여력을 가르는 유일한 입력이다.
  payDate: Date | null;
}

export interface HoldingLedger {
  trades: HoldingTradeInput[];
  corporateActions: HoldingCorporateActionInput[];
}

export interface ApplyCorporateActionMutation {
  cashBalance: string;
  cashDelta: string;
  quantityDelta: string;
  avgPriceAfter: string | null;
  eligibleQuantity: string | null;
  grossAmount: string | null;
  taxAmount: string | null;
}

export interface ApplyCorporateActionInput {
  accountId: number;
  tickerId: number;
  kind: CorporateActionKind;
  exDate: Date;
  payDate?: Date;
  perShareAmount?: string;
  // fingerprint 재료. 명령이 준 입력이라 몇 번을 실행해도 같은 값이다 — 계산된 수량
  // 변화는 그때그때의 보유량에 따라 달라져 중복 차단에 쓸 수 없다(fingerprint 주석 참조).
  quantityRatio?: string;
  note?: string;
  decide: (state: {
    account: PaperAccountRecord;
    position: PaperPositionRecord | null;
  }) => ApplyCorporateActionMutation;
}

export interface ApplyCorporateActionResult extends ApplyCorporateActionMutation {
  corporateActionId: number;
}

export interface TickerRecord {
  id: number;
}

export interface SettlementBackfillResult {
  updated: number;
}

export interface PositionSnapshotInput {
  tickerId: number;
  quantity: string;
  avgPrice: string;
  price: string;
  priceDate: Date;
  isStale: boolean;
}

export interface UpsertSnapshotInput {
  accountId: number;
  tradeDate: Date;
  cashBalance: string;
  positionValue: string;
  totalValue: string;
  returnRate: string;
  staleTickerCount: number;
  benchmarkClose?: string | null;
  positions: PositionSnapshotInput[];
}

export interface SnapshotRow {
  id: number;
  tradeDate: Date;
  totalValue: MoneyValue;
  returnRate: MoneyValue;
}

export interface EquityCurvePoint {
  tradeDate: Date;
  returnRatePercent: number;
}

export interface EquityCurveSeries {
  accountName: string;
  seedAmount: MoneyValue;
  points: EquityCurvePoint[];
}

export interface BenchmarkClosePoint {
  tradeDate: Date;
  close: MoneyValue;
}

export interface EquityCurveWithBenchmark {
  series: EquityCurveSeries[];
  benchmark: BenchmarkClosePoint[];
}

export interface PendingPaperOrderInput {
  tickerId: number;
  side: TradeSide;
  quantity: string;
  strategy: TradeStrategy;
  reason: string;
  decidedAt: Date;
  dataAsOf: Date;
  targetTradeDate: Date;
  status: 'PENDING';
  indicatorSnapshot: unknown | null;
  ruleVersion: number | null;
  agentRunId: number;
}

export interface ExistingPaperOrderRecord {
  tickerId: number;
  side: string;
  quantity: MoneyValue;
  indicatorSnapshot: unknown | null;
}

export interface DuePaperOrderRecord {
  id: number;
  accountId: number;
  accountName: string;
  tickerId: number;
  tickerCode: string;
  tickerName: string;
  tossSymbol: string;
  krxMarket: string | null;
  side: TradeSide;
  quantity: MoneyValue;
  strategy: Exclude<TradeStrategy, 'MANUAL'>;
  reason: string | null;
  targetTradeDate: Date;
}

export interface AccountWithCorporateActions {
  account: PaperAccountRecord;
  corporateActions: InvariantCorporateActionRow[];
}

export interface LockedPaperRecommendationState {
  account: PaperAccountRecord;
  positions: PaperPositionWithTicker[];
  latestValuation: SnapshotRow | null;
  existingOrders: ExistingPaperOrderRecord[];
  corporateActions: InvariantCorporateActionRow[];
}

export interface PaperRecommendationSaveDecision<T> {
  result: T;
  orders: PendingPaperOrderInput[];
}

export interface ExitBandOrderInput {
  tickerId: number;
  reason: string;
}

export interface CreateExitBandOrdersInput {
  accountId: number;
  strategy: TradeStrategy;
  decidedAt: Date;
  dataAsOf: Date;
  targetTradeDate: Date;
  agentRunId: number | null;
  // 이 회차가 쓴 밴드 설정. 주문마다 박아 둬야 값을 바꾼 전후 성적을 갈라 볼 수 있다.
  // 밴드가 아닌 매도(상장폐지 청산)는 null — 밴드 값을 박으면 성적 집계가 밴드 청산으로 센다.
  threshold: ExitBandThreshold | null;
  orders: ExitBandOrderInput[];
}

export interface CreateExitBandOrdersResult {
  created: number;
  // 실제로 저장된 주문의 종목만 담는다. 판정 목록을 그대로 카드에 쓰면 중복·보유 소멸로
  // 걸러진 종목까지 "예약됨" 으로 적혀 건수와 상세가 어긋난다.
  createdTickerIds: number[];
  skippedByPendingSell: number;
  skippedByNoPosition: number;
}

export interface RevalidatedPaperAccountState {
  account: PaperAccountRecord;
  positions: PaperPositionWithTicker[];
  trades: InvariantTradeRow[];
  corporateActions: InvariantCorporateActionRow[];
}

export interface SnapshotDecision<T> {
  snapshot: UpsertSnapshotInput | null;
  result: T;
}

export interface RecommendationScoreAccountRecord {
  id: number;
  name: Exclude<TradeStrategy, 'MANUAL'>;
  seedAmount: MoneyValue;
}

export interface RecommendationScoreDailyPriceRecord {
  tickerId: number;
  market: PaperMarket | null;
  tradeDate: Date;
  close: MoneyValue;
}

export interface RecommendationScorePortfolioTradeRecord {
  accountId: number;
  quantity: MoneyValue;
  price: MoneyValue;
  fee: MoneyValue;
  tax: MoneyValue;
}

export interface RecommendationScoreSnapshotRecord {
  accountId: number;
  tradeDate: Date;
  totalValue: MoneyValue;
  isBackfilled: boolean;
}

export interface LoadRecommendationScoreDataInput {
  asOf: Date;
  from?: Date;
}

// 청산 밴드별 구간 성적. 누적 행(`SaveRecommendationScoreInput`)이 계좌 전체 지표까지 담는 것과
// 달리 사이클 성적만 담는다 — 자산 수익률·MDD·회전율은 구간으로 자를 수 없는 축이다.
export interface SaveRecommendationScorePeriodInput {
  accountId: number;
  asOf: Date;
  periodLabel: string;
  strategy: string;
  closedCount: number;
  hitCount: number;
  hitRate: string | null;
  meanReturnRate: string | null;
  medianReturnRate: string | null;
  maximumLoss: string | null;
  averageHoldingDays: string | null;
}

export interface SaveRecommendationScoreInput {
  accountId: number;
  strategy: string;
  asOf: Date;
  ruleVersions: number[];
  unknownRuleVersionCount: number;
  exitBands: string[];
  bandlessSellCount: number;
  recommendationCount: number;
  closedCount: number;
  openCount: number;
  expiredCount: number;
  hitCount: number;
  hitRate: string | null;
  meanReturnRate: string | null;
  medianReturnRate: string | null;
  maximumLoss: string | null;
  averageHoldingDays: string | null;
  meanExcessReturnRate: string | null;
  meanShadowReturnRate: string | null;
  unexecutedCount: number;
  unexecutedScoredCount: number;
  unexecutedNotDueCount: number;
  unexecutedHitCount: number;
  unexecutedHitRate: string | null;
  unexecutedMeanReturnRate: string | null;
  unexecutedMeanExcessReturnRate: string | null;
  snapshotCount: number;
  accountReturnRate: string | null;
  maximumDrawdown: string | null;
  turnoverRate: string | null;
  cumulativeCost: string;
  exclusions: Record<string, number>;
}

// 채점 구간의 매도 주문에 박힌 밴드 설정. 매수(orders)와 달리 사이클에 귀속시키지 않고
// `id` 는 사이클별 귀속에 쓴다 — 매도 체결의 `orderId` 와 맞춰 그 사이클이 어느 밴드에서
// 닫혔는지 가른다(`splitCyclesByExitBand`). 구간 집계가 생기기 전에는 밴드 집합만 필요해
// 싣지 않았다.
export interface RecommendationScoreSellOrderRecord extends ExitBandSellOrderRecord {
  id: number;
  accountId: number;
}

export interface RecommendationScoreData {
  accounts: RecommendationScoreAccountRecord[];
  orders: RecommendationOrderInput[];
  sellOrders: RecommendationScoreSellOrderRecord[];
  recommendationTrades: RecommendationTradeInput[];
  // 매수~매도 사이에 권리락일이 든 배당 등. 채점이 사이클 손익에 더한다.
  cashEvents: RecommendationCashEventInput[];
  portfolioTrades: RecommendationScorePortfolioTradeRecord[];
  dailyPrices: RecommendationScoreDailyPriceRecord[];
  benchmarkCloses: Array<{ tradeDate: Date; close: MoneyValue }>;
  snapshots: RecommendationScoreSnapshotRecord[];
  unexecutedRecommendations: ShadowedRecommendationInput[];
}

export interface BenchmarkCloseRecord {
  tradeDate: Date;
  close: MoneyValue;
}

export interface LatestRecommendationScoreQuery {
  strategy: string;
  asOfMax: Date;
}

export interface UpsertKrTickerInput {
  code: string;
  name?: string;
  market: PaperMarket;
}

export interface CreatedRecordId {
  id: number;
}

export interface BenchmarkClosesQuery {
  asOf: Date;
  limit: number;
}

export interface SaveRecommendationAtomicallyInput<T> {
  accountId: number;
  strategy: Exclude<TradeStrategy, 'MANUAL'>;
  decidedAt: Date;
  decide: (
    state: LockedPaperRecommendationState,
  ) => PaperRecommendationSaveDecision<T>;
}

export interface RecommendationOrderQuery {
  accountId: number;
  strategy: Exclude<TradeStrategy, 'MANUAL'>;
  decidedAt: Date;
}

export interface ExpireDuePendingOrdersResult {
  attempted: number;
  expired: number;
}

export interface EquityCurveQuery {
  accountNames: string[];
  from: Date;
  asOf: Date;
}

// 모의투자 장부(계좌·포지션·주문·기업행동·스냅샷·추천 채점)의 저장과 조회.
// 체결·만료·채점 규칙은 domain/application 에 있고, 여기서는 결정을 어디에 적을지만 고른다.
// 대기 주문 체결 하나만 쓰는 쪽은 더 좁은 PaperOrderLedgerPort 를 쓴다.
export interface PaperTradingRepositoryPort {
  loadRecommendationScoreData(
    input: LoadRecommendationScoreDataInput,
  ): Promise<RecommendationScoreData>;
  findLatestRecommendationScore(
    input: LatestRecommendationScoreQuery,
  ): Promise<RecommendationScoreSummary | null>;
  saveRecommendationScores(
    inputs: SaveRecommendationScoreInput[],
    periodInputs?: SaveRecommendationScorePeriodInput[],
  ): Promise<void>;
  findAccountByName(name: string): Promise<PaperAccountRecord | null>;
  findAllAccounts(): Promise<PaperAccountNamedRecord[]>;
  createAccount(input: CreateAccountInput): Promise<CreatedRecordId>;
  upsertKrTicker(input: UpsertKrTickerInput): Promise<CreatedRecordId>;
  findTickerByCode(code: string): Promise<TickerRecord | null>;
  findPosition(
    accountId: number,
    tickerId: number,
  ): Promise<PaperPositionRecord | null>;
  findPositionsWithTicker(
    accountId: number,
  ): Promise<PaperPositionWithTicker[]>;
  findDelistedPositions(
    input: FindDelistedPositionsInput,
  ): Promise<DelistedPositionRecord[]>;
  applyTradeAtomically(input: ApplyTradeInput): Promise<ApplyTradeResult>;
  applyCorporateActionAtomically(
    input: ApplyCorporateActionInput,
  ): Promise<ApplyCorporateActionResult>;
  findAccountWithCorporateActions(
    accountName: string,
  ): Promise<AccountWithCorporateActions | null>;
  findHoldingLedger(
    accountId: number,
    tickerId: number,
  ): Promise<HoldingLedger>;
  findQuantityAtDate(
    accountId: number,
    tickerId: number,
    asOf: Date,
  ): Promise<MoneyValue>;
  createExitBandOrders(
    input: CreateExitBandOrdersInput,
  ): Promise<CreateExitBandOrdersResult>;
  saveEquitySnapshotWithRevalidatedState<T>(
    accountId: number,
    decide: (state: RevalidatedPaperAccountState) => SnapshotDecision<T>,
  ): Promise<T>;
  findRecentSnapshots(accountId: number, limit: number): Promise<SnapshotRow[]>;
  findLatestValuation(accountId: number): Promise<SnapshotRow | null>;
  findBenchmarkClosesUntil(
    input: BenchmarkClosesQuery,
  ): Promise<BenchmarkCloseRecord[]>;
  saveRecommendationAtomically<T>(
    input: SaveRecommendationAtomicallyInput<T>,
  ): Promise<T>;
  hasOrdersForRecommendation(input: RecommendationOrderQuery): Promise<boolean>;
  findDuePendingOrders(tradeDate: Date): Promise<DuePaperOrderRecord[]>;
  expirePendingOrder(orderId: number, statusReason: string): Promise<boolean>;
  expirePendingOrdersForTickers(
    input: ExpirePendingOrdersForTickersInput,
  ): Promise<number>;
  findDelistedLiquidationTrades(
    tradeDate: Date,
  ): Promise<DelistedLiquidationTradeRecord[]>;
  expireDuePendingOrders(
    tradeDate: Date,
    statusReason: string,
  ): Promise<ExpireDuePendingOrdersResult>;
  findLatestSnapshotBefore(
    accountId: number,
    tradeDate: Date,
  ): Promise<SnapshotRow | null>;
  findEquityCurveWithBenchmark(
    input: EquityCurveQuery,
  ): Promise<EquityCurveWithBenchmark>;
}
