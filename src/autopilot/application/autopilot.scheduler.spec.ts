import { AUTOPILOT_PLAYBOOK } from '../domain/autopilot.playbook';
import { AutopilotScheduler, isLowFrequencyCron } from './autopilot.scheduler';

const makeQueue = () => ({
  add: jest.fn().mockResolvedValue(undefined),
  getRepeatableJobs: jest.fn().mockResolvedValue([]),
  removeRepeatableByKey: jest.fn().mockResolvedValue(undefined),
});

describe('AutopilotScheduler', () => {
  it.each([
    ['0 17 * * 5', true],
    ['10 20 * * 5', true],
    ['0 18 * * 0', true],
    ['0 9 * * 6', true],
    ['0 9 * * 1', true],
    ['0 10 * * 0', true],
    ['0 11 * * 0', true],
    ['0 12 * * 0', true],
    ['0 9 1 * *', true],
    ['30 8 * * *', false],
    ['0 19 * * *', false],
    ['0 13 * * *', false],
    ['10 17 * * 1-5', false],
    ['0 18 * * 1-5', false],
    ['30 16 * * 1-5', false],
    ['*/3 * * * *', false],
    ['*/10 * * * *', false],
    ['50 * * * *', false],
    ['0 0 17 * * 5', true],
    ['0 */3 * * * *', false],
    ['0 17 * *', false],
  ])('cron "%s"의 저빈도 판별값은 %s이다', (pattern, expected) => {
    expect(isLowFrequencyCron(pattern)).toBe(expected);
  });

  it('owner 미설정 → 등록 0 + cleanup 호출', async () => {
    const queue = makeQueue();
    const config = { get: jest.fn().mockReturnValue(undefined) };
    const scheduler = new AutopilotScheduler(queue as never, config as never);
    await scheduler.onApplicationBootstrap();
    expect(queue.add).not.toHaveBeenCalled();
    expect(queue.getRepeatableJobs).toHaveBeenCalled();
  });

  it('owner 설정 → 그룹당 1 repeatable 등록(jobName=groupKey)', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) =>
        key === 'AUTOPILOT_OWNER_SLACK_USER_ID' ? 'U1' : undefined,
      ),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);
    await scheduler.onApplicationBootstrap();

    // 각 그룹당 1번씩 queue.add 호출 — entry 수가 아닌 그룹 수.
    const addCalls: string[] = queue.add.mock.calls.map(
      (call: unknown[]) => call[0] as string,
    );
    // 동일 groupKey 로 중복 등록 없음 (그룹당 exactly 1).
    const unique = new Set(addCalls);
    expect(unique.size).toBe(addCalls.length);
    // SP4: evening(daily-eval+work-reviewer) + morning + noon(assign+po-shadow)
    //   + weekly-summary + impact-report (ceo-meta 는 2026-10-14 폐지)
    //   + run-retro(주간 실행 회고, 단독 그룹) + knowledge-lint(주간 무결성 점검, 단독 그룹)
    //   + docs-sync-audit + preference-learning + run-sweeper + preview-sweeper + ops-supervisor
    //   + stock-monitor + paper-trading + universe-sweep + stock-monitor-us + stock-alert-scoring + pr-review-sweep
    //   + paper-score + ai-cli-env-snapshot + ai-cli-env-apply
    //   + portfolio-warmup(사이트 워밍업) + portfolio-publish(사이트 발행)
    //   + screening-outcome-scoring(회차 종목 사후 채점, 단독 그룹)
    //   + paper-intraday-stop(모의투자 장중 손절, 단독 그룹)
    //   + job-feed(백엔드 채용공고 수집, 단독 그룹) + job-feed-gap(공고 갭 분석, 단독 그룹)
    //   + screening-scorecard(주간 성적 카드, 단독 그룹)
    //   + blog-revision-report(주간 블로그 수정률, 단독 그룹)
    //   + memory-vacuum(주간 세션 기억 색인 청소, 단독 그룹)
    //   + holiday-sync(주간 한국 공휴일 동기화, 단독 그룹)
    //   + study-applicability(오늘의 공부 적용 판정, 단독 그룹)
    //   + idea-triage(평일 아이디어 판정, 단독 그룹)
    //   + cuj-check(매일 핵심 여정 점검, 단독 그룹)
    //   + humanize-research(주간 윤문 규칙 dry-run, 단독 그룹)
    //   + goal-checkin + schedule-reminder + schedule-collect
    //   + reels-publish-offer + instagram-token-check
    //   + reels-insights-collect + reels-insights-weekly + param-tune
    //   + vacation-yearly-grant(연차 입력 확인, 단독 그룹)
    //   + priority-record-checkin(주간 우선순위 결과 확인, 단독 그룹) = 49그룹.
    expect(queue.add).toHaveBeenCalledTimes(49);
    expect(addCalls).toContain('reels-publish-offer');
    expect(addCalls).toContain('instagram-token-check');
    expect(addCalls).toContain('vacation-yearly-grant');
    expect(addCalls).toContain('reels-insights-collect');
    expect(addCalls).toContain('reels-insights-weekly');
    expect(addCalls).toContain('reels-format-decide');
    expect(addCalls).toContain('schedule-collect');
    expect(addCalls).toContain('goal-checkin');
    expect(addCalls).toContain('priority-record-checkin');
    expect(addCalls).toContain('idea-triage');
    expect(addCalls).toContain('memory-vacuum');
    expect(addCalls).toContain('holiday-sync');
    expect(addCalls).toContain('screening-outcome-scoring');
    expect(addCalls).toContain('screening-scorecard');
    expect(addCalls).toContain('evening');
    expect(addCalls).toContain('portfolio-warmup');
    expect(addCalls).toContain('portfolio-publish');
    expect(addCalls).toContain('study-deepdive');
    expect(addCalls).toContain('study-applicability');
    expect(addCalls).toContain('morning');
    expect(addCalls).toContain('noon');
    expect(addCalls).toContain('weekly-summary');
    // 일요일 ceo-meta 는 폐지 — CEO 주간 회고는 weekly-summary(금) 한 곳에서만 만든다.
    expect(addCalls).not.toContain('ceo-meta');
    expect(addCalls).toContain('impact-report');
    expect(addCalls).toContain('run-retro');
    expect(addCalls).toContain('cuj-check');
    expect(addCalls).toContain('knowledge-lint');
    expect(addCalls).toContain('docs-sync-audit');
    expect(addCalls).toContain('preference-learning');
    expect(addCalls).toContain('run-sweeper');
    expect(addCalls).toContain('preview-sweeper');
    expect(addCalls).toContain('ops-supervisor');
    expect(addCalls).toContain('stock-monitor');
    expect(addCalls).toContain('paper-trading');
    expect(addCalls).toContain('paper-score');
    expect(addCalls).toContain('universe-sweep');
    expect(addCalls).toContain('stock-monitor-us');
    expect(addCalls).toContain('stock-alert-scoring');
    expect(addCalls).toContain('pr-review-sweep');
    expect(addCalls).toContain('ai-cli-env-snapshot');
    expect(addCalls).toContain('ai-cli-env-apply');
    expect(addCalls).toContain('job-feed');
    expect(addCalls).toContain('job-feed-gap');
  });

  it.each([undefined, '   '])(
    '하네스 채널이 비면 공통 대상으로 등록하지 않는다: %s',
    async (target) => {
      const queue = makeQueue();
      const config = {
        get: jest.fn((key: string) => {
          if (key === 'AUTOPILOT_OWNER_SLACK_USER_ID') {
            return 'U1';
          }
          if (key === 'AUTOPILOT_HARNESS_TARGET') {
            return target;
          }
          return undefined;
        }),
      };
      const scheduler = new AutopilotScheduler(queue as never, config as never);
      const warn = jest.spyOn(
        (scheduler as never as { logger: { warn: (message: string) => void } })
          .logger,
        'warn',
      );
      await scheduler.onApplicationBootstrap();
      expect(
        queue.add.mock.calls.some(
          (entry: unknown[]) => entry[0] === 'ai-tool-weekly',
        ),
      ).toBe(false);
      expect(queue.add).toHaveBeenCalledTimes(49);
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('하네스 채널 설정 시 주간 그룹을 전용 대상으로 등록한다', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'AUTOPILOT_OWNER_SLACK_USER_ID') {
          return 'U1';
        }
        if (key === 'AUTOPILOT_HARNESS_TARGET') {
          return 'C0HARNESS';
        }
        return undefined;
      }),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);
    await scheduler.onApplicationBootstrap();
    const call = queue.add.mock.calls.find(
      (entry: unknown[]) => entry[0] === 'ai-tool-weekly',
    );
    expect(call?.[1]).toEqual({ ownerSlackUserId: 'U1', target: 'C0HARNESS' });
    expect(call?.[2]).toMatchObject({ attempts: 4 });
    expect(queue.add).toHaveBeenCalledTimes(50);
  });

  it('owner-dm 그룹은 AUTOPILOT_TARGET 을 무시하고 owner ID로 보낸다', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'AUTOPILOT_OWNER_SLACK_USER_ID') {
          return 'U1';
        }
        if (key === 'AUTOPILOT_TARGET') {
          return 'C-channel';
        }
        return undefined;
      }),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);

    await scheduler.onApplicationBootstrap();

    const goalCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'goal-checkin',
    );
    expect(goalCall?.[1]).toEqual({ ownerSlackUserId: 'U1', target: 'U1' });
    expect(goalCall?.[2]).toMatchObject({
      repeat: { pattern: '15 9 * * 1', tz: 'Asia/Seoul' },
    });
  });

  it('evening 그룹 스케줄은 첫 항목(work-reviewer) env 기반 → 19:40', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) =>
        key === 'AUTOPILOT_OWNER_SLACK_USER_ID' ? 'U1' : undefined,
      ),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);
    await scheduler.onApplicationBootstrap();

    const eveningCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'evening',
    );
    expect(eveningCall).toBeDefined();
    expect(eveningCall[2]).toMatchObject({
      repeat: { pattern: '40 19 * * *', tz: 'Asia/Seoul' },
    });
  });

  it('morning 그룹 등록 확인 — jobName="morning", schedule=08:30', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) =>
        key === 'AUTOPILOT_OWNER_SLACK_USER_ID' ? 'U1' : undefined,
      ),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);
    await scheduler.onApplicationBootstrap();

    const morningCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'morning',
    );
    expect(morningCall).toBeDefined();
    expect(morningCall[2]).toMatchObject({
      repeat: { pattern: '30 8 * * *', tz: 'Asia/Seoul' },
    });
  });

  it('주간 그룹은 시간 단위 재시도 옵션으로 등록한다', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) =>
        key === 'AUTOPILOT_OWNER_SLACK_USER_ID' ? 'U1' : undefined,
      ),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);
    await scheduler.onApplicationBootstrap();

    const weeklySummaryCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'weekly-summary',
    );
    expect(weeklySummaryCall).toBeDefined();
    expect(weeklySummaryCall[2]).toMatchObject({
      attempts: 4,
      backoff: { type: 'exponential', delay: 1_800_000 },
    });
  });

  it('금요일 모의투자 채점도 저빈도 재시도 옵션으로 등록한다', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) =>
        key === 'AUTOPILOT_OWNER_SLACK_USER_ID' ? 'U1' : undefined,
      ),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);
    await scheduler.onApplicationBootstrap();

    const paperScoreCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'paper-score',
    );
    expect(paperScoreCall?.[2]).toMatchObject({
      repeat: { pattern: '10 20 * * 5', tz: 'Asia/Seoul' },
      attempts: 4,
      backoff: { type: 'exponential', delay: 1_800_000 },
    });
  });

  it('일간 그룹은 기존 재시도 옵션으로 등록한다', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) =>
        key === 'AUTOPILOT_OWNER_SLACK_USER_ID' ? 'U1' : undefined,
      ),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);
    await scheduler.onApplicationBootstrap();

    const morningCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'morning',
    );
    expect(morningCall).toBeDefined();
    expect(morningCall[2]).toMatchObject({
      attempts: 2,
      backoff: { type: 'exponential', delay: 60_000 },
    });
  });

  it('첫 항목 schedule override의 resolved cron으로 repeat와 재시도 정책을 등록한다', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'AUTOPILOT_OWNER_SLACK_USER_ID') {
          return 'U1';
        }
        if (key === 'AUTOPILOT_WEEKLY_SUMMARY_SCHEDULE') {
          return '0 17 * * *';
        }
        return undefined;
      }),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);
    await scheduler.onApplicationBootstrap();

    const weeklySummaryCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'weekly-summary',
    );
    expect(weeklySummaryCall).toBeDefined();
    expect(weeklySummaryCall[2]).toMatchObject({
      repeat: { pattern: '0 17 * * *', tz: 'Asia/Seoul' },
      attempts: 2,
      backoff: { type: 'exponential', delay: 60_000 },
    });
  });

  it('AI CLI 환경 태스크는 계약 전용 cron/timezone 키를 우선 적용한다', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'AUTOPILOT_OWNER_SLACK_USER_ID') {
          return 'U1';
        }
        if (key === 'AI_CLI_ENV_SNAPSHOT_CRON') {
          return '15 18 * * 5';
        }
        if (key === 'AI_CLI_ENV_SNAPSHOT_TIMEZONE') {
          return 'America/New_York';
        }
        if (key === 'AI_CLI_ENV_APPLY_CRON') {
          return '30 11 * * *';
        }
        if (key === 'AI_CLI_ENV_APPLY_TIMEZONE') {
          return 'Europe/London';
        }
        return undefined;
      }),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);

    await scheduler.onApplicationBootstrap();

    const snapshotCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'ai-cli-env-snapshot',
    );
    const applyCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'ai-cli-env-apply',
    );
    expect(snapshotCall?.[2]).toMatchObject({
      repeat: { pattern: '15 18 * * 5', tz: 'America/New_York' },
    });
    expect(applyCall?.[2]).toMatchObject({
      repeat: { pattern: '30 11 * * *', tz: 'Europe/London' },
    });
  });

  it('AUTOPILOT_INVEST_TARGET → 투자 라인만 채널로, 나머지는 공통 TARGET 유지', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'AUTOPILOT_OWNER_SLACK_USER_ID') {
          return 'U1';
        }
        if (key === 'AUTOPILOT_TARGET') {
          return 'U1';
        }
        if (key === 'AUTOPILOT_INVEST_TARGET') {
          return 'C0STOCK';
        }
        return undefined;
      }),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);

    await scheduler.onApplicationBootstrap();

    const stockCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'stock-monitor',
    );
    const morningCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'morning',
    );
    expect(stockCall?.[1]).toMatchObject({
      ownerSlackUserId: 'U1',
      target: 'C0STOCK',
    });
    // override 가 없는 그룹까지 끌려가면 안 된다 — 이 단언이 없으면 전역 치환도 통과한다.
    expect(morningCall?.[1]).toMatchObject({
      ownerSlackUserId: 'U1',
      target: 'U1',
    });

    // 투자 라인은 전수로 확인한다. 대표 한둘만 보면 태그 누락이 조용히 통과한다.
    const investGroups = AUTOPILOT_PLAYBOOK.filter(
      (entry) => entry.line === 'invest',
    ).map((entry) => entry.digestGroup ?? entry.id);
    expect(investGroups).toHaveLength(12);
    for (const groupKey of investGroups) {
      const call = queue.add.mock.calls.find(
        (item: unknown[]) => item[0] === groupKey,
      );
      expect(call?.[1]).toMatchObject({ target: 'C0STOCK' });
    }
  });

  it('AUTOPILOT_CAREER_TARGET → 커리어 라인만 채널로, 투자·공통은 각자 유지', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'AUTOPILOT_OWNER_SLACK_USER_ID') {
          return 'U1';
        }
        if (key === 'AUTOPILOT_TARGET') {
          return 'U1';
        }
        if (key === 'AUTOPILOT_INVEST_TARGET') {
          return 'C0STOCK';
        }
        if (key === 'AUTOPILOT_CAREER_TARGET') {
          return 'C0JOB';
        }
        return undefined;
      }),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);

    await scheduler.onApplicationBootstrap();

    // 라인이 둘 이상일 때 서로 섞이지 않는지가 이 단언의 요지다 — 키를 하나만 두고
    // 보면 "override 가 먹는다"까지만 확인되고, 다른 라인이 끌려가는 것은 못 잡는다.
    const careerGroups = AUTOPILOT_PLAYBOOK.filter(
      (entry) => entry.line === 'career',
    ).map((entry) => entry.digestGroup ?? entry.id);
    expect(careerGroups).toHaveLength(2);
    for (const groupKey of careerGroups) {
      const call = queue.add.mock.calls.find(
        (item: unknown[]) => item[0] === groupKey,
      );
      expect(call?.[1]).toMatchObject({ target: 'C0JOB' });
    }

    const stockCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'stock-monitor',
    );
    const morningCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'morning',
    );
    expect(stockCall?.[1]).toMatchObject({ target: 'C0STOCK' });
    expect(morningCall?.[1]).toMatchObject({ target: 'U1' });
  });

  it('AUTOPILOT_REVIEW_TARGET → PR 리뷰 스윕만 채널로, 공통은 유지', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'AUTOPILOT_OWNER_SLACK_USER_ID') {
          return 'U1';
        }
        if (key === 'AUTOPILOT_TARGET') {
          return 'C0COMMON';
        }
        if (key === 'AUTOPILOT_REVIEW_TARGET') {
          return 'C0REVIEW';
        }
        return undefined;
      }),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);

    await scheduler.onApplicationBootstrap();

    const sweepCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'pr-review-sweep',
    );
    const morningCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'morning',
    );
    expect(sweepCall?.[1]).toMatchObject({ target: 'C0REVIEW' });
    expect(morningCall?.[1]).toMatchObject({ target: 'C0COMMON' });
  });

  it('AUTOPILOT_CAREER_TARGET 미설정이면 커리어 라인도 공통 TARGET 을 쓴다', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'AUTOPILOT_OWNER_SLACK_USER_ID') {
          return 'U1';
        }
        if (key === 'AUTOPILOT_TARGET') {
          return 'C0COMMON';
        }
        return undefined;
      }),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);

    await scheduler.onApplicationBootstrap();

    const jobFeedCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'job-feed',
    );
    expect(jobFeedCall?.[1]).toMatchObject({ target: 'C0COMMON' });
  });

  it('AUTOPILOT_INVEST_TARGET 미설정이면 투자 라인도 공통 TARGET 을 쓴다', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'AUTOPILOT_OWNER_SLACK_USER_ID') {
          return 'U1';
        }
        if (key === 'AUTOPILOT_TARGET') {
          return 'C0COMMON';
        }
        return undefined;
      }),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);

    await scheduler.onApplicationBootstrap();

    const stockCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'stock-monitor',
    );
    expect(stockCall?.[1]).toMatchObject({ target: 'C0COMMON' });
  });

  it('AUTOPILOT_TARGET 이 콤마뿐이면 값 없음으로 보고 owner 로 떨어진다', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'AUTOPILOT_OWNER_SLACK_USER_ID') {
          return 'U1';
        }
        if (key === 'AUTOPILOT_TARGET') {
          return ', ,';
        }
        return undefined;
      }),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);

    await scheduler.onApplicationBootstrap();

    // 이 값을 그대로 흘리면 orchestrator 의 split/filter 가 대상 0개를 만들어 슬랙에 한 건도
    // 나가지 않는데 cron 은 성공으로 끝난다. 전 그룹이 대상이므로 전수로 확인한다.
    expect(queue.add.mock.calls.length).toBeGreaterThan(0);
    for (const call of queue.add.mock.calls) {
      expect(call[1]).toMatchObject({ target: 'U1' });
    }
  });

  it('라인 TARGET 이 콤마뿐이면 owner 가 아니라 공통 TARGET 으로 떨어진다', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'AUTOPILOT_OWNER_SLACK_USER_ID') {
          return 'U1';
        }
        if (key === 'AUTOPILOT_TARGET') {
          return 'C0COMMON';
        }
        if (key === 'AUTOPILOT_INVEST_TARGET') {
          return ',,';
        }
        return undefined;
      }),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);

    await scheduler.onApplicationBootstrap();

    // 미설정과 같은 취급이므로 문서화된 폴백 사슬(라인 → 공통 → owner)의 한 칸만 내려가야 한다.
    // 수신 측에서 막으면 owner 까지 한 번에 떨어져 이 단언이 깨진다.
    const stockCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'stock-monitor',
    );
    expect(stockCall?.[1]).toMatchObject({ target: 'C0COMMON' });
  });

  it('빈 조각이 섞인 TARGET 은 실제 대상만 남긴다', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'AUTOPILOT_OWNER_SLACK_USER_ID') {
          return 'U1';
        }
        if (key === 'AUTOPILOT_TARGET') {
          return 'C1, ,C2,';
        }
        return undefined;
      }),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);

    await scheduler.onApplicationBootstrap();

    const morningCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'morning',
    );
    expect(morningCall?.[1]).toMatchObject({ target: 'C1,C2' });
  });

  it('콤마 규칙은 schedule 로 번지지 않는다 — `0 9,18 * * *` 는 그대로 쓴다', async () => {
    const queue = makeQueue();
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'AUTOPILOT_OWNER_SLACK_USER_ID') {
          return 'U1';
        }
        if (key === 'AUTOPILOT_WEEKLY_SUMMARY_SCHEDULE') {
          return '0 9,18 * * 5';
        }
        return undefined;
      }),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);

    await scheduler.onApplicationBootstrap();

    const weeklySummaryCall = queue.add.mock.calls.find(
      (call: unknown[]) => call[0] === 'weekly-summary',
    );
    expect(weeklySummaryCall?.[2]).toMatchObject({
      repeat: { pattern: '0 9,18 * * 5', tz: 'Asia/Seoul' },
    });
  });

  it('앱이 꺼진 사이 놓친 회차는 보충하되 투자 라인 그룹은 보충하지 않는다', async () => {
    const now = Date.now();
    const missed = [
      { key: 'm', name: 'morning', next: now - 60_000 },
      { key: 'p', name: 'paper-order-fill', next: now - 60_000 },
    ];
    const registered = [
      { key: 'm', name: 'morning', next: now + 24 * 60 * 60_000 },
      { key: 'p', name: 'paper-order-fill', next: now + 24 * 60 * 60_000 },
    ];
    const queue = {
      ...makeQueue(),
      getRepeatableJobs: jest
        .fn()
        .mockResolvedValueOnce(missed) // 보충 (정리 전)
        .mockResolvedValueOnce(missed) // 정리
        .mockResolvedValue(registered), // 재등록 뒤 취소 판정
      getJob: jest.fn().mockResolvedValue({
        data: { ownerSlackUserId: 'U1', target: 'U1' },
        opts: { attempts: 2 },
      }),
      remove: jest.fn(),
    };
    const config = {
      get: jest.fn((key: string) =>
        key === 'AUTOPILOT_OWNER_SLACK_USER_ID' ? 'U1' : undefined,
      ),
    };
    const scheduler = new AutopilotScheduler(queue as never, config as never);

    await scheduler.onApplicationBootstrap();

    const catchUpIds = queue.add.mock.calls
      .map((call: unknown[]) => (call[2] as { jobId: string }).jobId)
      .filter((jobId: string) => jobId.startsWith('catchup-'));
    expect(catchUpIds).toEqual([`catchup-morning-${now - 60_000}`]);
    expect(queue.remove).not.toHaveBeenCalled();
    // 보충은 정리보다 먼저 들어간다 — 사이에 죽어도 다음 부팅이 다시 찾게.
    expect(
      queue.add.mock.invocationCallOrder[
        queue.add.mock.calls.findIndex((call: unknown[]) =>
          String((call[2] as { jobId: string }).jobId).startsWith('catchup-'),
        )
      ],
    ).toBeLessThan(queue.removeRepeatableByKey.mock.invocationCallOrder[0]);
  });

  describe('미국장 감시를 놓쳤을 때', () => {
    // 뉴욕 2026-12-02(수) 16:30 회차
    const MISSED_AT = new Date('2026-12-02T21:30:00Z').getTime();
    const HOUR_MS = 60 * 60_000;

    afterEach(() => jest.useRealTimers());

    const bootAfter = async (delayMs: number, enabled = 'true') => {
      jest.useFakeTimers().setSystemTime(MISSED_AT + delayMs);
      const queue = {
        ...makeQueue(),
        getRepeatableJobs: jest
          .fn()
          .mockResolvedValueOnce([
            { key: 'u', name: 'stock-monitor-us', next: MISSED_AT },
            { key: 'p', name: 'paper-order-fill', next: MISSED_AT },
          ])
          .mockResolvedValue([]),
        getJob: jest.fn().mockResolvedValue({ data: {}, opts: {} }),
      };
      const config = {
        get: jest.fn(
          (key: string) =>
            ({
              AUTOPILOT_OWNER_SLACK_USER_ID: 'U1',
              STOCK_MONITOR_ENABLED: enabled,
            })[key],
        ),
      };
      const publisher = { publishCronFailure: jest.fn() };
      await new AutopilotScheduler(
        queue as never,
        config as never,
        publisher as never,
      ).onApplicationBootstrap();
      const catchUpIds = queue.add.mock.calls
        .map((call: unknown[]) => (call[2] as { jobId: string }).jobId)
        .filter((jobId: string) => jobId.startsWith('catchup-'));
      return { catchUpIds, publisher };
    };

    it('3시간 안에 켜지면 보충하고 알리지 않는다', async () => {
      const { catchUpIds, publisher } = await bootAfter(3 * HOUR_MS);
      expect(catchUpIds).toEqual([`catchup-stock-monitor-us-${MISSED_AT}`]);
      expect(publisher.publishCronFailure).not.toHaveBeenCalled();
    });

    it('감시를 꺼 두었으면 놓쳐도 알리지 않는다', async () => {
      const { publisher } = await bootAfter(4 * HOUR_MS, 'false');
      expect(publisher.publishCronFailure).not.toHaveBeenCalled();
    });

    it('더 늦으면 다음 거래일 봉이 섞이므로 보충하지 않고 놓쳤다고 알린다', async () => {
      const { catchUpIds, publisher } = await bootAfter(3 * HOUR_MS + 1);
      expect(catchUpIds).toEqual([]);
      expect(publisher.publishCronFailure).toHaveBeenCalledTimes(1);
      expect(publisher.publishCronFailure).toHaveBeenCalledWith({
        cronName: 'Autopilot task stock-monitor-us',
        incidentKey: 'task:stock-monitor-us',
        ownerSlackUserId: 'U1',
        errorMessage: expect.stringContaining(
          '2026-12-03 06:30 회차를 놓쳤습니다.',
        ),
      });
    });
  });
});
