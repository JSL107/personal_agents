export interface BuildBacktestCalendarInput {
  from: string;
  to: string;
  // DailyPrice 에 행이 존재하는 날짜들. 휴장일은 애초에 없으므로 별도 공휴일 달력이 필요 없다.
  tradeDates: string[];
}

export interface BacktestCalendar {
  // 봉이 있는 날. 체결도 추천도 이날에만 한다 — 운영 추천 크론은 휴장일에 판단을 건너뛴다(#691).
  tradeDates: string[];
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

const assertDateText = (value: string, label: string): void => {
  if (!DATE_PATTERN.test(value)) {
    throw new Error(
      `${label}는 YYYY-MM-DD 형식이어야 합니다. 받은 값: ${value}`,
    );
  }
};

// 문자열 비교(>=, <=, sort)를 쓰는 이유는 YYYY-MM-DD 가 사전순과 시간순이 일치하기 때문이다.
// 형식 검증을 먼저 통과시키므로 안전하다.
export const buildBacktestCalendar = (
  input: BuildBacktestCalendarInput,
): BacktestCalendar => {
  assertDateText(input.from, 'from');
  assertDateText(input.to, 'to');
  if (input.from > input.to) {
    throw new Error(
      `from 이 to 보다 뒤일 수 없습니다. from: ${input.from}, to: ${input.to}`,
    );
  }

  const tradeDates = [...new Set(input.tradeDates)]
    .filter((dateText) => dateText >= input.from && dateText <= input.to)
    .sort();

  return { tradeDates };
};
