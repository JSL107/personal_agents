import { parseDueDate } from './parse-due-date';
import { PlainDate } from './schedule.type';

export type ScheduleCommand =
  | { kind: 'REGISTER'; title: string; dueDate: PlainDate }
  | { kind: 'NEEDS_DATE'; title: string }
  // 되묻기 후속으로 날짜만 온 발화("9월 30일")도 여기에 온다. 그 날짜를 버리지 않고 실어
  // 보내야 직전 턴의 제목과 합칠 수 있다.
  | { kind: 'NEEDS_TITLE'; dueDate?: PlainDate };

// 날짜로 쓰인 조각을 제목에서 걷어낸다. 남는 것이 사용자가 부르는 이름이다.
const DATE_CORES = [
  '\\d{4}-\\d{1,2}-\\d{1,2}',
  '\\d{1,2}월\\s*\\d{1,2}일',
  '\\d{1,2}월\\s*말',
  '다음\\s*주\\s*[일월화수목금토]요일',
  '이번\\s*주\\s*[일월화수목금토]요일',
  '오늘|내일|모레',
];

// 날짜에 붙은 조사는 날짜 표현의 일부로 함께 걷어낸다. 안 걷으면 대표 사용법인
// "자동차세 납부 9월 30일까지" 가 "자동차세 납부 까지" 로 영구 저장된다.
// **날짜 조각 바로 뒤에서만** 지우므로 제목에 든 "납부까지 끝내기" 의 까지는 남는다.
const DATE_PARTICLE = '(?:\\s*(?:전까지|까지|부터|안에|전에|에)(?:는|도)?)?';

const DATE_FRAGMENTS = DATE_CORES.map(
  (core) => new RegExp(`(?:${core})${DATE_PARTICLE}`, 'g'),
);

// 지시어는 **문장 끝에 올 때만** 걷어낸다. 앵커 없이 잡으면 제목에 든 정상 낱말을 먹는다
// ("주민등록 등본 발급" 의 등록, "자동이체 추가 신청" 의 추가). 종결어미를 필수로 둬야
// 동사 하나만으로는 매칭되지 않는다.
// 부탁형("추가해 줄래?", "넣어 주세요")과 끝 문장부호도 지시어의 일부로 본다 — 안 걷으면
// "추가해 줄래?" 가 제목에 남는다(2026-10-13 run 8621).
const TRAILING_INSTRUCTION =
  /\s*(일정|스케줄|마감|리마인더)?\s*(등록|추가|잡아|넣어)\s*(?:좀\s*)?(?:해\s*)?(해|줘|주세요|줄래요?|주실래요|줄\s*수\s*있(?:어요?|나요)|주실\s*수\s*있어요)\s*[?？.!]*\s*$/;

// "할일에 ○○ 추가" 의 "할일에" 처럼 등록할 곳을 가리키는 머리말. 문장 맨 앞, 조사와 띄어쓰기가
// 붙었을 때만 걷어낸다 — "할일 목록 정리" 같은 제목은 남는다.
const LEADING_TARGET = /^\s*(할\s*일|일정|스케줄)\s*(에|으로|로)\s+/;

const stripTitle = (text: string): string => {
  let stripped = text;
  for (const pattern of DATE_FRAGMENTS) {
    stripped = stripped.replace(pattern, ' ');
  }
  stripped = stripped.replace(TRAILING_INSTRUCTION, ' ');
  stripped = stripped.replace(LEADING_TARGET, ' ');
  return stripped.replace(/\s+/g, ' ').trim();
};

const titleOf = (command: ScheduleCommand): string | undefined =>
  command.kind === 'NEEDS_TITLE' ? undefined : command.title;

const dueDateOf = (command: ScheduleCommand): PlainDate | undefined =>
  command.kind === 'NEEDS_DATE' ? undefined : command.dueDate;

/**
 * 되묻기 후속 발화는 빠진 쪽만 담고 온다("9월 30일"). 직전 턴의 조각과 합쳐야 등록이 끝난다 —
 * 합치지 않으면 제목과 날짜를 번갈아 되물으며 대화가 영원히 끝나지 않는다.
 *
 * 이번 발화를 우선한다. 사용자가 방금 정정했다면 그쪽이 최신 의도다.
 */
export const mergeScheduleCommands = (
  prior: ScheduleCommand,
  next: ScheduleCommand,
): ScheduleCommand => {
  const title = titleOf(next) ?? titleOf(prior);
  const dueDate = dueDateOf(next) ?? dueDateOf(prior);

  if (title && dueDate) {
    return { kind: 'REGISTER', title, dueDate };
  }
  if (title) {
    return { kind: 'NEEDS_DATE', title };
  }
  return { kind: 'NEEDS_TITLE', dueDate };
};

// Slack 의 번호·글머리 목록은 text 에 "1. …" / "• …" 줄로 온다.
const LIST_ITEM = /^\s*(?:\d{1,2}[.)]|[-•*])\s+(.+)$/;

