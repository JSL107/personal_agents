import { Module } from '@nestjs/common';

import { PrismaModule } from '../prisma/prisma.module';
import { BENCHMARK_REPOSITORY_PORT } from './domain/port/benchmark.repository.port';
import { BROKER_HOLDINGS_PORT } from './domain/port/broker-holdings.port';
import { INVESTOR_FLOW_SOURCE_PORT } from './domain/port/investor-flow-source.port';
import {
  KRX_DELISTING_SOURCE_PORT,
  KRX_LISTING_SOURCE_PORT,
} from './domain/port/krx-source.port';
import { MARKET_DATA_PORT } from './domain/port/market-data.port';
import { MARKET_DATA_REPOSITORY_PORT } from './domain/port/market-data.repository.port';
import { MARKET_INDICATOR_PORT } from './domain/port/market-indicator.port';
import { BenchmarkPrismaRepository } from './infrastructure/benchmark.prisma.repository';
import { KrxDelistingClient } from './infrastructure/krx/krx-delisting.client';
import { KrxListingClient } from './infrastructure/krx/krx-listing.client';
import { MarketDataPrismaRepository } from './infrastructure/market-data.prisma.repository';
import { NaverInvestorFlowClient } from './infrastructure/naver/naver-investor-flow.client';
import { TossApiClient } from './infrastructure/toss/toss-api.client';
import { TossInvestClient } from './infrastructure/toss/toss-invest.client';
import { TossMarketDataClient } from './infrastructure/toss/toss-market-data.client';
import { TossMarketIndicatorClient } from './infrastructure/toss/toss-market-indicator.client';
import { YahooFinanceMarketDataClient } from './infrastructure/yahoo-finance.market-data.client';

@Module({
  imports: [PrismaModule],
  providers: [
    TossApiClient,
    KrxDelistingClient,
    KrxListingClient,
    MarketDataPrismaRepository,
    NaverInvestorFlowClient,
    BenchmarkPrismaRepository,
    // application 이 쓰는 port — 각각 위 클래스와 같은 인스턴스다. 클래스는 다른 모듈의 infrastructure 가 직접 쓴다.
    {
      provide: MARKET_DATA_REPOSITORY_PORT,
      useExisting: MarketDataPrismaRepository,
    },
    {
      provide: BENCHMARK_REPOSITORY_PORT,
      useExisting: BenchmarkPrismaRepository,
    },
    {
      provide: INVESTOR_FLOW_SOURCE_PORT,
      useExisting: NaverInvestorFlowClient,
    },
    { provide: KRX_LISTING_SOURCE_PORT, useExisting: KrxListingClient },
    { provide: KRX_DELISTING_SOURCE_PORT, useExisting: KrxDelistingClient },
    YahooFinanceMarketDataClient,
    { provide: MARKET_DATA_PORT, useClass: TossMarketDataClient },
    {
      provide: MARKET_INDICATOR_PORT,
      useClass: TossMarketIndicatorClient,
    },
    { provide: BROKER_HOLDINGS_PORT, useClass: TossInvestClient },
  ],
  exports: [
    MARKET_DATA_PORT,
    MARKET_INDICATOR_PORT,
    BROKER_HOLDINGS_PORT,
    KrxDelistingClient,
    KrxListingClient,
    MarketDataPrismaRepository,
    NaverInvestorFlowClient,
    BenchmarkPrismaRepository,
    MARKET_DATA_REPOSITORY_PORT,
    BENCHMARK_REPOSITORY_PORT,
    INVESTOR_FLOW_SOURCE_PORT,
    KRX_LISTING_SOURCE_PORT,
    KRX_DELISTING_SOURCE_PORT,
  ],
})
export class MarketDataModule {}
