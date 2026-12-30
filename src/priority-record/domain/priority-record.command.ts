import { PriorityCommand } from './priority-record.type';

// 이 기능의 답에 붙이는 Slack metadata event_type. 이전 대화를 읽는 곳이 이걸 보고 모델 입력에서 뺀다.
export const PRIORITY_RECORD_REPLY_EVENT_TYPE = 'idaeri_priority_record';

export const PRIORITY_RECORD_DM_ONLY_TEXT = 'Slack DM에서 적어 주세요';
export const PRIORITY_RECORD_CONSOLE_TAB_TEXT =
  '위쪽 「우선순위」 탭에서 적어 주세요';

// 돌려준 양식에서 빈칸·잘못 적은 칸을 가리키는 표시. 이 글자부터 줄 끝까지는 읽을 때 버린다.
export const FORM_MARK = '⟵';

// 명령 낱말로 시작하면 뒤가 어떻든 이 기능이 받는다. 형식이 틀린 기록이 모델로 가지 않게 하려는 것이라
// "우선순위 목록 정리해줘" 같은 말도 여기로 온다. 앞의 기호는 코드블록·굵게·인용을 붙여 보낸 경우다.
// 이대리 답과 카드도 전부 이 말로 시작한다 — 버튼 응답으로 메시지가 바뀌어 metadata 가 사라져도 걸러진다.
const COMMAND_PATTERN = new RegExp(
  `^(?:[\\s\`*_~•>\\u200B-\\u200D\\uFEFF]|&gt;|<@[^>]+>)*우선\\s*순위\\s*(${Object.values(PriorityCommand).join('|')})`,
);

export const isPriorityRecordText = (text: string): boolean =>
  COMMAND_PATTERN.test(text.normalize('NFC'));

interface PriorityMessageMark {
  text?: string;
  eventType?: string;
}

export const isPriorityRecordMessage = ({
  text = '',
  eventType,
}: PriorityMessageMark): boolean => {
  if (eventType === PRIORITY_RECORD_REPLY_EVENT_TYPE) {
    return true;
  }
  return isPriorityRecordText(text);
};

export interface ParsedPriorityCommand {
  command: PriorityCommand;
  // 번호를 받는 명령에서만 채운다. 안 적었으면 null.
  number: number | null;
  // 명령 뒤에 적은 줄. 빈 줄은 뺀다.
  lines: string[];
}

const MAX_RECORD_NUMBER = 2_147_483_647;
const LEADING_NUMBER = /^#?\s*(\d+)\s*번?/;
const LEADING_NOISE = /^[\s`*_~:：]+/;

// 줄바꿈·공백 모양을 맞추고 DB(jsonb)가 받지 못하는 글자를 버린다. 어디서 적었든 공통이다.
export const cleanPriorityText = (text: string): string =>
  text
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00A0/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    // eslint-disable-next-line no-control-regex -- DB(jsonb)가 받지 못하는 제어문자를 버린다.
    .replace(/[\u0000-\u0008\u000B-\u001F]/g, '');

// Slack 이 붙인 표기를 사용자가 적은 글자로 되돌린다.
export const decodeSlackText = (text: string): string =>
  cleanPriorityText(text)
    .replace(/```/g, '')
    .replace(
      /<([^<>|]+)(?:\|([^<>]*))?>/g,
      (whole: string, target: string, label?: string) => {
        if (/^[@!]/.test(target)) {
          return whole;
        }
        if (target.startsWith('#')) {
          return `#${label ?? target.slice(1)}`;
        }
        const address = target.replace(/^(?:mailto|tel):/, '');
        // 이름표가 주소를 줄인 것뿐이면 주소만 남긴다. 사용자가 따로 붙인 이름은 함께 남긴다.
        const isSameAddress = address.replace(/\/$/, '').endsWith(label ?? '');
        if (isSameAddress) {
          return address;
        }
        return `${label} (${address})`;
      },
    )
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

const stripFormMark = (line: string): string => line.split(FORM_MARK)[0];

const readNumber = (text: string): number => {
  const value = Number(text);
  // 범위 밖 번호는 없는 기록이다. 그대로 조회하면 DB 가 오류를 낸다.
  if (value > MAX_RECORD_NUMBER) {
    return 0;
  }
  return value;
};

// decodeSlackText 를 거친 글을 받는다. 명령이 아니면 null.
export const parsePriorityCommand = (
  text: string,
): ParsedPriorityCommand | null => {
  const matched = COMMAND_PATTERN.exec(text);
  const command = Object.values(PriorityCommand).find(
    (candidate) => candidate === matched?.[1],
  );
  if (!matched || command === undefined) {
    return null;
  }
  const [head, ...rest] = text
    .slice(matched[0].length)
    .split('\n')
    .map(stripFormMark);
  const headText = head.replace(LEADING_NOISE, '');
  const takesNumber = ![PriorityCommand.RECORD, PriorityCommand.LIST].includes(
    command,
  );
  const numbered = takesNumber ? LEADING_NUMBER.exec(headText) : null;
  const firstLine = numbered ? headText.slice(numbered[0].length) : headText;
  const lines = [firstLine, ...rest]
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const number = numbered ? readNumber(numbered[1]) : null;
  return { command, number, lines };
};
