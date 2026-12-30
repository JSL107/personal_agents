import { toPlainDateString } from '../../agent/po-shadow/domain/product-goal';
import { addDaysTo, utcMidnightOf } from '../../common/util/kst-date.util';
import { parseDueDate } from '../../schedule/domain/parse-due-date';

// 날짜는 전부 YYYY-MM-DD 문자열로 다룬다. 이 형식은 글자 순서가 곧 날짜 순서다.

const WITH_YEAR =
  /^(\d{4})\s*(?:년|[-./])\s*(\d{1,2})\s*(?:월|[-./])\s*(\d{1,2})\s*일?\.?(?:\s*\([일월화수목금토]\))?$/;
const WITHOUT_YEAR =
  /^(\d{1,2})\s*(?:월|[-./])\s*(\d{1,2})\s*일?(?:\s*\([일월화수목금토]\))?$/;
// parseDueDate 는 문장 어디에 있든 날짜를 줍는다. 칸 전체가 이 말일 때만 맡긴다.
const RELATIVE_UPCOMING =
  /^(?:(?:이번|다음)\s*주\s*[일월화수목금토]요일|\d{1,2}월\s*말)$/;
// 2월 29일은 최대 8년을 건너야 다시 온다.
const YEAR_OFFSETS = [0, 1, 2, 3, 4, 5, 6, 7, 8];

const RELATIVE_DAYS: Record<string, number> = {
  그저께: -2,
  그제: -2,
  어제: -1,
  오늘: 0,
  내일: 1,
  모레: 2,
};

interface CalendarParts {
  year: number;
  month: number;
  day: number;
}

// JS Date 는 2월 30일을 3월 2일로 넘긴다. 넣은 값이 그대로 나오는지 대조한다.
const toRealDate = (parts: CalendarParts): string | null => {
  const text = toPlainDateString(parts);
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  const isSame =
    date.getUTCFullYear() === parts.year &&
    date.getUTCMonth() + 1 === parts.month &&
    date.getUTCDate() === parts.day;
  if (!isSame) {
    return null;
  }
  return text;
};

const toParts = (date: string): CalendarParts => {
  const [year, month, day] = date.split('-').map(Number);
  return { year, month, day };
};

interface ParseCommonInput {
  text: string;
  today: string;
}

const parseCommon = ({ text, today }: ParseCommonInput): string | null => {
  const relative = RELATIVE_DAYS[text];
  if (relative !== undefined) {
    return addDaysTo(today, relative);
  }
  const matched = WITH_YEAR.exec(text);
  if (!matched) {
    return null;
  }
  const [year, month, day] = matched.slice(1).map(Number);
  return toRealDate({ year, month, day });
};

export interface ParseDecidedOnInput {
  text: string;
  today: string;
  // 이 날 이전(같은 날 포함)의 가장 가까운 날로 읽는다.
  latest: string;
}

// 정한 날은 지난 일이다. 연도가 없으면 latest 나 그 이전의 가장 가까운 날로 읽는다.
export const parseDecidedOn = ({
  text,
  today,
  latest,
}: ParseDecidedOnInput): string | null => {
  const trimmed = text.trim();
  const common = parseCommon({ text: trimmed, today });
  if (common !== null) {
    return common;
  }
  const matched = WITHOUT_YEAR.exec(trimmed);
  if (!matched) {
    return null;
  }
  const [month, day] = matched.slice(1).map(Number);
  const candidates = YEAR_OFFSETS.map((offset) =>
    toRealDate({ year: toParts(latest).year - offset, month, day }),
  );
  const found = candidates.find((date) => date !== null && date <= latest);
  return found ?? null;
};

export interface ParseUpcomingDateInput {
  text: string;
  today: string;
  // 연도가 없으면 이 날이나 그 이후의 가장 가까운 날로 읽는다.
  earliest: string;
}

export const parseUpcomingDate = ({
  text,
  today,
  earliest,
}: ParseUpcomingDateInput): string | null => {
  const trimmed = text.trim();
  const common = parseCommon({ text: trimmed, today });
  if (common !== null) {
    return common;
  }
  if (RELATIVE_UPCOMING.test(trimmed)) {
    const parsed = parseDueDate(trimmed, toParts(today));
    if (parsed === null) {
      return null;
    }
    return toPlainDateString(parsed);
  }
  const matched = WITHOUT_YEAR.exec(trimmed);
  if (!matched) {
    return null;
  }
  const [month, day] = matched.slice(1).map(Number);
  const candidates = YEAR_OFFSETS.map((offset) =>
    toRealDate({ year: toParts(earliest).year + offset, month, day }),
  );
  const found = candidates.find((date) => date !== null && date >= earliest);
  return found ?? null;
};

export interface DaysBetweenInput {
  from: string;
  to: string;
}

const DAY_MS = 86_400_000;

export const countDaysBetween = ({ from, to }: DaysBetweenInput): number => {
  const elapsed = utcMidnightOf(to).getTime() - utcMidnightOf(from).getTime();
  const days = Math.round(elapsed / DAY_MS);
  return days;
};
