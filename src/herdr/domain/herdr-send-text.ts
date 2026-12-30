// 에이전트가 끝나는 순간 보낸 글은 셸이 명령으로 읽는다. 상태 확인만으로는 막지 못한다 — hc 는 사람이
// 입력 중이면 최대 60초 기다렸다 보내고, 보낸 직후 끝나도 남은 입력을 셸이 읽는다(hc 0.1.23 에서 재현).
// 그래서 글 자체를 셸에서 무해하게 만든다. 첫 단어가 없는 명령이고, 뒤에 다른 명령을 이을 기호가 없다.
export const SEND_PREFIX = '슬랙답장:';

const MAX_TEXT_LENGTH = 2_000;
// 명령 잇기·치환·리다이렉션·따옴표·히스토리 확장·제어문자.
const SHELL_ACTIVE_PATTERN = /[;&|<>()$`\\'"!\p{Cc}]/u;

// 줄바꿈은 셸에서 명령을 나누므로 공백으로 편다.
export const toSendText = (text: string): string => {
  const flattened = text.replace(/\s+/g, ' ').trim();
  return `${SEND_PREFIX} ${flattened}`;
};

// 보낼 수 없는 글이면 이유, 보내도 되면 null.
export const findTextProblem = (sendText: string): string | null => {
  if (!sendText.startsWith(`${SEND_PREFIX} `)) {
    return '보낼 글의 형식이 맞지 않아요.';
  }
  if (sendText.trim() === SEND_PREFIX) {
    return '보낼 글이 없어요. 글로 답장해 주세요.';
  }
  if (sendText.length > MAX_TEXT_LENGTH) {
    return `한 번에 ${MAX_TEXT_LENGTH}자까지만 보낼 수 있어요.`;
  }
  if (SHELL_ACTIVE_PATTERN.test(sendText)) {
    return '괄호, 따옴표, 느낌표나 `;` `&` `|` `<` `>` `$` `\\` 같은 기호는 보낼 수 없어요. 에이전트가 끝나 있으면 셸 명령으로 실행될 수 있어서예요. 기호를 빼고 다시 답장해 주세요.';
  }
  return null;
};
