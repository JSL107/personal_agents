import { BenchmarkCloseInput } from '../../../paper-trading/domain/shadow-performance';
import { BacktestBar, BacktestTicker } from '../backtest-bar.type';

export const BACKTEST_REPOSITORY_PORT = Symbol('BACKTEST_REPOSITORY_PORT');

// 백테스트 재생이 읽는 과거 데이터(유니버스·일봉·지수 종가). 읽기 전용이다.
export interface BacktestRepositoryPort {
  findUniverse(activeAsOf: Date): Promise<BacktestTicker[]>;
  findBarsInRange(
    tickerIds: number[],
    from: Date,
    to: Date,
  ): Promise<Map<number, BacktestBar[]>>;
  findBenchmarkCloses(from: Date, to: Date): Promise<BenchmarkCloseInput[]>;
}
