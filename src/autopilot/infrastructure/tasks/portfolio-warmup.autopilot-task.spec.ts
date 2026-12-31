import { ConfigService } from '@nestjs/config';

import { stubOf } from '../../../common/testing/stub.helper';
import { PortfolioWarmupAutopilotTask } from './portfolio-warmup.autopilot-task';

const context = { ownerSlackUserId: 'U1', firedAtKst: '2026-08-18' };
const SITE_URL = 'https://portfolio.example.com';

// 기본 인자를 두지 않는다 — createFixture(undefined) 가 기본값(SITE_URL)으로 되돌아가면
// "미설정" 상황이 재현되지 않는다.
const createFixture = (siteUrl: string | undefined) => {
  const config = { get: jest.fn().mockReturnValue(siteUrl) };
  return {
    task: new PortfolioWarmupAutopilotTask(stubOf<ConfigService>(config)),
  };
};

// 알림 임계(4회) 직전까지 조용한지 확인하고, 임계에 닿은 회차의 결과를 돌려준다.
const runUntilAlert = async (task: PortfolioWarmupAutopilotTask) => {
  for (let count = 1; count < 4; count += 1) {
    await expect(task.run(context)).resolves.toEqual({ skip: true });
  }
  return task.run(context);
};

const mockFetch = (impl: jest.Mock): jest.Mock => {
  global.fetch = stubOf<typeof fetch>(impl);
  return impl;
};

describe('PortfolioWarmupAutopilotTask', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('PORTFOLIO_SITE_URL 이 없으면 호출하지 않고 skip한다', async () => {
    const { task } = createFixture(undefined);
    const fetchMock = mockFetch(jest.fn());

    await expect(task.run(context)).resolves.toEqual({ skip: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('health 가 200이면 알리지 않고 skip한다 (정상은 조용히)', async () => {
    const { task } = createFixture(SITE_URL);
    const fetchMock = mockFetch(jest.fn().mockResolvedValue({ ok: true }));

    await expect(task.run(context)).resolves.toEqual({ skip: true });
    expect(fetchMock).toHaveBeenCalledWith(
      `${SITE_URL}/backend/health`,
      expect.objectContaining({ signal: expect.anything() }),
    );
  });

  it('사이트 주소 끝 슬래시를 중복시키지 않는다', async () => {
    const { task } = createFixture(`${SITE_URL}/`);
    const fetchMock = mockFetch(jest.fn().mockResolvedValue({ ok: true }));

    await task.run(context);

    expect(fetchMock).toHaveBeenCalledWith(
      `${SITE_URL}/backend/health`,
      expect.anything(),
    );
  });

  it('1회 실패로는 알리지 않는다 (콜드스타트·재배포 흡수)', async () => {
    const { task } = createFixture(SITE_URL);
    mockFetch(jest.fn().mockResolvedValue(new Response('', { status: 502 })));

    await expect(task.run(context)).resolves.toEqual({ skip: true });
  });

  it('연속 4회 실패하면 사유를 담아 알린다', async () => {
    const { task } = createFixture(SITE_URL);
    mockFetch(jest.fn().mockResolvedValue(new Response('', { status: 502 })));

    const result = await runUntilAlert(task);

    expect(result.skip).toBe(false);
    expect(result.summaryText).toContain('4회 연속 실패');
    expect(result.summaryText).toContain('HTTP 502');
    expect(result.summaryText).toContain(SITE_URL);
  });

  it('실패 사유에 막은 층을 알리는 헤더와 응답 본문 앞부분을 싣는다', async () => {
    const { task } = createFixture(SITE_URL);
    mockFetch(
      jest.fn().mockImplementation(
        async () =>
          new Response('Too Many Requests\n  rate limited', {
            status: 429,
            headers: {
              'retry-after': '60',
              'x-render-routing': 'blocked',
              'x-unrelated': 'ignored',
            },
          }),
      ),
    );

    const result = await runUntilAlert(task);

    expect(result.summaryText).toContain(
      'HTTP 429 · retry-after=60 · x-render-routing=blocked · Too Many Requests rate limited',
    );
  });

  it('네트워크 예외도 사유로 옮겨 담는다', async () => {
    const { task } = createFixture(SITE_URL);
    mockFetch(
      jest.fn().mockRejectedValue(new Error('The operation timed out')),
    );

    const result = await runUntilAlert(task);

    expect(result.summaryText).toContain('The operation timed out');
  });

  it('실패 뒤 성공하면 연속 카운터가 초기화된다', async () => {
    const { task } = createFixture(SITE_URL);
    const failure = () => new Response('', { status: 503 });
    const fetchMock = mockFetch(
      jest
        .fn()
        .mockResolvedValueOnce(failure())
        .mockResolvedValueOnce(failure())
        .mockResolvedValueOnce(failure())
        .mockResolvedValueOnce({ ok: true })
        .mockResolvedValueOnce(failure()),
    );

    for (let count = 0; count < 4; count += 1) {
      await task.run(context);
    }
    // 카운터가 초기화됐으므로 이 실패는 다시 "1회째" — 알리지 않아야 한다.
    await expect(task.run(context)).resolves.toEqual({ skip: true });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});