/**
 * 한 메시지에 목록으로 적은 여러 건을 따로 읽는다. 통째로 parseScheduleCommand 에 넣으면 목록 전체가
 * 제목 하나로 저장된다(2026-11-11 실행 #12336).
 *
 * 목록 밖 줄("내일 스케줄에", "이렇게 두 건 등록해")은 날짜만 준다 — 그 날짜가 날짜 없는 항목에 붙는다.
 * fallbackDate 는 되묻기 후속으로 받은 날짜다. 목록이 아니면(항목 2건 미만) null.
 */
export interface ParseScheduleListInput {
  text: string;
  today: PlainDate;
  fallbackDate?: PlainDate;
}

// sectionDate 는 이 항목 위에 가장 가까이 놓인 목록 밖 줄의 날짜다. "오늘 할일 / A / 내일 할일 / B" 의
// B 가 오늘로 묶이지 않게 항목마다 자기 구간의 날짜를 들고 간다(#1155 리뷰).
interface ListItem {
  text: string;
  sectionDate: PlainDate | null;
}

interface ListLines {
  items: ListItem[];
  restLines: string[];
}

// 머리말 줄("오늘 할일", "내일 스케줄에", "등록해줘")은 날짜·지시어·머리말 낱말을 걷으면 아무것도 안 남는다.
const HEADER_WORDS =
  /(?:할\s*일|일정|스케줄|투두|todo|목록)(?:에|으로|로|은|는)?/gi;
const isHeaderLine = (line: string): boolean => {
  const leftover = stripTitle(line).replace(HEADER_WORDS, '').trim();
  return leftover === '';
};

// 글머리 줄이 하나도 없으면 줄바꿈 자체를 항목 구분으로 본다("오늘 할일\nrecap 복구\n이력서 이터레이션"
// 이 제목 한 건으로 저장됐다 — 2026-12-16 실행 #16858). 단 머리말 줄이 있을 때만 — 없으면 한 건을
// 두 줄에 나눠 쓴 메시지("치과 예약\n내일 3시")까지 쪼갠다.
interface SplitListLinesInput {
  text: string;
  today: PlainDate;
}

interface ListAccumulator extends ListLines {
  sectionDate: PlainDate | null;
}

const splitListLines = ({
  text,
  today,
}: SplitListLinesInput): ListLines | null => {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '');
  const hasBullet = lines.some((line) => LIST_ITEM.test(line));
  const itemTextOf = (line: string): string | null => {
    if (hasBullet) {
      return LIST_ITEM.exec(line)?.[1] ?? null;
    }
    if (isHeaderLine(line)) {
      return null;
    }
    return line;
  };
  const initial: ListAccumulator = {
    items: [],
    restLines: [],
    sectionDate: null,
  };
  const { items, restLines } = lines.reduce<ListAccumulator>(
    (accumulated, line) => {
      const itemText = itemTextOf(line);
      if (itemText === null) {
        const sectionDate =
          parseDueDate(line, today) ?? accumulated.sectionDate;
        const restLines = [...accumulated.restLines, line];
        return { ...accumulated, restLines, sectionDate };
      }
      const item: ListItem = {
        text: itemText,
        sectionDate: accumulated.sectionDate,
      };
      return { ...accumulated, items: [...accumulated.items, item] };
    },
    initial,
  );
  if (!hasBullet && restLines.length === 0) {
    return null;
  }
  return { items, restLines };
};

export const parseScheduleList = ({
  text,
  today,
  fallbackDate,
}: ParseScheduleListInput): ScheduleCommand[] | null => {
  const listLines = splitListLines({ text, today });
  if (listLines === null || listLines.items.length < 2) {
    return null;
  }
  const { items, restLines } = listLines;
  // 항목 위에 날짜 줄이 없으면("- 자동차세\n- 여권\n내일까지 등록해") 목록 밖 줄 전체의 날짜를 쓴다.
  const sharedDate = parseDueDate(restLines.join(' '), today) ?? fallbackDate;
  const toCommand = (item: ListItem): ScheduleCommand => {
    const command = parseScheduleCommand(item.text, today);
    const dueDate = item.sectionDate ?? sharedDate;
    if (command.kind !== 'NEEDS_DATE' || !dueDate) {
      return command;
    }
    return { kind: 'REGISTER', title: command.title, dueDate };
  };
  const commands = items
    .map(toCommand)
    .filter((command) => command.kind !== 'NEEDS_TITLE');
  // 날짜만 적힌 줄뿐이면 등록할 제목이 없다 — 목록으로 보지 않고 기존 되묻기로 넘긴다(#1024 리뷰).
  if (commands.length === 0) {
    return null;
  }
  return commands;
};

export const parseScheduleCommand = (
  text: string,
  today: PlainDate,
): ScheduleCommand => {
  const title = stripTitle(text);
  const dueDate = parseDueDate(text, today);

  if (!title) {
    return { kind: 'NEEDS_TITLE', dueDate: dueDate ?? undefined };
  }
  if (!dueDate) {
    return { kind: 'NEEDS_DATE', title };
  }
  return { kind: 'REGISTER', title, dueDate };
};
