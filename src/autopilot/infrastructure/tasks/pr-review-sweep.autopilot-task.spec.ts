import { stubOf } from '../../../common/testing/stub.helper';
import { HarvestReviewSignalsUsecase } from '../../../pr-review-loop/application/harvest-review-signals.usecase';
import { SweepPrReviewsUsecase } from '../../../pr-review-loop/application/sweep-pr-reviews.usecase';
import {
  SweepExecution,
  SweepPullRequestResult,
} from '../../../pr-review-loop/domain/publish-outcome.type';
import { AutopilotTaskResult } from '../../domain/autopilot-task.port';
import { PrReviewSweepAutopilotTask } from './pr-review-sweep.autopilot-task';

const CONTEXT = { ownerSlackUserId: 'U123', firedAtKst: '2026-07-31' };

describe('PrReviewSweepAutopilotTask', () => {
  let harvestUsecase: jest.Mocked<Pick<HarvestReviewSignalsUsecase, 'execute'>>;
  let sweepUsecase: jest.Mocked<Pick<SweepPrReviewsUsecase, 'execute'>>;
  let task: PrReviewSweepAutopilotTask;

  beforeEach(() => {
    harvestUsecase = {
      execute: jest.fn().mockResolvedValue({
        acked: 0,
        fixed: 0,
        rejected: 0,
        stale: 0,
        resolved: 0,
        judged: 0,
        skipped: 0,
        contradicted: 0,
        newlyHeld: [],
        heldCardIds: [],
        quotaStopped: false,
        adoption: [],
      }),
    };
    sweepUsecase = { execute: jest.fn() };
    task = new PrReviewSweepAutopilotTask(
      stubOf<HarvestReviewSignalsUsecase>(harvestUsecase),
      stubOf<SweepPrReviewsUsecase>(sweepUsecase),
    );
  });

  it('id 는 pr-review-sweep', () => {
    expect(task.id).toBe('pr-review-sweep');
  });

  it('결과가 없으면 skip: 15분마다 빈 알림을 보내지 않는다', async () => {
    sweepUsecase.execute.mockResolvedValue({
      results: [],
      quotaStopped: false,
    });

    await expect(task.run(CONTEXT)).resolves.toEqual({ skip: true });
  });

  it('결과가 있으면 요약을 summaryText 로 낸다', async () => {
    sweepUsecase.execute.mockResolvedValue({
      quotaStopped: false,
      results: [
        {
          prRef: 'JSL107/personal_agents#180',
          riskLevel: 'high',
          outcome: {
            inline: 2,
            file: 0,
            issueComment: 0,
            dryRun: 0,
            notPosted: 0,
            dropped: 0,
            duplicate: 0,
          },
        },
      ],
    });

    const result = await task.run(CONTEXT);

    expect(result.skip).toBe(false);
    expect(result.summaryText).toContain('JSL107/personal_agents#180');
    expect(result.summaryText).toContain('인라인 2');
  });

  it('앞 회차가 도는 중이면 수확·스윕 없이 skip 하고, 끝난 뒤 회차는 다시 돈다', async () => {
    let finishFirst: (value: {
      results: never[];
      quotaStopped: boolean;
    }) => void = () => undefined;
    sweepUsecase.execute.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
    );
    const first = task.run(CONTEXT);
    await Promise.resolve();

    await expect(task.run(CONTEXT)).resolves.toEqual({ skip: true });
    expect(harvestUsecase.execute).toHaveBeenCalledTimes(1);
    expect(sweepUsecase.execute).toHaveBeenCalledTimes(1);

    sweepUsecase.execute.mockResolvedValue({
      results: [],
      quotaStopped: false,
    });
    finishFirst({ results: [], quotaStopped: false });
    await first;
    // skip 된 회차 몫을 이어서 한 번 돌았다.
    expect(sweepUsecase.execute).toHaveBeenCalledTimes(2);

    await task.run(CONTEXT);
    // 다음 회차는 skip 된 회차가 없었으니 이어 돌지 않는다.
    expect(sweepUsecase.execute).toHaveBeenCalledTimes(3);
  });

  describe('도는 동안 skip 된 회차 이어 돌기', () => {
    const resultFor = (pullNumber: number): SweepPullRequestResult => ({
      prRef: `JSL107/personal_agents#${pullNumber}`,
      riskLevel: 'high',
      outcome: {
        inline: 1,
        file: 0,
        issueComment: 0,
        dryRun: 0,
        notPosted: 0,
        dropped: 0,
        duplicate: 0,
      },
    });

    // 다음 mockImplementationOnce 를 손으로 끝낼 수 있는 스윕으로 세운다.
    const holdNextSweep = (sweep: SweepExecution): (() => void) => {
      let finish: () => void = () => undefined;
      sweepUsecase.execute.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve(sweep);
          }),
      );
      return () => finish();
    };

    // 첫 스윕이 끝나기 전에 정규 회차 하나가 들어와 skip 되는 상황을 만든다.
    const runWithSkippedTick = async (
      firstSweep: SweepExecution,
    ): Promise<AutopilotTaskResult> => {
      const finishFirst = holdNextSweep(firstSweep);
      const first = task.run(CONTEXT);
      await Promise.resolve();
      await expect(task.run(CONTEXT)).resolves.toEqual({ skip: true });
      finishFirst();
      return await first;
    };

    it('이어 돈 회차의 결과를 앞 회차 결과와 합쳐 한 요약으로 낸다', async () => {
      sweepUsecase.execute.mockResolvedValue({
        results: [resultFor(182)],
        quotaStopped: false,
      });

      const result = await runWithSkippedTick({
        results: [resultFor(181)],
        quotaStopped: false,
      });

      expect(sweepUsecase.execute).toHaveBeenCalledTimes(2);
      // 수확은 회차당 한 번이면 된다 — 이어 돌기는 리뷰 스윕만 다시 돈다.
      expect(harvestUsecase.execute).toHaveBeenCalledTimes(1);
      expect(result.summaryText).toContain('JSL107/personal_agents#181');
      expect(result.summaryText).toContain('JSL107/personal_agents#182');
    });

    it('이어 돌기는 한 번뿐이다: 이어 도는 중에 또 skip 돼도 더 돌지 않는다', async () => {
      const finishFirst = holdNextSweep({
        results: [resultFor(181)],
        quotaStopped: false,
      });
      const finishCatchUp = holdNextSweep({
        results: [resultFor(182)],
        quotaStopped: false,
      });
      sweepUsecase.execute.mockResolvedValue({
        results: [],
        quotaStopped: false,
      });

      const first = task.run(CONTEXT);
      await Promise.resolve();
      await task.run(CONTEXT);
      finishFirst();
      await new Promise((resolve) => setImmediate(resolve));
      expect(sweepUsecase.execute).toHaveBeenCalledTimes(2);
      // 이어 도는 중에 정규 회차가 또 들어왔다.
      await expect(task.run(CONTEXT)).resolves.toEqual({ skip: true });
      finishCatchUp();
      await first;

      expect(sweepUsecase.execute).toHaveBeenCalledTimes(2);
    });

    it('앞 회차가 쿼터로 끊겼으면 이어 돌지 않는다', async () => {
      const result = await runWithSkippedTick({
        results: [],
        quotaStopped: true,
      });

      expect(sweepUsecase.execute).toHaveBeenCalledTimes(1);
      expect(result.skip).toBe(false);
    });

    it('이어 돈 회차가 실패하면 앞 회차 결과만으로 요약을 낸다', async () => {
      sweepUsecase.execute.mockRejectedValue(new Error('boom'));

      const result = await runWithSkippedTick({
        results: [resultFor(181)],
        quotaStopped: false,
      });

      expect(sweepUsecase.execute).toHaveBeenCalledTimes(2);
      expect(result.skip).toBe(false);
      expect(result.summaryText).toContain('JSL107/personal_agents#181');
    });

    it('이어 돈 회차가 쿼터로 끊기면 쿼터 중단으로 알린다', async () => {
      sweepUsecase.execute.mockResolvedValue({
        results: [],
        quotaStopped: true,
      });

      const result = await runWithSkippedTick({
        results: [],
        quotaStopped: false,
      });

      expect(result.skip).toBe(false);
      expect(result.guardKeySuffix).toContain('quota-stopped');
    });
  });

  it('회차가 실패해도 다음 회차를 막지 않는다', async () => {
    sweepUsecase.execute.mockRejectedValueOnce(new Error('boom'));
    await expect(task.run(CONTEXT)).rejects.toThrow('boom');

    sweepUsecase.execute.mockResolvedValue({
      results: [],
      quotaStopped: false,
    });
    await expect(task.run(CONTEXT)).resolves.toEqual({ skip: true });
    expect(sweepUsecase.execute).toHaveBeenCalledTimes(2);
  });

  it('수확을 리뷰 스윕보다 먼저 실행한다', async () => {
    const callOrder: string[] = [];
    harvestUsecase.execute.mockImplementation(async () => {
      callOrder.push('harvest');
      return {
        acked: 0,
        fixed: 0,
        rejected: 0,
        stale: 0,
        resolved: 0,
        judged: 0,
        skipped: 0,
        contradicted: 0,
        newlyHeld: [],
        heldCardIds: [],
        quotaStopped: false,
        adoption: [],
      };
    });
    sweepUsecase.execute.mockImplementation(async () => {
      callOrder.push('sweep');
      return { results: [], quotaStopped: false };
    });

    await task.run(CONTEXT);

    expect(callOrder).toEqual(['harvest', 'sweep']);
  });

  it('리뷰 결과가 없어도 수확 결과가 있으면 알림을 만든다', async () => {
    harvestUsecase.execute.mockResolvedValue({
      acked: 2,
      rejected: 1,
      fixed: 1,
      stale: 0,
      resolved: 3,
      judged: 0,
      skipped: 0,
      contradicted: 0,
      newlyHeld: [],
      heldCardIds: [],
      quotaStopped: false,
      adoption: [
        {
          repo: 'JSL107/personal_agents',
          category: 'TEST',
          // 「이상」 경로로 렌더되게 낮춰 둔다(80% 미만). 정상 범위면 개수로만 묶여
          // 수치가 사라지고, 그러면 전달 구간을 볼 수 없다.
          adopted: 10,
          rejected: 7,
          total: 17,
          ratePercent: 61,
          changePercentPoint: 3,
        },
      ],
    });
    sweepUsecase.execute.mockResolvedValue({
      results: [],
      quotaStopped: false,
    });

    const result = await task.run(CONTEXT);

    expect(result.skip).toBe(false);
    expect(result.summaryText).toContain('👍 2');
    expect(result.summaryText).toContain('👎 1');
    // 수확 결과와 함께 구간 채택률도 요약에 실린다. formatter spec 은 adoption 을 직접 주입하므로
    // task → formatter 전달 구간(카테고리·표본·수치가 온전히 넘어가는지)은 이 층에서만 덮인다.
    // 그래서 개수 표기가 아니라 수치까지 단언한다 — 표본을 낮춰 「이상」 경로로 렌더되게 둔다.
    expect(result.summaryText).toContain('TEST 61%(17)');
  });

  it('수확 실패는 경고만 남기고 리뷰 스윕을 계속한다', async () => {
    harvestUsecase.execute.mockRejectedValue(new Error('harvest down'));
    sweepUsecase.execute.mockResolvedValue({
      quotaStopped: false,
      results: [
        {
          prRef: 'a/b#1',
          riskLevel: 'low',
          outcome: {
            inline: 1,
            file: 0,
            issueComment: 0,
            dryRun: 0,
            notPosted: 0,
            dropped: 0,
            duplicate: 0,
          },
        },
      ],
    });

    const result = await task.run(CONTEXT);

    expect(result.skip).toBe(false);
    expect(sweepUsecase.execute).toHaveBeenCalledTimes(1);
    expect(result.summaryText).toContain('a/b#1');
  });

  it('판정·미결 카운터만 있으면 상태 전이가 아니므로 알림을 생략한다', async () => {
    harvestUsecase.execute.mockResolvedValue({
      acked: 0,
      fixed: 0,
      rejected: 0,
      stale: 0,
      resolved: 0,
      judged: 2,
      skipped: 1,
      contradicted: 0,
      newlyHeld: [],
      heldCardIds: [],
      quotaStopped: false,
      adoption: [],
    });
    sweepUsecase.execute.mockResolvedValue({
      results: [],
      quotaStopped: false,
    });

    await expect(task.run(CONTEXT)).resolves.toEqual({ skip: true });
  });

  it('보류(contradicted)만 있어도 알림을 보낸다: 사람이 손대야 풀린다', async () => {
    // hasHarvestResult 가 이 카운터를 안 보면 보류만 있는 회차가 통째로 skip 되어
    // 카드가 조용히 OPEN 에 쌓인다(👎 + 수용 답글 모순, 카드 57 사고).
    harvestUsecase.execute.mockResolvedValue({
      acked: 0,
      fixed: 0,
      rejected: 0,
      stale: 0,
      resolved: 0,
      judged: 1,
      skipped: 0,
      contradicted: 1,
      newlyHeld: [],
      heldCardIds: [7],
      quotaStopped: false,
      adoption: [],
    });
    sweepUsecase.execute.mockResolvedValue({
      results: [],
      quotaStopped: false,
    });

    const result = await task.run(CONTEXT);

    expect(result.skip).toBe(false);
    expect(result.summaryText).toContain('보류 1');
    // 하루 1회 발송 가드(그룹×날짜)는 그날 첫 회차만 통과시킨다 — 뒤 회차에 새로
    // 생긴 보류가 묻히지 않도록 건수를 접미사로 실어 orchestrator 의 가드 키에
    // 반영한다(autopilot-task.port.ts AutopilotTaskResult.guardKeySuffix 참조).
    expect(result.guardKeySuffix).toBe('held-7');
  });

  it('새로 보류된 카드가 있으면 id 를 접미사에 실어 같은 날 같은 건수의 새 보류도 묻히지 않게 한다', async () => {
    // 건수만 실으면 오전 보류 1건이 풀리고 오후에 다른 카드가 보류돼도 키가 같아 묻힌다.
    // 새 보류는 사람이 72시간 안에 봐야 하는 카드다.
    harvestUsecase.execute.mockResolvedValue({
      acked: 0,
      fixed: 0,
      rejected: 0,
      stale: 0,
      resolved: 0,
      judged: 1,
      skipped: 0,
      contradicted: 2,
      newlyHeld: [
        { id: 12, repo: 'o/r', pullNumber: 3, githubCommentId: '9' },
        { id: 4, repo: 'o/r', pullNumber: 3, githubCommentId: '8' },
      ],
      heldCardIds: [12, 4],
      quotaStopped: false,
      adoption: [],
    });
    sweepUsecase.execute.mockResolvedValue({
      results: [],
      quotaStopped: false,
    });

    const result = await task.run(CONTEXT);

    expect(result.guardKeySuffix).toBe('held-4.12');
  });

  it('보류가 처음 생긴 회차와 이어진 다음 회차는 같은 접미사다: 같은 보류 요약을 두 번 보내지 않는다', async () => {
    const outcome = (newlyHeld: { id: number }[]) => ({
      acked: 0,
      fixed: 0,
      rejected: 0,
      stale: 0,
      resolved: 0,
      judged: 0,
      skipped: 0,
      contradicted: 1,
      newlyHeld: newlyHeld.map(({ id }) => ({
        id,
        repo: 'o/r',
        pullNumber: 3,
        githubCommentId: '9',
      })),
      heldCardIds: [7],
      quotaStopped: false,
      adoption: [],
    });
    sweepUsecase.execute.mockResolvedValue({
      results: [],
      quotaStopped: false,
    });

    harvestUsecase.execute.mockResolvedValueOnce(outcome([{ id: 7 }]));
    const first = await task.run(CONTEXT);
    harvestUsecase.execute.mockResolvedValueOnce(outcome([]));
    const next = await task.run(CONTEXT);

    expect(first.guardKeySuffix).toBe('held-7');
    expect(next.guardKeySuffix).toBe(first.guardKeySuffix);
  });

  // 수확 전용 회차는 발송하되 접미사를 비운다 = 기본 날짜 키 = 하루 첫 1 회.
  // 한때 harvested 건수를 접미사로 실어 회차마다 통과시켰고, 그 결과 2026-09-18 하루 23 회
  // 발송 중 8 회가 수확 전용이었다(Redis 가드 키 실측). 수확이 알리는 것은 이미 단 반응과
  // 자동으로 닫힌 카드라 받은 시점에 할 일이 없다 — 즉시성이 필요한 카드 게시·쿼터 중단과
  // 같은 자격을 주지 않는다.
  it('수확만 있는 회차는 접미사를 비워 하루 1 회로 접는다', async () => {
    harvestUsecase.execute.mockResolvedValue({
      acked: 1,
      fixed: 0,
      rejected: 0,
      stale: 0,
      resolved: 1,
      judged: 0,
      skipped: 0,
      contradicted: 0,
      newlyHeld: [],
      heldCardIds: [],
      quotaStopped: false,
      adoption: [],
    });
    sweepUsecase.execute.mockResolvedValue({
      results: [],
      quotaStopped: false,
    });

    const result = await task.run(CONTEXT);

    expect(result.skip).toBe(false);
    expect(result.guardKeySuffix).toBeUndefined();
  });

  // 수확이 접미사를 만들지 않아도 **카드·보류·쿼터 회차의 키를 오염시키지는 않는다** —
  // 그 셋의 접미사에 수확 건수가 섞이면 같은 카드가 수확 건수만 달라진 채 다시 나간다.
  it('카드와 수확이 함께 있는 회차의 접미사는 카드 지문뿐이다', async () => {
    harvestUsecase.execute.mockResolvedValue({
      acked: 2,
      fixed: 0,
      rejected: 0,
      stale: 3,
      resolved: 0,
      judged: 0,
      skipped: 0,
      contradicted: 0,
      newlyHeld: [],
      heldCardIds: [],
      quotaStopped: false,
      adoption: [],
    });
    sweepUsecase.execute.mockResolvedValue({
      quotaStopped: false,
      results: [
        {
          prRef: 'JSL107/personal_agents#180',
          riskLevel: 'high',
          outcome: {
            inline: 3,
            file: 0,
            issueComment: 0,
            dryRun: 0,
            notPosted: 0,
            dropped: 0,
            duplicate: 0,
          },
        },
      ],
    });

    const result = await task.run(CONTEXT);

    expect(result.skip).toBe(false);
    expect(result.guardKeySuffix).toBe('cards-JSL107/personal_agents#180x3');
  });

  it('새로 게시한 카드가 있으면 PR 별 지문을 접미사에 싣는다: 오후에 달린 지적이 묻히지 않게', async () => {
    sweepUsecase.execute.mockResolvedValue({
      quotaStopped: false,
      results: [
        {
          prRef: 'JSL107/personal_agents#180',
          riskLevel: 'high',
          outcome: {
            inline: 2,
            file: 1,
            issueComment: 0,
            dryRun: 0,
            notPosted: 0,
            dropped: 0,
            duplicate: 0,
          },
        },
      ],
    });

    const result = await task.run(CONTEXT);

    expect(result.skip).toBe(false);
    expect(result.guardKeySuffix).toBe('cards-JSL107/personal_agents#180x3');
  });

  // 총 건수만 실으면 오전 PR A 1 건과 오후 PR B 1 건이 같은 키로 접혀 후자가 막힌다 —
  // 이 변경이 없애려던 바로 그 시나리오다.
  it('건수가 같아도 대상 PR 이 다르면 접미사가 갈린다', async () => {
    const runWith = async (prRef: string): Promise<string | undefined> => {
      sweepUsecase.execute.mockResolvedValue({
        quotaStopped: false,
        results: [
          {
            prRef,
            riskLevel: 'high',
            outcome: {
              inline: 1,
              file: 0,
              issueComment: 0,
              dryRun: 0,
              notPosted: 0,
              dropped: 0,
              duplicate: 0,
            },
          },
        ],
      });
      const outcome = await task.run(CONTEXT);
      return outcome.guardKeySuffix;
    };

    const first = await runWith('JSL107/personal_agents#180');
    const second = await runWith('JSL107/personal_agents#181');

    expect(first).not.toBe(second);
  });

  it('여러 PR 의 지문은 스윕 순서와 무관하게 같은 키가 된다', async () => {
    const buildSweepResult = (prRef: string, inline: number) => ({
      prRef,
      riskLevel: 'high',
      outcome: {
        inline,
        file: 0,
        issueComment: 0,
        dryRun: 0,
        notPosted: 0,
        dropped: 0,
        duplicate: 0,
      },
    });
    const first = buildSweepResult('JSL107/personal_agents#180', 2);
    const second = buildSweepResult('JSL107/personal_agents#181', 1);

    sweepUsecase.execute.mockResolvedValue({
      quotaStopped: false,
      results: [first, second],
    });
    const forward = (await task.run(CONTEXT)).guardKeySuffix;

    sweepUsecase.execute.mockResolvedValue({
      quotaStopped: false,
      results: [second, first],
    });
    const reversed = (await task.run(CONTEXT)).guardKeySuffix;

    expect(reversed).toBe(forward);
  });

  // 🔴 이 회차가 skip 되지 않으면 접미사가 비어 기본 날짜 키로 발송된다. 그날 첫 발송이
  // 접미사 키를 소비했다면 기본 키는 아직 미소비라 그대로 통과해, 새 내용이 없는데도 요약이
  // 한 번 더 나간다(실측 2026-09-11 09:06:15 과 같은 형태).
  it('이미 있는 카드(duplicate)만 나온 회차는 skip 한다: 기본 날짜 키를 소비하지 않게', async () => {
    sweepUsecase.execute.mockResolvedValue({
      quotaStopped: false,
      results: [
        {
          prRef: 'JSL107/personal_agents#180',
          riskLevel: 'low',
          outcome: {
            inline: 0,
            file: 0,
            issueComment: 0,
            dryRun: 0,
            notPosted: 0,
            dropped: 0,
            duplicate: 5,
          },
        },
      ],
    });

    await expect(task.run(CONTEXT)).resolves.toEqual({ skip: true });
  });

  // 게시 실패(notPosted)·상한 초과(dropped)는 사람이 봐야 하는 신호다. duplicate 와 함께
  // 묶어 skip 하면 그 회차가 통째로 사라져 조용한 실패가 된다.
  it('게시 실패·상한 초과만 있어도 알리고 접미사를 싣는다', async () => {
    sweepUsecase.execute.mockResolvedValue({
      quotaStopped: false,
      results: [
        {
          prRef: 'JSL107/personal_agents#180',
          riskLevel: 'low',
          outcome: {
            inline: 0,
            file: 0,
            issueComment: 0,
            dryRun: 0,
            notPosted: 1,
            dropped: 2,
            duplicate: 5,
          },
        },
      ],
    });

    const result = await task.run(CONTEXT);

    expect(result.skip).toBe(false);
    expect(result.guardKeySuffix).toBe('cards-JSL107/personal_agents#180x3');
  });

  // 불변식: 즉시 알려야 하는 세 부류(카드 게시·보류·쿼터 중단)는 반드시 접미사를 갖는다.
  // 하나라도 비면 기본 날짜 키를 소비해, 그날의 수확 요약 1 회와 서로를 가로막는다.
  // (수확 전용 회차가 기본 키를 쓰는 것은 의도다 — 위 「하루 1 회로 접는다」 테스트.)
  it('카드·보류·쿼터 회차는 접미사를 갖는다', async () => {
    const cases = [
      {
        harvest: { contradicted: 1, heldCardIds: [9] },
        sweep: { results: [], quotaStopped: false },
      },
      { harvest: {}, sweep: { results: [], quotaStopped: true } },
      {
        harvest: {},
        sweep: {
          quotaStopped: false,
          results: [
            {
              prRef: 'JSL107/personal_agents#180',
              riskLevel: 'high',
              outcome: {
                inline: 1,
                file: 0,
                issueComment: 0,
                dryRun: 0,
                notPosted: 0,
                dropped: 0,
                duplicate: 0,
              },
            },
          ],
        },
      },
    ];

    for (const testCase of cases) {
      harvestUsecase.execute.mockResolvedValue({
        acked: 0,
        fixed: 0,
        rejected: 0,
        stale: 0,
        resolved: 0,
        judged: 0,
        skipped: 0,
        contradicted: 0,
        newlyHeld: [],
        heldCardIds: [],
        quotaStopped: false,
        adoption: [],
        ...testCase.harvest,
      });
      sweepUsecase.execute.mockResolvedValue(testCase.sweep);

      const result = await task.run(CONTEXT);

      expect(result.skip).toBe(false);
      expect(result.guardKeySuffix).toBeDefined();
    }
  });
  // 실측(2026-08-07~08): 쿼터 소진으로 26 회차가 연속 실패하는 동안 산출물이 0 이라
  // 전부 skip 으로 빠져, 30 시간짜리 중단이 Slack 에 한 번도 나타나지 않았다.
  it('수확이 쿼터로 끊기면 산출물이 0 이어도 알린다', async () => {
    harvestUsecase.execute.mockResolvedValue({
      acked: 0,
      fixed: 0,
      rejected: 0,
      stale: 0,
      resolved: 0,
      judged: 0,
      skipped: 7,
      contradicted: 0,
      newlyHeld: [],
      heldCardIds: [],
      quotaStopped: true,
      adoption: [],
    });
    sweepUsecase.execute.mockResolvedValue({
      results: [],
      quotaStopped: false,
    });

    const result = await task.run(CONTEXT);

    expect(result.skip).toBe(false);
    expect(result.summaryText).toContain('쿼터 소진');
    // skip 을 푸는 것만으로는 부족하다 — 보류가 0 인 쿼터 회차는 가드 키가 그룹×날짜
    // 그대로라, 그날 앞 회차(카드 게시 등)가 이미 소비했으면 "이미 발송됨" 으로 막힌다
    // (autopilot.orchestrator.ts buildGuardKey).
    expect(result.guardKeySuffix).toBe('quota-stopped');
  });

  it('리뷰 스윕이 쿼터로 끊기면 수확이 조용해도 알린다', async () => {
    sweepUsecase.execute.mockResolvedValue({
      results: [],
      quotaStopped: true,
    });

    const result = await task.run(CONTEXT);

    expect(result.skip).toBe(false);
    expect(result.summaryText).toContain('쿼터 소진');
    expect(result.guardKeySuffix).toBe('quota-stopped');
  });

  it('보류와 쿼터 중단이 겹치면 접미사에 둘 다 싣는다', async () => {
    // 한 task 는 접미사를 하나만 낼 수 있다(orchestrator 가 task 당 1개 수집). 한쪽만
    // 실으면 다른 쪽의 상태 변화가 키에 안 보여, 보류 건수가 그대로인 채 쿼터가 끊긴
    // 회차(혹은 그 반대)가 앞 회차 키와 겹쳐 막힌다.
    harvestUsecase.execute.mockResolvedValue({
      acked: 0,
      fixed: 0,
      rejected: 0,
      stale: 0,
      resolved: 0,
      judged: 1,
      skipped: 4,
      contradicted: 2,
      newlyHeld: [],
      heldCardIds: [3, 5],
      quotaStopped: true,
      adoption: [],
    });
    sweepUsecase.execute.mockResolvedValue({
      results: [],
      quotaStopped: false,
    });

    const result = await task.run(CONTEXT);

    expect(result.guardKeySuffix).toBe('held-3.5+quota-stopped');
  });
});
