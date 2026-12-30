import { escapeSlackMrkdwn } from '../../common/util/slack-mrkdwn-escape.util';
import {
  HerdrState,
  HerdrTerminal,
  IDAERI_HERDR_APP,
} from './herdr-terminal.type';

const ALERT_MARK = '🖥 Herdr';
const ALERT_ADDRESS_PATTERN = /^🖥 Herdr `([^`\s]+)`/u;

export const isAlertState = (state: HerdrState | null): boolean =>
  state === HerdrState.BLOCKED || state === HerdrState.ERROR;

const singleLine = (text: string): string => {
  const flattened = text.replace(/\s+/g, ' ').trim();
  return escapeSlackMrkdwn(flattened);
};

const folderName = (cwd: string): string => {
  const name = cwd.split('/').filter(Boolean).at(-1);
  return name ?? cwd;
};

export const formatHerdrAlert = (terminal: HerdrTerminal): string => {
  const isBlocked = terminal.state === HerdrState.BLOCKED;
  const headline = isBlocked
    ? '사람의 확인을 기다리고 있어요'
    : '오류로 멈췄어요';
  const guide = isBlocked
    ? '권한 승인과 질문에는 Mac 의 Herdr 에서 직접 답해 주세요.'
    : '이 스레드에 답장하면 확인 카드를 거쳐 그 터미널로 보내요.';
  const name = singleLine(terminal.title) || folderName(terminal.cwd);
  const lines = [
    // 첫 줄은 readAlertAddress 가 되읽는다.
    `${ALERT_MARK} \`${terminal.address}\` ${headline}`,
    `• 작업: ${name} (${singleLine(folderName(terminal.cwd))})`,
    ...(terminal.message ? [`• 내용: ${singleLine(terminal.message)}`] : []),
    guide,
  ];
  return lines.join('\n');
};

// 발송 원장에 남은 알림 본문에서 터미널 주소를 되읽는다.
export const readAlertAddress = (alertText: string): string | null =>
  ALERT_ADDRESS_PATTERN.exec(alertText)?.[1] ?? null;

// 지금 이 터미널에 글을 보내면 안 되는 이유. 보내도 되면 null.
export const findSendBlocker = (
  terminal: HerdrTerminal | null,
): string | null => {
  if (!terminal?.isLive) {
    return '그 터미널은 이미 닫혔어요.';
  }
  // 상태를 보고하지 않는 터미널은 일반 셸이다. 글을 보내면 명령으로 실행된다.
  if (terminal.state === null) {
    return '그 터미널에서 돌던 에이전트가 끝나 있어요. 셸 명령으로 실행될 수 있어 보내지 않아요.';
  }
  if (terminal.app === IDAERI_HERDR_APP) {
    return '이대리 상태 표시 터미널이라 보낼 수 없어요.';
  }
  if (terminal.state === HerdrState.BLOCKED) {
    return '권한 승인이나 질문을 기다리는 중이라 보내지 않아요. Mac 의 Herdr 에서 직접 답해 주세요.';
  }
  return null;
};
