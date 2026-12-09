import { ConfigService } from '@nestjs/config';

import { evaluateContract } from '../../../agent-registry/contract-inspector';
import { AgentRunService } from '../../../agent-run/application/agent-run.service';
import { TriggerType } from '../../../agent-run/domain/agent-run.type';
import { stubOf } from '../../../common/testing/stub.helper';
import { holidayCalendarOf } from '../../../holiday/domain/business-calendar';
import { AgentType } from '../../../model-router/domain/model-router.type';
import {
  ApplyIntradayStopResult,
  ApplyIntradayStopUsecase,
} from '../../../paper-trading/application/apply-intraday-stop.usecase';
import { PaperIntradayStopAutopilotTask } from './paper-intraday-stop.autopilot-task';

const context = { ownerSlackUserId: 'U1', firedAtKst: '2026-08-11' };

const resultOf = (
  overrides: Partial<ApplyIntradayStopResult> = {},
): ApplyIntradayStopResult => ({
  window: 'TRADING',
  // 2026-08-11(화) 09:32 KST — 손절 판정 첫 회차.
  asOf: new Date('2026-08-11T00:32:00.000Z'),
  accountCount: 2,
  inspectedCount: 2,
  priceErrorCount: 0,
  priceErrors: [],
  notTradedCount: 0,
  corporateActionCount: 0,
  corporateActions: [],
  fillFailureCount: 0,
  accountFailures: [],
  decidedCount: 0,
  filledCount: 0,
  fills: [],
  skippedByPendingSell: 0,
  skippedByNoPosition: 0,
  accountFailureCount: 0,
  ...overrides,
});

const createFixture = (input?: {
  enabled?: string;
  result?: ApplyIntradayStopResult;
}) => {
  const applyIntradayStop = {
    execute: jest.fn().mockResolvedValue(input?.result ?? resultOf()),
  };
  const config = {
    get: jest.fn().mockReturnValue(input?.enabled ?? 'true'),
  };
  let executionOutput: unknown;
  const agentRun = {
    execute: jest.fn(async (executionInput) => {
      const execution = await executionInput.run({ agentRunId: 83 });
      executionOutput = execution;
      return {
        result: execution.result,
        modelUsed: execution.modelUsed,
        agentRunId: 83,
      };
    }),
  };
  return {
    task: new PaperIntradayStopAutopilotTask(
      stubOf<ApplyIntradayStopUsecase>(applyIntradayStop),
      stubOf<ConfigService>(config),
      stubOf<AgentRunService>(agentRun),
      // 추석 연휴가 든 실제 달력. 기존 케이스(평일 08-11)는 이 달력 아래에서도 그대로여야 한다.
      {
        load: async () =>
          holidayCalendarOf(['2026-09-24', '2026-09-25', '2026-09-26']),
      },
    ),
    applyIntradayStop,
    agentRun,
    getExecutionOutput: () => executionOutput,
  };
};

