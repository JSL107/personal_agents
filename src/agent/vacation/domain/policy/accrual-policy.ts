import {
  addDays,
  addYears,
  comparePlainDate,
  monthsElapsed,
  PlainDate,
  yearsElapsed,
} from '../plain-date';

export interface AccrualResult {
  // null = 회사 통보값이 아직 입력되지 않은 해.
  grantedDays: number | null;
  periodStart: PlainDate;
  periodEnd: PlainDate;
}

// 발생 규칙을 교체 가능한 전략으로 추상화 (확장: 근로기준법 가산 등).
export interface AccrualPolicy {
  accrualFor(hireDate: PlainDate, asOf: PlainDate): AccrualResult;
}

// 1년 미만: 만 1개월당 1일 (최대 11). 1년 이상: 매년 15일 고정(가산 없음).
// firstYearAdvanceDays: 회사가 1년차 연차를 입사 때 선지급한 경우의 일수. 주어지면 1년차 부여를
// 이 값으로 고정한다 — 이후 월 발생분은 더하지 않고, 2년차 15일에서 차감하지도 않는다.
export class MonthlyThenFixed15Policy implements AccrualPolicy {
  constructor(private readonly firstYearAdvanceDays?: number) {}

  accrualFor(hireDate: PlainDate, asOf: PlainDate): AccrualResult {
    const years = yearsElapsed(hireDate, asOf);

    if (years < 1) {
      const months = monthsElapsed(hireDate, asOf);
      return {
        grantedDays: this.firstYearAdvanceDays ?? Math.min(months, 11),
        periodStart: hireDate,
        periodEnd: addDays(addYears(hireDate, 1), -1),
      };
    }

    return {
      grantedDays: 15,
      periodStart: addYears(hireDate, years),
      periodEnd: addDays(addYears(hireDate, years + 1), -1),
    };
  }
}

// 회사가 회계연도(1/1~12/31) 기준으로 통보한 부여 일수. 통보값이 처음 있는 해부터 역년 회기로 바뀐다.
// 그 직전 해의 입사일 회기는 12/31 에서 끊는다 — 안 끊으면 새해 사용분이 두 회기에 모두 잡힌다.
// 전환 뒤 통보값이 빠진 해는 부여를 null 로 둔다 — 입사일 계산으로 돌아가면 틀린 숫자가 정상처럼 보인다.
export class CalendarYearGrantPolicy implements AccrualPolicy {
  constructor(
    private readonly grantedDaysByYear: ReadonlyMap<number, number>,
    private readonly fallback: AccrualPolicy,
  ) {}

  // eslint-disable-next-line no-restricted-syntax -- AccrualPolicy 인터페이스 시그니처를 따른다
  accrualFor(hireDate: PlainDate, asOf: PlainDate): AccrualResult {
    const yearEnd: PlainDate = { year: asOf.year, month: 12, day: 31 };
    // 설정이 비면 Infinity 라 항상 입사일 계산을 쓴다.
    const firstYear = Math.min(...this.grantedDaysByYear.keys());
    if (asOf.year >= firstYear) {
      return {
        grantedDays: this.grantedDaysByYear.get(asOf.year) ?? null,
        periodStart: { year: asOf.year, month: 1, day: 1 },
        periodEnd: yearEnd,
      };
    }

    const accrual = this.fallback.accrualFor(hireDate, asOf);
    const isCutByFirstYear =
      asOf.year + 1 === firstYear &&
      comparePlainDate(accrual.periodEnd, yearEnd) > 0;
    if (isCutByFirstYear) {
      return { ...accrual, periodEnd: yearEnd };
    }
    return accrual;
  }
}
