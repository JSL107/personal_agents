// 이대리 상태를 Herdr 사이드바에 올리는 scripts/herdr-status.ts 의 프로그램 이름.
// 감시기가 이대리 자신의 승인 대기를 다시 알리지 않게 이 이름을 거른다.
export const IDAERI_HERDR_APP = 'idaeri';

export enum HerdrState {
  IDLE = 'idle',
  WORKING = 'working',
  DONE = 'done',
  BLOCKED = 'blocked',
  ERROR = 'error',
}

export interface HerdrTerminal {
  address: string;
  // 같은 주소가 다른 터미널을 가리키게 됐는지 가르는 값(생성 시각, epoch ms).
  createdMs: number;
  isLive: boolean;
  title: string;
  cwd: string;
  // 아래 셋은 프로그램이 상태를 보고했을 때만 있다. 일반 셸은 state 가 null 이다.
  app: string | null;
  state: HerdrState | null;
  message: string;
  // state 가 마지막으로 바뀐 시각(epoch ms). 메시지만 바뀌면 그대로다.
  stateChangedMs: number | null;
}

export interface HerdrStatusEvent {
  address: string;
  app: string | null;
  state: HerdrState;
  stateChangedMs: number;
}

export interface HerdrSendPayload {
  address: string;
  createdMs: number;
  text: string;
}