describe('PaperIntradayStopAutopilotTask', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('게이트가 true가 아니면 usecase와 AgentRun을 호출하지 않는다', async () => {
    const { task, applyIntradayStop, agentRun } = createFixture({
      enabled: 'false',
    });

    await expect(task.run(context)).resolves.toEqual({ skip: true });
    expect(applyIntradayStop.execute).not.toHaveBeenCalled();
    expect(agentRun.execute).not.toHaveBeenCalled();
  });

  it.each(['2026-09-24', '2026-09-25'])(
    '달력상 휴장일(%s)이면 시세 조회도 AgentRun 도 하지 않는다',
    async (firedAtKst) => {
      const { task, applyIntradayStop, agentRun } = createFixture();

      await expect(
        task.run({ ownerSlackUserId: 'U1', firedAtKst }),
      ).resolves.toEqual({ skip: true });
      expect(applyIntradayStop.execute).not.toHaveBeenCalled();
      expect(agentRun.execute).not.toHaveBeenCalled();
    },
  );

  it('연휴 뒤 첫 거래일(09-28)은 평소대로 손절을 판정한다', async () => {
    const { task, applyIntradayStop } = createFixture();

    await task.run({ ownerSlackUserId: 'U1', firedAtKst: '2026-09-28' });

    expect(applyIntradayStop.execute).toHaveBeenCalledTimes(1);
  });

  it('장 시작 전이면 의도적 skip 사유를 반환한다', async () => {
    const { task } = createFixture({
      result: resultOf({ window: 'BEFORE_OPEN' }),
    });

    await expect(task.run(context)).resolves.toEqual({
      skip: true,
      summaryText: '장중 손절 시간 창 이전: 주문 미처리',
    });
  });

  it('장 마감 뒤면 의도적 skip 사유를 반환한다', async () => {
    const { task } = createFixture({
      result: resultOf({ window: 'AFTER_CLOSE' }),
    });

    await expect(task.run(context)).resolves.toEqual({
      skip: true,
      summaryText: '장중 손절 시간 창 종료: 주문 미처리',
    });
  });

  it('체결·조회 실패·판정이 모두 0건이면 조용히 skip한다', async () => {
    const { task } = createFixture({
      result: resultOf({
        filledCount: 0,
        priceErrorCount: 0,
        notTradedCount: 0,
        fillFailureCount: 0,
        accountFailures: [],
        decidedCount: 0,
      }),
    });

    await expect(task.run(context)).resolves.toEqual({ skip: true });
  });

  // 공휴일에는 전 종목이 오늘 봉을 못 받아 실패로 잡힌다. 이 회차를 알리면 휴장일마다
  // 5분 간격으로 같은 카드가 70장 나간다.
  it('판정에 성공한 종목이 하나도 없으면 휴장으로 보고 조용히 skip한다', async () => {
    const { task } = createFixture({
      result: resultOf({ inspectedCount: 0, notTradedCount: 4 }),
    });

    await expect(task.run(context)).resolves.toEqual({ skip: true });
  });

  // 기업행동 보류는 청산 0건·판정 0건으로 끝나 위 조용히-skip 조건에 그대로 걸린다.
  // 정확히 알려야 할 회차가 침묵하면 배당금이나 늘어난 수량이 장부에서 빠진 사실을
  // 아무도 모른 채 지나간다.
  it('기업행동으로 보류한 회차는 skip하지 않고 종목별 사유를 싣는다', async () => {
    const { task } = createFixture({
      result: resultOf({
        inspectedCount: 0,
        filledCount: 0,
        decidedCount: 0,
        corporateActionCount: 1,
        corporateActions: [
          '코람코더원리츠(417310) 가격이 전일 대비 0.2136배로 변했습니다 — ' +
            '하루 가격제한(±30%) 밖이라 분할·병합·배당락 또는 시세 오류로 봅니다.',
        ],
      }),
    });

    await expect(task.run(context)).resolves.toEqual({
      skip: false,
      summaryText:
        '*장중 손절*: 8/11(화) 09:32 · 0건 청산\n' +
        ' • 기업행동 의심으로 손절 판정 보류 1건: 그 종목은 이번 회차에 청산되지 ' +
        '않았습니다. 배당락이면 받을 배당금이, 분할이면 늘어난 수량이 장부에 아직 ' +
        '없으니 확인이 필요합니다\n' +
        '   - 코람코더원리츠(417310) 가격이 전일 대비 0.2136배로 변했습니다: ' +
        '하루 가격제한(±30%) 밖이라 분할·병합·배당락 또는 시세 오류로 봅니다.',
    });
  });

  // 반대로 일부만 실패한 회차는 진짜 부분 장애라 알려야 한다.
  it('일부 종목만 조회에 실패하면 카드를 낸다', async () => {
    const { task } = createFixture({
      result: resultOf({ inspectedCount: 2, priceErrorCount: 1 }),
    });

    const result = await task.run(context);

    expect(result.skip).toBe(false);
    expect(result.summaryText).toContain('시세 조회 실패 1건');
  });

  // 계좌 실패까지 조용한 skip 에 묶이면, 예외를 삼킨 회차가 "손절 0건" 과 구분되지 않는다.
  it('체결이 없어도 계좌 처리 실패가 있으면 카드를 낸다', async () => {
    const { task } = createFixture({
      result: resultOf({
        accountFailureCount: 2,
        accountFailures: [
          { accountName: 'SWING', reason: 'db down' },
          { accountName: 'LONG_TERM', reason: 'timeout' },
        ],
      }),
    });

    const result = await task.run(context);

    expect(result.skip).toBe(false);
    expect(result.summaryText).toContain(
      '계좌 2개는 처리 중 오류로 건너뛰었습니다',
    );
    // 건수만 남기면 원장을 봐도 무엇을 볼지 알 수 없다.
    expect(result.summaryText).toContain('단기매매: db down');
    expect(result.summaryText).toContain('장기투자: timeout');
  });

  it('체결 내역을 raw 계좌명과 escape된 종목명으로 정확히 포맷한다', async () => {
    const { task } = createFixture({
      result: resultOf({
        decidedCount: 2,
        filledCount: 2,
        fills: [
          {
            accountName: 'SWING',
            tickerCode: '008930',
            tickerName: '한미사이언스',
            quantity: '32',
            price: '46100.4',
            returnRatePercent: -18.275,
          },
          {
            accountName: 'LONG<&>',
            tickerCode: '020120',
            tickerName: '키다리<스튜디오>',
            quantity: '1358',
            price: '4900',
            returnRatePercent: -7.55,
          },
        ],
      }),
    });

    await expect(task.run(context)).resolves.toEqual({
      skip: false,
      summaryText:
        '*장중 손절*: 8/11(화) 09:32 현재가 · 2건 청산\n' +
        ' • [단기매매] 008930 한미사이언스 32주 @ 46,100원 (-18.28%)\n' +
        ' • [LONG&lt;&amp;&gt;] 020120 키다리&lt;스튜디오&gt; 1,358주 @ 4,900원 (-7.55%)',
    });
  });

  it('시세 조회 실패가 있으면 다음 회차 재시도 문구를 덧붙인다', async () => {
    const { task } = createFixture({
      result: resultOf({ priceErrorCount: 3 }),
    });

    await expect(task.run(context)).resolves.toEqual({
      skip: false,
      summaryText:
        '*장중 손절*: 8/11(화) 09:32 · 0건 청산\n' +
        ' • 시세 조회 실패 3건: 시세 공급자 쪽 문제일 수 있습니다. 그 종목은 이번 회차에 손절 판정을 받지 못했습니다',
    });
  });

  // 건수만 있으면 한도 초과·타임아웃·공급 중단·못 읽는 종가가 같은 문장으로 보인다.
  it('시세 조회 실패 사유를 종목별로 붙이고 종목명을 escape한다', async () => {
    const { task } = createFixture({
      result: resultOf({
        priceErrorCount: 2,
        priceErrors: [
          '종목<&>(005930): 토스증권 일봉 조회 실패: HTTP 500 Internal Server Error',
          '코람코더원리츠(417310): 쓸 수 없는 종가 0',
        ],
      }),
    });

    await expect(task.run(context)).resolves.toEqual({
      skip: false,
      summaryText:
        '*장중 손절*: 8/11(화) 09:32 · 0건 청산\n' +
        ' • 시세 조회 실패 2건: 시세 공급자 쪽 문제일 수 있습니다. 그 종목은 이번 회차에 손절 판정을 받지 못했습니다\n' +
        '   - 종목&lt;&amp;&gt;(005930): 토스증권 일봉 조회 실패: HTTP 500 Internal Server Error\n' +
        '   - 코람코더원리츠(417310): 쓸 수 없는 종가 0',
    });
  });

  it('손절 판정은 났지만 체결되지 않았으면 skip하지 않는다', async () => {
    const { task } = createFixture({
      result: resultOf({
        decidedCount: 2,
        filledCount: 0,
        skippedByPendingSell: 1,
        skippedByNoPosition: 1,
      }),
    });

    await expect(task.run(context)).resolves.toEqual({
      skip: false,
      summaryText:
        '*장중 손절*: 8/11(화) 09:32 · 0건 청산\n' +
        ' • 손절 판정 후 미체결 2건: 기존 매도 주문 대기 1건 · 보유 수량 없음 1건',
    });
  });

  it('skip 사유로 설명되지 않는 미체결도 보조 라인에 남긴다', async () => {
    const { task } = createFixture({
      result: resultOf({
        decidedCount: 3,
        filledCount: 0,
        skippedByPendingSell: 1,
        skippedByNoPosition: 1,
      }),
    });

    await expect(task.run(context)).resolves.toEqual({
      skip: false,
      summaryText:
        '*장중 손절*: 8/11(화) 09:32 · 0건 청산\n' +
        ' • 손절 판정 후 미체결 3건: 기존 매도 주문 대기 1건 · 보유 수량 없음 1건 · 기타 체결 미완료 1건',
    });
  });

  it('실행 시각과 AgentRun input/output 계약을 정확히 지킨다', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-08-12T02:34:56.000Z'));
    const applyResult = resultOf({
      inspectedCount: 7,
      priceErrorCount: 2,
      // 빈 배열로 두면 사유를 잃는 구현도 통과한다(실측: `priceErrors: []` 로 바꿔치기해도
      // 이 파일 전건이 통과했다). 원장까지 값이 살아 오는지는 여기서 고정한다.
      priceErrors: [
        '한미사이언스(008930): 토스증권 일봉 조회 실패: HTTP 500 Internal Server Error',
        '키다리스튜디오(020120): 쓸 수 없는 종가 0',
      ],
      decidedCount: 3,
      filledCount: 1,
      skippedByPendingSell: 1,
      skippedByNoPosition: 1,
      fills: [
        {
          accountName: 'SWING',
          tickerCode: '008930',
          tickerName: '한미사이언스',
          quantity: '32',
          price: '46100',
          returnRatePercent: -18.28,
        },
      ],
    });
    const { task, applyIntradayStop, agentRun, getExecutionOutput } =
      createFixture({ result: applyResult });

    await task.run(context);

    expect(applyIntradayStop.execute).toHaveBeenCalledWith({
      executedAt: new Date('2026-08-12T02:34:56.000Z'),
      agentRunId: 83,
    });
    const executionInput = agentRun.execute.mock.calls[0][0];
    expect(executionInput.agentType).toBe(AgentType.PAPER_TRADE);
    expect(executionInput.triggerType).toBe(
      TriggerType.AUTOPILOT_PAPER_INTRADAY_STOP_CRON,
    );
    expect(executionInput.inputSnapshot).toEqual({
      taskId: 'paper-intraday-stop',
      firedAtKst: '2026-08-11',
    });
    expect(getExecutionOutput()).toEqual({
      result: {
        skip: false,
        summaryText:
          '*장중 손절*: 8/11(화) 09:32 현재가 · 1건 청산\n' +
          ' • [단기매매] 008930 한미사이언스 32주 @ 46,100원 (-18.28%)\n' +
          ' • 시세 조회 실패 2건: 시세 공급자 쪽 문제일 수 있습니다. 그 종목은 이번 회차에 손절 판정을 받지 못했습니다\n' +
          '   - 한미사이언스(008930): 토스증권 일봉 조회 실패: HTTP 500 Internal Server Error\n' +
          '   - 키다리스튜디오(020120): 쓸 수 없는 종가 0\n' +
          ' • 손절 판정 후 미체결 2건: 기존 매도 주문 대기 1건 · 보유 수량 없음 1건',
      },
      modelUsed: 'deterministic',
      output: {
        inspectedCount: 7,
        priceErrorCount: 2,
        priceErrors: [
          '한미사이언스(008930): 토스증권 일봉 조회 실패: HTTP 500 Internal Server Error',
          '키다리스튜디오(020120): 쓸 수 없는 종가 0',
        ],
        notTradedCount: 0,
        corporateActionCount: 0,
        corporateActions: [],
        decidedCount: 3,
        filledCount: 1,
        fillFailureCount: 0,
        skippedByPendingSell: 1,
        skippedByNoPosition: 1,
        accountFailureCount: 0,
        accountFailures: [],
      },
    });
  });

  // 이 워커는 PAPER_TRADE 라는 이름을 일일 평가 워커와 나눠 쓴다. 계약이 그쪽 형태만 알던
  // 동안 성공 실행 전건이 "필수 필드 3개 누락" 으로 기록됐다(2026-08-28 실측 167/167, 점수 0).
  // 원장에 남기는 output 을 계약으로 직접 채점해, 형태와 계약이 다시 갈리면 여기서 깨지게 한다.
  it('원장에 남기는 산출물이 자기 직무 계약을 만족한다', async () => {
    const { task, getExecutionOutput } = createFixture();

    await task.run(context);

    const executed = getExecutionOutput() as { output: unknown };
    const evaluation = evaluateContract(AgentType.PAPER_TRADE, executed.output);

    expect(evaluation.violations).toEqual([]);
    expect(evaluation.score).toBe(1);
  });
});
