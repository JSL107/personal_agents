import { HoldingChangeKind, HoldingPosition } from '../holding-change';

// 증권사 잔고 동기화(SyncHoldingsUsecase)가 쓰는 저장소 기능만 모은 port.
// 구현은 StockMonitorPrismaRepository 하나이고, 감시·채점 등 다른 사용처는 그 클래스를 직접 쓴다.
export const HOLDING_SYNC_REPOSITORY_PORT = Symbol(
  'HOLDING_SYNC_REPOSITORY_PORT',
);

export interface RecordedHoldingChange {
  tickerId: number;
  kind: HoldingChangeKind;
  previousQuantity: string | null;
  quantity: string;
  previousAvgPrice: string | null;
  avgPrice: string;
  currency: string;
  effectiveDate: Date;
  fingerprint: string;
}

export interface BrokerTickerInput {
  code: string;
  market: string;
  marketCountry: string;
  tossSymbol: string;
  name: string;
  currency: string;
}

export interface HoldingWriteInput {
  tickerId: number;
  effectiveDate: Date;
  quantity: string;
  avgPrice: string;
  currency: string;
}

export interface HoldingSyncRepositoryPort {
  // 동기화 직전의 잔고 상태. 수량 0 행을 걸러 "보유 중인 것"만 돌려준다.
  findCurrentBrokerHoldings(): Promise<HoldingPosition[]>;
  upsertTickerFromBroker(input: BrokerTickerInput): Promise<number>;
  upsertHolding(input: HoldingWriteInput): Promise<void>;
  recordHoldingChanges(changes: RecordedHoldingChange[]): Promise<void>;
}
