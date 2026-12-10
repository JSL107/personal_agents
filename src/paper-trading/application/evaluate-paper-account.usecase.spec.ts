import { Prisma } from '@prisma/client';

import { stubOf } from '../../common/testing/stub.helper';
import { DailyBar } from '../../market-data/domain/market-data.type';
import { MarketDataPort } from '../../market-data/domain/port/market-data.port';
import { PrismaService } from '../../prisma/prisma.service';
import { PaperTradingPrismaRepository } from '../infrastructure/paper-trading.prisma.repository';
import { EvaluatePaperAccountUsecase } from './evaluate-paper-account.usecase';

const decimal = (value: string): Prisma.Decimal => new Prisma.Decimal(value);
const date = (value: string): Date => new Date(`${value}T00:00:00.000Z`);

const createBar = (tradeDate: string, close: string): DailyBar => ({
  tradeDate: date(tradeDate),
  close: decimal(close),
  adjClose: decimal(close),
  volume: BigInt(1000),
  currency: 'KRW',
});

const createPosition = (input: {
  tickerId: number;
  code: string;
  quantity: string;
  avgPrice: string;
}) => ({
  id: input.tickerId + 100,
  accountId: 11,
  tickerId: input.tickerId,
  quantity: decimal(input.quantity),
  avgPrice: decimal(input.avgPrice),
  ticker: {
    id: input.tickerId,
    code: input.code,
    market: 'KR',
    marketCountry: 'KR',
    yahooSymbol: null,
    tossSymbol: input.code,
    name: input.code,
    currency: 'KRW',
    exposureRegion: null,
    exposureDirection: 'LONG',
    source: 'TOSS',
    createdAt: new Date(0),
    updatedAt: new Date(0),
  },
});

const createBuyTrade = (input: {
  tickerId: number;
  quantity: string;
  price: string;
}) => ({
  side: 'BUY',
  quantity: decimal(input.quantity),
  price: decimal(input.price),
  fee: decimal('0'),
  tax: decimal('0'),
  tickerId: input.tickerId,
  settlementDate: null,
  tradeDate: date('2026-08-01'),
});

interface EvaluationFixture {
  usecase: EvaluatePaperAccountUsecase;
  marketData: { fetchDailyBars: jest.Mock };
  prisma: {
    $transaction: jest.Mock;
    paperTrade: { findMany: jest.Mock };
    paperEquitySnapshot: {
      upsert: jest.Mock;
      findMany: jest.Mock;
      findFirst: jest.Mock;
    };
    paperPositionSnapshot: {
      deleteMany: jest.Mock;
      createMany: jest.Mock;
    };
    dailyPrice: {
      upsert: jest.Mock;
      create: jest.Mock;
      createMany: jest.Mock;
      findMany: jest.Mock;
      findFirst: jest.Mock;
      findUnique: jest.Mock;
    };
  };
  snapshotTransaction: {
    paperAccount: { update: jest.Mock };
    paperPosition: { findMany: jest.Mock };
    paperTrade: { findMany: jest.Mock };
    paperCorporateAction: { findMany: jest.Mock };
    paperEquitySnapshot: { upsert: jest.Mock };
    paperPositionSnapshot: {
      deleteMany: jest.Mock;
      createMany: jest.Mock;
    };
  };
}

interface TestTrade {
  side: string;
  quantity: Prisma.Decimal;
  price: Prisma.Decimal;
  fee: Prisma.Decimal;
  tax: Prisma.Decimal;
  tickerId: number;
  settlementDate: Date | null;
  // 보유 구간을 가르는 기업행동 대조(`findHoldingLedger`)만 읽는다.
  tradeDate?: Date;
}

