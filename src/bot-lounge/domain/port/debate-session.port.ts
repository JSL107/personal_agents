import { DebatePersona, DebateSession } from '../bot-lounge';

export const DEBATE_SESSION_PORT = Symbol('DEBATE_SESSION_PORT');

export enum DebateEffectKind {
  POST = 'POST',
  CALL = 'CALL',
  FINISH = 'FINISH',
  SYNTHESIZE = 'SYNTHESIZE',
}

export interface DebateEffect {
  id: string;
  debateId: string;
  kind: DebateEffectKind;
  target?: string;
  threadTs?: string;
  text?: string;
  persona?: DebatePersona;
  turnNo?: number;
  deadlineAt?: number;
  participant?: import('../bot-lounge').Participant;
  predecessorId?: string;
}

export interface DebateSessionPort {
  findById(debateId: string): Promise<DebateSession | null>;
  findByRoot({
    channelId,
    rootTs,
  }: {
    channelId: string;
    rootTs: string;
  }): Promise<DebateSession | null>;
  save(input: {
    session: DebateSession;
    effects?: DebateEffect[];
    lockToken?: string;
  }): Promise<boolean>;
  listPendingEffects(limit: number): Promise<DebateEffect[]>;
  claimEffect(effectId: string): Promise<string | null>;
  hasPendingEffect(effectId: string): Promise<boolean>;
  completeEffect(effectId: string): Promise<void>;
  /** 다음 시도를 미루고, 지금까지 실패한 횟수를 돌려준다. */
  deferEffect(effectId: string): Promise<number>;
  releaseEffect(input: { effectId: string; token: string }): Promise<void>;
  acquireLock(debateId: string): Promise<string | null>;
  releaseLock({
    debateId,
    token,
  }: {
    debateId: string;
    token: string;
  }): Promise<void>;
}
