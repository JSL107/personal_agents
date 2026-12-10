import { Prisma } from '@prisma/client';

import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import { TriggerType } from '../../../agent-run/domain/agent-run.type';
import { stubOf } from '../../../common/testing/stub.helper';
import {
  HolidayCalendar,
  holidayCalendarOf,
} from '../../../holiday/domain/business-calendar';
import { ModelRouterUsecase } from '../../../model-router/application/model-router.usecase';
import { ModelProviderName } from '../../../model-router/domain/model-router.type';
import { OpenPaperAccountUsecase } from '../../../paper-trading/application/open-paper-account.usecase';
import { PaperTradingRepositoryPort } from '../../../paper-trading/domain/port/paper-trading.repository.port';
import { CorporateActionKind } from '../../../paper-trading/domain/port/paper-trading.repository.port';
import { BuildScreeningScorecardUsecase } from '../../../screener/application/build-screening-scorecard.usecase';
import { ScreenUniverseUsecase } from '../../../screener/application/screen-universe.usecase';
import { ResolveStrategyParametersUsecase } from '../../../strategy-parameter/application/resolve-strategy-parameters.usecase';
import {
  GeneratePaperRecommendationUsecase,
  PaperRecommendationSuccess,
} from './generate-paper-recommendation.usecase';

const decidedAt = new Date('2026-08-13T07:00:00.000Z');

const indicators = {
  close: 10_000,
  ma5: 9_500,
  ma20: 9_000,
  ma60: 8_500,
  ma120: 8_000,
  isAligned: true,
  volumeSurge: 2,
  return1d: 0,
  return1m: 5,
  return3m: 8,
  return6m: 12,
  high200Position: 0.95,
  volatility20: 15,
  turnover60: 800_000_000,
  highFallbackBarCount: 0,
  barCount: 200,
  investorFlow20: null,
};