const createFixture = (input?: {
  seedAmount?: string;
  cashBalance?: string;
  positions?: ReturnType<typeof createPosition>[];
  trades?: TestTrade[];
  barsBySymbol?: Record<string, DailyBar[]>;
  errorsBySymbol?: Record<string, Error>;
  allAccountNames?: string[];
  missingAccountNames?: string[];
  corporateActions?: {
    kind: 'DIVIDEND';
    tickerId: number;
    cashDelta: Prisma.Decimal;
    quantityDelta: Prisma.Decimal;
    payDate: Date | null;
    exDate?: Date;
  }[];
}): EvaluationFixture => {
  const positions = input?.positions ?? [];
  const trades = input?.trades ?? [];
  const snapshotTransaction = {
    paperAccount: {
      update: jest.fn().mockResolvedValue({
        id: 11,
        seedAmount: decimal(input?.seedAmount ?? '1000000'),
        cashBalance: decimal(input?.cashBalance ?? '1000000'),
      }),
    },
    paperPosition: {
      findMany: jest.fn().mockResolvedValue(positions),
    },
    paperTrade: {
      findMany: jest.fn().mockResolvedValue(trades),
    },
    paperCorporateAction: {
      findMany: jest.fn().mockResolvedValue(input?.corporateActions ?? []),
    },
    paperEquitySnapshot: {
      upsert: jest.fn().mockResolvedValue({ id: 301 }),
    },
    paperPositionSnapshot: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: positions.length }),
    },
  };
  const prisma = {
    paperAccount: {
      findUnique: jest.fn(async (args?: { where?: { name?: string } }) => {
        const name = args?.where?.name;
        if (name && input?.missingAccountNames?.includes(name)) {
          return null;
        }
        return {
          id: 11,
          seedAmount: decimal(input?.seedAmount ?? '1000000'),
          cashBalance: decimal(input?.cashBalance ?? '1000000'),
        };
      }),
      findMany: jest.fn().mockResolvedValue(
        (input?.allAccountNames ?? ['LONG_TERM', 'SWING']).map(
          (name, index) => ({
            id: 11 + index,
            name,
            seedAmount: decimal(input?.seedAmount ?? '1000000'),
            cashBalance: decimal(input?.cashBalance ?? '1000000'),
          }),
        ),
      ),
    },
    paperPosition: {
      findMany: jest.fn().mockResolvedValue(positions),
    },
    paperTrade: {
      findMany: jest.fn().mockResolvedValue(trades),
    },
    paperCorporateAction: {
      findMany: jest.fn().mockResolvedValue(input?.corporateActions ?? []),
    },
    paperEquitySnapshot: {
      upsert: snapshotTransaction.paperEquitySnapshot.upsert,
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    paperPositionSnapshot: {
      deleteMany: snapshotTransaction.paperPositionSnapshot.deleteMany,
      createMany: snapshotTransaction.paperPositionSnapshot.createMany,
    },
    dailyPrice: {
      upsert: jest.fn(),
      create: jest.fn(),
      createMany: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
    },
    $transaction: jest.fn(
      async (
        callback: (client: typeof snapshotTransaction) => Promise<unknown>,
      ) => callback(snapshotTransaction),
    ),
  };
  const marketData = {
    fetchDailyBars: jest.fn(async (symbol: string) => {
      const error = input?.errorsBySymbol?.[symbol];
      if (error) {
        throw error;
      }
      return input?.barsBySymbol?.[symbol] ?? [];
    }),
    fetchUsdKrwRate: jest.fn(),
  };
  const repository = new PaperTradingPrismaRepository(
    stubOf<PrismaService>(prisma),
  );

  return {
    usecase: new EvaluatePaperAccountUsecase(
      repository,
      marketData as MarketDataPort,
    ),
    marketData,
    prisma,
    snapshotTransaction,
  };
};

