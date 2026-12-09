import { ConfigService } from '@nestjs/config';

import { evaluateContract } from '../../../agent-registry/contract-inspector';
import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import { TriggerType } from '../../../agent-run/domain/agent-run.type';
import { stubOf } from '../../../common/testing/stub.helper';
import { holidayCalendarOf } from '../../../holiday/domain/business-calendar';
import { AgentType } from '../../../model-router/domain/model-router.type';
import { ApplyExitBandUsecase } from '../../../paper-trading/application/apply-exit-band.usecase';
import {
  BuildPaperReportImageUsecase,
  PaperReportImage,
} from '../../../paper-trading/application/build-paper-report-image.usecase';
import {
  EvaluateAccountResult,
  EvaluatedAccountEntry,
  EvaluatePaperAccountUsecase,
} from '../../../paper-trading/application/evaluate-paper-account.usecase';
import { LiquidateDelistedPositionsUsecase } from '../../../paper-trading/application/liquidate-delisted-positions.usecase';
import { PaperTradingAutopilotTask } from './paper-trading.autopilot-task';

const context = { ownerSlackUserId: 'U1', firedAtKst: '2026-08-11' };

const EVALUATION: EvaluateAccountResult = {
  skipped: false,
  tradeDate: '2026-08-11',
  cashBalance: '800000',
  settledCash: '800000',
  unsettledCash: '0',
  pendingDividendCash: '0',
  pendingDividendCount: 0,
  purchasableCash: '800000',
  nextDividendPayDate: null,
  dividendNetTotal: '0',
  dividendCount: 0,
  positionValue: '120000',
  totalValue: '920000',
  returnRate: '-8',
  realizedPnl: '-100000',
  unrealizedPnl: '20000',
  benchmarkClose: null,
  positions: [
    {
      tickerId: 21,
      tickerCode: '005930',
      tickerName: '삼성전자',
      quantity: '10',
      avgPrice: '10000',
      price: '12000',
      priceDate: '2026-08-11',
      marketValue: '120000',
      unrealizedPnl: '20000',
      returnRate: '20',
      isStale: false,
    },
  ],
  unpricedPositions: [],
  positionCount: 1,
  staleTickerCount: 0,
  invariantViolations: [],
  suspiciousJumps: [],
};

const succeededEntry = (
  accountName: string,
  evaluation: EvaluateAccountResult = EVALUATION,
): EvaluatedAccountEntry => ({
  accountName,
  evaluation,
  failureReason: null,
});

const failedEntry = (
  accountName: string,
  failureReason: string,
): EvaluatedAccountEntry => ({
  accountName,
  evaluation: null,
  failureReason,
});

const createFixture = (input?: {
  enabled?: string;
  accounts?: EvaluatedAccountEntry[];
  reportImage?: PaperReportImage | null;
  holidays?: string[];
}) => {
  const evaluate = {
    executeAll: jest.fn().mockResolvedValue({
      accounts: input?.accounts ?? [
        succeededEntry('LONG_TERM'),
        succeededEntry('SWING'),
      ],
    }),
  };
  // 기본은 청산 예약이 걸린 날(채널로 나가는 회차)이다. 예약이 없는 날은 원장에만 남는다 —
  // 아래 '청산 예약이 없으면' 테스트가 따로 본다.
  const exitBand = {
    execute: jest.fn().mockResolvedValue({
      createdCount: 1,
      accounts: [
        {
          accountName: 'LONG_TERM',
          created: 1,
          skippedByPendingSell: 0,
          skippedByNoPosition: 0,
          reasons: ['005930 손절 밴드 도달'],
        },
      ],
    }),
  };
  const config = {
    get: jest.fn().mockReturnValue(input?.enabled ?? 'true'),
  };
  const agentRun = {
    execute: jest.fn(async (executionInput) => {
      const execution = await executionInput.run({ agentRunId: 71 });
      return {
        result: execution.result,
        modelUsed: execution.modelUsed,
        agentRunId: 71,
      };
    }),
  };
  // 기본은 그림 없음(null). 리포트 렌더는 Chromium 을 띄우므로 단위 테스트에서 실제로
  // 돌리지 않고, 그림이 붙는 회차만 개별 테스트가 이 값을 갈아끼운다.
  const reportImage = {
    execute: jest.fn().mockResolvedValue(input?.reportImage ?? null),
  };
  const liquidateDelisted = {
    execute: jest.fn().mockResolvedValue({ fills: [], failures: [] }),
  };
  return {
    task: new PaperTradingAutopilotTask(
      stubOf<EvaluatePaperAccountUsecase>(evaluate),
      stubOf<ApplyExitBandUsecase>(exitBand),
      stubOf<BuildPaperReportImageUsecase>(reportImage),
      stubOf<ConfigService>(config),
      stubOf<AgentRunService>(agentRun),
      {
        load: jest
          .fn()
          .mockResolvedValue(holidayCalendarOf(input?.holidays ?? [])),
      },
      stubOf<LiquidateDelistedPositionsUsecase>(liquidateDelisted),
    ),
    liquidateDelisted,
    evaluate,
    exitBand,
    reportImage,
    config,
    agentRun,
  };
};

