import { Logger, OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Redis } from 'ioredis';

import {
  AwaitedTurn,
  DebateMode,
  DebateSession,
  Participant,
  StepKind,
} from '../domain/bot-lounge';
import {
  DebateEffect,
  DebateSessionPort,
} from '../domain/port/debate-session.port';

const SESSION_TTL_SECONDS = 24 * 60 * 60;
const LOCK_TTL_MS = 15_000;
const EFFECT_LOCK_TTL_MS = 5 * 60_000;
const EFFECT_RETRY_MS = 10_000;
const EFFECT_RETRY_MAX_MS = 10 * 60_000;
const PENDING_EFFECTS_KEY = 'bot-lounge:pending-effects';
const UNLOCK_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
const SAVE_SCRIPT = `
if ARGV[1] == '' then
  if redis.call('exists', KEYS[2]) == 1 then return 2 end
elseif redis.call('get', KEYS[3]) ~= ARGV[1] then
  return 0
end
redis.call('set', KEYS[1], ARGV[2], 'EX', ARGV[4])
redis.call('set', KEYS[2], ARGV[3], 'EX', ARGV[4])
for index = 6, #ARGV, 2 do
  redis.call('set', 'bot-lounge:effect:' .. ARGV[index], ARGV[index + 1], 'EX', ARGV[4])
  redis.call('zadd', KEYS[4], ARGV[5], ARGV[index])
end
return 1`;

interface StoredStep {
  kind?: StepKind;
  participants?: Participant[];
  participant?: Participant;
  task: string;
}

interface StoredAwaiting {
  turnNo: number;
  participants?: Participant[];
  participant?: Participant;
  deadlineAt: number;
}

const readAwaiting = (stored: StoredAwaiting | null): AwaitedTurn | null => {
  if (!stored) {
    return null;
  }
  if (stored.participants) {
    return {
      turnNo: stored.turnNo,
      participants: stored.participants,
      deadlineAt: stored.deadlineAt,
    };
  }
  if (!stored.participant) {
    return null;
  }
  return {
    turnNo: stored.turnNo,
    participants: [stored.participant],
    deadlineAt: stored.deadlineAt,
  };
};

