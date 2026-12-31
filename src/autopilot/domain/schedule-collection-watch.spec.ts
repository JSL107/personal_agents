import { isScheduleCollectionStale } from './schedule-collection-watch';

// 직전 회차: 2026-12-30(수) 19:30 KST
const LAST_FIRE = new Date('2026-12-30T10:30:00Z');

describe('isScheduleCollectionStale', () => {
  it('직전 회차까지 3시간 넘게 성공이 없으면 낡은 것으로 본다', () => {
    const succeededAt = new Date('2026-12-30T07:00:00Z');
    expect(
      isScheduleCollectionStale({
        lastSucceededAt: succeededAt,
        lastFireBeforeToday: LAST_FIRE,
      }),
    ).toBe(true);
  });

  it('3시간 이내의 일시 실패는 알리지 않는다', () => {
    const succeededAt = new Date('2026-12-30T07:30:00Z');
    expect(
      isScheduleCollectionStale({
        lastSucceededAt: succeededAt,
        lastFireBeforeToday: LAST_FIRE,
      }),
    ).toBe(false);
  });

  it('성공 기록이나 직전 회차가 없으면 알리지 않는다', () => {
    expect(
      isScheduleCollectionStale({
        lastSucceededAt: null,
        lastFireBeforeToday: LAST_FIRE,
      }),
    ).toBe(false);
    expect(
      isScheduleCollectionStale({
        lastSucceededAt: LAST_FIRE,
        lastFireBeforeToday: null,
      }),
    ).toBe(false);
  });
});
