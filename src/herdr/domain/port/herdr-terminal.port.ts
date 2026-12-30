import { HerdrStatusEvent, HerdrTerminal } from '../herdr-terminal.type';

export const HERDR_TERMINAL_PORT = Symbol('HERDR_TERMINAL_PORT');

export interface HerdrFollowInput {
  onStatus: (event: HerdrStatusEvent) => void;
  onClose: (reason: string) => void;
}

export interface HerdrTerminalPort {
  // HERDR_HC_PATH 가 없으면 false. 이때 나머지 메서드는 부르지 않는다.
  isEnabled(): boolean;
  // 없는 터미널이면 null.
  get(address: string): Promise<HerdrTerminal | null>;
  // 승인 대기(blocked) 중이면 hc 가 거부한다. 강제 전송은 제공하지 않는다.
  send(input: { address: string; text: string }): Promise<void>;
  // 상태 변화를 계속 받는다. 돌려준 함수를 부르면 구독을 끊고 onClose 는 불리지 않는다.
  follow(input: HerdrFollowInput): () => void;
}