describe('PaperTradingAutopilotTask', () => {
  // 이 워커의 계약(accounts / accountCount / failedCount)은 2026-08-24 실측으로 정했는데,
  // 그 표본에는 같은 AgentType 으로 기록하는 장중 손절 워커가 빠져 있었다. 양쪽 모두 자기
  // 산출물을 계약으로 채점하게 두어, 형태와 계약이 갈리면 테스트가 먼저 깨지게 한다.
  it('원장에 남기는 산출물이 자기 직무 계약을 만족한다', async () => {
    const { task, agentRun } = createFixture();

    await task.run(context);

    const executionInput = agentRun.execute.mock.calls[0][0] as {
      agentType: AgentType;
      run: (context: { agentRunId: number }) => Promise<{ output: unknown }>;
    };
    const executed = await executionInput.run({ agentRunId: 71 });
    const evaluation = evaluateContract(
      executionInput.agentType,
      executed.output,
    );

    expect(executionInput.agentType).toBe(AgentType.PAPER_TRADE);
    expect(evaluation.violations).toEqual([]);
    expect(evaluation.score).toBe(1);
  });

  it('게이트가 꺼져 있으면 usecase와 원장을 호출하지 않는다', async () => {
    const { task, evaluate, agentRun } = createFixture({ enabled: 'false' });

    await expect(task.run(context)).resolves.toEqual({ skip: true });
    expect(evaluate.executeAll).not.toHaveBeenCalled();
    expect(agentRun.execute).not.toHaveBeenCalled();
  });

  // 회귀 방지 — 평가 대상을 'DEFAULT' 로 지목하던 동안 추천이 실제로 매매하는 전략 계좌
  // (LONG_TERM / SWING) 의 스냅샷이 한 건도 적재되지 않았다. 계좌 이름을 task 가 알지 못하고
  // 전체를 훑는지(executeAll) 를 계약으로 고정한다.
  // 휴장일엔 평가가 전부 "시세 오래됨" 으로 건너뛰고 밴드는 지난 종가로 판정한다 — 빈 카드만 남는다.
  it('달력상 휴장일이면 평가·밴드·원장을 호출하지 않는다', async () => {
    const { task, evaluate, exitBand, agentRun } = createFixture({
      holidays: [context.firedAtKst],
    });

    await expect(task.run(context)).resolves.toEqual({ skip: true });
    expect(evaluate.executeAll).not.toHaveBeenCalled();
    expect(exitBand.execute).not.toHaveBeenCalled();
    expect(agentRun.execute).not.toHaveBeenCalled();
  });

  it('계좌 이름을 지정하지 않고 전체 계좌를 슬롯 거래일로 평가한다', async () => {
    const { task, evaluate } = createFixture();

    await task.run(context);

    expect(evaluate.executeAll).toHaveBeenCalledWith(
      new Date('2026-08-11T08:40:00.000Z'),
    );
  });

  it('계좌별 평가를 원장 감사와 채널 요약(청산 없는 날)에 함께 남긴다', async () => {
    const { task, agentRun, exitBand } = createFixture();
    exitBand.execute.mockResolvedValue({ accounts: [], createdCount: 0 });

    const result = await task.run(context);

    expect(result.skip).toBe(false);
    expect(result.summaryText).toContain('*[장기투자]*');
    expect(result.summaryText).toContain('*[단기매매]*');
    expect(agentRun.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        agentType: AgentType.PAPER_TRADE,
        triggerType: TriggerType.AUTOPILOT_PAPER_TRADING_CRON,
        inputSnapshot: {
          taskId: 'paper-trading',
          firedAtKst: '2026-08-11',
        },
      }),
    );
    const run = agentRun.execute.mock.calls[0][0].run;
    const execution = await run({ agentRunId: 71 });
    expect(execution.modelUsed).toBe('deterministic');
    expect(execution.output).toEqual({
      accountCount: 2,
      failedCount: 0,
      accounts: [
        {
          accountName: 'LONG_TERM',
          positionCount: 1,
          staleTickerCount: 0,
          invariantViolationCount: 0,
          suspiciousJumpCount: 0,
          tradeDate: '2026-08-11',
          skipped: false,
          skipReason: null,
          failureReason: null,
        },
        {
          accountName: 'SWING',
          positionCount: 1,
          staleTickerCount: 0,
          invariantViolationCount: 0,
          suspiciousJumpCount: 0,
          tradeDate: '2026-08-11',
          skipped: false,
          skipReason: null,
          failureReason: null,
        },
      ],
      exitBandOrderCount: 0,
      exitBandAccounts: [],
      delistedLiquidation: { fills: [], failures: [] },
    });
  });

  // 계좌가 없는 상태를 조용히 성공으로 남기면 성적표가 비어가는 것을 아무도 모른다.
  it('계좌가 0건이면 청산이 없어도 경고 summary 를 채널로 반환한다', async () => {
    const { task, agentRun, exitBand } = createFixture({ accounts: [] });
    exitBand.execute.mockResolvedValue({ accounts: [], createdCount: 0 });

    const result = await task.run(context);

    expect(result.skip).toBe(false);
    expect(result.summaryText).toContain('평가할 가상 계좌가 없습니다');
    const run = agentRun.execute.mock.calls[0][0].run;
    const execution = await run({ agentRunId: 71 });
    expect(execution.output).toEqual({
      accountCount: 0,
      failedCount: 0,
      accounts: [],
      exitBandOrderCount: 0,
      exitBandAccounts: [],
      delistedLiquidation: { fills: [], failures: [] },
    });
  });

  // 청산 있는 날만 보내던 시기(#778)에는 추이 그림이 생성조차 안 돼 성적을 추적할 수 없었다.
  it('청산 예약이 없는 날도 그림과 요약을 채널로 낸다', async () => {
    const png = Buffer.from('fake-png');
    const { task, exitBand } = createFixture({
      reportImage: {
        png,
        filename: 'paper-return-2026-08-11.png',
        title: '모의투자 수익률 — 2026-08-11',
      },
    });
    exitBand.execute.mockResolvedValue({ accounts: [], createdCount: 0 });

    const result = await task.run(context);

    expect(result.skip).toBe(false);
    expect(result.emptyReason).toBeUndefined();
    expect(result.summaryText).toContain('*[장기투자]*');
    expect(result.detailImage).toEqual({
      png,
      filename: 'paper-return-2026-08-11.png',
      title: '모의투자 수익률: 2026-08-11',
    });
  });

  it('재시도 회차처럼 생성은 0이어도 이미 예약된 청산 매도가 있으면 채널로 알린다', async () => {
    const { task, exitBand } = createFixture();
    exitBand.execute.mockResolvedValue({
      createdCount: 0,
      accounts: [
        {
          accountName: 'LONG_TERM',
          created: 0,
          skippedByPendingSell: 1,
          skippedByNoPosition: 0,
          reasons: [],
        },
      ],
    });

    const result = await task.run(context);

    expect(result.skip).toBe(false);
    expect(result.summaryText).toContain(
      '청산 예약: 다음 거래일 시가 매도 0건 · 이미 예약돼 있던 매도 1건',
    );
  });

  it('밴드 청산이 걸리면 카드와 원장에 예약 내역을 남긴다', async () => {
    const { task, exitBand } = createFixture();
    exitBand.execute.mockResolvedValue({
      createdCount: 1,
      accounts: [
        {
          accountName: 'LONG_TERM',
          created: 1,
          skippedByPendingSell: 0,
          skippedByNoPosition: 0,
          reasons: ['121440 익절 밴드 도달: 평가 손익률 5.26% (기준 +2% 이상)'],
        },
      ],
    });

    const result = await task.run(context);

    expect(result.summaryText).toContain(
      '청산 예약: 다음 거래일 시가 매도 1건',
    );
    expect(result.summaryText).toContain('[장기투자] 121440 익절 밴드 도달');
  });

  // 실패 계좌가 섞여 있어도 성공한 계좌의 청산은 그 회차에 걸려야 한다.
  // 뒤로 미루면 재시도가 실패하는 동안 손절선이 계속 열려 있는다.
  it('평가 실패로 던지기 전에 밴드를 먼저 적용한다', async () => {
    const { task, exitBand } = createFixture({
      accounts: [
        succeededEntry('LONG_TERM'),
        failedEntry('SWING', '시세 조회 실패'),
      ],
    });

    await expect(task.run(context)).rejects.toThrow('평가하지 못했습니다');
    expect(exitBand.execute).toHaveBeenCalledTimes(1);
  });

  // 부분 실패를 성공으로 반환하면 슬롯이 완주 처리되어 BullMQ 재시도가 돌지 않는다.
  // 스냅샷은 거래일 단위라 다음 슬롯이 그날 구멍을 메워주지 못한다.
  it('한 계좌만 실패해도 재시도되도록 실패로 올린다', async () => {
    const { task } = createFixture({
      accounts: [
        succeededEntry('LONG_TERM'),
        failedEntry('SWING', '시세 조회 실패'),
      ],
    });

    await expect(task.run(context)).rejects.toThrow(
      '가상 계좌 2개 중 1개를 평가하지 못했습니다: 단기매매: 시세 조회 실패 (평가 완료: 장기투자)',
    );
  });

  it('모든 계좌가 실패하면 평가 완료 목록 없이 실패로 남긴다', async () => {
    const { task } = createFixture({
      accounts: [
        failedEntry('LONG_TERM', '시세 조회 실패'),
        failedEntry('SWING', '계좌 상태 불일치'),
      ],
    });

    await expect(task.run(context)).rejects.toThrow(
      '가상 계좌 2개 중 2개를 평가하지 못했습니다: 장기투자: 시세 조회 실패 / 단기매매: 계좌 상태 불일치',
    );
  });

  // 폐지 청산은 평가보다 먼저 커밋된다. 평가가 실패해도 무엇을 팔았는지가 실패 원장에 남아야 하고,
  // 성공 회차(재시도 포함)는 카드와 작업 기록에 싣는다.
  const DELISTED_FILL = {
    accountName: 'LONG_TERM',
    tickerCode: '417310',
    tickerName: '코람코더원리츠',
    quantity: '743',
    price: '2455',
  };

  it('평가가 실패해도 폐지 청산 내역을 실패 메시지에 남긴다', async () => {
    const { task, liquidateDelisted } = createFixture({
      accounts: [failedEntry('SWING', '시세 조회 실패')],
    });
    liquidateDelisted.execute.mockResolvedValue({
      fills: [DELISTED_FILL],
      failures: [],
    });

    await expect(task.run(context)).rejects.toThrow(
      '상장폐지 청산 1건 체결: [장기투자] 코람코더원리츠(417310) 743주',
    );
  });

  it('폐지 청산 내역을 카드와 작업 기록에 싣는다', async () => {
    const { task, liquidateDelisted, agentRun } = createFixture({
      accounts: [succeededEntry('LONG_TERM')],
    });
    const delisted = {
      fills: [DELISTED_FILL],
      failures: ['코람코더원리츠(417310): 체결되지 않았습니다'],
    };
    liquidateDelisted.execute.mockResolvedValue(delisted);

    const result = await task.run(context);

    expect(result.summaryText).toContain(
      '*상장폐지 청산 1건*\n• [장기투자] 코람코더원리츠(417310) 743주 · 2455원 청산\n• ⚠️ 코람코더원리츠(417310): 체결되지 않았습니다',
    );
    const run = agentRun.execute.mock.calls[0][0].run;
    const execution = await run({ agentRunId: 71 });
    expect(execution.output.delistedLiquidation).toEqual(delisted);
  });

  // 계좌별 격리(한 계좌의 예외가 나머지 계좌의 평가·적재를 막지 않는 것)는
  // evaluate-paper-account.usecase.spec 의 executeAll 계약이 고정한다.

  it('스냅샷 미적재 사유를 계좌 섹션과 원장에 남긴다', async () => {
    const { task, agentRun } = createFixture({
      accounts: [
        succeededEntry('LONG_TERM', {
          ...EVALUATION,
          skipped: true,
          skipReason: '모든 보유 종목의 시세가 실행일보다 오래되었습니다.',
          positionValue: null,
          totalValue: null,
          returnRate: null,
        }),
      ],
    });

    const result = await task.run(context);

    expect(result.summaryText).toContain(
      '스냅샷 미적재: 모든 보유 종목의 시세가 실행일보다 오래되었습니다.',
    );
    const run = agentRun.execute.mock.calls[0][0].run;
    const execution = await run({ agentRunId: 71 });
    expect(execution.output.accounts[0]).toEqual(
      expect.objectContaining({
        accountName: 'LONG_TERM',
        skipped: true,
        skipReason: '모든 보유 종목의 시세가 실행일보다 오래되었습니다.',
      }),
    );
  });

  // 곡선은 그날 스냅샷까지 담아야 의미가 있다. 평가보다 먼저 만들면 어제까지의 그림이
  // 오늘 카드에 붙는다 — 호출 순서를 계약으로 고정한다.
  it('리포트 이미지를 평가가 끝난 슬롯 거래일로 만들어 카드에 싣는다', async () => {
    const png = Buffer.from('fake-png');
    const { task, reportImage, evaluate } = createFixture({
      reportImage: {
        png,
        filename: 'paper-return-2026-08-11.png',
        title: '모의투자 수익률 — 2026-08-11',
      },
    });

    const result = await task.run(context);

    expect(reportImage.execute).toHaveBeenCalledWith(
      new Date('2026-08-11T08:40:00.000Z'),
    );
    expect(evaluate.executeAll.mock.invocationCallOrder[0]).toBeLessThan(
      reportImage.execute.mock.invocationCallOrder[0],
    );
    expect(result.detailImage).toEqual({
      png,
      filename: 'paper-return-2026-08-11.png',
      title: '모의투자 수익률: 2026-08-11',
    });
  });

  // 그림이 메인으로 올라가면 종목별 내역은 스레드로 내려간다 — 그때 채널에 남는 유일한
  // 글이 이 헤드라인이다. 비면 채널만 보는 사람에게 그날 계좌가 통째로 사라진다.
  it('채널에 남길 헤드라인을 계좌별 한 줄로 싣는다', async () => {
    const { task } = createFixture({
      reportImage: {
        png: Buffer.from('fake-png'),
        filename: 'paper-return-2026-08-11.png',
        title: '모의투자 수익률: 2026-08-11',
      },
    });

    const result = await task.run(context);

    expect(result.headlineText).toContain('*모의투자 장마감 평가: 2026-08-11*');
    expect(result.headlineText).toContain('• 장기투자');
    expect(result.headlineText).toContain('• 단기매매');
    // 종목별 내역은 헤드라인이 아니라 요약(=스레드로 내려갈 본문)에 남는다.
    expect(result.headlineText).not.toContain('*[장기투자]*');
  });

  it('계좌가 0건이면 헤드라인도 없다 — 뒤집을 그림도 그때는 없다', async () => {
    const { task } = createFixture({ accounts: [] });

    const result = await task.run(context);

    expect(result.headlineText).toBeUndefined();
  });

  // 그림은 요약을 보조하는 것이라, 만들지 못한 회차가 보고를 무르지 않아야 한다.
  it('리포트 이미지를 만들지 못하면 요약만 싣는다', async () => {
    // createFixture 의 기본값이 null 이다(그림 없음).
    const { task } = createFixture();

    const outcome = await task.run(context);

    expect(outcome.skip).toBe(false);
    expect(outcome.summaryText).toContain('*[장기투자]*');
    expect(outcome.detailImage).toBeUndefined();
  });
});
