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
