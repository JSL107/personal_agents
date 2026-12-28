import { ConfigService } from '@nestjs/config';

import {
  AccrualPolicy,
  CalendarYearGrantPolicy,
  MonthlyThenFixed15Policy,
} from '../domain/policy/accrual-policy';

// 연도별 통보값(VACATION_YEARLY_GRANTED_DAYS)과 선지급 설정(VACATION_FIRST_YEAR_ADVANCE_DAYS)을
// 반영한 발생 정책. 잔여·등록·취소가 모두 이 한 곳을 지나므로 슬래시와 자연어 응답의 부여 일수가 갈리지 않는다.
export const resolveAccrualPolicy = (config: ConfigService): AccrualPolicy => {
  return new CalendarYearGrantPolicy(
    readYearlyGrantedDays(config),
    new MonthlyThenFixed15Policy(
      config.get<number>('VACATION_FIRST_YEAR_ADVANCE_DAYS'),
    ),
  );
};

// "2027:20,2028:18" → 연도별 일수. 형식은 app.config.ts 가 부팅 때 검증한다.
export const readYearlyGrantedDays = (
  config: ConfigService,
): ReadonlyMap<number, number> => {
  const raw = config.get<string>('VACATION_YEARLY_GRANTED_DAYS');
  if (!raw) {
    return new Map();
  }
  const entries = raw.split(',').map((entry): [number, number] => {
    const [year, days] = entry.split(':');
    return [Number(year), Number(days)];
  });
  return new Map(entries);
};
