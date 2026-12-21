import { SlackPersona } from '../../../slack/domain/port/slack-notifier.port';
import { DebateSession } from '../bot-lounge';

export const DEBATE_SESSION_PORT = Symbol('DEBATE_SESSION_PORT');

export enum DebateEffectKind {
  POST = 'POST',
  CALL = 'CALL',
  FINISH = 'FINISH',
}

export interface DebateEffect {
  id: string;
  debateId: string;
  kind: DebateEffectKind;
  target?: string;
  threadTs?: string;
  text?: string;
  persona?: SlackPersona;
  turnNo?: number;
  deadlineAt?: number;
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
  deferEffect(effectId: string): Promise<void>;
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
