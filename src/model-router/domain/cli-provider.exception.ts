// CLI provider 가 던지고 application 계층이 instanceof 로 식별하는 예외.
// 판정은 문구가 아니라 타입으로 한다 — 소비자가 생산자의 메시지 형식을 들고 있으면 문구가 바뀌는 순간 조용히 오분류된다.

// codex(ChatGPT) 사용량 한도 초과를 일반 실패와 구분하기 위한 전용 예외.
// model-router 가 instanceof 로 식별해 (1) Claude fallback 후 (2) 실패 시 reset 시각을 친절히 안내한다.
export class CodexQuotaExceededException extends Error {
  constructor(readonly resetHint?: string) {
    super(
      resetHint
        ? `codex(ChatGPT) 사용량 한도 초과 — ${resetHint} 에 리셋됩니다.`
        : 'codex(ChatGPT) 사용량 한도 초과.',
    );
    this.name = 'CodexQuotaExceededException';
  }
}

// 읽기 허용 경로를 연 호출에서 잠금 점검이 실패했다. 일시 장애가 아니라 환경 문제(프로필 무시·CLI 변경)라
// 호출자는 재시도하지 말고 멈춰야 한다 — 그래서 문구가 아니라 타입으로 구분한다.
export class CodexReadLockException extends Error {
  constructor(readonly reason: string) {
    super(
      `codex 읽기 범위 잠금 확인 실패 — 읽기 허용 경로를 열지 않는다: ${reason}`,
    );
    this.name = 'CodexReadLockException';
  }
}

// 응답 시간 초과를 일반 실패와 구분하기 위한 전용 예외.
export class CodexTimeoutException extends Error {
  constructor(readonly timeoutMs: number) {
    super(`codex CLI 응답 시간 초과 (${timeoutMs}ms)`);
    this.name = 'CodexTimeoutException';
  }
}

// CLAUDE.md §6 의 "claude CLI exit=0 인데 빈 응답: 인증 만료/쿼터 소진" 함정과 동일 카테고리의
// exit≠0 시그널. ModelRouterUsecase 가 fallback chain 전후로 이 type 을 식별해 owner alert /
// 메트릭 분기 등에 활용할 수 있도록 별도 class 로 분리.
export class ClaudeAuthSuspectException extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClaudeAuthSuspectException';
  }
}
