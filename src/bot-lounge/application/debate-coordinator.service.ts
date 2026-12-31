import { forwardRef, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';

import { SlackService } from '../../slack/slack.service';
import {
  advanceDebate,
  buildParticipantCall,
  buildPicklePersona,
  CollabStep,
  createDebateSession,
  DebateFinishReason,
  DebateMode,
  DebatePersona,
  DebateSession,
  DebateStatus,
  neutralizeMentions,
  Participant,
  PARTICIPANT_LABEL,
  PARTICIPANT_TIMEOUT_MS,
  StepKind,
  toReadableText,
} from '../domain/bot-lounge';
import {
  DEBATE_SESSION_PORT,
  DebateEffect,
  DebateEffectKind,
  DebateSessionPort,
} from '../domain/port/debate-session.port';
import {
  TURN_TIMEOUT_SCHEDULER_PORT,
  TurnTimeoutSchedulerPort,
} from '../domain/port/turn-timeout-scheduler.port';
import { FinishDebateUsecase } from './finish-debate.usecase';
import { resolveParticipants } from './plan-collab.usecase';
import { SynthesizeDebateUsecase } from './synthesize-debate.usecase';

interface StartDebateInput {
  channelId: string;
  rootTs: string;
  topic: string;
  starterUserId: string;
  mode?: DebateMode;
  plan?: CollabStep[] | null;
}

interface ReceiveDebateInput {
  debateId?: string;
  channelId?: string;
  rootTs?: string;
  turnNo?: number;
  messageTs?: string;
  participant: Participant;
  text: string;
}

interface CallEffectsInput {
  session: DebateSession;
  predecessorId?: string;
}

interface CallEffectIdInput {
  session: DebateSession;
  turnNo: number;
  participant: Participant;
}

interface TransitionResult {
  session: DebateSession;
  effects: DebateEffect[];
}

interface TransitionInput {
  debateId: string;
  apply: (session: DebateSession) => TransitionResult | null;
}

// 재시도 간격은 10초에서 두 배씩 늘어 10분까지다. 8번째 시도는 약 20분, 20번째는 약 2시간 20분 뒤다.
const MAX_DELIVERY_ATTEMPTS = 8;
// 종료 보고는 사용자가 중단을 알 유일한 통로라 더 오래 시도한다.
const MAX_FINISH_ATTEMPTS = 20;

const subjectParticle = (name: string): string => {
  const last = name.charCodeAt(name.length - 1);
  if (last < 0xac00 || last > 0xd7a3) {
    return '이';
  }
  if ((last - 0xac00) % 28 === 0) {
    return '가';
  }
  return '이';
};

@Injectable()
export class DebateCoordinator {
  private readonly logger = new Logger(DebateCoordinator.name);
  // 발송은 끝났고 보류 작업 정리만 남은 것.
  private readonly deliveredEffectIds = new Set<string>();

  constructor(
    @Inject(DEBATE_SESSION_PORT) private readonly sessions: DebateSessionPort,
    @Inject(TURN_TIMEOUT_SCHEDULER_PORT)
    private readonly scheduler: TurnTimeoutSchedulerPort,
    private readonly config: ConfigService,
    private readonly finish: FinishDebateUsecase,
    @Inject(forwardRef(() => SlackService))
    private readonly slack: SlackService,
    private readonly synthesize: SynthesizeDebateUsecase,
  ) {}

  async start(input: StartDebateInput): Promise<void> {
    const session = createDebateSession({
      ...input,
      debateId: randomBytes(6).toString('hex'),
      now: Date.now(),
      participants: resolveParticipants(this.config),
    });
    const announcement = buildStartAnnouncement(session);
    const effects = [
      this.postEffect({
        session,
        suffix: 'start',
        text: announcement,
      }),
      ...this.callEffects({
        session,
        predecessorId: `${session.debateId}:start`,
      }),
    ];
    const created = await this.sessions.save({ session, effects });
    if (!created) {
      try {
        await this.slack.postMessage({
          kind: 'bot-lounge',
          target: input.channelId,
          threadTs: input.rootTs,
          text: '이 스레드에서는 이미 토론·협업이 진행됐습니다. 채널에 새 메시지로 시작해 주세요.',
        });
      } catch (error) {
        this.logger.warn(
          `중복 시작 안내 실패: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return;
    }
    await this.deliverEffects(effects);
  }

  async receive(input: ReceiveDebateInput): Promise<void> {
    const found = await this.lookup(input);
    if (!found) {
      return;
    }
    await this.transition({
      debateId: found.debateId,
      apply: (session) => {
        // 협업은 같은 담당자가 연속 단계를 맡을 수 있어, 표식 없는 답으로는 어느 단계 답인지 가릴 수 없다.
        if (session.mode === DebateMode.COLLAB && input.turnNo === undefined) {
          this.logger.log(
            `협업에서 단계 표식 없는 발언 무시: ${session.debateId} ts=${input.messageTs}`,
          );
          return null;
        }
        const turnNo = input.turnNo ?? session.awaiting?.turnNo;
        if (turnNo === undefined) {
          return null;
        }
        if (this.isWrittenBeforeCurrentCall({ session, input })) {
          this.logger.log(
            `현재 차례 호출 전에 쓰인 발언 무시: ${session.debateId} ts=${input.messageTs}`,
          );
          return null;
        }
        const result = advanceDebate({
          session,
          event: {
            kind: 'RESPONSE',
            participant: input.participant,
            turnNo,
            text: input.text,
          },
          now: Date.now(),
        });
        if (!result.applied) {
          this.logger.log(
            `지난 턴 또는 종료된 토론의 발언 무시: ${session.debateId} #${turnNo}`,
          );
          return null;
        }
        const effects: DebateEffect[] = [];
        if (input.participant === Participant.PICKLE) {
          effects.push(
            this.postEffect({
              session,
              suffix: `repost:${turnNo}`,
              text: toReadableText(neutralizeMentions(input.text)),
              persona: buildPicklePersona(
                this.config.get<string>('PICKLE_BOT_USER_ID'),
              ),
            }),
          );
        }
        const callId = this.callEffectId({
          session,
          turnNo,
          participant: input.participant,
        });
        const repostId = `${session.debateId}:repost:${turnNo}`;
        const hasPickleResponse = result.session.turns.some(
          (turn) =>
            turn.turnNo === turnNo &&
            turn.participant === Participant.PICKLE &&
            !turn.noResponse,
        );
        const predecessorId = hasPickleResponse ? repostId : callId;
        if (result.nextAction.kind !== 'NONE') {
          effects.push(
            ...this.nextEffects({ session: result.session, predecessorId }),
          );
        }
        return { session: result.session, effects };
      },
    });
  }

  async timeout(input: { debateId: string; turnNo: number }): Promise<void> {
    await this.transition({
      debateId: input.debateId,
      apply: (session) => {
        const result = advanceDebate({
          session,
          event: { kind: 'TIMEOUT', turnNo: input.turnNo },
          now: Date.now(),
        });
        if (!result.applied) {
          return null;
        }
        const names =
          session.awaiting?.participants
            .map((participant) => PARTICIPANT_LABEL[participant])
            .join('·') ?? '';
        const particle = subjectParticle(names);
        const effects = [
          {
            ...this.postEffect({
              session,
              suffix: `timeout:${input.turnNo}`,
              // 이번 마감으로 토론이 끝나면(첫 입장 전원 무응답 등) "다음 차례" 라고 말하지 않는다.
              text:
                result.session.status === DebateStatus.FINISHED
                  ? `${names}${particle} 마감까지 답하지 않았어요.`
                  : `${names}${particle} 마감까지 답하지 않아 다음 차례로 넘어갈게요.`,
            }),
            predecessorId: `${session.debateId}:repost:${input.turnNo}`,
          },
          ...this.nextEffects({
            session: result.session,
            predecessorId: `${session.debateId}:timeout:${input.turnNo}`,
          }),
        ];
        return { session: result.session, effects };
      },
    });
  }

  async stop(input: { channelId: string; rootTs: string }): Promise<void> {
    const found = await this.sessions.findByRoot(input);
    if (!found) {
      return;
    }
    await this.transition({
      debateId: found.debateId,
      apply: (session) => {
        const result = advanceDebate({
          session,
          event: { kind: 'STOP' },
          now: Date.now(),
        });
        if (!result.applied) {
          return null;
        }
        return {
          session: result.session,
          effects: this.nextEffects({ session: result.session }),
        };
      },
    });
  }

  async recoverPendingEffects(): Promise<void> {
    const effects = await this.sessions.listPendingEffects(100);
    await this.deliverEffects(effects);
  }

  // 턴 표식 없이 온 발언은 지금 차례를 부른 시각(마감 - 제한 시간)보다 먼저 쓰였으면
  // 지난 차례의 늦은·중복 이벤트로 본다.
  private isWrittenBeforeCurrentCall({
    session,
    input,
  }: {
    session: DebateSession;
    input: ReceiveDebateInput;
  }): boolean {
    if (input.turnNo !== undefined || !input.messageTs || !session.awaiting) {
      return false;
    }
    const stepParticipants =
      session.plan?.[session.awaiting.turnNo - 1]?.participants ??
      session.awaiting.participants;
    const calledAt =
      session.awaiting.deadlineAt -
      Math.max(
        ...stepParticipants.map(
          (participant) => PARTICIPANT_TIMEOUT_MS[participant],
        ),
      );
    return Number(input.messageTs) * 1000 < calledAt;
  }

  private async lookup(
    input: ReceiveDebateInput,
  ): Promise<DebateSession | null> {
    if (input.debateId) {
      const found = await this.sessions.findById(input.debateId);
      if (!found) {
        return null;
      }
      if (input.channelId && found.channelId !== input.channelId) {
        return null;
      }
      if (input.rootTs && found.rootTs !== input.rootTs) {
        return null;
      }
      return found;
    }
    if (input.channelId && input.rootTs) {
      return this.sessions.findByRoot({
        channelId: input.channelId,
        rootTs: input.rootTs,
      });
    }
    return null;
  }

  private async transition(input: TransitionInput): Promise<void> {
    const effects = await this.persistTransition(input);
    await this.deliverEffects(effects);
  }

  private async persistTransition(
    input: TransitionInput,
  ): Promise<DebateEffect[]> {
    const token = await this.sessions.acquireLock(input.debateId);
    if (!token) {
      throw new Error(`토론 잠금 획득 실패: ${input.debateId}`);
    }
    try {
      const session = await this.sessions.findById(input.debateId);
      if (!session) {
        return [];
      }
      const result = input.apply(session);
      if (!result) {
        return [];
      }
      await this.sessions.save({
        session: result.session,
        effects: result.effects,
        lockToken: token,
      });
      return result.effects;
    } finally {
      await this.sessions.releaseLock({ debateId: input.debateId, token });
    }
  }

  private nextEffects(input: {
    session: DebateSession;
    predecessorId?: string;
  }): DebateEffect[] {
    const { session, predecessorId } = input;
    if (session.status === 'FINISHED') {
      return [
        {
          id: `${session.debateId}:finish`,
          debateId: session.debateId,
          kind: DebateEffectKind.FINISH,
          predecessorId,
        },
      ];
    }
    if (session.awaiting) {
      if (
        session.plan?.[0]?.kind === StepKind.OPENING &&
        session.awaiting.turnNo === 2
      ) {
        const synthesisId = `${session.debateId}:synthesize`;
        const synthesis: DebateEffect = {
          id: synthesisId,
          debateId: session.debateId,
          kind: DebateEffectKind.SYNTHESIZE,
          predecessorId,
        };
        return [
          synthesis,
          ...this.callEffects({ session, predecessorId: synthesisId }),
        ];
      }
      return this.callEffects({ session, predecessorId });
    }
    return [];
  }

  private callEffects(input: CallEffectsInput): DebateEffect[] {
    const { session, predecessorId } = input;
    const awaiting = session.awaiting;
    if (!awaiting) {
      throw new Error('대기 중인 토론 턴이 없습니다.');
    }
    const effects = awaiting.participants.map((participant) => ({
      id: this.callEffectId({ session, turnNo: awaiting.turnNo, participant }),
      debateId: session.debateId,
      kind: DebateEffectKind.CALL,
      participant,
      turnNo: awaiting.turnNo,
      deadlineAt: awaiting.deadlineAt,
      predecessorId,
    }));
    return effects;
  }

  private callEffectId(input: CallEffectIdInput): string {
    const prefix = `${input.session.debateId}:call:${input.turnNo}`;
    if (!input.session.plan) {
      return prefix;
    }
    return `${prefix}:${input.participant}`;
  }

  private postEffect(input: {
    session: DebateSession;
    suffix: string;
    text: string;
    persona?: DebatePersona;
  }): DebateEffect {
    return {
      id: `${input.session.debateId}:${input.suffix}`,
      debateId: input.session.debateId,
      kind: DebateEffectKind.POST,
      target: input.session.channelId,
      threadTs: input.session.rootTs,
      text: input.text,
      persona: input.persona,
    };
  }

  private async deliverEffects(effects: DebateEffect[]): Promise<void> {
    for (const effect of effects) {
      if (
        effect.predecessorId &&
        (await this.sessions.hasPendingEffect(effect.predecessorId))
      ) {
        continue;
      }
      const token = await this.sessions.claimEffect(effect.id);
      if (!token) {
        continue;
      }
      try {
        if (!(await this.sessions.hasPendingEffect(effect.id))) {
          continue;
        }
        if (await this.tryDeliver(effect)) {
          await this.completeDelivered(effect.id);
        }
      } finally {
        await this.sessions.releaseEffect({ effectId: effect.id, token });
      }
    }
  }

  private async tryDeliver(effect: DebateEffect): Promise<boolean> {
    if (this.deliveredEffectIds.has(effect.id)) {
      return true;
    }
    try {
      await this.deliverEffect(effect);
      return true;
    } catch (error) {
      await this.handleDeliveryFailure({ effect, error });
      return false;
    }
  }

  // 정리 실패는 발송 실패로 세지 않는다. 다음 복구 때 발송은 건너뛰고 정리만 다시 한다.
  private async completeDelivered(effectId: string): Promise<void> {
    this.deliveredEffectIds.add(effectId);
    try {
      await this.sessions.completeEffect(effectId);
      this.deliveredEffectIds.delete(effectId);
    } catch (error) {
      this.logger.warn(
        `토론 보류 작업 정리 실패, 다시 정리 예정: ${effectId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async handleDeliveryFailure({
    effect,
    error,
  }: {
    effect: DebateEffect;
    error: unknown;
  }): Promise<void> {
    const reason = error instanceof Error ? error.message : String(error);
    const attempts = await this.sessions.deferEffect(effect.id);
    const isFinish = effect.kind === DebateEffectKind.FINISH;
    const maxAttempts = isFinish ? MAX_FINISH_ATTEMPTS : MAX_DELIVERY_ATTEMPTS;
    if (attempts < maxAttempts) {
      this.logger.warn(
        `토론 보류 작업 재시도 예정(${attempts}/${maxAttempts}): ${effect.id}: ${reason}`,
      );
      return;
    }
    this.logger.error(
      `토론 보류 작업 포기(${attempts}회 실패): ${effect.id}: ${reason}`,
    );
    if (isFinish) {
      await this.reportFinishByDm(effect.debateId);
    } else {
      await this.abortForDeliveryFailure(effect.debateId);
    }
    // 중단을 저장한 뒤에 지운다. 먼저 지우면 그 사이에 죽었을 때 토론이 끝나지 않은 채 남는다.
    await this.sessions.completeEffect(effect.id);
  }

  private async reportFinishByDm(debateId: string): Promise<void> {
    try {
      const session = await this.sessions.findById(debateId);
      if (session) {
        await this.finish.reportByDm(session);
      }
    } catch (error) {
      this.logger.error(
        `토론 종료 보고 DM 실패: ${debateId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async abortForDeliveryFailure(debateId: string): Promise<void> {
    await this.transition({
      debateId,
      apply: (session) => {
        // 이미 끝난 토론은 대기 중인 종료 보고가 그대로 나간다.
        if (session.status === DebateStatus.FINISHED) {
          return null;
        }
        const finished: DebateSession = {
          ...session,
          awaiting: null,
          status: DebateStatus.FINISHED,
          finishReason: DebateFinishReason.DELIVERY_FAILED,
        };
        const effects = this.nextEffects({ session: finished });
        return { session: finished, effects };
      },
    });
  }

  // 종료된 토론의 FINISH 작업이 더는 보류 상태가 아니면 종료 보고가 이미 나간 것이다.
  // 마지막 턴 재게시는 FINISH 의 선행 작업이라 FINISH 보다 먼저 나가므로 이 검사에 걸리지 않는다.
  private async isFinishReported(debateId: string): Promise<boolean> {
    const session = await this.sessions.findById(debateId);
    if (!session || session.status !== DebateStatus.FINISHED) {
      return false;
    }
    const isFinishPending = await this.sessions.hasPendingEffect(
      `${debateId}:finish`,
    );
    return !isFinishPending;
  }

  private async deliverEffect(effect: DebateEffect): Promise<void> {
    if (effect.kind === DebateEffectKind.SYNTHESIZE) {
      const found = await this.sessions.findById(effect.debateId);
      if (!found || found.status !== DebateStatus.RUNNING) {
        return;
      }
      const synthesis =
        found.synthesis ?? (await this.synthesize.execute(found));
      const token = await this.sessions.acquireLock(effect.debateId);
      if (!token) {
        throw new Error(`토론 잠금 획득 실패: ${effect.debateId}`);
      }
      try {
        const session = await this.sessions.findById(effect.debateId);
        if (!session || session.status !== DebateStatus.RUNNING) {
          return;
        }
        await this.sessions.save({
          session: { ...session, synthesis },
          lockToken: token,
        });
      } finally {
        await this.sessions.releaseLock({ debateId: effect.debateId, token });
      }
      const session = await this.sessions.findById(effect.debateId);
      if (!session || session.status !== DebateStatus.RUNNING) {
        return;
      }
      await this.slack.postMessage({
        kind: 'bot-lounge',
        target: session.channelId,
        threadTs: session.rootTs,
        text: `*쟁점 정리*\n${toReadableText(synthesis)}`,
      });
      return;
    }
    if (effect.kind === DebateEffectKind.FINISH) {
      const session = await this.sessions.findById(effect.debateId);
      if (!session) {
        throw new Error(`종료할 토론을 찾을 수 없습니다: ${effect.debateId}`);
      }
      await this.finish.execute(session);
      return;
    }
    if (effect.kind === DebateEffectKind.CALL) {
      if (effect.turnNo === undefined || effect.deadlineAt === undefined) {
        throw new Error(`토론 호출 보류 작업 정보 누락: ${effect.id}`);
      }
      const session = await this.sessions.findById(effect.debateId);
      if (
        !session ||
        session.status === 'FINISHED' ||
        session.awaiting?.turnNo !== effect.turnNo
      ) {
        return;
      }
      const participant =
        effect.participant ?? session.awaiting.participants[0];
      if (!session.awaiting.participants.includes(participant)) {
        return;
      }
      await this.scheduler.schedule({
        debateId: effect.debateId,
        turnNo: effect.turnNo,
        deadlineAt: effect.deadlineAt,
      });
      const userKey = {
        [Participant.PICKLE]: 'PICKLE_BOT_USER_ID',
        [Participant.DOT]: 'DOT_BOT_USER_ID',
        [Participant.DUET]: 'DUET_BOT_USER_ID',
      }[participant];
      const participantUserId = this.config.getOrThrow<string>(userKey);
      const text = buildParticipantCall({
        session,
        participantUserId,
        participant,
      });
      await this.slack.postMessage({
        kind: 'bot-lounge',
        target: session.channelId,
        threadTs: session.rootTs,
        text,
      });
      return;
    }
    if (
      effect.kind === DebateEffectKind.POST &&
      (await this.isFinishReported(effect.debateId))
    ) {
      // 종료 보고가 이미 나간 토론에 밀려 있던 글(재게시·무응답 안내)은 요약 뒤에 올리지 않는다.
      this.logger.log(`종료 보고 뒤 밀린 글 버림: ${effect.id}`);
      return;
    }
    if (!effect.target || effect.text === undefined) {
      throw new Error(`토론 발송 보류 작업 정보 누락: ${effect.id}`);
    }
    await this.slack.postMessage({
      kind: 'bot-lounge',
      target: effect.target,
      threadTs: effect.threadTs,
      text: effect.text,
      persona: effect.persona,
    });
  }
}

export const buildStartAnnouncement = (session: DebateSession): string => {
  if (!session.plan) {
    return '토론을 시작할게요.\n피클과 dot이 번갈아 6턴 토론합니다.\n중단하려면 이 스레드에 `그만`을 입력하세요.';
  }
  if (session.mode !== DebateMode.COLLAB) {
    return '토론을 시작할게요.\n첫 입장 → 쟁점 정리 → 반박 순서로 진행합니다.\n중단하려면 이 스레드에 `그만`을 입력하세요.';
  }
  const planLines = session.plan?.map((step, index) => {
    const participants = step.participants
      .map((participant) => PARTICIPANT_LABEL[participant])
      .join('·');
    const task = toReadableText(neutralizeMentions(step.task).slice(0, 200));
    return `${index + 1}. ${participants}: ${task}`;
  });
  const planDescription = planLines?.join('\n') ?? '';
  const announcement = `협업을 시작할게요.\n\n*계획*\n${planDescription}\n\n중단하려면 이 스레드에 \`그만\`을 입력하세요.`;
  return announcement;
};