export class DebateSessionRedisRepository
  implements OnModuleDestroy, DebateSessionPort
{
  private readonly logger = new Logger(DebateSessionRedisRepository.name);

  constructor(private readonly redis: Redis) {}

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit();
  }

  async findById(debateId: string): Promise<DebateSession | null> {
    const value = await this.redis.get(`bot-lounge:debate:${debateId}`);
    if (!value) {
      return null;
    }
    const session = JSON.parse(value) as DebateSession;
    const plan =
      session.plan?.map((step) => {
        const oldStep = step as StoredStep;
        if (step.participants) {
          return step;
        }
        const participants = oldStep.participant ? [oldStep.participant] : [];
        return { kind: StepKind.TASK, participants, task: step.task };
      }) ?? null;
    const oldAwaiting = session.awaiting as StoredAwaiting | null;
    const awaiting = readAwaiting(oldAwaiting);
    return {
      ...session,
      mode: session.mode ?? DebateMode.DEBATE,
      plan,
      synthesis: session.synthesis ?? null,
      awaiting,
    };
  }

  async findByRoot(input: {
    channelId: string;
    rootTs: string;
  }): Promise<DebateSession | null> {
    const id = await this.redis.get(
      `bot-lounge:root:${input.channelId}:${input.rootTs}`,
    );
    if (!id) {
      return null;
    }
    return this.findById(id);
  }

  async save(input: {
    session: DebateSession;
    effects?: DebateEffect[];
    lockToken?: string;
  }): Promise<boolean> {
    const { session, effects = [], lockToken = '' } = input;
    const argumentsList = [
      lockToken,
      JSON.stringify(session),
      session.debateId,
      String(SESSION_TTL_SECONDS),
      String(Date.now()),
    ];
    for (const effect of effects) {
      argumentsList.push(effect.id, JSON.stringify(effect));
    }
    const result = await this.redis.eval(
      SAVE_SCRIPT,
      4,
      `bot-lounge:debate:${session.debateId}`,
      `bot-lounge:root:${session.channelId}:${session.rootTs}`,
      `bot-lounge:lock:${session.debateId}`,
      PENDING_EFFECTS_KEY,
      ...argumentsList,
    );
    if (result === 2) {
      return false;
    }
    if (result !== 1) {
      throw new Error(
        `토론 잠금 만료 또는 상태 저장 실패: ${session.debateId}`,
      );
    }
    return true;
  }

  async listPendingEffects(limit: number): Promise<DebateEffect[]> {
    const ids = await this.redis.zrangebyscore(
      PENDING_EFFECTS_KEY,
      '-inf',
      Date.now(),
      'LIMIT',
      0,
      limit,
    );
    if (ids.length === 0) {
      return [];
    }
    const values = await this.redis.mget(
      ids.map((id) => `bot-lounge:effect:${id}`),
    );
    const effects: DebateEffect[] = [];
    for (const [index, id] of ids.entries()) {
      const value = values[index];
      if (!value) {
        await this.redis.zrem(PENDING_EFFECTS_KEY, id);
        continue;
      }
      effects.push(JSON.parse(value) as DebateEffect);
    }
    return effects;
  }

  async claimEffect(effectId: string): Promise<string | null> {
    const token = randomUUID();
    const acquired = await this.redis.set(
      `bot-lounge:effect-lock:${effectId}`,
      token,
      'PX',
      EFFECT_LOCK_TTL_MS,
      'NX',
    );
    if (!acquired) {
      return null;
    }
    return token;
  }

  async hasPendingEffect(effectId: string): Promise<boolean> {
    const exists = await this.redis.exists(`bot-lounge:effect:${effectId}`);
    return exists === 1;
  }

  async completeEffect(effectId: string): Promise<void> {
    const result = await this.redis
      .multi()
      .del(`bot-lounge:effect:${effectId}`)
      .del(`bot-lounge:effect-attempts:${effectId}`)
      .zrem(PENDING_EFFECTS_KEY, effectId)
      .exec();
    if (!result || result.some(([error]) => error !== null)) {
      throw new Error(`토론 보류 작업 완료 기록 실패: ${effectId}`);
    }
  }

  async deferEffect(effectId: string): Promise<number> {
    const attemptsKey = `bot-lounge:effect-attempts:${effectId}`;
    const attempts = await this.redis.incr(attemptsKey);
    await this.redis.expire(attemptsKey, SESSION_TTL_SECONDS);
    const delay = Math.min(
      EFFECT_RETRY_MS * 2 ** (attempts - 1),
      EFFECT_RETRY_MAX_MS,
    );
    await this.redis.zadd(PENDING_EFFECTS_KEY, Date.now() + delay, effectId);
    return attempts;
  }

  async releaseEffect(input: {
    effectId: string;
    token: string;
  }): Promise<void> {
    await this.redis.eval(
      UNLOCK_SCRIPT,
      1,
      `bot-lounge:effect-lock:${input.effectId}`,
      input.token,
    );
  }

  async acquireLock(debateId: string): Promise<string | null> {
    const key = `bot-lounge:lock:${debateId}`;
    const token = randomUUID();
    for (const attempt of [1, 2, 3]) {
      const acquired = await this.redis.set(
        key,
        token,
        'PX',
        LOCK_TTL_MS,
        'NX',
      );
      if (acquired) {
        return token;
      }
      if (attempt < 3) {
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
      }
    }
    this.logger.warn(`토론 잠금 획득 실패: ${debateId}`);
    return null;
  }

  async releaseLock(input: { debateId: string; token: string }): Promise<void> {
    await this.redis.eval(
      UNLOCK_SCRIPT,
      1,
      `bot-lounge:lock:${input.debateId}`,
      input.token,
    );
  }
}
