// Claude Duet 은 Slack 이벤트를 받지 못하고 연결된 계정을 몇 시간마다 확인한다 (피클과 같은 폴링 구조).
// 그 사이 "접수됐는지" 알 수 있게 이대리가 "@듀엣 ..." 멘션으로 시작하는 채널 메시지에 📥 를 단다.
export interface DuetRequestInput {
  text: string;
  // 「듀엣」 Slack 사용자 ID. 미설정이면 어떤 메시지도 요청으로 보지 않는다.
  duetBotUserId?: string;
}

export const isDuetRequest = ({
  text,
  duetBotUserId,
}: DuetRequestInput): boolean => {
  if (!duetBotUserId) {
    return false;
  }
  const trimmed = text.trimStart();
  return trimmed.startsWith(`<@${duetBotUserId}>`);
};

// Duet 은 사용자 계정으로 요청 스레드에 "[듀엣] ..." 형식으로 답한다. 이대리는 그 본문을
// Duet Slack 앱 계정으로 같은 스레드에 다시 올려, Duet 이 직접 답한 것처럼 보이게 한다.
export const DUET_REPLY_PREFIX = '[듀엣]';

// "[듀엣]" 으로 시작하면 표식을 뗀 본문을, 아니면(또는 본문이 비면) null 을 돌려준다.
export const parseDuetReply = (text: string): string | null => {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith(DUET_REPLY_PREFIX)) {
    return null;
  }
  const body = trimmed.slice(DUET_REPLY_PREFIX.length).trim();
  if (!body) {
    return null;
  }
  return body;
};
