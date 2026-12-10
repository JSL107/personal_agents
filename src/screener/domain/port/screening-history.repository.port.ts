import { MoneyValue } from '../../../market-data/domain/market-data.type';
import { ScreeningScorecardRow } from '../screening-scorecard';

export const SCREENING_HISTORY_REPOSITORY_PORT = Symbol(
  'SCREENING_HISTORY_REPOSITORY_PORT',
);

export interface ScreeningRunItemInput {
  tickerId: number;
  rank: number;
  score: number;
  // 그날 프롬프트에 실렸는가. 통과 전체를 남기므로 이 값 없이는 "보고도 안 산 것" 과
  // "보여준 적조차 없는 것" 이 한 덩어리가 된다.
  presented: boolean;
  // 레포 관례상 Json 컬럼 입력은 unknown 으로 받고 저장 직전에 좁힌다
  // (paper_order.indicatorSnapshot 과 같은 형태).
  indicatorSnapshot: unknown;
}

export interface SaveScreeningRunInput {
  strategy: string;
  asOf: Date;
  ruleVersion: number;
  // 이 회차를 만든 추천 실행. CLI 로 사람이 확인차 돌린 회차는 null 이다.
  agentRunId: number | null;
  universeCount: number;
  evaluatedCount: number;
  staleCount: number;
  passedCount: number;
  items: ScreeningRunItemInput[];
}

export type SaveScreeningRunOutcome =
  | { saved: true; runId: number; recordedCount: number }
  // 운영 회차가 이미 있어 남기지 않은 경우. 조용히 성공으로 돌리면 호출자가
  // "남았다" 로 오해하므로 이유와 기존 회차를 함께 돌려준다.
  | { saved: false; reason: 'OPERATIONAL_RUN_EXISTS'; runId: number };

export interface UnscoredScreeningItem {
  itemId: number;
  tickerId: number;
}

export interface UnscoredScreeningRun {
  runId: number;
  strategy: string;
  asOf: Date;
  items: UnscoredScreeningItem[];
}

export interface ScreeningOutcomeBarRow {
  tickerId: number;
  tradeDate: Date;
  // Prisma.Decimal 이 구조적으로 만족한다 — domain 은 Prisma 를 import 하지 않는다.
  open: MoneyValue | null;
  close: MoneyValue;
}

export interface SaveScreeningItemOutcomeInput {
  itemId: number;
  horizonDays: number;
  entryTradeDate: Date;
  entryPrice: string;
  horizonTradeDate: Date;
  horizonPrice: string;
  returnPct: string;
}

export interface ScorecardQueryOptions {
  // look-ahead 차단 — 이 날짜 이후에 확정된 성적은 빼고 센다.
  horizonTradeDateMax?: Date;
}

// 스크리닝 회차·항목·채점 결과의 저장과 조회. 판정 규칙은 domain/application 에 있다.
export interface ScreeningHistoryRepositoryPort {
  saveScreeningRun(
    input: SaveScreeningRunInput,
  ): Promise<SaveScreeningRunOutcome>;
  findUnscoredRuns(horizonDays: number): Promise<UnscoredScreeningRun[]>;
  findBarsAfter(
    tickerIds: number[],
    asOf: Date,
  ): Promise<ScreeningOutcomeBarRow[]>;
  saveScreeningItemOutcomes(
    rows: SaveScreeningItemOutcomeInput[],
  ): Promise<number>;
  findScorecardRows(
    horizonDays: number,
    options?: ScorecardQueryOptions,
  ): Promise<ScreeningScorecardRow[]>;
  countScoredBetween(
    horizonDays: number,
    since: Date,
    until: Date,
  ): Promise<number>;
  countRunsPendingOutcome(horizonDays: number): Promise<number>;
}
