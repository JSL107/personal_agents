import { escapeSlackMrkdwn } from '../../common/util/slack-mrkdwn-escape.util';
import {
  ScheduleCategory,
  ScheduleItemRecord,
} from '../../schedule/domain/schedule.type';

// dateDefaulted: 대화에서 날짜를 못 찾아 오늘로 채웠다는 사실을 답에 밝힌다(설계 §3-6).
// memo: 대화에서 옮긴 원인 메모 — 외부 글에서 왔을 수 있어 escape 하고 앞부분만 보인다.
interface ScheduleRegisteredOptions {
  dateDefaulted?: boolean;
  memo?: string;
}

export const toKoreanDate = (date: Date): string => {
  return `${date.getUTCMonth() + 1}월 ${date.getUTCDate()}일`;
};

// 제목은 사용자가 친 원문이다. 두 가지를 같이 처리한다.
// 1) `escapeSlackMrkdwn` 으로 `&`·`<`·`>` 를 막는다 — 안 하면 Slack 이 `<...>` 를 링크 태그로
//    읽어 텍스트가 잘리거나 사라진다(렌더 위조).
// 2) 굵게 표시는 **우리가 쓴 리터럴에만** 건다. 사용자 문자열을 `*...*` 로 감싸면 제목에 든
//    `*` 하나로 비대칭이 생겨 그 줄 전체 렌더가 깨진다. escape 는 `*` 를 다루지 않는다.
export const formatScheduleRegistered = (
  record: ScheduleItemRecord,
  options?: ScheduleRegisteredOptions,
): string => {
  const title = escapeSlackMrkdwn(record.title);
  const dateNotice = options?.dateDefaulted
    ? ' (날짜가 없어 오늘로 등록했어요)'
    : '';
  const memo = options?.memo
    ? `\n메모: ${escapeSlackMrkdwn(options.memo.slice(0, 200))}${options.memo.length > 200 ? '…' : ''}`
    : '';
  const dueLabel = record.dueDate ? toKoreanDate(record.dueDate) : '기한 없음';
  const category = formatCategory(record.category);
  return `*등록했습니다*: ${title} · ${dueLabel}${category}${dateNotice}${memo}`;
};

export const formatSchedulesRegistered = (
  records: ScheduleItemRecord[],
): string => {
  const lines = records.map((record) => {
    const dueLabel = record.dueDate
      ? toKoreanDate(record.dueDate)
      : '기한 없음';
    const category = formatCategory(record.category);
    return `• ${escapeSlackMrkdwn(record.title)} · ${dueLabel}${category}`;
  });
  const header = `*${records.length}건 등록했습니다*`;
  return [header, ...lines].join('\n');
};

export const formatNeedsDate = (title: string): string => {
  return `${escapeSlackMrkdwn(title)}: *언제까지인가요?* (예: 9월 30일, 내일, 다음주 월요일)`;
};

export const formatNeedsTitle = (): string => {
  return '무엇을 등록할까요? 날짜와 이름을 같이 적어주세요 (예: 9월 30일 자동차세).';
};

// 콘솔 캘린더에서 등록한 건. 문장은 Slack 등록과 같게 두되 어디서 들어왔는지 밝힌다 —
// Slack 에 아무것도 치지 않았는데 "등록했습니다" 만 오면 내가 한 일인지 봇이 한 일인지
// 구분할 수 없다. 이 앱은 입구가 둘이 되는 순간 그 구분이 기록의 전부가 된다.
export const formatScheduleRegisteredFromConsole = (
  record: ScheduleItemRecord,
): string => {
  return `${formatScheduleRegistered(record)} _(콘솔 캘린더)_`;
};

const formatCategory = (
  category: ScheduleCategory | null | undefined,
): string => {
  if (category === ScheduleCategory.WORK) {
    return ' (업무)';
  }
  if (category === ScheduleCategory.PERSONAL) {
    return ' (개인)';
  }
  return '';
};
