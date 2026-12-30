import {
  HerdrState,
  HerdrStatusEvent,
  HerdrTerminal,
} from '../herdr-terminal.type';

export const HERDR_TERMINAL_PORT = Symbol('HERDR_TERMINAL_PORT');

export interface HerdrFollowInput {
  onStatus: (event: HerdrStatusEvent) => void;
  onClose: (reason: string) => void;
}

export interface HerdrSendInput {
  address: string;
  text: string;
  // 보내기로 판단할 때 본 상태.
  expectedState: HerdrState | null;
}

export interface HerdrTerminalPort {
  // HERDR_HC_PATH 가 없으면 false. 이때 나머지 메서드는 부르지 않는다.
  isEnabled(): boolean;
  // 없는 터미널이면 null.
  get(address: string): Promise<HerdrTerminal | null>;
  // hc 가 전송 직전에 상태를 다시 본다. 승인 대기(blocked)면 거부하고, expectedState 가 idle·working
  // 이면 그 상태가 아닐 때도 거부한다. 강제 전송은 제공하지 않는다.
  send(input: HerdrSendInput): Promise<void>;
  // 상태 변화를 계속 받는다. 돌려준 함수를 부르면 구독을 끊고 onClose 는 불리지 않는다.
  follow(input: HerdrFollowInput): () => void;
}
