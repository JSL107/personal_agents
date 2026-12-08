// 피클(Pickle) 앱은 Slack 이벤트를 받지 못하고 채널을 주기적으로 읽어 "피클:" 요청만 처리한다.
// 그 사이 사용자가 "접수됐는지" 알 수 있게 이대리가 이 접두로 시작하는 채널 메시지에 표시를 단다.
export const PICKLE_REQUEST_PREFIX = '피클:';

// 접수 표시. 처리 중·완료 표시(👀·✅)는 피클이 자기 계정으로 단다.
export const PICKLE_INTAKE_REACTION = 'inbox_tray';

export const isPickleRequest = (text: string): boolean =>
  text.trimStart().startsWith(PICKLE_REQUEST_PREFIX);