describe('EvaluatePaperAccountUsecase', () => {
  it('기업행동 원장을 불변식에 반영하고 결제 완료 예수금과 배당 합계를 계산한다', async () => {
    const position = createPosition({
      tickerId: 21,
      code: '005930',
      quantity: '1',
      avgPrice: '100',
    });
    const trade = {
      ...createBuyTrade({ tickerId: 21, quantity: '1', price: '100' }),
      settlementDate: date('2026-08-12'),
    };
    const { usecase } = createFixture({
      seedAmount: '1000',
      cashBalance: '1100',
      positions: [position],
      trades: [trade],
      corporateActions: [
        {
          kind: 'DIVIDEND',
          tickerId: 21,
          cashDelta: decimal('200'),
          quantityDelta: decimal('0'),
          payDate: date('2026-08-10'),
        },
      ],
      barsBySymbol: { '005930': [createBar('2026-08-11', '100')] },
    });

    const result = await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-11T08:40:00.000Z'),
    });

    expect(result.skipped).toBe(false);
    expect(result.settledCash).toBe('1200');
    expect(result.unsettledCash).toBe('-100');
    expect(result.dividendNetTotal).toBe('200');
    expect(result.dividendCount).toBe(1);
    // 지급일이 이미 지난 배당이라 잔고 전액을 매수에 쓸 수 있다.
    expect(result.pendingDividendCash).toBe('0');
    expect(result.pendingDividendCount).toBe(0);
    expect(result.purchasableCash).toBe('1100');
    expect(result.nextDividendPayDate).toBeNull();
    expect(result.invariantViolations).toEqual([]);
  });

  it('포지션 2건을 각각 최신 종가로 평가해 계좌 총액을 합산한다', async () => {
    const positions = [
      createPosition({
        tickerId: 21,
        code: '005930',
        quantity: '10',
        avgPrice: '10000',
      }),
      createPosition({
        tickerId: 22,
        code: '000660',
        quantity: '2',
        avgPrice: '50000',
      }),
    ];
    const { usecase, prisma } = createFixture({
      cashBalance: '800000',
      positions,
      trades: [
        createBuyTrade({ tickerId: 21, quantity: '10', price: '10000' }),
        createBuyTrade({ tickerId: 22, quantity: '2', price: '50000' }),
      ],
      barsBySymbol: {
        '005930': [
          createBar('2026-08-10', '11000'),
          createBar('2026-08-11', '12000'),
        ],
        '000660': [
          createBar('2026-08-10', '55000'),
          createBar('2026-08-11', '60000'),
        ],
      },
    });

    const result = await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-11T08:40:00.000Z'),
    });

    expect(result).toEqual({
      skipped: false,
      tradeDate: '2026-08-11',
      cashBalance: '800000',
      settledCash: '800000',
      unsettledCash: '0',
      dividendNetTotal: '0',
      dividendCount: 0,
      pendingDividendCash: '0',
      pendingDividendCount: 0,
      purchasableCash: '800000',
      nextDividendPayDate: null,
      positionValue: '240000',
      totalValue: '1040000',
      returnRate: '4',
      realizedPnl: '0',
      tradingRealizedPnl: '0',
      unrealizedPnl: '40000',
      previousReturnRate: null,
      previousTradeDate: null,
      benchmarkClose: null,
      positions: [
        {
          tickerId: 21,
          tickerCode: '005930',
          tickerName: '005930',
          quantity: '10',
          avgPrice: '10000',
          price: '12000',
          priceDate: '2026-08-11',
          marketValue: '120000',
          unrealizedPnl: '20000',
          returnRate: '20',
          isStale: false,
        },
        {
          tickerId: 22,
          tickerCode: '000660',
          tickerName: '000660',
          quantity: '2',
          avgPrice: '50000',
          price: '60000',
          priceDate: '2026-08-11',
          marketValue: '120000',
          unrealizedPnl: '20000',
          returnRate: '20',
          isStale: false,
        },
      ],
      unpricedPositions: [],
      positionCount: 2,
      staleTickerCount: 0,
      invariantViolations: [],
      suspiciousJumps: [],
    });
    expect(prisma.paperEquitySnapshot.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          positionValue: '240000',
          totalValue: '1040000',
        }),
      }),
    );
  });

  it('포지션 0건도 KST 실행일에 현금 스냅샷을 적재한다', async () => {
    const { usecase, prisma } = createFixture();

    const result = await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-11T15:30:00.000Z'),
    });

    expect(result).toEqual({
      skipped: false,
      tradeDate: '2026-08-12',
      cashBalance: '1000000',
      settledCash: '1000000',
      unsettledCash: '0',
      dividendNetTotal: '0',
      dividendCount: 0,
      pendingDividendCash: '0',
      pendingDividendCount: 0,
      purchasableCash: '1000000',
      nextDividendPayDate: null,
      positionValue: '0',
      totalValue: '1000000',
      returnRate: '0',
      realizedPnl: '0',
      tradingRealizedPnl: '0',
      unrealizedPnl: '0',
      previousReturnRate: null,
      previousTradeDate: null,
      benchmarkClose: null,
      positions: [],
      unpricedPositions: [],
      positionCount: 0,
      staleTickerCount: 0,
      invariantViolations: [],
      suspiciousJumps: [],
    });
    expect(prisma.paperEquitySnapshot.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          accountId_tradeDate: { accountId: 11, tradeDate: date('2026-08-12') },
        },
        create: expect.objectContaining({
          cashBalance: '1000000',
          positionValue: '0',
          totalValue: '1000000',
        }),
      }),
    );
    expect(prisma.paperPositionSnapshot.createMany).not.toHaveBeenCalled();
  });

  it('봉 거래일이 KST 실행일과 다르면 stale로 표시하고 마지막 종가로 평가한다', async () => {
    const positions = [
      createPosition({
        tickerId: 21,
        code: '005930',
        quantity: '10',
        avgPrice: '10000',
      }),
      createPosition({
        tickerId: 22,
        code: '000660',
        quantity: '2',
        avgPrice: '50000',
      }),
    ];
    const { usecase, prisma } = createFixture({
      cashBalance: '800000',
      positions,
      trades: [
        createBuyTrade({ tickerId: 21, quantity: '10', price: '10000' }),
        createBuyTrade({ tickerId: 22, quantity: '2', price: '50000' }),
      ],
      barsBySymbol: {
        '005930': [createBar('2026-08-10', '11000')],
        '000660': [
          createBar('2026-08-10', '55000'),
          createBar('2026-08-11', '60000'),
        ],
      },
    });

    const result = await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-11T08:40:00.000Z'),
    });

    expect(result.skipped).toBe(false);
    expect(result.staleTickerCount).toBe(1);
    expect(prisma.paperPositionSnapshot.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          tickerId: 21,
          price: '11000',
          priceDate: date('2026-08-10'),
          isStale: true,
        }),
      ]),
    });
  });

  it('시세를 받지 못한 종목이 하나라도 있으면 부분 합계를 적재하지 않고 근거를 반환한다', async () => {
    const positions = [
      createPosition({
        tickerId: 21,
        code: '005930',
        quantity: '10',
        avgPrice: '10000',
      }),
      createPosition({
        tickerId: 22,
        code: '000660',
        quantity: '2',
        avgPrice: '50000',
      }),
    ];
    const { usecase, prisma } = createFixture({
      cashBalance: '800000',
      positions,
      barsBySymbol: {
        '005930': [createBar('2026-08-11', '12000')],
        '000660': [],
      },
    });

    const result = await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-11T08:40:00.000Z'),
    });

    expect(result).toEqual(
      expect.objectContaining({
        skipped: true,
        skipReason: '1개 보유 종목의 평가 시세를 찾을 수 없습니다: 000660',
        cashBalance: '800000',
        positionValue: null,
        totalValue: null,
        returnRate: null,
        realizedPnl: null,
        unrealizedPnl: null,
        positions: [
          expect.objectContaining({
            tickerId: 21,
            tickerCode: '005930',
            price: '12000',
            marketValue: '120000',
          }),
        ],
        unpricedPositions: [
          {
            tickerId: 22,
            tickerCode: '000660',
            tickerName: '000660',
            quantity: '2',
            avgPrice: '50000',
          },
        ],
      }),
    );
    expect(prisma.paperEquitySnapshot.upsert).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('종목 시세 조회가 실패해도 unpriced로 분류하고 부분 스냅샷을 적재하지 않는다', async () => {
    const position = createPosition({
      tickerId: 21,
      code: '005930',
      quantity: '10',
      avgPrice: '10000',
    });
    const { usecase, prisma } = createFixture({
      cashBalance: '900000',
      positions: [position],
      errorsBySymbol: { '005930': new Error('upstream timeout') },
    });

    const result = await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-11T08:40:00.000Z'),
    });

    expect(result.skipped).toBe(true);
    expect(result.unpricedPositions).toEqual([
      expect.objectContaining({ tickerId: 21, tickerCode: '005930' }),
    ]);
    expect(prisma.paperEquitySnapshot.upsert).not.toHaveBeenCalled();
  });

  it('휴장일처럼 모든 포지션이 stale이면 다른 검증 전에 스냅샷을 건너뛴다', async () => {
    const positions = [
      createPosition({
        tickerId: 21,
        code: '005930',
        quantity: '10',
        avgPrice: '10000',
      }),
      createPosition({
        tickerId: 22,
        code: '000660',
        quantity: '2',
        avgPrice: '50000',
      }),
    ];
    const { usecase, prisma } = createFixture({
      cashBalance: '123',
      positions,
      barsBySymbol: {
        '005930': [createBar('2026-08-08', '5000')],
        '000660': [createBar('2026-08-08', '25000')],
      },
    });

    const result = await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-09T08:40:00.000Z'),
    });

    expect(result).toEqual({
      skipped: true,
      skipReason: '모든 보유 종목의 시세가 실행일보다 오래되었습니다.',
      tradeDate: '2026-08-09',
      cashBalance: '123',
      settledCash: '123',
      unsettledCash: '0',
      dividendNetTotal: '0',
      dividendCount: 0,
      pendingDividendCash: '0',
      pendingDividendCount: 0,
      purchasableCash: '123',
      nextDividendPayDate: null,
      positionValue: null,
      totalValue: null,
      returnRate: null,
      realizedPnl: null,
      unrealizedPnl: null,
      benchmarkClose: null,
      positions: [
        expect.objectContaining({
          tickerId: 21,
          tickerCode: '005930',
          price: '5000',
          marketValue: '50000',
          unrealizedPnl: '-50000',
          returnRate: '-50',
          isStale: true,
        }),
        expect.objectContaining({
          tickerId: 22,
          tickerCode: '000660',
          price: '25000',
          marketValue: '50000',
          unrealizedPnl: '-50000',
          returnRate: '-50',
          isStale: true,
        }),
      ],
      unpricedPositions: [],
      positionCount: 2,
      staleTickerCount: 2,
      invariantViolations: [],
      suspiciousJumps: [],
    });
    expect(prisma.paperEquitySnapshot.upsert).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.paperTrade.findMany).not.toHaveBeenCalled();
  });

  it('불변식 위반이면 스냅샷을 적재하지 않는다', async () => {
    const position = createPosition({
      tickerId: 21,
      code: '005930',
      quantity: '10',
      avgPrice: '10000',
    });
    const { usecase, prisma } = createFixture({
      positions: [position],
      barsBySymbol: {
        '005930': [
          createBar('2026-08-10', '11000'),
          createBar('2026-08-11', '12000'),
        ],
      },
    });

    const result = await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-11T08:40:00.000Z'),
    });

    expect(result.skipped).toBe(true);
    expect(result.cashBalance).toBe('1000000');
    expect(result.positions).toEqual([
      expect.objectContaining({
        tickerId: 21,
        tickerCode: '005930',
        quantity: '10',
        price: '12000',
      }),
    ]);
    expect(result.invariantViolations).toEqual([
      '종목 21 수량 불일치: 원장 기준 0주, 실제 10주',
    ]);
    expect(result.suspiciousJumps).toEqual([]);
    expect(prisma.paperEquitySnapshot.upsert).not.toHaveBeenCalled();
  });

  it('분할 의심 가격 점프가 있으면 불변식 검사 전에 스냅샷을 차단한다', async () => {
    const position = createPosition({
      tickerId: 21,
      code: '005930',
      quantity: '10',
      avgPrice: '10000',
    });
    const { usecase, prisma } = createFixture({
      cashBalance: '123',
      positions: [position],
      barsBySymbol: {
        '005930': [
          createBar('2026-08-10', '10000'),
          createBar('2026-08-11', '5000'),
        ],
      },
    });

    const result = await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-11T08:40:00.000Z'),
    });

    expect(result.skipped).toBe(true);
    expect(result.cashBalance).toBe('123');
    expect(result.positions).toEqual([
      expect.objectContaining({
        tickerId: 21,
        tickerCode: '005930',
        quantity: '10',
        price: '5000',
      }),
    ]);
    expect(result.suspiciousJumps).toEqual([
      '005930(005930) 가격이 전일 대비 0.5배로 변했습니다 — ' +
        '하루 가격제한(±30%) 밖이라 분할·병합·배당락 또는 시세 오류로 봅니다.',
    ]);
    expect(result.invariantViolations).toEqual([]);
    expect(prisma.paperEquitySnapshot.upsert).not.toHaveBeenCalled();
    expect(prisma.paperTrade.findMany).not.toHaveBeenCalled();
  });

  // 2026-08-28 코람코더원리츠 특별배당락(10,930원 → 2,290원 기준가)의 다음 거래일 재현.
  // 전일 대비 변동은 정상이라 가격 점프 판정을 통과하지만, 배당이 장부에 들어오기 전이면
  // 계좌 총액에서 배당금만큼이 빠진 채 적재된다.
  const exDividendNextDay = {
    position: createPosition({
      tickerId: 178,
      code: '417310',
      quantity: '182',
      avgPrice: '10880',
    }),
    trade: {
      ...createBuyTrade({ tickerId: 178, quantity: '182', price: '10880' }),
      tradeDate: date('2026-08-24'),
    },
    bars: {
      '417310': [
        createBar('2026-08-28', '2335'),
        createBar('2026-08-31', '2355'),
      ],
    },
    executedAt: new Date('2026-08-31T08:40:00.000Z'),
  };

  it('평단 대비 ±50% 를 넘는 종목에 기업행동 기록이 없으면 스냅샷을 적재하지 않는다', async () => {
    const { usecase, snapshotTransaction } = createFixture({
      seedAmount: '2000000',
      cashBalance: '19840',
      positions: [exDividendNextDay.position],
      trades: [exDividendNextDay.trade],
      barsBySymbol: exDividendNextDay.bars,
    });

    const result = await usecase.execute({
      accountName: 'LONG_TERM',
      executedAt: exDividendNextDay.executedAt,
    });

    expect(result.skipped).toBe(true);
    expect(result.totalValue).toBeNull();
    expect(result.invariantViolations).toEqual([]);
    expect(result.suspiciousJumps).toHaveLength(1);
    expect(result.suspiciousJumps[0]).toContain('417310(417310)');
    expect(result.suspiciousJumps[0]).toContain('-78.35%');
    expect(
      snapshotTransaction.paperEquitySnapshot.upsert,
    ).not.toHaveBeenCalled();
  });

  it('기업행동을 장부에 반영한 종목은 평단 대비 폭이 커도 정상 적재한다', async () => {
    // 배당은 평단을 바꾸지 않는다. 총액은 현금 + 수량 × 현재가라 배당이 현금에 들어온
    // 뒤에는 맞는 값이고, 여기서 막으면 그 종목을 파는 날까지 스냅샷이 끊긴다.
    const { usecase, snapshotTransaction } = createFixture({
      seedAmount: '2000000',
      cashBalance: '1350159',
      positions: [exDividendNextDay.position],
      trades: [exDividendNextDay.trade],
      corporateActions: [
        {
          kind: 'DIVIDEND',
          tickerId: 178,
          cashDelta: decimal('1330319'),
          quantityDelta: decimal('0'),
          payDate: date('2026-11-27'),
          exDate: date('2026-08-28'),
        },
      ],
      barsBySymbol: exDividendNextDay.bars,
    });

    const result = await usecase.execute({
      accountName: 'LONG_TERM',
      executedAt: exDividendNextDay.executedAt,
    });

    expect(result.skipped).toBe(false);
    expect(result.totalValue).toBe('1778769');
    expect(snapshotTransaction.paperEquitySnapshot.upsert).toHaveBeenCalled();
  });

  it('같은 종목의 앞선 배당이 반영돼 있어도 괴리를 설명하지 못하면 적재하지 않는다', async () => {
    // 종목에 기록이 있는지만 보면 이 작은 배당이 특별배당의 미반영을 가린다.
    const { usecase, snapshotTransaction } = createFixture({
      seedAmount: '2000000',
      cashBalance: '22840',
      positions: [exDividendNextDay.position],
      trades: [exDividendNextDay.trade],
      corporateActions: [
        {
          kind: 'DIVIDEND',
          tickerId: 178,
          cashDelta: decimal('3000'),
          quantityDelta: decimal('0'),
          payDate: date('2026-09-30'),
          exDate: date('2026-08-26'),
        },
      ],
      barsBySymbol: exDividendNextDay.bars,
    });

    const result = await usecase.execute({
      accountName: 'LONG_TERM',
      executedAt: exDividendNextDay.executedAt,
    });

    expect(result.skipped).toBe(true);
    expect(result.suspiciousJumps).toHaveLength(1);
    expect(
      snapshotTransaction.paperEquitySnapshot.upsert,
    ).not.toHaveBeenCalled();
  });

  it('같은 KST 거래일 재실행은 총계와 포지션 스냅샷을 단일 transaction에서 덮어쓴다', async () => {
    const position = createPosition({
      tickerId: 21,
      code: '005930',
      quantity: '10',
      avgPrice: '10000',
    });
    const { usecase, prisma } = createFixture({
      cashBalance: '900000',
      positions: [position],
      trades: [
        createBuyTrade({ tickerId: 21, quantity: '10', price: '10000' }),
      ],
      barsBySymbol: {
        '005930': [
          createBar('2026-08-10', '11000'),
          createBar('2026-08-11', '12000'),
        ],
      },
    });

    await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-11T08:40:00.000Z'),
    });
    await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-11T09:10:00.000Z'),
    });

    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(prisma.paperEquitySnapshot.upsert).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          accountId_tradeDate: { accountId: 11, tradeDate: date('2026-08-11') },
        },
        create: expect.objectContaining({
          totalValue: '1020000',
          isBackfilled: false,
        }),
        update: expect.objectContaining({
          totalValue: '1020000',
          isBackfilled: false,
        }),
      }),
    );
    expect(prisma.paperPositionSnapshot.deleteMany).toHaveBeenCalledTimes(2);
    expect(prisma.paperPositionSnapshot.deleteMany).toHaveBeenNthCalledWith(2, {
      where: { snapshotId: 301 },
    });
    expect(prisma.paperPositionSnapshot.createMany).toHaveBeenCalledTimes(2);
    expect(prisma.paperPositionSnapshot.createMany).toHaveBeenNthCalledWith(2, {
      data: [expect.objectContaining({ snapshotId: 301, tickerId: 21 })],
    });
  });

  it('모든 종목 시세를 최신과 직전 2봉, 미조정 가격으로 조회한다', async () => {
    const position = createPosition({
      tickerId: 21,
      code: '005930',
      quantity: '10',
      avgPrice: '10000',
    });
    const { usecase, marketData } = createFixture({
      cashBalance: '900000',
      positions: [position],
      trades: [
        createBuyTrade({ tickerId: 21, quantity: '10', price: '10000' }),
      ],
      barsBySymbol: {
        '005930': [
          createBar('2026-08-10', '11000'),
          createBar('2026-08-11', '12000'),
        ],
      },
    });

    await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-11T08:40:00.000Z'),
    });

    expect(marketData.fetchDailyBars).toHaveBeenCalledWith('005930', 2, {
      adjusted: false,
    });
  });

  it('공유 rate limiter가 경쟁하지 않도록 종목 시세를 순차 조회한다', async () => {
    const positions = [
      createPosition({
        tickerId: 21,
        code: '005930',
        quantity: '10',
        avgPrice: '10000',
      }),
      createPosition({
        tickerId: 22,
        code: '000660',
        quantity: '2',
        avgPrice: '50000',
      }),
    ];
    const { usecase, marketData } = createFixture({
      cashBalance: '800000',
      positions,
      trades: [
        createBuyTrade({ tickerId: 21, quantity: '10', price: '10000' }),
        createBuyTrade({ tickerId: 22, quantity: '2', price: '50000' }),
      ],
    });
    let activeRequestCount = 0;
    let maximumActiveRequestCount = 0;
    marketData.fetchDailyBars.mockImplementation(async () => {
      activeRequestCount += 1;
      maximumActiveRequestCount = Math.max(
        maximumActiveRequestCount,
        activeRequestCount,
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      activeRequestCount -= 1;
      return [
        createBar('2026-08-10', '10000'),
        createBar('2026-08-11', '11000'),
      ];
    });

    await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-11T08:40:00.000Z'),
    });

    expect(maximumActiveRequestCount).toBe(1);
  });

  it('저장 직전 포지션 종목 집합이 달라지면 스냅샷을 적재하지 않는다', async () => {
    const position = createPosition({
      tickerId: 21,
      code: '005930',
      quantity: '10',
      avgPrice: '10000',
    });
    const { usecase, prisma, snapshotTransaction } = createFixture({
      cashBalance: '900000',
      positions: [position],
      trades: [
        createBuyTrade({ tickerId: 21, quantity: '10', price: '10000' }),
      ],
      barsBySymbol: {
        '005930': [
          createBar('2026-08-10', '11000'),
          createBar('2026-08-11', '12000'),
        ],
      },
    });
    snapshotTransaction.paperPosition.findMany.mockResolvedValue([
      position,
      createPosition({
        tickerId: 22,
        code: '000660',
        quantity: '1',
        avgPrice: '50000',
      }),
    ]);

    const result = await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-11T08:40:00.000Z'),
    });

    expect(result.skipped).toBe(true);
    expect(result.skipReason).toContain('시세 조회 중 계좌 상태가 변경');
    expect(prisma.paperEquitySnapshot.upsert).not.toHaveBeenCalled();
  });

  it('저장 직전 현금만 달라져도 스냅샷을 적재하지 않는다', async () => {
    const position = createPosition({
      tickerId: 21,
      code: '005930',
      quantity: '10',
      avgPrice: '10000',
    });
    const { usecase, prisma, snapshotTransaction } = createFixture({
      cashBalance: '900000',
      positions: [position],
      trades: [
        createBuyTrade({ tickerId: 21, quantity: '10', price: '10000' }),
      ],
      barsBySymbol: {
        '005930': [
          createBar('2026-08-10', '11000'),
          createBar('2026-08-11', '12000'),
        ],
      },
    });
    snapshotTransaction.paperAccount.update.mockResolvedValue({
      id: 11,
      seedAmount: decimal('1000000'),
      cashBalance: decimal('899999'),
    });

    const result = await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-11T08:40:00.000Z'),
    });

    expect(result.skipped).toBe(true);
    expect(result.skipReason).toContain('시세 조회 중 계좌 상태가 변경');
    expect(prisma.paperEquitySnapshot.upsert).not.toHaveBeenCalled();
  });

  it('저장 직전 포지션 종목 집합과 현금이 같으면 정상 적재한다', async () => {
    const position = createPosition({
      tickerId: 21,
      code: '005930',
      quantity: '10',
      avgPrice: '10000',
    });
    const { usecase, prisma } = createFixture({
      cashBalance: '900000',
      positions: [position],
      trades: [
        createBuyTrade({ tickerId: 21, quantity: '10', price: '10000' }),
      ],
      barsBySymbol: {
        '005930': [
          createBar('2026-08-10', '11000'),
          createBar('2026-08-11', '12000'),
        ],
      },
    });

    const result = await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-11T08:40:00.000Z'),
    });

    expect(result.skipped).toBe(false);
    expect(prisma.paperEquitySnapshot.upsert).toHaveBeenCalledTimes(1);
  });

  it('평가 중 DailyPrice를 읽거나 쓰지 않는다', async () => {
    const position = createPosition({
      tickerId: 21,
      code: '005930',
      quantity: '10',
      avgPrice: '10000',
    });
    const { usecase, prisma } = createFixture({
      cashBalance: '900000',
      positions: [position],
      trades: [
        createBuyTrade({ tickerId: 21, quantity: '10', price: '10000' }),
      ],
      barsBySymbol: {
        '005930': [
          createBar('2026-08-10', '11000'),
          createBar('2026-08-11', '12000'),
        ],
      },
    });

    const result = await usecase.execute({
      accountName: 'DEFAULT',
      executedAt: new Date('2026-08-11T08:40:00.000Z'),
    });

    expect(result.skipped).toBe(false);
    expect(prisma.paperEquitySnapshot.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.dailyPrice.upsert).not.toHaveBeenCalled();
    expect(prisma.dailyPrice.create).not.toHaveBeenCalled();
    expect(prisma.dailyPrice.createMany).not.toHaveBeenCalled();
    expect(prisma.dailyPrice.findMany).not.toHaveBeenCalled();
    expect(prisma.dailyPrice.findFirst).not.toHaveBeenCalled();
    expect(prisma.dailyPrice.findUnique).not.toHaveBeenCalled();
  });

  // executeAll — 평가 대상 계좌를 호출자가 지목하던 동안 추천이 매매하는 전략 계좌가
  // 평가에서 조용히 빠졌다. 이름을 아는 쪽을 repository 하나로 남기는 계약을 고정한다.
  describe('executeAll', () => {
    it('등록된 모든 계좌를 이름과 함께 평가한다', async () => {
      const { usecase } = createFixture({
        allAccountNames: ['LONG_TERM', 'SWING'],
      });

      const result = await usecase.executeAll(
        new Date('2026-08-11T08:40:00.000Z'),
      );

      expect(result.accounts.map((entry) => entry.accountName)).toEqual([
        'LONG_TERM',
        'SWING',
      ]);
      expect(
        result.accounts.every(
          (entry) =>
            entry.evaluation?.skipped === false && entry.failureReason === null,
        ),
      ).toBe(true);
    });

    it('계좌가 없으면 빈 결과를 반환한다', async () => {
      const { usecase } = createFixture({ allAccountNames: [] });

      const result = await usecase.executeAll(
        new Date('2026-08-11T08:40:00.000Z'),
      );

      expect(result.accounts).toEqual([]);
    });

    it('계좌 하나가 실패해도 나머지 계좌를 평가하고 사유를 남긴다', async () => {
      const { usecase } = createFixture({
        allAccountNames: ['LONG_TERM', 'SWING'],
        missingAccountNames: ['SWING'],
      });

      const result = await usecase.executeAll(
        new Date('2026-08-11T08:40:00.000Z'),
      );

      expect(result.accounts[0].evaluation).not.toBeNull();
      expect(result.accounts[1]).toEqual({
        accountName: 'SWING',
        evaluation: null,
        failureReason: '가상 매매 계좌를 찾을 수 없습니다: SWING',
      });
    });
  });
});
