export enum ReplayRejectionCode {
  /** 실행이 없거나 FAILED 가 아니다. */
  NOT_FOUND = 'RUN_REPLAY_NOT_FOUND',
  /** inputSnapshot 이 객체가 아니다. */
  INVALID_SNAPSHOT = 'RUN_REPLAY_INVALID_SNAPSHOT',
  /** 다른 사용자의 실행이다. */
  FORBIDDEN = 'RUN_REPLAY_FORBIDDEN',
  /** 종류 자체가 재실행 개념이 없다 — 안내 문구가 다른 경로를 알려 준다. */
  NOT_SUPPORTED = 'RUN_REPLAY_NOT_SUPPORTED',
  /** 지원 종류지만 이 실행은 같은 입력을 되살릴 수 없거나 다시 돌리면 중복이 생긴다. */
  NOT_REPRODUCIBLE = 'RUN_REPLAY_NOT_REPRODUCIBLE',
  /** 처음 보는 agentType. */
  UNKNOWN_AGENT_TYPE = 'RUN_REPLAY_UNKNOWN_AGENT_TYPE',
  /** 같은 실행의 재시도가 이미 돌고 있다(콘솔 전용). */
  IN_FLIGHT = 'RUN_REPLAY_IN_FLIGHT',
}
