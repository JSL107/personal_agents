import { buildYearlyGrantNotice } from './yearly-grant-notice';

const holidays = {
  isHoliday: ({ month, day }: { month: number; day: number }) =>
    (month === 1 && day === 1) || (month === 12 && day === 25),
};

const noticeOn = (
  [year, month, day]: [number, number, number],
  grants: [number, number][],
) =>
  buildYearlyGrantNotice({
    today: { year, month, day },
    grantedDaysByYear: new Map(grants),
    holidays,
  });

describe('buildYearlyGrantNotice', () => {
  it('통보값을 쓰지 않는 환경에는 묻지 않는다', () => {
    expect(noticeOn([2027, 12, 28], [])).toBeNull();
  });

  it('12월 하순에 다음 해 값이 없으면 넣을 값을 알려준다', () => {
    expect(noticeOn([2027, 12, 24], [[2027, 20]])).toBeNull();
    expect(noticeOn([2027, 12, 27], [[2027, 20]])).toContain(',2028:');
  });

  it('다음 해 값이 있으면 조용하다', () => {
    const grants: [number, number][] = [
      [2027, 20],
      [2028, 18],
    ];
    expect(noticeOn([2027, 12, 27], grants)).toBeNull();
  });

  it('해가 바뀌어도 값이 없으면 입력할 때까지 알린다', () => {
    expect(noticeOn([2028, 1, 3], [[2027, 20]])).toContain('2028년');
    expect(noticeOn([2028, 2, 10], [[2027, 20]])).toContain('2028년');
  });

  // 2027-01-01 은 공휴일(금)이라 첫 근무일은 1/4(월)이다.
  it('새해 첫 근무일에만 바뀐 일수를 확인받는다', () => {
    expect(noticeOn([2027, 1, 1], [[2027, 20]])).toBeNull();
    expect(noticeOn([2027, 1, 4], [[2027, 20]])).toContain('20일로 바뀌었어요');
    expect(noticeOn([2027, 1, 5], [[2027, 20]])).toBeNull();
  });

  it('전환 직전 해에는 올해 값이 없다고 알리지 않는다', () => {
    expect(noticeOn([2026, 12, 28], [[2027, 20]])).toBeNull();
  });

  it('주말과 공휴일에는 보내지 않는다', () => {
    expect(noticeOn([2027, 12, 26], [[2027, 20]])).toBeNull();
    expect(noticeOn([2028, 12, 25], [[2027, 20]])).toBeNull();
  });
});