describe('GeneratePaperRecommendationUsecase', () => {
  const screenUniverse = stubOf<jest.Mocked<ScreenUniverseUsecase>>({
    execute: jest.fn(),
  });
  const openPaperAccount = stubOf<jest.Mocked<OpenPaperAccountUsecase>>({
    execute: jest.fn(),
  });
  const repository = stubOf<jest.Mocked<PaperTradingRepositoryPort>>({
    findAccountByName: jest.fn(),
    findPositionsWithTicker: jest.fn(),
    findLatestValuation: jest.fn(),
    findLatestRecommendationScore: jest.fn(),
    findAccountWithCorporateActions: jest.fn(),
    saveRecommendationAtomically: jest.fn(),
    findBenchmarkClosesUntil: jest.fn(),
  });
  const modelRouter = stubOf<jest.Mocked<ModelRouterUsecase>>({
    route: jest.fn(),
  });
  const agentRunService = stubOf<jest.Mocked<AgentRunService>>({
    execute: jest.fn(),
  });
  const strategyParameters = stubOf<
    jest.Mocked<ResolveStrategyParametersUsecase>
  >({
    execute: jest.fn(),
  });
  const screeningScorecard = stubOf<
    jest.Mocked<BuildScreeningScorecardUsecase>
  >({
    findSelectionGap: jest.fn(),
  });
  // 공휴일 없는 달력. `jest.fn` 이 아니라서 `resetAllMocks` 에 지워지지 않는다.
  const loadNoHolidays = async (): Promise<HolidayCalendar> =>
    holidayCalendarOf([]);
  const holidayCalendar = { load: loadNoHolidays };
  // 실제 시스템 프롬프트는 run 안의 갱신으로만 남으므로, 그 인자를 볼 수 있게 참조를 둔다.
  const updateInputSnapshot = jest.fn();
  const recordModelResponse = jest.fn();

  let usecase: GeneratePaperRecommendationUsecase;

  beforeEach(() => {
    jest.resetAllMocks();
    // 기본값은 "계좌를 못 찾음" 이다. 기업행동이 없는 계좌에서 이 조회가 무엇을 반환하든
    // 여력은 잔고와 같으므로, 미수 배당을 다루는 회차만 아래에서 따로 지정한다.
    repository.findAccountWithCorporateActions.mockResolvedValue(null);
    usecase = new GeneratePaperRecommendationUsecase(
      screenUniverse,
      openPaperAccount,
      repository,
      modelRouter,
      agentRunService,
      strategyParameters,
      holidayCalendar,
      screeningScorecard,
    );
    // 활성 행이 코드 상수와 같은 상태가 기본이다 — 이 PR 은 값을 옮긴 것이지 바꾼 것이 아니다.
    strategyParameters.execute.mockResolvedValue({
      exitBand: { takeProfitPercent: 10, stopLossPercent: -5 },
      minimumTurnover60: 500_000_000,
      maximumWeightPercent: 20,
    });
    repository.findAccountByName.mockImplementation(async (accountName) => {
      const opened = openPaperAccount.execute.mock.calls.some(
        ([command]) => command.accountName === accountName,
      );
      return opened
        ? {
            id: 41,
            seedAmount: new Prisma.Decimal('10000000'),
            cashBalance: new Prisma.Decimal('10000000'),
          }
        : null;
    });
    openPaperAccount.execute.mockResolvedValue({
      accountId: 41,
      seedAmount: '10000000',
      cashBalance: '10000000',
    });
    // 기본값은 지수 종가 없음 → 국면 UNKNOWN(게이트 미적용). 게이트를 다루는 회차만 따로 지정한다.
    repository.findBenchmarkClosesUntil.mockResolvedValue([]);
    repository.findPositionsWithTicker.mockResolvedValue([]);
    repository.findLatestValuation.mockResolvedValue(null);
    repository.findLatestRecommendationScore.mockResolvedValue(null);
    screeningScorecard.findSelectionGap.mockResolvedValue({
      horizonDays: 5,
      gapPct: 2.1,
      gapRunCount: 12,
    });
    screenUniverse.execute.mockImplementation(async ({ strategy }) => ({
      strategy,
      ruleVersion: 2,
      universeCount: 2,
      evaluatedCount: 2,
      staleCount: 0,
      passedCount: 1,
      highFallbackCount: 0,
      asOf: '2026-08-13',
      recordOutcome: null,
      includedIndicators: [],
      stocks: [
        {
          tickerId: 71,
          code: '000660',
          name: 'SK하이닉스',
          krxMarket: 'KOSPI',
          sector: '전기전자',
          score: 98,
          indicators,
        },
      ],
    }));
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({
        sells: [],
        buys: [{ code: '000660', reason: '추세 우위' }],
      }),
      modelUsed: 'codex-cli',
      provider: ModelProviderName.CHATGPT,
    });
    agentRunService.execute.mockImplementation(async (input) => {
      const execution = await input.run({
        agentRunId: 99,
        updateInputSnapshot,
        recordModelResponse,
      });
      return {
        result: execution.result,
        modelUsed: execution.modelUsed,
        agentRunId: 99,
      };
    });
    repository.saveRecommendationAtomically.mockImplementation(
      async ({ decide }) =>
        decide({
          account: {
            id: 41,
            seedAmount: new Prisma.Decimal('10000000'),
            cashBalance: new Prisma.Decimal('10000000'),
          },
          positions: [],
          latestValuation: null,
          existingOrders: [],
          corporateActions: [],
        }).result,
    );
  });

  it('계좌가 없으면 전략별 1,000만원 계좌를 만든다', async () => {
    await usecase.execute({ decidedAt });

    expect(openPaperAccount.execute).toHaveBeenCalledTimes(2);
    expect(openPaperAccount.execute).toHaveBeenNthCalledWith(1, {
      accountName: 'LONG_TERM',
      seedAmount: '10000000',
      openedAt: decidedAt,
    });
    expect(openPaperAccount.execute).toHaveBeenNthCalledWith(2, {
      accountName: 'SWING',
      seedAmount: '10000000',
      openedAt: decidedAt,
    });
  });

  it('기존 전략 계좌를 재사용한다', async () => {
    repository.findAccountByName
      .mockResolvedValueOnce({
        id: 11,
        seedAmount: new Prisma.Decimal('10000000'),
        cashBalance: new Prisma.Decimal('8000000'),
      })
      .mockResolvedValueOnce({
        id: 12,
        seedAmount: new Prisma.Decimal('10000000'),
        cashBalance: new Prisma.Decimal('7000000'),
      });

    await usecase.execute({ decidedAt });

    expect(openPaperAccount.execute).not.toHaveBeenCalled();
    expect(repository.findPositionsWithTicker).toHaveBeenNthCalledWith(1, 11);
    expect(repository.findPositionsWithTicker).toHaveBeenNthCalledWith(2, 12);
  });

  it('전략마다 정확히 한 번 screen하고 LLM route 한다', async () => {
    await usecase.execute({ decidedAt });

    expect(screenUniverse.execute).toHaveBeenCalledTimes(2);
    // 운영 회차는 원장에 남는다 — record 가 빠지면 그날 무엇을 보여줬는지가 사라진다.
    expect(screenUniverse.execute).toHaveBeenNthCalledWith(1, {
      strategy: 'LONG_TERM',
      limit: 20,
      includeTickerIds: [],
      record: { agentRunId: expect.any(Number) },
      minimumTurnover60: 500_000_000,
    });
    expect(screenUniverse.execute).toHaveBeenNthCalledWith(2, {
      strategy: 'SWING',
      limit: 20,
      includeTickerIds: [],
      record: { agentRunId: expect.any(Number) },
      minimumTurnover60: 500_000_000,
    });
    expect(modelRouter.route).toHaveBeenCalledTimes(2);
  });

  it('prompt와 ruleVersion을 strategy AgentRun inputSnapshot에 남긴다', async () => {
    await usecase.execute({ decidedAt });

    // 초기 스냅샷은 파라미터를 해소하기 전이라 이 회차의 시스템 프롬프트를 아직 모른다.
    // prompt·ruleVersion 과 같은 자리이고, 실제 값은 run 안의 갱신으로 채워진다.
    expect(agentRunService.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        agentType: 'PAPER_RECOMMEND',
        triggerType: TriggerType.AUTOPILOT_PAPER_RECOMMEND_CRON,
        inputSnapshot: expect.objectContaining({
          strategy: 'LONG_TERM',
          decidedAt: decidedAt.toISOString(),
          systemPrompt: null,
        }),
      }),
    );
    expect(updateInputSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        strategy: 'LONG_TERM',
        systemPrompt: expect.stringContaining('한국 주식 모의투자 추천'),
        purchasableCash: 10_000_000,
        ruleVersion: expect.any(Number),
      }),
    );
    expect(modelRouter.route).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({
          prompt: expect.not.stringContaining('매수 가능 현금'),
        }),
      }),
    );
  });

  // `ruleVersion` 은 스크리너 규칙의 버전이라 파라미터를 바꿔도 움직이지 않는다. 값이
  // 바뀌기 시작하면 두 회차를 가를 축이 이 스냅샷뿐이므로, 실제로 쓴 값이 실려야 한다.
  it('그 회차가 쓴 파라미터를 입력 스냅샷에 남긴다', async () => {
    strategyParameters.execute.mockResolvedValue({
      exitBand: { takeProfitPercent: 30, stopLossPercent: -15 },
      minimumTurnover60: 300_000_000,
      maximumWeightPercent: 12.5,
    });

    await usecase.execute({ strategies: ['LONG_TERM'], decidedAt });

    expect(updateInputSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        parameters: {
          minimumTurnover60: 300_000_000,
          maximumWeightPercent: 12.5,
          exitTakeProfitPercent: 30,
          exitStopLossPercent: -15,
        },
      }),
    );
  });

  it('모델 응답 원문을 가공 없이 실행 원장에 남긴다', async () => {
    const raw =
      '```json\n{"sells":[],"buys":[{"code":"000660","reason":"추세 우위","weightPercent":15}]}\n```';
    modelRouter.route.mockResolvedValueOnce({
      text: raw,
      modelUsed: 'codex-cli',
      provider: ModelProviderName.CHATGPT,
    });

    await usecase.execute({ strategies: ['SWING'], decidedAt });

    // 코드펜스·파서가 버리는 weightPercent 까지 그대로 — output 에는 남지 않는 부분이다.
    expect(recordModelResponse).toHaveBeenCalledWith(raw);
  });

  it('파싱이 실패한 회차도 파싱 전에 원문을 남긴다', async () => {
    modelRouter.route.mockResolvedValueOnce({
      text: '오늘은 추천하지 않습니다.',
      modelUsed: 'codex-cli',
      provider: ModelProviderName.CHATGPT,
    });

    const result = await usecase.execute({
      strategies: ['SWING'],
      decidedAt,
    });

    expect(result.failed).toEqual([
      {
        strategy: 'SWING',
        message: '모델 응답을 JSON으로 파싱하지 못했습니다.',
      },
    ]);
    expect(recordModelResponse).toHaveBeenCalledWith(
      '오늘은 추천하지 않습니다.',
    );
    expect(repository.saveRecommendationAtomically).not.toHaveBeenCalled();
  });

  it('screen 실패도 AgentRun 내부에서 FAILED 처리되도록 run callback 안에서 실행한다', async () => {
    screenUniverse.execute.mockRejectedValueOnce(new Error('screen failed'));
    agentRunService.execute.mockImplementationOnce(async (input) => {
      expect(screenUniverse.execute).not.toHaveBeenCalled();
      await input.run({
        agentRunId: 99,
        updateInputSnapshot: jest.fn(),
        recordModelResponse: jest.fn(),
      });
      throw new Error('unreachable');
    });

    const result = await usecase.execute({
      strategies: ['LONG_TERM'],
      decidedAt,
    });

    expect(result.failed).toEqual([
      { strategy: 'LONG_TERM', message: 'screen failed' },
    ]);
  });

  // 달력을 run 밖에서 읽으면 조회 실패가 실행 원장에 남지 않고 회차가 통째로 사라진다.
  it('달력 조회 실패도 AgentRun 내부에서 FAILED 처리되도록 run callback 안에서 읽는다', async () => {
    holidayCalendar.load = async () => {
      throw new Error('달력 조회 실패');
    };
    try {
      const result = await usecase.execute({
        strategies: ['LONG_TERM'],
        decidedAt,
      });

      expect(agentRunService.execute).toHaveBeenCalledTimes(1);
      expect(result.failed).toEqual([
        { strategy: 'LONG_TERM', message: '달력 조회 실패' },
      ]);
    } finally {
      holidayCalendar.load = loadNoHolidays;
    }
  });

  describe('낡은 시세 차단 (requireFreshMarketData)', () => {
    // 판단일 2026-09-24(추석, 달력에서 빠졌다고 가정) 19:30 KST — 시세는 09-23 에 멈춰 있다.
    const holidayDecidedAt = new Date('2026-09-24T19:30:00+09:00');
    const stopScreenAt = (asOf: string | null): void => {
      const original = screenUniverse.execute.getMockImplementation()!;
      screenUniverse.execute.mockImplementation(async (input) => ({
        ...(await original(input)),
        asOf,
      }));
    };

    it('자동 회차는 시세가 판단일보다 낡았으면 모델 호출·주문 전에 실패한다', async () => {
      stopScreenAt('2026-09-23');

      const result = await usecase.execute({
        strategies: ['LONG_TERM'],
        decidedAt: holidayDecidedAt,
        requireFreshMarketData: true,
      });

      expect(result.completed).toEqual([]);
      expect(result.failed).toEqual([
        {
          strategy: 'LONG_TERM',
          message: expect.stringContaining(
            '시세가 2026-09-23 기준에 멈춰 판단일(2026-09-24)',
          ),
        },
      ]);
      expect(modelRouter.route).not.toHaveBeenCalled();
      expect(repository.saveRecommendationAtomically).not.toHaveBeenCalled();
    });

    it('판단일 시세면 자동 회차도 그대로 주문한다', async () => {
      stopScreenAt('2026-09-24');

      const result = await usecase.execute({
        strategies: ['LONG_TERM'],
        decidedAt: holidayDecidedAt,
        requireFreshMarketData: true,
      });

      expect(result.failed).toEqual([]);
      expect(result.completed[0].dataAsOf).toBe('2026-09-24');
    });

    // 수동 재실행은 지난 판단일을 다시 돈다 — 그 회차를 막으면 재실행 자체가 불가능해진다.
    it('옵션을 켜지 않으면(수동 재실행) 낡은 시세여도 막지 않는다', async () => {
      stopScreenAt('2026-09-23');

      const result = await usecase.execute({
        strategies: ['LONG_TERM'],
        decidedAt: holidayDecidedAt,
      });

      expect(result.failed).toEqual([]);
      expect(modelRouter.route).toHaveBeenCalledTimes(1);
    });

    it('시세가 아예 없으면(asOf=null) 실패가 아니라 기존 주문 0건 경로로 간다', async () => {
      stopScreenAt(null);

      const result = await usecase.execute({
        strategies: ['LONG_TERM'],
        decidedAt: holidayDecidedAt,
        requireFreshMarketData: true,
      });

      expect(result.failed).toEqual([]);
      expect(result.completed[0].ordersCreated).toBe(0);
    });
  });

  it('후보 밖 보유 종목도 includedIndicators 지표를 모델 prompt에 포함한다', async () => {
    repository.findAccountByName.mockResolvedValue({
      id: 41,
      seedAmount: new Prisma.Decimal('10000000'),
      cashBalance: new Prisma.Decimal('7000000'),
    });
    repository.findLatestValuation.mockResolvedValue({
      id: 2,
      tradeDate: decidedAt,
      totalValue: { toString: () => '9000000' } as never,
      returnRate: { toString: () => '-10' } as never,
    });
    repository.findPositionsWithTicker.mockResolvedValue([
      {
        id: 1,
        accountId: 41,
        tickerId: 81,
        quantity: { toString: () => '3' } as never,
        avgPrice: { toString: () => '50000' } as never,
        ticker: { code: '005930', name: '삼성전자', tossSymbol: '005930' },
      },
    ]);
    screenUniverse.execute.mockImplementation(async ({ strategy }) => ({
      strategy,
      ruleVersion: 2,
      universeCount: 2,
      evaluatedCount: 2,
      staleCount: 0,
      passedCount: 1,
      highFallbackCount: 0,
      asOf: '2026-08-13',
      recordOutcome: null,
      includedIndicators: [
        {
          tickerId: 81,
          code: '005930',
          name: '삼성전자',
          sector: '전기전자',
          indicators: { ...indicators, close: 70_000 },
        },
      ],
      stocks: [
        {
          tickerId: 71,
          code: '000660',
          name: 'SK하이닉스',
          krxMarket: 'KOSPI',
          // 보유(includedIndicators)와 **다른** 업종을 준다. 두 경로에 같은 값을 주면
          // 프롬프트에 업종이 찍혀도 그것이 후보에서 온 것인지 보유에서 온 것인지 가릴 수
          // 없어, 한쪽 배선이 끊겨도 단언이 통과한다.
          sector: '반도체 제조업',
          score: 98,
          indicators,
        },
      ],
    }));

    await usecase.execute({ strategies: ['LONG_TERM'], decidedAt });

    const prompt = modelRouter.route.mock.calls[0][0].request.prompt;
    expect(prompt).toContain(JSON.stringify({ ...indicators, close: 70_000 }));
    expect(prompt).not.toContain('매수 가능 현금');
    expect(updateInputSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ purchasableCash: 7_000_000 }),
    );
    expect(prompt).toContain('계좌 평가액: 9000000');
    expect(prompt).not.toContain('지표 없음');
    // 업종이 스크리닝 결과에서 프롬프트까지 이어지는지 두 경로를 따로 단언한다.
    // 종목명까지 붙여 비교하는 이유는 `toContain('005930 삼성전자')` 만으로는 업종이
    // 빠져도 부분 일치로 통과하기 때문이다.
    expect(prompt).toContain('005930 삼성전자 [전기전자]');
    expect(prompt).toContain('000660 SK하이닉스 [반도체 제조업]');
    expect(screenUniverse.execute).toHaveBeenCalledWith({
      strategy: 'LONG_TERM',
      limit: 20,
      includeTickerIds: [81],
      record: { agentRunId: expect.any(Number) },
      minimumTurnover60: 500_000_000,
    });
  });

  // 코람코더원리츠 특별배당(8/28 락, 11/27 지급)처럼 지급 전 배당이 잔고에 섞여 있으면,
  // 매수 가능액은 모델에게 보이지 않고 실행 기록과 주문 제약에만 쓰인다.
  it('지급일 전 배당은 기록·주문용 매수 가능액에서 뺀다', async () => {
    repository.findAccountByName.mockResolvedValue({
      id: 41,
      seedAmount: new Prisma.Decimal('10000000'),
      cashBalance: new Prisma.Decimal('2106271'),
    });
    repository.findAccountWithCorporateActions.mockResolvedValue({
      account: {
        id: 41,
        seedAmount: new Prisma.Decimal('10000000'),
        cashBalance: new Prisma.Decimal('2106271'),
      },
      corporateActions: [
        {
          kind: CorporateActionKind.DIVIDEND,
          tickerId: 178,
          cashDelta: new Prisma.Decimal('1330319'),
          quantityDelta: new Prisma.Decimal('0'),
          payDate: new Date('2026-11-27T00:00:00.000Z'),
        },
      ],
    });

    await usecase.execute({ strategies: ['LONG_TERM'], decidedAt });

    const prompt = modelRouter.route.mock.calls[0][0].request.prompt;
    expect(prompt).not.toContain('매수 가능 현금');
    expect(prompt).not.toContain('2106271');
    expect(updateInputSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ purchasableCash: 775_952 }),
    );
  });

  it('후보 밖 보유 종목 매도 주문에 includedIndicators 근거를 저장한다', async () => {
    const heldIndicators = { ...indicators, close: 70_000 };
    repository.findAccountByName.mockResolvedValue({
      id: 41,
      seedAmount: new Prisma.Decimal('10000000'),
      cashBalance: new Prisma.Decimal('7000000'),
    });
    repository.findPositionsWithTicker.mockResolvedValue([
      {
        id: 1,
        accountId: 41,
        tickerId: 81,
        quantity: { toString: () => '3' } as never,
        avgPrice: { toString: () => '50000' } as never,
        ticker: { code: '005930', name: '삼성전자', tossSymbol: '005930' },
      },
    ]);
    screenUniverse.execute.mockResolvedValue({
      strategy: 'LONG_TERM',
      ruleVersion: 2,
      universeCount: 2,
      evaluatedCount: 2,
      staleCount: 0,
      passedCount: 1,
      highFallbackCount: 0,
      asOf: '2026-08-13',
      recordOutcome: null,
      includedIndicators: [
        {
          tickerId: 81,
          code: '005930',
          name: '삼성전자',
          sector: '전기전자',
          indicators: heldIndicators,
        },
      ],
      stocks: [
        {
          tickerId: 71,
          code: '000660',
          name: 'SK하이닉스',
          krxMarket: 'KOSPI',
          sector: '전기전자',
          score: 98,
          indicators,
        },
      ],
    });
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({
        sells: [{ code: '005930', reason: '추세 훼손' }],
        buys: [],
      }),
      modelUsed: 'codex-cli',
      provider: ModelProviderName.CHATGPT,
    });

    await usecase.execute({ strategies: ['LONG_TERM'], decidedAt });

    const decision =
      repository.saveRecommendationAtomically.mock.calls[0][0].decide({
        account: {
          id: 41,
          seedAmount: new Prisma.Decimal('10000000'),
          cashBalance: new Prisma.Decimal('7000000'),
        },
        positions: [
          {
            id: 1,
            accountId: 41,
            tickerId: 81,
            quantity: { toString: () => '3' } as never,
            avgPrice: { toString: () => '50000' } as never,
            ticker: {
              code: '005930',
              name: '삼성전자',
              tossSymbol: '005930',
            },
          },
        ],
        latestValuation: null,
        existingOrders: [],
        corporateActions: [],
      });

    expect(decision.orders).toEqual([
      expect.objectContaining({
        tickerId: 81,
        side: 'SELL',
        indicatorSnapshot: heldIndicators,
      }),
    ]);
  });

  it('PENDING 주문에 판단 근거와 다음 거래일을 저장한다', async () => {
    await usecase.execute({
      strategies: ['LONG_TERM'],
      decidedAt: new Date('2026-08-14T07:00:00.000Z'),
    });

    expect(repository.saveRecommendationAtomically).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 41,
        strategy: 'LONG_TERM',
        decidedAt: new Date('2026-08-14T07:00:00.000Z'),
        decide: expect.any(Function),
      }),
    );
    const decision =
      repository.saveRecommendationAtomically.mock.calls[0][0].decide({
        account: {
          id: 41,
          seedAmount: new Prisma.Decimal('10000000'),
          cashBalance: new Prisma.Decimal('10000000'),
        },
        positions: [],
        latestValuation: null,
        existingOrders: [],
        corporateActions: [],
      });
    expect(decision.orders).toEqual([
      {
        tickerId: 71,
        side: 'BUY',
        quantity: '200',
        strategy: 'LONG_TERM',
        reason: '추세 우위',
        decidedAt: new Date('2026-08-14T07:00:00.000Z'),
        dataAsOf: new Date('2026-08-13T00:00:00.000Z'),
        targetTradeDate: new Date('2026-08-17T00:00:00.000Z'),
        status: 'PENDING',
        indicatorSnapshot: indicators,
        ruleVersion: 2,
        agentRunId: 99,
      },
    ]);
  });

  it('잠금 후 상태로 주문·제외·계좌 상세를 성공 결과에 담는다', async () => {
    // 보유 종목 종가는 후보(stocks) 가 아니라 includedIndicators 로 온다 —
    // 매도 예상금액이 이 경로에서 계산되는지까지 고정한다.
    screenUniverse.execute.mockResolvedValue({
      strategy: 'LONG_TERM',
      ruleVersion: 2,
      universeCount: 2,
      evaluatedCount: 2,
      staleCount: 0,
      passedCount: 1,
      highFallbackCount: 0,
      asOf: '2026-08-13',
      recordOutcome: null,
      includedIndicators: [
        {
          tickerId: 81,
          code: '005930',
          name: '삼성전자',
          sector: '전기전자',
          indicators: { ...indicators, close: 70_000 },
        },
      ],
      stocks: [
        {
          tickerId: 71,
          code: '000660',
          name: 'SK하이닉스',
          krxMarket: 'KOSPI',
          sector: '전기전자',
          score: 98,
          indicators,
        },
      ],
    });
    repository.findPositionsWithTicker.mockResolvedValue([
      {
        id: 1,
        accountId: 41,
        tickerId: 81,
        quantity: { toString: () => '3' } as never,
        avgPrice: { toString: () => '50000' } as never,
        ticker: { code: '005930', name: '삼성전자', tossSymbol: '005930' },
      },
    ]);
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({
        sells: [
          { code: '005930', reason: '추세 훼손' },
          { code: '999999', reason: '미보유' },
        ],
        buys: [
          { code: '000660', reason: '추세 우위' },
          { code: '005930', reason: '이미 보유' },
        ],
      }),
      modelUsed: 'codex-cli',
      provider: ModelProviderName.CHATGPT,
    });
    repository.saveRecommendationAtomically.mockImplementation(
      async ({ decide }) =>
        decide({
          account: {
            id: 41,
            seedAmount: new Prisma.Decimal('10000000'),
            cashBalance: new Prisma.Decimal('4050000'),
          },
          positions: [
            {
              id: 1,
              accountId: 41,
              tickerId: 81,
              quantity: { toString: () => '3' } as never,
              avgPrice: { toString: () => '50000' } as never,
              ticker: {
                code: '005930',
                name: '삼성전자',
                tossSymbol: '005930',
              },
            },
          ],
          latestValuation: {
            id: 2,
            tradeDate: decidedAt,
            totalValue: { toString: () => '10120000' } as never,
            returnRate: { toString: () => '1.2' } as never,
          },
          existingOrders: [],
          corporateActions: [],
        }).result,
    );

    const result = await usecase.execute({
      strategies: ['LONG_TERM'],
      decidedAt,
    });

    expect(result.completed[0]).toEqual({
      strategy: 'LONG_TERM',
      accountId: 41,
      ordersCreated: 2,
      candidateCount: 1,
      emptyReason: null,
      agentRunId: 99,
      dataAsOf: '2026-08-13',
      targetTradeDate: '2026-08-14',
      orders: [
        {
          side: 'SELL',
          code: '005930',
          name: '삼성전자',
          quantity: 3,
          estimatedAmount: 210_000,
          reason: '추세 훼손',
        },
        {
          side: 'BUY',
          code: '000660',
          name: 'SK하이닉스',
          quantity: 202,
          estimatedAmount: 2_020_000,
          reason: '추세 우위',
        },
      ],
      skipped: [
        {
          side: 'SELL',
          code: '999999',
          name: '999999',
          reason: 'NOT_HELD',
        },
        {
          side: 'BUY',
          code: '005930',
          name: '삼성전자',
          reason: 'ALREADY_HELD',
        },
      ],
      account: {
        cashBalance: 4_050_000,
        totalValue: 10_120_000,
        positionCount: 1,
        returnRate: 1.2,
      },
    });
  });

  it('모델이 빈 추천을 내면 후보 수와 보유 판단 사유를 출력에 남긴다', async () => {
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({ sells: [], buys: [], holdReason: '추세가 약함' }),
      modelUsed: 'codex-cli',
      provider: ModelProviderName.CHATGPT,
    });
    const result = await usecase.execute({
      strategies: ['LONG_TERM'],
      decidedAt,
    });
    expect(result.completed[0]).toEqual(
      expect.objectContaining({
        ordersCreated: 0,
        candidateCount: 1,
        emptyReason: { code: 'MODEL_HELD', detail: '추세가 약함' },
      }),
    );
  });

  it('수량 0인 매수는 주문으로 저장하지 않는다', async () => {
    repository.findLatestValuation.mockResolvedValue({
      id: 2,
      tradeDate: decidedAt,
      totalValue: { toString: () => '10000000' } as never,
      returnRate: { toString: () => '0' } as never,
    });
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({
        sells: [],
        buys: [{ code: '000660', reason: '추세 우위' }],
      }),
      modelUsed: 'codex-cli',
      provider: ModelProviderName.CHATGPT,
    });
    repository.findAccountByName.mockResolvedValue({
      id: 41,
      seedAmount: new Prisma.Decimal('10000000'),
      cashBalance: new Prisma.Decimal('1'),
    });

    await usecase.execute({ strategies: ['LONG_TERM'], decidedAt });

    const decision =
      repository.saveRecommendationAtomically.mock.calls[0][0].decide({
        account: {
          id: 41,
          seedAmount: new Prisma.Decimal('10000000'),
          cashBalance: new Prisma.Decimal('1'),
        },
        positions: [],
        latestValuation: null,
        existingOrders: [],
        corporateActions: [],
      });
    expect(decision.orders).toEqual([]);
    // 주문이 0 건인 회차는 체결될 것이 없다. 카드가 날짜를 적지 않도록 여기서 null 이어야
    // 한다 — 값이 남으면 아무것도 사지 않은 회차에 "그날 시가 체결 예정" 이 붙는다.
    expect(
      (decision.result as PaperRecommendationSuccess).targetTradeDate,
    ).toBeNull();
  });

  // 프롬프트에 실린 여력만 검증하면 모델 입력만 고치고 실제 주문 수량은 잔고로 내는 구현도
  // 통과한다. 주문을 만드는 것은 잠금 뒤 이 경로이므로 여기서 수량이 줄어드는지 본다.
  it('잠금 뒤 원장의 미수 배당만큼 실제 주문 수량이 줄어든다', async () => {
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({
        sells: [],
        buys: [{ code: '035420', reason: '신규 매수' }],
      }),
      modelUsed: 'codex-cli',
      provider: ModelProviderName.CHATGPT,
    });
    screenUniverse.execute.mockResolvedValue({
      strategy: 'LONG_TERM',
      ruleVersion: 2,
      universeCount: 1,
      evaluatedCount: 1,
      staleCount: 0,
      passedCount: 1,
      highFallbackCount: 0,
      asOf: '2026-08-13',
      recordOutcome: null,
      includedIndicators: [],
      stocks: [
        {
          tickerId: 72,
          code: '035420',
          name: 'NAVER',
          krxMarket: 'KOSPI',
          sector: '전기전자',
          score: 97,
          indicators,
        },
      ],
    });

    await usecase.execute({ strategies: ['LONG_TERM'], decidedAt });

    const lockedState = {
      account: {
        id: 41,
        seedAmount: new Prisma.Decimal('10000000'),
        cashBalance: new Prisma.Decimal('2500000'),
      },
      positions: [],
      latestValuation: {
        id: 2,
        tradeDate: decidedAt,
        totalValue: { toString: () => '10000000' } as never,
        returnRate: { toString: () => '0' } as never,
      },
      existingOrders: [],
    };
    const decide = repository.saveRecommendationAtomically.mock.calls[0][0]
      .decide as (state: never) => { orders: { quantity: string }[] };

    // 종목당 20% = 2,000,000 원 목표. 여력 2,500,000 원이면 종가 10,000 원에 200주.
    const withoutDividend = decide({
      ...lockedState,
      corporateActions: [],
    } as never);
    expect(withoutDividend.orders).toEqual([
      expect.objectContaining({ tickerId: 72, quantity: '200' }),
    ]);

    // 같은 잔고에 지급일 전 배당 2,000,000 원이 섞여 있으면 쓸 수 있는 돈은 500,000 원뿐이다.
    const withDividend = decide({
      ...lockedState,
      corporateActions: [
        {
          kind: 'DIVIDEND',
          tickerId: 178,
          cashDelta: new Prisma.Decimal('2000000'),
          quantityDelta: new Prisma.Decimal('0'),
          payDate: new Date('2026-11-27T00:00:00.000Z'),
        },
      ],
    } as never);
    expect(withDividend.orders).toEqual([
      expect.objectContaining({ tickerId: 72, quantity: '50' }),
    ]);
  });

  it('LLM 지연 뒤 locked state에서 pending cash와 BUY/SELL을 재검증한다', async () => {
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({
        sells: [
          { code: '005930', reason: '전량 매도' },
          { code: '000660', reason: '중복 매도' },
        ],
        buys: [
          { code: '000660', reason: '보유 예정' },
          { code: '035420', reason: '신규 매수' },
        ],
      }),
      modelUsed: 'codex-cli',
      provider: ModelProviderName.CHATGPT,
    });
    screenUniverse.execute.mockResolvedValue({
      strategy: 'LONG_TERM',
      ruleVersion: 2,
      universeCount: 2,
      evaluatedCount: 2,
      staleCount: 0,
      passedCount: 2,
      highFallbackCount: 0,
      asOf: '2026-08-13',
      recordOutcome: null,
      includedIndicators: [],
      stocks: [
        {
          tickerId: 71,
          code: '000660',
          name: 'SK하이닉스',
          krxMarket: 'KOSPI',
          sector: '전기전자',
          score: 98,
          indicators,
        },
        {
          tickerId: 72,
          code: '035420',
          name: 'NAVER',
          krxMarket: 'KOSPI',
          sector: '전기전자',
          score: 97,
          indicators,
        },
      ],
    });

    await usecase.execute({ strategies: ['LONG_TERM'], decidedAt });

    const decision =
      repository.saveRecommendationAtomically.mock.calls[0][0].decide({
        account: {
          id: 41,
          seedAmount: new Prisma.Decimal('10000000'),
          cashBalance: new Prisma.Decimal('2500000'),
        },
        positions: [
          {
            id: 1,
            accountId: 41,
            tickerId: 81,
            quantity: { toString: () => '7' } as never,
            avgPrice: { toString: () => '50000' } as never,
            ticker: { code: '005930', name: '삼성전자', tossSymbol: '005930' },
          },
        ],
        latestValuation: {
          id: 2,
          tradeDate: decidedAt,
          totalValue: { toString: () => '10000000' } as never,
          returnRate: { toString: () => '0' } as never,
        },
        existingOrders: [
          {
            tickerId: 71,
            side: 'BUY',
            quantity: { toString: () => '200' } as never,
            indicatorSnapshot: { close: 10000 },
          },
          {
            tickerId: 71,
            side: 'SELL',
            quantity: { toString: () => '1' } as never,
            indicatorSnapshot: indicators,
          },
        ],
        corporateActions: [],
      });

    expect(decision.orders).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ side: 'SELL', tickerId: 81, quantity: '7' }),
        expect.objectContaining({ side: 'BUY', tickerId: 72, quantity: '50' }),
      ]),
    );
    expect(decision.orders).toHaveLength(2);
    const lockedResult = decision.result as PaperRecommendationSuccess;
    expect(lockedResult.skipped).toEqual(
      expect.arrayContaining([
        {
          side: 'BUY',
          code: '000660',
          name: 'SK하이닉스',
          reason: 'PENDING_ORDER_EXISTS',
        },
        {
          side: 'SELL',
          code: '000660',
          name: 'SK하이닉스',
          reason: 'PENDING_ORDER_EXISTS',
        },
      ]),
    );
  });

  // 충돌 종목을 제약 함수 뒤에서 버리면, 그 종목이 먼저 먹은 현금과 매수 건수가 되돌아오지
  // 않아 뒤의 유효한 매수가 상한에 걸려 사라진다. 충돌 판정은 제약 함수 앞에 있어야 한다.
  it('대기 주문과 충돌하는 매수가 뒤의 유효한 매수 자리를 잡아먹지 않는다', async () => {
    screenUniverse.execute.mockImplementation(async ({ strategy }) => ({
      strategy,
      ruleVersion: 2,
      universeCount: 4,
      evaluatedCount: 4,
      staleCount: 0,
      passedCount: 4,
      highFallbackCount: 0,
      asOf: '2026-08-13',
      recordOutcome: null,
      includedIndicators: [],
      stocks: [
        {
          tickerId: 71,
          code: '000660',
          name: 'SK하이닉스',
          krxMarket: 'KOSPI',
          sector: '전기전자',
          score: 98,
          indicators,
        },
        {
          tickerId: 72,
          code: '000720',
          name: '현대건설',
          krxMarket: 'KOSPI',
          sector: '전기전자',
          score: 95,
          indicators,
        },
        {
          tickerId: 73,
          code: '000810',
          name: '삼성화재',
          krxMarket: 'KOSPI',
          sector: '전기전자',
          score: 92,
          indicators,
        },
        {
          tickerId: 74,
          code: '000880',
          name: '한화',
          krxMarket: 'KOSPI',
          sector: '전기전자',
          score: 90,
          indicators,
        },
      ],
    }));
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({
        sells: [],
        buys: [
          { code: '000660', reason: '충돌 종목' },
          { code: '000720', reason: '유효 1' },
          { code: '000810', reason: '유효 2' },
          { code: '000880', reason: '유효 3' },
        ],
      }),
      modelUsed: 'codex-cli',
      provider: ModelProviderName.CHATGPT,
    });
    repository.saveRecommendationAtomically.mockImplementation(
      async ({ decide }) =>
        decide({
          account: {
            id: 41,
            seedAmount: new Prisma.Decimal('10000000'),
            cashBalance: new Prisma.Decimal('10000000'),
          },
          positions: [],
          latestValuation: null,
          existingOrders: [
            {
              tickerId: 71,
              side: 'SELL',
              quantity: { toString: () => '1' } as never,
              indicatorSnapshot: indicators,
            },
          ],
          corporateActions: [],
        }).result,
    );

    const result = await usecase.execute({
      strategies: ['LONG_TERM'],
      decidedAt,
    });

    // 충돌 종목만 빠지고 나머지 셋이 그대로 매수 상한을 채워야 한다.
    expect(result.completed[0].orders.map((order) => order.code)).toEqual([
      '000720',
      '000810',
      '000880',
    ]);
    expect(result.completed[0].skipped).toEqual([
      {
        side: 'BUY',
        code: '000660',
        name: 'SK하이닉스',
        reason: 'PENDING_ORDER_EXISTS',
      },
    ]);
  });

  it('반대 방향 대기 주문이 있는 종목은 매수 추천에서도 제외한다', async () => {
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({
        sells: [],
        buys: [{ code: '000660', reason: '신규 매수' }],
      }),
      modelUsed: 'codex-cli',
      provider: ModelProviderName.CHATGPT,
    });
    repository.saveRecommendationAtomically.mockImplementation(
      async ({ decide }) =>
        decide({
          account: {
            id: 41,
            seedAmount: new Prisma.Decimal('10000000'),
            cashBalance: new Prisma.Decimal('10000000'),
          },
          positions: [],
          latestValuation: null,
          existingOrders: [
            {
              tickerId: 71,
              side: 'SELL',
              quantity: { toString: () => '1' } as never,
              indicatorSnapshot: indicators,
            },
          ],
          corporateActions: [],
        }).result,
    );

    const result = await usecase.execute({
      strategies: ['LONG_TERM'],
      decidedAt,
    });

    expect(result.completed[0].orders).toEqual([]);
    expect(result.completed[0].skipped).toEqual([
      {
        side: 'BUY',
        code: '000660',
        name: 'SK하이닉스',
        reason: 'PENDING_ORDER_EXISTS',
      },
    ]);
  });

  it('계좌 생성 race 중 duplicate 오류면 exact strategy account를 refetch한다', async () => {
    repository.findAccountByName
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 55,
        seedAmount: new Prisma.Decimal('10000000'),
        cashBalance: new Prisma.Decimal('10000000'),
      });
    openPaperAccount.execute.mockRejectedValue(
      new Error('같은 이름의 가상 매매 계좌가 이미 있습니다: LONG_TERM'),
    );

    const result = await usecase.execute({
      strategies: ['LONG_TERM'],
      decidedAt,
    });

    expect(repository.findAccountByName).toHaveBeenNthCalledWith(
      2,
      'LONG_TERM',
    );
    expect(result.completed[0].accountId).toBe(55);
  });

  it('계좌 생성 후 repository에서 재조회한 실제 Decimal record를 사용한다', async () => {
    const seedAmount = new Prisma.Decimal('10000000');
    const cashBalance = new Prisma.Decimal('9000000');
    repository.findAccountByName
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 77, seedAmount, cashBalance });

    const result = await usecase.execute({
      strategies: ['LONG_TERM'],
      decidedAt,
    });

    expect(repository.findAccountByName).toHaveBeenNthCalledWith(
      2,
      'LONG_TERM',
    );
    expect(repository.findPositionsWithTicker).toHaveBeenCalledWith(77);
    expect(result.completed[0].accountId).toBe(77);
  });

  it('계좌 생성 후 재조회해도 없으면 명시적 오류로 실패한다', async () => {
    repository.findAccountByName.mockResolvedValue(null);

    const result = await usecase.execute({
      strategies: ['LONG_TERM'],
      decidedAt,
    });

    expect(result.completed).toEqual([]);
    expect(result.failed).toEqual([
      {
        strategy: 'LONG_TERM',
        message: '생성한 가상 매매 계좌를 찾을 수 없습니다: LONG_TERM',
      },
    ]);
  });

  it('한 전략 실행이 실패해도 다른 전략을 완료한다', async () => {
    screenUniverse.execute.mockRejectedValueOnce(new Error('screen failed'));

    const result = await usecase.execute({ decidedAt });

    expect(result.completed).toEqual([
      expect.objectContaining({
        strategy: 'SWING',
        accountId: 41,
        ordersCreated: 1,
        agentRunId: 99,
      }),
    ]);
    expect(result.failed).toEqual([
      { strategy: 'LONG_TERM', message: 'screen failed' },
    ]);
  });
  it('미체결 매도 주문 때문에 빠진 추천을 제외 사유로 남긴다', async () => {
    // 제약 함수 앞에서 걸러지는 경로라 기록하지 않으면 '추천 없음' 으로 오인된다.
    screenUniverse.execute.mockResolvedValue({
      strategy: 'LONG_TERM',
      ruleVersion: 2,
      universeCount: 1,
      evaluatedCount: 1,
      staleCount: 0,
      passedCount: 0,
      highFallbackCount: 0,
      asOf: '2026-08-13',
      recordOutcome: null,
      includedIndicators: [
        {
          tickerId: 81,
          code: '005930',
          name: '삼성전자',
          sector: '전기전자',
          indicators: { ...indicators, close: 70_000 },
        },
      ],
      stocks: [],
    });
    repository.findPositionsWithTicker.mockResolvedValue([
      {
        id: 1,
        accountId: 41,
        tickerId: 81,
        quantity: { toString: () => '3' } as never,
        avgPrice: { toString: () => '50000' } as never,
        ticker: { code: '005930', name: '삼성전자', tossSymbol: '005930' },
      },
    ]);
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({
        sells: [{ code: '005930', reason: '추세 훼손' }],
        buys: [],
      }),
      modelUsed: 'codex-cli',
      provider: ModelProviderName.CHATGPT,
    });
    repository.saveRecommendationAtomically.mockImplementation(
      async ({ decide }) =>
        decide({
          account: {
            id: 41,
            seedAmount: new Prisma.Decimal('10000000'),
            cashBalance: new Prisma.Decimal('4050000'),
          },
          positions: [
            {
              id: 1,
              accountId: 41,
              tickerId: 81,
              quantity: { toString: () => '3' } as never,
              avgPrice: { toString: () => '50000' } as never,
              ticker: {
                code: '005930',
                name: '삼성전자',
                tossSymbol: '005930',
              },
            },
          ],
          latestValuation: null,
          existingOrders: [
            {
              tickerId: 81,
              side: 'SELL',
              quantity: { toString: () => '3' } as never,
              indicatorSnapshot: null,
            },
          ],
          corporateActions: [],
        }).result,
    );

    const result = await usecase.execute({
      strategies: ['LONG_TERM'],
      decidedAt,
    });

    expect(result.completed[0].orders).toEqual([]);
    expect(result.completed[0].skipped).toEqual([
      {
        side: 'SELL',
        code: '005930',
        name: '삼성전자',
        reason: 'PENDING_ORDER_EXISTS',
      },
    ]);
  });

  it('종가를 못 구한 매도의 예상금액을 0 이 아니라 null 로 둔다', async () => {
    // 보유 종목 시세가 stale 하면 includedIndicators 에 실리지 않는다.
    screenUniverse.execute.mockResolvedValue({
      strategy: 'LONG_TERM',
      ruleVersion: 2,
      universeCount: 1,
      evaluatedCount: 1,
      staleCount: 1,
      passedCount: 0,
      highFallbackCount: 0,
      asOf: '2026-08-13',
      recordOutcome: null,
      includedIndicators: [],
      stocks: [],
    });
    repository.findPositionsWithTicker.mockResolvedValue([
      {
        id: 1,
        accountId: 41,
        tickerId: 81,
        quantity: { toString: () => '3' } as never,
        avgPrice: { toString: () => '50000' } as never,
        ticker: { code: '005930', name: '삼성전자', tossSymbol: '005930' },
      },
    ]);
    modelRouter.route.mockResolvedValue({
      text: JSON.stringify({
        sells: [{ code: '005930', reason: '추세 훼손' }],
        buys: [],
      }),
      modelUsed: 'codex-cli',
      provider: ModelProviderName.CHATGPT,
    });
    repository.saveRecommendationAtomically.mockImplementation(
      async ({ decide }) =>
        decide({
          account: {
            id: 41,
            seedAmount: new Prisma.Decimal('10000000'),
            cashBalance: new Prisma.Decimal('4050000'),
          },
          positions: [
            {
              id: 1,
              accountId: 41,
              tickerId: 81,
              quantity: { toString: () => '3' } as never,
              avgPrice: { toString: () => '50000' } as never,
              ticker: {
                code: '005930',
                name: '삼성전자',
                tossSymbol: '005930',
              },
            },
          ],
          latestValuation: null,
          existingOrders: [],
          corporateActions: [],
        }).result,
    );

    const result = await usecase.execute({
      strategies: ['LONG_TERM'],
      decidedAt,
    });

    expect(result.completed[0].orders).toEqual([
      {
        side: 'SELL',
        code: '005930',
        name: '삼성전자',
        quantity: 3,
        estimatedAmount: null,
        reason: '추세 훼손',
      },
    ]);
  });

  it('최신 누적 성적을 prompt 에 실어 모델이 자기 성적을 보게 한다', async () => {
    repository.findLatestRecommendationScore.mockResolvedValue({
      asOf: new Date('2026-08-21'),
      closedCount: 10,
      hitCount: 3,
      meanReturnRate: -0.0393,
      meanExcessReturnRate: -0.0206,
      excessSampleCount: 12,
      maximumLoss: -0.1943,
    });

    await usecase.execute({ decidedAt });

    const prompt = modelRouter.route.mock.calls[0][0].request.prompt;
    expect(prompt).toContain('추천 성적');
    expect(prompt).toContain('청산 10건');
    expect(prompt).not.toContain('적중');
    expect(prompt).toContain('지수를 따라가지 못했다');
    expect(prompt).toContain('5거래일 뒤 평균 +2.1%p');
    expect(prompt).toContain('채울 의무가 없다');
  });

  it('선택 격차는 전략별 · 5거래일 · 채점 기준일 상한으로 조회한다 — 성적표 머리의 기준일과 맞춘다', async () => {
    repository.findLatestRecommendationScore.mockResolvedValue({
      asOf: new Date('2026-08-21'),
      closedCount: 10,
      hitCount: 3,
      meanReturnRate: -0.0393,
      meanExcessReturnRate: -0.0206,
      excessSampleCount: 12,
      maximumLoss: -0.1943,
    });

    await usecase.execute({ decidedAt });

    const calls = screeningScorecard.findSelectionGap.mock.calls.map(
      ([input]) => input,
    );
    expect(new Set(calls.map((input) => input.strategy))).toEqual(
      new Set(['LONG_TERM', 'SWING']),
    );
    for (const input of calls) {
      expect(input.horizonDays).toBe(5);
      // decidedAt(판단 시각)이 아니라 채점표의 asOf 다. 채점표는 금요일에만 저장되므로
      // 판단 시각으로 자르면 격차만 더 최근 기간을 담는다.
      expect(input.asOfMax).toEqual(new Date('2026-08-21'));
    }
  });

  it('선택 격차 조회가 실패해도 코스피 대비 성적은 싣는다', async () => {
    repository.findLatestRecommendationScore.mockResolvedValue({
      asOf: new Date('2026-08-21'),
      closedCount: 10,
      hitCount: 3,
      meanReturnRate: -0.0393,
      meanExcessReturnRate: -0.0206,
      excessSampleCount: 12,
      maximumLoss: -0.1943,
    });
    screeningScorecard.findSelectionGap.mockRejectedValue(new Error('db down'));

    const result = await usecase.execute({ decidedAt });

    expect(result.completed.length).toBeGreaterThan(0);
    const prompt = modelRouter.route.mock.calls[0][0].request.prompt;
    expect(prompt).toContain('코스피 대비');
    expect(prompt).toContain('안 고른 후보 대비: 조회하지 못했다');
  });

  it('채점 이력이 없으면 선택 격차도 조회하지 않는다', async () => {
    await usecase.execute({ decidedAt });

    expect(screeningScorecard.findSelectionGap).not.toHaveBeenCalled();
  });

  it('전략별로 그 전략의 성적만 조회한다', async () => {
    await usecase.execute({ decidedAt });

    const strategies = repository.findLatestRecommendationScore.mock.calls.map(
      ([input]: [{ strategy: string }]) => input.strategy,
    );
    expect(new Set(strategies)).toEqual(new Set(['LONG_TERM', 'SWING']));
  });

  it('기준 시점 이후 성적은 조회 조건에서 배제한다 — look-ahead 차단', async () => {
    await usecase.execute({ decidedAt });

    const [input] = repository.findLatestRecommendationScore.mock.calls[0] as [
      { asOfMax: Date },
    ];
    expect(input.asOfMax).toEqual(decidedAt);
  });

  it('성적 조회가 실패해도 추천은 계속된다 — best-effort', async () => {
    repository.findLatestRecommendationScore.mockRejectedValue(
      new Error('db down'),
    );

    const result = await usecase.execute({ decidedAt });

    expect(result.completed.length).toBeGreaterThan(0);
    expect(modelRouter.route.mock.calls[0][0].request.prompt).not.toContain(
      '추천 성적',
    );
  });

  it('채점 이력이 없으면 prompt 가 늘어나지 않는다', async () => {
    await usecase.execute({ decidedAt });

    expect(modelRouter.route.mock.calls[0][0].request.prompt).not.toContain(
      '추천 성적',
    );
  });

  describe('시장 국면 게이트 (SWING 전용)', () => {
    // 기준일(2026-08-13)까지 하루씩 20개. 앞 19개는 100, 기준일 종가만 `last`.
    // 저장소는 최신 순으로 돌려준다.
    const kospiRows = (last: number, count = 20) =>
      Array.from({ length: count }, (_, index) => ({
        tradeDate: new Date(Date.UTC(2026, 7, 13 - index)),
        close: new Prisma.Decimal(index === 0 ? last : 100),
      }));
    const heldPosition = {
      id: 1,
      accountId: 41,
      tickerId: 81,
      quantity: { toString: () => '3' } as never,
      avgPrice: { toString: () => '50000' } as never,
      ticker: { code: '005930', name: '삼성전자', tossSymbol: '005930' },
    };
    let outputs: Array<Record<string, unknown>>;

    // 보유 종목(005930) 매도 + 후보(000660) 매수를 함께 내는 모델 응답.
    const arrangeSellAndBuy = (): void => {
      outputs = [];
      repository.findPositionsWithTicker.mockResolvedValue([heldPosition]);
      screenUniverse.execute.mockImplementation(async ({ strategy }) => ({
        strategy,
        ruleVersion: 2,
        universeCount: 2,
        evaluatedCount: 2,
        staleCount: 0,
        passedCount: 1,
        highFallbackCount: 0,
        asOf: '2026-08-13',
        recordOutcome: null,
        includedIndicators: [
          {
            tickerId: 81,
            code: '005930',
            name: '삼성전자',
            sector: '전기전자',
            indicators: { ...indicators, close: 70_000 },
          },
        ],
        stocks: [
          {
            tickerId: 71,
            code: '000660',
            name: 'SK하이닉스',
            krxMarket: 'KOSPI',
            sector: '전기전자',
            score: 98,
            indicators,
          },
        ],
      }));
      modelRouter.route.mockResolvedValue({
        text: JSON.stringify({
          sells: [{ code: '005930', reason: '추세 훼손' }],
          buys: [{ code: '000660', reason: '추세 우위' }],
        }),
        modelUsed: 'codex-cli',
        provider: ModelProviderName.CHATGPT,
      });
      agentRunService.execute.mockImplementation(async (input) => {
        const execution = await input.run({
          agentRunId: 99,
          updateInputSnapshot,
          recordModelResponse,
        });
        outputs.push(execution.output as Record<string, unknown>);
        return {
          result: execution.result,
          modelUsed: execution.modelUsed,
          agentRunId: 99,
        };
      });
      repository.saveRecommendationAtomically.mockImplementation(
        async ({ decide }) =>
          decide({
            account: {
              id: 41,
              seedAmount: new Prisma.Decimal('10000000'),
              cashBalance: new Prisma.Decimal('10000000'),
            },
            positions: [heldPosition],
            latestValuation: null,
            existingOrders: [],
            corporateActions: [],
          }).result,
      );
    };

    beforeEach(arrangeSellAndBuy);

    it('CLOSED 면 주문됐을 매수를 빼고 MARKET_REGIME_GATE 로 남기며 매도는 유지하고 회차는 성공한다', async () => {
      // 종가 80 < MA20 99
      repository.findBenchmarkClosesUntil.mockResolvedValue(kospiRows(80));

      const result = await usecase.execute({
        strategies: ['SWING'],
        decidedAt,
      });

      expect(result.failed).toEqual([]);
      const success = result.completed[0];
      expect(success.orders.map((order) => [order.side, order.code])).toEqual([
        ['SELL', '005930'],
      ]);
      expect(success.skipped).toEqual([
        {
          side: 'BUY',
          code: '000660',
          name: 'SK하이닉스',
          reason: 'MARKET_REGIME_GATE',
        },
      ]);
      // 회차 결과에 판정 근거가 남는다 — 사후 재현·채점용.
      expect(outputs[0].marketRegime).toMatchObject({
        status: 'CLOSED',
        dataAsOf: '2026-08-13',
        close: 80,
        ma20: 99,
        closeCount: 20,
      });
      expect(repository.findBenchmarkClosesUntil).toHaveBeenCalledWith({
        asOf: new Date('2026-08-13T00:00:00.000Z'),
        limit: 20,
      });
    });

    it('CLOSED 여도 어차피 못 샀을 매수 제안은 원래 사유로 남아 보류 표본에 섞이지 않는다', async () => {
      repository.findBenchmarkClosesUntil.mockResolvedValue(kospiRows(80));
      // 보유 종목(005930) 매수와 후보 밖 종목(123456) 매수는 게이트와 무관하게 걸린다.
      modelRouter.route.mockResolvedValue({
        text: JSON.stringify({
          sells: [],
          buys: [
            { code: '000660', reason: '추세 우위' },
            { code: '005930', reason: '추가 매수' },
            { code: '123456', reason: '후보 밖' },
          ],
        }),
        modelUsed: 'codex-cli',
        provider: ModelProviderName.CHATGPT,
      });

      const result = await usecase.execute({
        strategies: ['SWING'],
        decidedAt,
      });

      expect(result.failed).toEqual([]);
      expect(result.completed[0].orders).toEqual([]);
      expect(
        result.completed[0].skipped.map((skip) => [skip.code, skip.reason]),
      ).toEqual([
        ['005930', 'ALREADY_HELD'],
        ['123456', 'NOT_IN_CANDIDATES'],
        ['000660', 'MARKET_REGIME_GATE'],
      ]);
    });

    it('게이트는 모델 프롬프트를 바꾸지 않는다', async () => {
      repository.findBenchmarkClosesUntil.mockResolvedValue(kospiRows(120));
      await usecase.execute({ strategies: ['SWING'], decidedAt });
      const openPrompt = modelRouter.route.mock.calls[0][0].request;

      modelRouter.route.mockClear();
      repository.findBenchmarkClosesUntil.mockResolvedValue(kospiRows(80));
      await usecase.execute({ strategies: ['SWING'], decidedAt });

      expect(modelRouter.route.mock.calls[0][0].request).toEqual(openPrompt);
    });

    it('OPEN 이면 기존대로 매수 주문을 만든다', async () => {
      repository.findBenchmarkClosesUntil.mockResolvedValue(kospiRows(120));

      const result = await usecase.execute({
        strategies: ['SWING'],
        decidedAt,
      });

      expect(
        result.completed[0].orders.map((order) => [order.side, order.code]),
      ).toEqual([
        ['SELL', '005930'],
        ['BUY', '000660'],
      ]);
      expect(outputs[0].marketRegime).toMatchObject({ status: 'OPEN' });
    });

    it('UNKNOWN(지수 종가 20개 미만·기준일 종가 없음)이면 게이트를 걸지 않는다', async () => {
      repository.findBenchmarkClosesUntil.mockResolvedValue(kospiRows(80, 19));
      const fewRows = await usecase.execute({
        strategies: ['SWING'],
        decidedAt,
      });
      // 기준일(08-13) 종가가 없는 낡은 지수: 08-12 까지만.
      repository.findBenchmarkClosesUntil.mockResolvedValue(
        kospiRows(80).map((row) => ({
          ...row,
          tradeDate: new Date(row.tradeDate.getTime() - 86_400_000),
        })),
      );
      const stale = await usecase.execute({
        strategies: ['SWING'],
        decidedAt,
      });

      for (const result of [fewRows, stale]) {
        expect(result.completed[0].orders.map((order) => order.code)).toContain(
          '000660',
        );
        expect(result.completed[0].skipped).toEqual([]);
      }
      expect(outputs.map((output) => output.marketRegime)).toEqual([
        expect.objectContaining({
          status: 'UNKNOWN',
          unknownReason: 'INSUFFICIENT_HISTORY',
        }),
        expect.objectContaining({
          status: 'UNKNOWN',
          unknownReason: 'NO_CLOSE_ON_DATA_AS_OF',
        }),
      ]);
    });

    it('LONG_TERM 은 지수를 조회하지 않고 하락장이어도 동작이 그대로다', async () => {
      repository.findBenchmarkClosesUntil.mockResolvedValue(kospiRows(80));

      const result = await usecase.execute({
        strategies: ['LONG_TERM'],
        decidedAt,
      });

      expect(repository.findBenchmarkClosesUntil).not.toHaveBeenCalled();
      expect(
        result.completed[0].orders.map((order) => [order.side, order.code]),
      ).toEqual([
        ['SELL', '005930'],
        ['BUY', '000660'],
      ]);
      expect(result.completed[0].skipped).toEqual([]);
      expect(outputs[0].marketRegime).toBeNull();
    });

    it('지수 조회가 DB 예외로 실패하면 삼키지 않고 그 회차를 실패로 던진다', async () => {
      repository.findBenchmarkClosesUntil.mockRejectedValue(
        new Error('db down'),
      );

      const result = await usecase.execute({
        strategies: ['SWING'],
        decidedAt,
      });

      expect(result.failed).toEqual([
        { strategy: 'SWING', message: 'db down' },
      ]);
    });
  });
});
