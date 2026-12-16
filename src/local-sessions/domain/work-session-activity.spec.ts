import {
  estimateWorkSessionActivity,
  formatWorkSessionActivityEstimate,
} from './work-session-activity';
import { WorkSessionDigest } from './work-session-digest';

const at = (time: string): number => new Date(time).getTime();
const session = (
  sessionId: string,
  repo: string,
  times: string[] | undefined,
): WorkSessionDigest => ({
  source: 'codex',
  sessionId,
  repo,
  branch: null,
  title: null,
  pullRequests: [],
  firstPrompt: '요청',
  lastPrompt: null,
  lastReply: null,
  lastActivityAt: new Date('2026-12-15T14:50:00Z'),
  activityEventTimesMs: times?.map(at),
});

describe('estimateWorkSessionActivity', () => {
  it('5분 이내의 관측 간격만 세고 긴 유휴 간격과 빈 기록은 0으로 둔다', () => {
    const estimate = estimateWorkSessionActivity([
      session('one', 'repo-a', [
        '2026-12-15T09:00:00Z',
        '2026-12-15T09:04:00Z',
        '2026-12-15T10:00:00Z',
        '2026-12-15T10:00:30Z',
      ]),
      session('empty', 'repo-b', []),
      session('missing', 'repo-c', undefined),
    ]);

    expect(estimate.repositories).toEqual([
      {
        repo: 'repo-a',
        seconds: 270,
        firstAtMs: at('2026-12-15T09:00:00Z'),
        lastAtMs: at('2026-12-15T10:00:30Z'),
      },
    ]);
    expect(estimate.measuredSessionCount).toBe(1);
    expect(estimate.unmeasuredSessionCount).toBe(2);
    expect(
      formatWorkSessionActivityEstimate([
        session('short', 'repo-a', [
          '2026-12-15T09:00:00Z',
          '2026-12-15T09:00:30Z',
        ]),
      ]),
    ).toContain('1분 미만');
  });

  it('동일 세션 중복과 같은 저장소의 동시 구간을 합치되 저장소별 중복은 허용한다', () => {
    const estimate = estimateWorkSessionActivity([
      session('one', 'repo-a', [
        '2026-12-15T09:00:00Z',
        '2026-12-15T09:05:00Z',
      ]),
      session('one', 'repo-a', [
        '2026-12-15T09:00:00Z',
        '2026-12-15T09:05:00Z',
      ]),
      session('two', 'repo-a', [
        '2026-12-15T09:02:00Z',
        '2026-12-15T09:07:00Z',
      ]),
      session('three', 'repo-b', [
        '2026-12-15T09:02:00Z',
        '2026-12-15T09:07:00Z',
      ]),
    ]);

    expect(
      estimate.repositories.map(({ repo, seconds }) => ({ repo, seconds })),
    ).toEqual([
      { repo: 'repo-a', seconds: 420 },
      { repo: 'repo-b', seconds: 300 },
    ]);
    expect(estimate.measuredSessionCount).toBe(3);
  });

  it('서로 다른 저장소로 기록된 동일 ID는 분포에서 제외한다', () => {
    const estimate = estimateWorkSessionActivity([
      session('one', 'repo-a', [
        '2026-12-15T09:00:00Z',
        '2026-12-15T09:01:00Z',
      ]),
      session('one', 'repo-b', [
        '2026-12-15T09:00:00Z',
        '2026-12-15T09:01:00Z',
      ]),
    ]);
    expect(estimate.repositories).toEqual([]);
    expect(estimate.unmeasuredSessionCount).toBe(1);
  });
});
