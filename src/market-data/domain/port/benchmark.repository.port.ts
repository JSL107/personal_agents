import { DecimalValue } from '../market-data.type';

export const BENCHMARK_REPOSITORY_PORT = Symbol('BENCHMARK_REPOSITORY_PORT');

export interface BenchmarkCloseWriteInput {
  symbol: string;
  tradeDate: Date;
  close: DecimalValue;
}

// 지수(벤치마크) 종가의 저장과 조회.
export interface BenchmarkRepositoryPort {
  findLatestTradeDate(symbol: string): Promise<Date | null>;
  findOldestTradeDate(symbol: string): Promise<Date | null>;
  upsertCloses(rows: BenchmarkCloseWriteInput[]): Promise<number>;
}
