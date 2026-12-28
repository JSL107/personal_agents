import { countBusinessDays, HolidayProvider } from './business-day-counter';
import { PlainDate } from './plain-date';

interface YearlyGrantNoticeInput {
  today: PlainDate;
  grantedDaysByYear: ReadonlyMap<number, number>;
  holidays: HolidayProvider;
}

// 회사 안내가 12월 하순에 나온다. 이 날부터 다음 해 값이 없으면 묻는다.
const NEXT_YEAR_ASK_FROM_DAY = 25;

// 연도별 통보값이 빠졌으면 입력을 부탁하고, 새해 첫 근무일에는 바뀐 값을 확인받는다. 알릴 게 없으면 null.
// 통보값을 한 번도 쓰지 않은 환경(입사일 계산만 쓰는 경우)에는 묻지 않는다.
export const buildYearlyGrantNotice = ({
  today,
  grantedDaysByYear,
  holidays,
}: YearlyGrantNoticeInput): string | null => {
  const isWorkday = countBusinessDays(today, today, holidays) === 1;
  const firstYear = Math.min(...grantedDaysByYear.keys());
  if (!isWorkday || grantedDaysByYear.size === 0) {
    return null;
  }

  const grantedDays = grantedDaysByYear.get(today.year);
  if (today.year >= firstYear && grantedDays === undefined) {
    return `🏖️ ${today.year}년 연차가 아직 입력되지 않아 \`/휴가\` 잔여를 계산할 수 없어요. ${howToAdd(today.year)}`;
  }

  const isAskingNextYear =
    today.month === 12 && today.day >= NEXT_YEAR_ASK_FROM_DAY;
  if (isAskingNextYear && !grantedDaysByYear.has(today.year + 1)) {
    return `🏖️ ${today.year + 1}년 연차가 아직 입력되지 않았어요. ${howToAdd(today.year + 1)}`;
  }

  const newYearDay: PlainDate = { year: today.year, month: 1, day: 1 };
  const isFirstWorkday = countBusinessDays(newYearDay, today, holidays) === 1;
  if (isFirstWorkday && grantedDays !== undefined) {
    return `🏖️ 올해 연차가 ${grantedDays}일로 바뀌었어요. 회사 안내(이월 포함)와 다르면 \`.env\` 의 \`VACATION_YEARLY_GRANTED_DAYS\` 를 고치고 이대리를 재시작해 주세요.`;
  }
  return null;
};

const howToAdd = (year: number): string =>
  `회사 안내를 받으셨다면 \`.env\` 의 \`VACATION_YEARLY_GRANTED_DAYS\` 끝에 \`,${year}:<이월 포함 총 일수>\` 를 붙이고 이대리를 재시작해 주세요.`;
